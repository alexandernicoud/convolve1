"""Account-scoped, checksum-verified model artifact materialization cache (D6).

Separates materialized model files on disk from loaded TensorFlow objects in process memory.
- Uses SHA-256 content hashes (memoized by `(resolved_path, mtime_ns, size)` so unchanged local
  artifacts are not re-hashed on every tick).
- Singleflight per-URI locking + atomic temp staging (`*.part` -> `os.replace`) so concurrent
  workers never observe partially downloaded artifacts.
- Bounded LRU cache eviction strictly scoped to `MODEL_CACHE_DIR` (never deletes authoritative
  user research models or files currently referenced by active workers).
"""

from __future__ import annotations

import hashlib
import logging
import os
import threading
import time
import uuid
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Optional, Set, Tuple

from app.config import APP_PROFILE, MODEL_CACHE_DIR
from app.services.inference_config import get_inference_policy
from app.services.model_paths import require_bot_model_file

logger = logging.getLogger(__name__)

SUPPORTED_MODEL_EXTENSIONS = (".keras",)
_HASH_CHUNK = 1024 * 1024  # 1 MiB

# Memoized checksums keyed by (resolved_path, mtime_ns, size)
_hash_memo: Dict[Tuple[str, int, int], str] = {}
_hash_memo_lock = threading.Lock()

# Singleflight locks for concurrent materialization of the same stored reference
_sf_locks_guard = threading.Lock()
_sf_locks: Dict[str, threading.Lock] = {}

# Active local paths currently pinned by running workers (protected from LRU eviction)
_active_refs_lock = threading.Lock()
_active_refs: Dict[str, int] = {}


class ModelArtifactError(Exception):
    """Classified failure when resolving, verifying, or materializing a model artifact."""

    def __init__(self, message: str, *, category: str, recoverable: bool):
        super().__init__(message)
        self.category = category
        self.recoverable = recoverable


@dataclass(frozen=True)
class MaterializedArtifact:
    artifact_id: str
    stored_ref: str
    local_path: str
    checksum: str
    size_bytes: int
    cache_hit: bool
    materialization_ms: int
    format_status: str  # valid_keras_v3 | legacy_h5_unsupported | invalid_archive


def _singleflight_lock(key: str) -> threading.Lock:
    with _sf_locks_guard:
        lock = _sf_locks.get(key)
        if lock is None:
            lock = threading.Lock()
            _sf_locks[key] = lock
        return lock


def pin_artifact_path(local_path: str) -> None:
    resolved = str(Path(local_path).resolve())
    with _active_refs_lock:
        _active_refs[resolved] = _active_refs.get(resolved, 0) + 1


def unpin_artifact_path(local_path: str) -> None:
    resolved = str(Path(local_path).resolve())
    with _active_refs_lock:
        cur = _active_refs.get(resolved, 0)
        if cur <= 1:
            _active_refs.pop(resolved, None)
        else:
            _active_refs[resolved] = cur - 1


def _pinned_paths() -> Set[str]:
    with _active_refs_lock:
        return set(_active_refs.keys())


def compute_file_sha256(path: Path) -> Tuple[str, int]:
    """Compute SHA-256 hex digest with (path, mtime_ns, size) memoization."""
    resolved = str(path.resolve())
    st = path.stat()
    key = (resolved, int(st.st_mtime_ns), int(st.st_size))
    with _hash_memo_lock:
        cached = _hash_memo.get(key)
        if cached is not None:
            return cached, int(st.st_size)

    digest = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(_HASH_CHUNK)
            if not chunk:
                break
            digest.update(chunk)
    hex_digest = digest.hexdigest()
    with _hash_memo_lock:
        # Keep memo bounded
        if len(_hash_memo) > 256:
            _hash_memo.clear()
        _hash_memo[key] = hex_digest
    return hex_digest, int(st.st_size)


