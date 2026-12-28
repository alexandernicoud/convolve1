"""Read individual charts from a completed generator ZIP.

The recorded artifact is ``training-dataset-<run_id>.zip`` in the run directory.
Entries are the original PNG bytes (ZIP_STORED). This module lists and reads
those entries. It does not extract the archive, render charts, or write a
second copy of the dataset.

Local development already has the ZIP on disk. In cloud mode the existing
durable restore copies that one ZIP onto the instance the first time the run
directory is opened, the same way a full download does. Later image requests
read the local ZIP. A cold Cloud Run instance therefore pays for one ZIP
restore, not one storage download per thumbnail.

The in-process index keeps the central-directory names for a few recent ZIPs
(path, size, mtime). A 3,000-chart index is a few hundred kilobytes. Image
bytes are not cached here; each request reads one member, capped at 8 MB.
"""

from __future__ import annotations

import logging
import os
import re
import threading
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from fastapi import HTTPException

from app.ownership import lookup_run_owner
from app.paths import run_dir_for

logger = logging.getLogger("app.generator_images")

IMAGE_SUFFIXES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_CACHED_INDEXES = 8
_NAME = re.compile(
    r"^(.+)_(\d{4}-\d{2}-\d{2})_to_(\d{4}-\d{2}-\d{2})_label(\d+)\.[A-Za-z0-9]+$"
)

# filename, symbol, label, window_start, window_end, parsed
ChartName = Tuple[str, Optional[str], Optional[str], Optional[str], Optional[str], bool]

_lock = threading.Lock()
_index_cache: Dict[Tuple[str, int, int], List[ChartName]] = {}


def _zip_path(run_id: str) -> Path:
    owner = lookup_run_owner(run_id)
    dest = run_dir_for(run_id, owner)
    try:
        from app.services.durable_outputs import maybe_restore_run

        maybe_restore_run(run_id, dest)
    except Exception:
        logger.exception("Could not restore generator archive for %s", run_id)
    path = dest / f"training-dataset-{run_id}.zip"
    try:
        resolved = path.resolve()
        root = dest.resolve()
    except OSError as exc:
        raise HTTPException(status_code=404, detail="Dataset not found") from exc
    if resolved.parent != root or not resolved.is_file():
        raise HTTPException(status_code=404, detail="Dataset not found or still generating")
    return resolved


def _parse(filename: str) -> ChartName:
    match = _NAME.match(filename)
    if not match:
        return (filename, None, None, None, None, False)
    return (filename, match.group(1), match.group(4), match.group(2), match.group(3), True)


def _acceptable_member(name: str) -> bool:
    if not name or name != os.path.basename(name):
        return False
    if "/" in name or "\\" in name or ".." in name:
        return False
    return Path(name).suffix.lower() in IMAGE_SUFFIXES


def _index(path: Path) -> List[ChartName]:
    stat = path.stat()
    key = (str(path), stat.st_size, stat.st_mtime_ns)
    with _lock:
        cached = _index_cache.get(key)
        if cached is not None:
            return cached
    names: List[str] = []
    try:
        with zipfile.ZipFile(path) as archive:
            for info in archive.infolist():
                if info.is_dir() or info.file_size > MAX_IMAGE_BYTES:
                    continue
                if _acceptable_member(info.filename):
                    names.append(info.filename)
    except (zipfile.BadZipFile, OSError) as exc:
        raise HTTPException(status_code=404, detail="Dataset archive could not be read") from exc
    rows = [_parse(name) for name in sorted(names)]
    with _lock:
        if key not in _index_cache and len(_index_cache) >= MAX_CACHED_INDEXES:
            _index_cache.pop(next(iter(_index_cache)))
        _index_cache[key] = rows
    return rows


def list_images(
    run_id: str,
    offset: int,
    limit: int,
    label: Optional[str],
    symbol: Optional[str],
) -> dict:
    rows = _index(_zip_path(run_id))
    symbols = sorted({row[1] for row in rows if row[1]})
    labels = sorted({row[2] for row in rows if row[2]}, key=lambda item: (len(item), item))
    chosen = rows
    if label:
        chosen = [row for row in chosen if row[2] == label]
    if symbol:
        chosen = [row for row in chosen if row[1] == symbol]
    page = chosen[offset : offset + limit]
    return {
        "total": len(chosen),
        "offset": offset,
        "limit": limit,
        "symbols": symbols,
        "labels": labels,
        "images": [
            {
                "filename": row[0],
                "symbol": row[1],
                "label": row[2],
                "window_start": row[3],
                "window_end": row[4],
                "parsed_from_filename": row[5],
            }
            for row in page
        ],
    }


def read_image(run_id: str, filename: str) -> Tuple[bytes, str]:
    if not _acceptable_member(filename):
        raise HTTPException(status_code=400, detail="Invalid chart name")
    path = _zip_path(run_id)
    known = {row[0] for row in _index(path)}
    if filename not in known:
        raise HTTPException(status_code=404, detail="Chart not found")
    suffix = Path(filename).suffix.lower()
    try:
        with zipfile.ZipFile(path) as archive:
            info = archive.getinfo(filename)
            if info.is_dir() or info.file_size > MAX_IMAGE_BYTES:
                raise HTTPException(status_code=404, detail="Chart not found")
            with archive.open(info, "r") as handle:
                payload = handle.read(MAX_IMAGE_BYTES + 1)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Chart not found") from exc
    except (zipfile.BadZipFile, OSError) as exc:
        raise HTTPException(status_code=404, detail="Dataset archive could not be read") from exc
    if len(payload) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Chart exceeds the retrieval limit")
    return payload, IMAGE_SUFFIXES[suffix]
