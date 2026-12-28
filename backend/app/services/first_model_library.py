"""Shared prepared-dataset library and beginner Trainer preset for homepage first-model.

Library assets live under ``backend/shared/first_model/``.

Architecture (master + chronological subsets)
--------------------------------------------
- One master chart-image dataset per instrument under ``datasets/<dataset_id>/``.
- Year-span manifests under ``manifests/<TICKER>/<N>y.json`` list eligible image
  basenames (decision date within the trailing N-year window). Physical PNGs are
  not copied per year.
- Launch materialises a Trainer-compatible view directory with symlinks into the
  master ``images/`` folder (plus a provenance symlink) so Advanced Trainer
  scanning, chronological split and purge continue to work unchanged.

Provisioning is manual — never auto-run from the homepage.
"""

from __future__ import annotations

import json
import os
import re
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

LIBRARY_DIR = Path(__file__).resolve().parents[2] / "shared" / "first_model"
LIBRARY_PATH = LIBRARY_DIR / "library.json"
DATASETS_DIR = LIBRARY_DIR / "datasets"
MANIFESTS_DIR = LIBRARY_DIR / "manifests"
OHLCV_DIR = LIBRARY_DIR / "ohlcv"

LOGOS = {
    "AAPL": "/marketing/logos/apple.svg",
    "MSFT": "/marketing/logos/microsoft.svg",
    "NVDA": "/marketing/logos/nvidia.svg",
    "AMZN": "/marketing/logos/amazon.svg",
    "GOOGL": "/marketing/logos/google.svg",
    "META": "/marketing/logos/meta.svg",
    "TSLA": "/marketing/logos/tesla.svg",
    "AMD": "/marketing/logos/amd.svg",
    "JPM": "/marketing/logos/jpmorgan.svg",
    "COST": "/marketing/logos/costco.svg",
}

_NAME_RE = re.compile(
    r"^(?P<sym>.+?)_(?P<start>\d{4}-\d{2}-\d{2})_to_(?P<end>\d{4}-\d{2}-\d{2})_label(?P<label>\d)"
)

# Minimum labelled images in a year subset before it is considered trainable.
MIN_SUBSET_IMAGES = 40


def _load_library() -> Dict[str, Any]:
    if not LIBRARY_PATH.exists():
        return {"version": "missing", "preset": {}, "generator": {}, "instruments": []}
    return json.loads(LIBRARY_PATH.read_text(encoding="utf-8"))


def beginner_preset() -> Dict[str, Any]:
    lib = _load_library()
    return dict(lib.get("preset") or {})


def generator_preset() -> Dict[str, Any]:
    """Chart-generation defaults for beginner master datasets.

    Mirrors the Generator UI defaults. ``balance_mode`` is ``keep_all`` so year
    subsets remain well-defined chronological windows (global minority-matching
    would make a 5y slice statistically unlike a dedicated 5y generation).
    """
    lib = _load_library()
    defaults = {
        "timeframe": "1d",
        "lookback_unit": "months",
        "lookback_count": 6,
        "horizon_bars": 7,
        "take_profit_fraction": 0.02,
        "stop_loss_fraction": 0.01,
        "image_dimension": 224,
        "use_candles": True,
        "balance_mode": "keep_all",
        "volume_mode": "by_period",
        "end_offset": 0,
        "indicators": [],
        "label_method": "tp_first_else_zero_v2",
    }
    raw = dict(lib.get("generator") or {})
    defaults.update(raw)
    return defaults


def _dataset_ready(dataset_id: Optional[str]) -> bool:
    if not dataset_id:
        return False
    shared = DATASETS_DIR / str(dataset_id) / "images"
    if shared.is_dir() and any(shared.iterdir()):
        return True
    return False


def _ohlcv_span_years(daily: List[Dict[str, Any]]) -> int:
    """Integer years of available daily history, capped at 40. Never extrapolates."""
    if not daily:
        return 1
    start = date.fromisoformat(str(daily[0]["d"])[:10])
    end = date.fromisoformat(str(daily[-1]["d"])[:10])
    years = (end - start).days / 365.25
    return min(40, max(1, int(years)))


FEATURED_OHLCV = ("AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AMD", "JPM", "COST")
_OHLCV_LOCKS: Dict[str, Any] = {}
_OHLCV_LOCKS_GUARD = None


def _ohlcv_lock(symbol: str):
    import threading

    global _OHLCV_LOCKS_GUARD
    if _OHLCV_LOCKS_GUARD is None:
        _OHLCV_LOCKS_GUARD = threading.Lock()
    with _OHLCV_LOCKS_GUARD:
        lock = _OHLCV_LOCKS.get(symbol)
        if lock is None:
            lock = threading.Lock()
            _OHLCV_LOCKS[symbol] = lock
        return lock