def inspect_keras_archive(path: Path) -> str:
    """Lightweight format verification without importing TensorFlow."""
    suffix = path.suffix.lower()
    if suffix == ".h5":
        return "legacy_h5_unsupported"
    if suffix not in SUPPORTED_MODEL_EXTENSIONS:
        return "unsupported_extension"
    if not path.is_file() or path.stat().st_size == 0:
        return "empty_or_missing"
    # Keras 3 .keras format is a zip archive containing config.json + model.weights.h5
    if not zipfile.is_zipfile(path):
        return "invalid_archive"
    try:
        with zipfile.ZipFile(path, "r") as zf:
            names = set(zf.namelist())
            if "config.json" not in names:
                return "missing_keras_config"
    except zipfile.BadZipFile:
        return "invalid_archive"
    return "valid_keras_v3"


def materialize_bot_model(
    *,
    bot_id: str,
    stored_model_path: str,
    expected_checksum: Optional[str] = None,
) -> MaterializedArtifact:
    """Resolve, singleflight-materialize, format-check, and checksum-verify a bot's model artifact."""
    t0 = time.monotonic()
    if not stored_model_path or not stored_model_path.strip():
        raise ModelArtifactError(
            "Bot has no recorded model artifact reference.",
            category="missing_permanent",
            recoverable=False,
        )

    sf_key = f"{bot_id}:{stored_model_path}"
    with _singleflight_lock(sf_key):
        is_gcs = stored_model_path.startswith("gcs://")
        cache_hit = not is_gcs
        if is_gcs and APP_PROFILE == "cloud":
            # Detect whether GCS target already exists in MODEL_CACHE_DIR before invoking resolver
            from app.storage.gcs import parse_gcs_uri

            parsed = parse_gcs_uri(stored_model_path)
            if parsed:
                safe_name = parsed[1].replace("/", "__")
                candidate = Path(MODEL_CACHE_DIR) / safe_name
                cache_hit = candidate.is_file() and candidate.stat().st_size > 0

        try:
            local_str = require_bot_model_file(stored_model_path)
        except FileNotFoundError as exc:
            raise ModelArtifactError(
                f"Model artifact is missing from storage: {exc}",
                category="missing_permanent",
                recoverable=False,
            ) from exc
        except Exception as exc:
            raise ModelArtifactError(
                f"Temporary model storage retrieval failure: {exc}",
                category="temporary_storage_error",
                recoverable=True,
            ) from exc

        local_path = Path(local_str).resolve()
        if not local_path.is_file():
            raise ModelArtifactError(
                "Materialized model path does not exist on disk.",
                category="missing_permanent",
                recoverable=False,
            )

        fmt = inspect_keras_archive(local_path)
        if fmt != "valid_keras_v3":
            raise ModelArtifactError(
                f"Unsupported or corrupted model artifact format ({fmt}). Only valid Keras 3 .keras archives are supported.",
                category="unsupported_format",
                recoverable=False,
            )

        checksum, size_bytes = compute_file_sha256(local_path)
        if expected_checksum and expected_checksum.strip() and checksum != expected_checksum.strip():
            raise ModelArtifactError(
                "Model artifact checksum mismatch against recorded deployment identity; refusing to substitute another model.",
                category="checksum_mismatch",
                recoverable=False,
            )

        # Touch mtime for LRU tracking ONLY for files inside MODEL_CACHE_DIR
        try:
            cache_root = Path(MODEL_CACHE_DIR).resolve()
            if cache_root in local_path.parents:
                os.utime(local_path, None)
        except OSError:
            pass

    elapsed_ms = max(0, int((time.monotonic() - t0) * 1000))
    evict_model_cache()
    return MaterializedArtifact(
        artifact_id=f"bot:{bot_id}:{checksum[:16]}",
        stored_ref=stored_model_path,
        local_path=str(local_path),
        checksum=checksum,
        size_bytes=size_bytes,
        cache_hit=cache_hit,
        materialization_ms=elapsed_ms,
        format_status=fmt,
    )


def evict_model_cache() -> int:
    """Bounded LRU eviction strictly inside MODEL_CACHE_DIR; never touches authoritative research models."""
    policy = get_inference_policy()
    cache_root = Path(policy.model_cache_dir)
    if not cache_root.is_dir():
        return 0

    pinned = _pinned_paths()
    now = time.time()
    max_age_s = policy.model_cache_max_age_hours * 3600
    entries: list[tuple[float, int, Path]] = []
    total_bytes = 0

    for root, _, files in os.walk(cache_root):
        for fname in files:
            p = Path(root) / fname
            if fname.endswith(".part"):
                try:
                    if now - p.stat().st_mtime > 3600:
                        p.unlink(missing_ok=True)
                except OSError:
                    pass
                continue
            try:
                st = p.stat()
            except OSError:
                continue
            entries.append((st.st_mtime, st.st_size, p))
            total_bytes += st.st_size

    removed = 0
    # 1. Remove expired entries first
    remaining: list[tuple[float, int, Path]] = []
    for mtime, sz, p in sorted(entries, key=lambda x: x[0]):
        resolved = str(p.resolve())
        if resolved in pinned:
            remaining.append((mtime, sz, p))
            continue
        if now - mtime > max_age_s:
            try:
                p.unlink(missing_ok=True)
                total_bytes -= sz
                removed += 1
            except OSError:
                remaining.append((mtime, sz, p))
        else:
            remaining.append((mtime, sz, p))

    # 2. Enforce total size cap (oldest mtime first)
    if total_bytes > policy.model_cache_max_bytes:
        for mtime, sz, p in remaining:
            if total_bytes <= policy.model_cache_max_bytes:
                break
            resolved = str(p.resolve())
            if resolved in pinned:
                continue
            try:
                p.unlink(missing_ok=True)
                total_bytes -= sz
                removed += 1
            except OSError:
                pass

    return removed


def inspect_model_readiness_readonly(stored_model_path: Optional[str]) -> Dict[str, object]:
    """Read-only model artifact readiness check for Deploy preflight (never imports/loads TensorFlow)."""
    if not stored_model_path or not stored_model_path.strip():
        return {
            "artifact_available": False,
            "integrity_status": "missing",
            "format_supported": False,
            "runtime_verified": False,
            "checksum_prefix": None,
            "note": "No model artifact selected.",
        }
    if stored_model_path.startswith("gcs://"):
        return {
            "artifact_available": True,
            "integrity_status": "remote_unmaterialized",
            "format_supported": stored_model_path.lower().endswith(".keras"),
            "runtime_verified": False,
            "checksum_prefix": None,
            "note": "Stored in cloud object storage; integrity verified upon materialization.",
        }
    try:
        local_str = require_bot_model_file(stored_model_path)
        p = Path(local_str).resolve()
        fmt = inspect_keras_archive(p)
        if fmt != "valid_keras_v3":
            return {
                "artifact_available": True,
                "integrity_status": fmt,
                "format_supported": False,
                "runtime_verified": False,
                "checksum_prefix": None,
                "note": f"Unsupported or invalid model archive ({fmt}).",
            }
        sha, sz = compute_file_sha256(p)
        return {
            "artifact_available": True,
            "integrity_status": "verified_local_archive",
            "format_supported": True,
            "runtime_verified": False,
            "checksum_prefix": sha[:12],
            "size_mb": round(sz / (1024 * 1024), 2),
            "note": "Keras 3 archive verified on disk; runtime input/output shape checked on first inference.",
        }
    except FileNotFoundError:
        return {
            "artifact_available": False,
            "integrity_status": "missing",
            "format_supported": False,
            "runtime_verified": False,
            "checksum_prefix": None,
            "note": "Model artifact file not found on disk.",
        }
    except Exception as exc:
        return {
            "artifact_available": False,
            "integrity_status": "check_failed",
            "format_supported": False,
            "runtime_verified": False,
            "checksum_prefix": None,
            "note": f"Could not inspect model artifact: {exc}",
        }