def _write_ohlcv_csv(symbol: str, rows: List[Dict[str, Any]]) -> None:
    import csv

    OHLCV_DIR.mkdir(parents=True, exist_ok=True)
    path = OHLCV_DIR / f"{symbol}.csv"
    tmp = path.with_suffix(".csv.tmp")
    with tmp.open("w", newline="", encoding="utf-8") as fh:
        wr = csv.writer(fh)
        wr.writerow(["timestamp", "Open", "High", "Low", "Close"])
        for row in rows:
            wr.writerow([row["d"], row["o"], row["h"], row["l"], row["c"]])
    tmp.replace(path)


def ensure_ohlcv_daily(symbol: str) -> Optional[List[Dict[str, Any]]]:
    """Return cached genuine daily OHLC, downloading once into the persistent cache when missing.

    Never fabricates prices. Slider changes reuse the cached series.
    """
    daily = load_ohlcv_daily(symbol)
    if daily:
        return daily
    sym = symbol.upper().strip()
    if sym not in FEATURED_OHLCV:
        return None
    with _ohlcv_lock(sym):
        daily = load_ohlcv_daily(sym)
        if daily:
            return daily
        try:
            import yfinance as yf

            df = yf.Ticker(sym).history(period="max", interval="1d", auto_adjust=True)
        except Exception:
            return None
        if df is None or getattr(df, "empty", True):
            return None
        rows: List[Dict[str, Any]] = []
        for ts, rec in df.iterrows():
            try:
                o = float(rec["Open"])
                h = float(rec["High"])
                low = float(rec["Low"])
                c = float(rec["Close"])
            except (TypeError, ValueError, KeyError):
                continue
            rows.append({"d": str(ts)[:10], "o": o, "h": h, "l": low, "c": c})
        if not rows:
            return None
        rows.sort(key=lambda r: r["d"])
        try:
            _write_ohlcv_csv(sym, rows)
        except OSError:
            return rows
        return rows


def load_ohlcv_daily(symbol: str) -> Optional[List[Dict[str, Any]]]:
    """Load cached daily OHLC from ``shared/first_model/ohlcv/<SYMBOL>.csv``.

    Never fabricates prices. Returns None when the cache file is missing or empty.
    """
    import csv

    sym = symbol.upper().strip()
    path = OHLCV_DIR / f"{sym}.csv"
    if not path.is_file():
        return None

    daily: List[Dict[str, Any]] = []
    with path.open(encoding="utf-8") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            keys = {str(k).lower(): k for k in row.keys()}

            def g(*names: str) -> Optional[str]:
                for n in names:
                    if n in keys:
                        return row[keys[n]]
                return None

            raw_d = g("date", "timestamp", "datetime", "time")
            o, h, l, c = g("open"), g("high"), g("low"), g("close")
            if not raw_d or o is None or h is None or l is None or c is None:
                continue
            try:
                daily.append(
                    {
                        "d": str(raw_d)[:10],
                        "o": float(o),
                        "h": float(h),
                        "l": float(l),
                        "c": float(c),
                    }
                )
            except (TypeError, ValueError):
                continue
    if not daily:
        return None
    daily.sort(key=lambda r: r["d"])
    return daily


def list_instruments() -> List[Dict[str, Any]]:
    lib = _load_library()
    out: List[Dict[str, Any]] = []
    for raw in lib.get("instruments") or []:
        ticker = str(raw.get("ticker") or "").upper()
        dataset_id = raw.get("dataset_id")
        marked = bool(raw.get("ready"))
        disk_ok = _dataset_ready(dataset_id) if dataset_id else False
        years_ready = [int(y) for y in (raw.get("years_ready") or [])]
        market_max = int(raw.get("market_max_years") or 10)
        daily = load_ohlcv_daily(ticker)
        if daily:
            market_max = _ohlcv_span_years(daily)
            coverage_start = daily[0]["d"]
            coverage_end = daily[-1]["d"]
        else:
            coverage_start = raw.get("coverage_start")
            coverage_end = raw.get("coverage_end")
        # Chart slider uses market coverage; training readiness is separate.
        max_years = market_max
        ready = marked and disk_ok and bool(years_ready)
        out.append(
            {
                "ticker": ticker,
                "name": raw.get("name") or ticker,
                "logo": LOGOS.get(ticker, "/marketing/logos/microsoft.svg"),
                "maxYears": max_years,
                "ready": ready,
                "yearsReady": years_ready,
                "datasetId": dataset_id,
                "coverageStart": coverage_start,
                "coverageEnd": coverage_end,
                "hasOhlcv": bool(daily),
            }
        )
    return out


def resolve_instrument(ticker: str) -> Optional[Dict[str, Any]]:
    t = ticker.upper().strip()
    for inst in list_instruments():
        if inst["ticker"] == t:
            return inst
    return None


def resolve_shared_dataset_dir(dataset_id: str) -> Optional[Path]:
    """Locate a shared first-model dataset directory (images parent)."""
    root = DATASETS_DIR / str(dataset_id)
    images = root / "images"
    if images.is_dir():
        return root
    return None


def is_shared_first_model_images_path(path: str) -> bool:
    """True when ``path`` is under the shared first-model datasets tree and is an images/ folder."""
    try:
        resolved = Path(path).resolve()
        root = DATASETS_DIR.resolve()
        resolved.relative_to(root)
    except Exception:
        return False
    return resolved.name == "images" and resolved.is_dir()


def resolve_year_manifest(ticker: str, years: int) -> Optional[Path]:
    path = MANIFESTS_DIR / ticker.upper() / f"{int(years)}y.json"
    return path if path.is_file() else None


def load_year_manifest(ticker: str, years: int) -> Optional[Dict[str, Any]]:
    path = resolve_year_manifest(ticker, years)
    if not path:
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def decision_cutoff(coverage_end: str, years: int) -> date:
    end = date.fromisoformat(str(coverage_end)[:10])
    return end - timedelta(days=int(years) * 365 + 2)


def parse_image_decision(filename: str) -> Optional[date]:
    m = _NAME_RE.match(Path(filename).name)
    if not m:
        return None
    try:
        return date.fromisoformat(m.group("end"))
    except ValueError:
        return None


def materialize_year_view(dataset_id: str, ticker: str, years: int) -> Path:
    """Create (or reuse) a Trainer-compatible images folder for a year subset.

    Uses symlinks to master PNGs — no image byte duplication. Also links
    ``provenance`` beside the view so chronological purge can read samples.jsonl.
    """
    root = resolve_shared_dataset_dir(dataset_id)
    if root is None:
        raise ValueError(f"Prepared dataset missing for {ticker}.")
    manifest = load_year_manifest(ticker, years)
    if not manifest or not manifest.get("images"):
        raise ValueError(f"{years} years is not provisioned for {ticker}.")

    view_root = root / "views" / f"{int(years)}y"
    view_images = view_root / "images"
    view_prov = view_root / "provenance"
    marker = view_root / "view.json"

    expected = {
        "dataset_id": dataset_id,
        "ticker": ticker.upper(),
        "years": int(years),
        "image_count": len(manifest["images"]),
        "manifest_sha256": manifest.get("sha256"),
    }
    if marker.is_file() and view_images.is_dir():
        try:
            if json.loads(marker.read_text(encoding="utf-8")) == expected:
                if sum(1 for _ in view_images.glob("*.png")) == expected["image_count"]:
                    return view_images
        except Exception:
            pass

    if view_images.exists():
        for child in view_images.iterdir():
            if child.is_symlink() or child.is_file():
                child.unlink()
    else:
        view_images.mkdir(parents=True, exist_ok=True)

    master_images = root / "images"
    missing = 0
    for name in manifest["images"]:
        src = master_images / name
        dst = view_images / name
        if not src.is_file():
            missing += 1
            continue
        if dst.exists() or dst.is_symlink():
            dst.unlink()
        os.symlink(os.path.relpath(src, start=view_images), dst)

    if missing:
        raise ValueError(f"Year view for {ticker} {years}y is missing {missing} master images.")

    master_prov = root / "provenance"
    if view_prov.exists() or view_prov.is_symlink():
        if view_prov.is_symlink() or view_prov.is_file():
            view_prov.unlink()
        else:
            # Replace a stale real directory with a symlink.
            import shutil

            shutil.rmtree(view_prov)
    if master_prov.is_dir():
        os.symlink(os.path.relpath(master_prov, start=view_root), view_prov)

    marker.write_text(json.dumps(expected, indent=2) + "\n", encoding="utf-8")
    return view_images


def build_trainer_config(symbol: str, years: int) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """Return (trainer_request_fields, meta) for a beginner launch.

    Raises ValueError with a public message when the configuration cannot be launched.
    """
    inst = resolve_instrument(symbol)
    if not inst:
        raise ValueError(f"Unknown instrument: {symbol}")
    if not inst["ready"]:
        raise ValueError(f"{inst['ticker']} is not available for beginner training yet.")
    years = int(years)
    years_ready = [int(y) for y in (inst.get("yearsReady") or [])]
    if years not in years_ready:
        raise ValueError(f"{years} years is not provisioned for {inst['ticker']}.")

    dataset_id = inst.get("datasetId")
    if not dataset_id or not _dataset_ready(dataset_id):
        raise ValueError(f"Prepared dataset missing for {inst['ticker']}.")

    preset = beginner_preset()
    if not preset.get("architecture"):
        raise ValueError("Beginner preset is not configured.")

    view_images = materialize_year_view(str(dataset_id), inst["ticker"], years)
    model_name = f"{inst['ticker'].lower()}_{years}y_beginner.keras"
    fields: Dict[str, Any] = {
        "use_standard_config": bool(preset.get("use_standard_config", False)),
        "dataset_id": dataset_id,
        "folder_name": str(view_images.resolve()),
        "model_name": model_name,
        "architecture": preset.get("architecture"),
        "epochs": preset.get("epochs"),
        "batch_size": preset.get("batch_size"),
        "image_height": preset.get("image_height"),
        "image_width": preset.get("image_width"),
        "val_split": preset.get("val_split"),
        "validation_method": preset.get("validation_method"),
        "purge_chart_windows": preset.get("purge_chart_windows", True),
        "random_seed": preset.get("random_seed", 7),
        "selection_metric": preset.get("selection_metric"),
        "early_stopping": preset.get("early_stopping"),
        "accelerator": "cpu",
    }
    meta = {
        "preset_id": preset.get("id"),
        "preset_version": preset.get("version"),
        "symbol": inst["ticker"],
        "years": years,
        "manifest": str(resolve_year_manifest(inst["ticker"], years) or ""),
        "shared_dataset_id": dataset_id,
        "images_dir": str(view_images.resolve()),
        "subset": "chronological_decision_window",
    }
    return fields, meta


def catalog_payload() -> Dict[str, Any]:
    preset = beginner_preset()
    gen = generator_preset()
    return {
        "preset": {
            "id": preset.get("id"),
            "version": preset.get("version"),
            "architecture": preset.get("architecture"),
            "epochs": preset.get("epochs"),
            "batch_size": preset.get("batch_size"),
            "image_size": preset.get("image_height") or preset.get("image_width"),
            "validation_method": preset.get("validation_method"),
            "val_split": preset.get("val_split"),
        },
        "generator": {
            "timeframe": gen.get("timeframe"),
            "lookback_unit": gen.get("lookback_unit"),
            "lookback_count": gen.get("lookback_count"),
            "horizon_bars": gen.get("horizon_bars"),
            "take_profit_fraction": gen.get("take_profit_fraction"),
            "stop_loss_fraction": gen.get("stop_loss_fraction"),
            "image_dimension": gen.get("image_dimension"),
            "balance_mode": gen.get("balance_mode"),
            "label_method": gen.get("label_method"),
        },
        "instruments": list_instruments(),
        "library_dir": str(LIBRARY_DIR),
        "provisioned": sum(1 for i in list_instruments() if i["ready"]),
    }


def _window_bars(daily: List[Dict[str, Any]], years: int) -> List[Dict[str, Any]]:
    end = date.fromisoformat(daily[-1]["d"])
    start = end - timedelta(days=int(years) * 365 + 2)
    window = [r for r in daily if date.fromisoformat(r["d"]) >= start]
    return window if window else list(daily)


def aggregate_ohlc(window: List[Dict[str, Any]], years: int) -> Tuple[List[Dict[str, Any]], str]:
    """Aggregate daily OHLC for visualisation only."""
    from datetime import datetime

    if years <= 3 or len(window) <= 260:
        return window, "1d"

    use_month = years > 15 or len(window) > 4000
    buckets: Dict[str, Dict[str, Any]] = {}
    for r in window:
        dt = datetime.fromisoformat(r["d"])
        key = dt.strftime("%Y-%m") if use_month else dt.strftime("%G-W%V")
        b = buckets.get(key)
        if not b:
            buckets[key] = {"d": r["d"], "o": r["o"], "h": r["h"], "l": r["l"], "c": r["c"]}
        else:
            b["h"] = max(b["h"], r["h"])
            b["l"] = min(b["l"], r["l"])
            b["c"] = r["c"]
    bars = sorted(buckets.values(), key=lambda x: x["d"])
    return bars, ("1mo" if use_month else "1wk")


def chart_bars(symbol: str, years: int, *, aggregate: bool = True) -> Optional[Dict[str, Any]]:
    """Load cached OHLC for homepage charting. Never fabricates prices."""
    sym = symbol.upper().strip()
    daily = ensure_ohlcv_daily(sym)
    if not daily:
        return None

    years = max(1, min(40, int(years)))
    available = _ohlcv_span_years(daily)
    years = min(years, available)
    window = _window_bars(daily, years)

    if aggregate:
        bars, interval = aggregate_ohlc(window, years)
    else:
        bars, interval = window, "1d"

    return {
        "symbol": sym,
        "years": years,
        "available_years": available,
        "interval": interval,
        "source": "shared/first_model/ohlcv",
        "adjustment": "yfinance_auto_adjust",
        "coverage_start": bars[0]["d"] if bars else daily[0]["d"],
        "coverage_end": bars[-1]["d"] if bars else daily[-1]["d"],
        "full_coverage_start": daily[0]["d"],
        "full_coverage_end": daily[-1]["d"],
        "bars": bars,
    }
