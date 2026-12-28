#!/usr/bin/env python3
"""Provision beginner master chart-image datasets for the homepage First Model library.

Architecture
------------
One master dataset per ticker (maximum supported history), then year-span manifests
that reference master image basenames. Launch materialises symlink views — images
are not duplicated per historical duration.

Uses the existing Generator rendering / labelling stack (``1.3_Adj_TrL.py`` helpers)
and the already-provisioned ``shared/first_model/ohlcv/*.csv`` caches. Does **not**
re-download OHLCV when a cache file is present.

Examples
--------
Estimate only (no generation)::

    .venv/bin/python scripts/provision_first_model_datasets.py --estimate

Pilot one stock (requires explicit --generate)::

    .venv/bin/python scripts/provision_first_model_datasets.py --ticker MSFT --generate

Full library (explicit)::

    .venv/bin/python scripts/provision_first_model_datasets.py --all --generate

Dry-run planning without writing library readiness::

    .venv/bin/python scripts/provision_first_model_datasets.py --ticker MSFT --generate --skip-library-update
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

from app.services import first_model_library as fml  # noqa: E402
from app.services import generator_plan as plan  # noqa: E402
from app.services import trade_outcomes as outcomes  # noqa: E402

# Reuse the production chart renderer / provenance writer.
import importlib.util

_spec = importlib.util.spec_from_file_location("adj_trl", ROOT / "scripts" / "1.3_Adj_TrL.py")
assert _spec and _spec.loader
_adj = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_adj)

TICKERS = ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AMD", "JPM", "COST"]
AVG_PNG_BYTES_MEASURED = 1985  # measured from existing 224² generator PNGs
# Measured from local generator runs (~15–110 ms/chart); mid estimate for planning.
SEC_PER_CHART_EST = 0.045


def _load_ohlcv_frame(symbol: str) -> pd.DataFrame:
    path = fml.OHLCV_DIR / f"{symbol.upper()}.csv"
    if not path.is_file():
        raise FileNotFoundError(
            f"Missing OHLCV cache {path}. Run scripts/provision_first_model_ohlcv.py first."
        )
    df = pd.read_csv(path)
    if "timestamp" not in df.columns:
        raise ValueError(f"{path} has no timestamp column")
    idx = pd.to_datetime(df["timestamp"], utc=True).dt.tz_convert(None)
    cols = [c for c in ["Open", "High", "Low", "Close", "Volume"] if c in df.columns]
    out = df[cols].copy()
    out.index = idx
    out = out.dropna(subset=["Open", "High", "Low", "Close"])
    if out.empty:
        raise ValueError(f"{path} produced an empty frame")
    return out


def _gen_cfg() -> Dict[str, Any]:
    return fml.generator_preset()


def _fingerprint(symbol: str, cfg: Dict[str, Any], max_years: int, end: date, start: date) -> str:
    payload = {
        "symbol": symbol.upper(),
        "generator": {
            k: cfg.get(k)
            for k in (
                "timeframe",
                "lookback_unit",
                "lookback_count",
                "horizon_bars",
                "take_profit_fraction",
                "stop_loss_fraction",
                "image_dimension",
                "use_candles",
                "balance_mode",
                "label_method",
            )
        },
        "max_years": max_years,
        "period_start": start.isoformat(),
        "period_end": end.isoformat(),
        "architecture": "master_v1",
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:16]


def _dataset_id(symbol: str, fp: str) -> str:
    return f"{symbol.lower()}-beginner-v1-{fp}"


def estimate_symbol(symbol: str) -> Dict[str, Any]:
    cfg = _gen_cfg()
    df = _load_ohlcv_frame(symbol)
    end = df.index[-1].date()
    first = df.index[0].date()
    max_years = min(40, max(1, int((end - first).days / 365.25)))
    period_start = end - timedelta(days=int(max_years * 365.25))
    params = plan.PlanParams(
        timeframe=str(cfg["timeframe"]),
        lookback_unit=str(cfg["lookback_unit"]),
        lookback_count=int(cfg["lookback_count"]),
        horizon=int(cfg["horizon_bars"]),
        tp=float(cfg["take_profit_fraction"]),
        sl=float(cfg["stop_loss_fraction"]),
        per_class=0,
        end_date=end,
        start_date=period_start,
        floor_date=None,
        extend=False,
    )
    sp = plan.plan_symbol(symbol, df, params, use_candles=bool(cfg.get("use_candles", True)))
    finalized = plan.finalize([sp], 0, str(cfg.get("balance_mode") or "keep_all"))
    n = int(finalized["final_total"])

    def count_years(y: int) -> int:
        cut = end - timedelta(days=int(y * 365.25) + 2)
        return sum(1 for s in sp.selections if s.decision_date >= cut)

    year_counts = {y: count_years(y) for y in range(1, max_years + 1)}
    disk_bytes = n * AVG_PNG_BYTES_MEASURED
    return {
        "symbol": symbol.upper(),
        "max_years": max_years,
        "ohlcv_first": first.isoformat(),
        "ohlcv_last": end.isoformat(),
        "period_start": period_start.isoformat(),
        "period_end": end.isoformat(),
        "master_images": n,
        "label0": int(sp.kept_label0),
        "label1": int(sp.kept_label1),
        "year_subset_images": year_counts,
        "disk_bytes_est": disk_bytes,
        "disk_mb_est": round(disk_bytes / 1e6, 2),
        "gen_seconds_est": round(n * SEC_PER_CHART_EST, 1),
        "stop_reason": sp.stop_reason,
        "fingerprint": _fingerprint(symbol, cfg, max_years, end, period_start),
    }


def estimate_all(tickers: Sequence[str]) -> Dict[str, Any]:
    rows = [estimate_symbol(t) for t in tickers]
    total_images = sum(r["master_images"] for r in rows)
    total_bytes = sum(r["disk_bytes_est"] for r in rows)
    return {
        "generator": _gen_cfg(),
        "avg_png_bytes_measured": AVG_PNG_BYTES_MEASURED,
        "sec_per_chart_est": SEC_PER_CHART_EST,
        "instruments": rows,
        "total_master_images": total_images,
        "total_disk_mb_est": round(total_bytes / 1e6, 1),
        "total_disk_gb_est": round(total_bytes / 1e9, 3),
        "total_gen_minutes_est": round(total_images * SEC_PER_CHART_EST / 60, 1),
        "note": "Image counts from generator_plan on local OHLCV (measured planning). "
        "Disk uses measured avg PNG size from existing 224² generator output. "
        "Time uses a mid-range local render rate estimate.",
    }


def _write_year_manifests(
    symbol: str,
    dataset_id: str,
    coverage_end: date,
    max_years: int,
    image_names: Sequence[str],
) -> List[int]:
    """Write manifests/<SYM>/<N>y.json for every year with enough samples."""
    ready: List[int] = []
    man_dir = fml.MANIFESTS_DIR / symbol.upper()
    man_dir.mkdir(parents=True, exist_ok=True)

    parsed: List[Tuple[str, date]] = []
    for name in image_names:
        d = fml.parse_image_decision(name)
        if d is not None:
            parsed.append((name, d))

    for years in range(1, max_years + 1):
        cut = fml.decision_cutoff(coverage_end.isoformat(), years)
        images = sorted(name for name, d in parsed if d >= cut)
        if len(images) < fml.MIN_SUBSET_IMAGES:
            path = man_dir / f"{years}y.json"
            if path.exists():
                path.unlink()
            continue
        body = {
            "ticker": symbol.upper(),
            "years": years,
            "dataset_id": dataset_id,
            "decision_start": cut.isoformat(),
            "decision_end": coverage_end.isoformat(),
            "image_count": len(images),
            "images": images,
        }
        raw = json.dumps({"images": images, "years": years, "ticker": symbol.upper()}, sort_keys=True)
        body["sha256"] = hashlib.sha256(raw.encode()).hexdigest()
        (man_dir / f"{years}y.json").write_text(json.dumps(body, indent=2) + "\n", encoding="utf-8")
        ready.append(years)
    return ready


def _validate_dataset(root: Path, expected_min: int = 1) -> Dict[str, Any]:
    images = root / "images"
    if not images.is_dir():
        raise ValueError(f"Missing images dir: {images}")
    pngs = sorted(p.name for p in images.glob("*.png"))
    if len(pngs) < expected_min:
        raise ValueError(f"Dataset {root.name} has only {len(pngs)} images (need ≥ {expected_min})")
    prov = root / "provenance" / "samples.jsonl"
    if not prov.is_file():
        raise ValueError(f"Missing provenance samples: {prov}")
    # Spot-check: every provenance image_id should exist (sample up to 200).
    missing = 0
    checked = 0
    with prov.open(encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            checked += 1
            if checked > 200:
                break
            iid = rec.get("image_id")
            if iid and not (images / str(iid)).is_file():
                missing += 1
    if missing:
        raise ValueError(f"Provenance references {missing} missing images (sampled)")
    label0 = sum(1 for n in pngs if "_label0.png" in n)
    label1 = sum(1 for n in pngs if "_label1.png" in n)
    disk = sum((images / n).stat().st_size for n in pngs)
    return {
        "image_count": len(pngs),
        "label0": label0,
        "label1": label1,
        "disk_bytes": disk,
        "disk_mb": round(disk / 1e6, 2),
        "provenance_checked": checked,
    }


def _update_library(symbol: str, dataset_id: str, years_ready: List[int], coverage_start: str, coverage_end: str, max_years: int) -> None:
    lib = json.loads(fml.LIBRARY_PATH.read_text(encoding="utf-8"))
    found = False
    for inst in lib.get("instruments") or []:
        if str(inst.get("ticker") or "").upper() == symbol.upper():
            inst["dataset_id"] = dataset_id
            inst["ready"] = True
            inst["years_ready"] = years_ready
            inst["coverage_start"] = coverage_start
            inst["coverage_end"] = coverage_end
            inst["market_max_years"] = max_years
            inst["notes"] = (
                "Master chart-image dataset provisioned; year subsets via manifests + symlink views."
            )
            found = True
            break
    if not found:
        raise ValueError(f"{symbol} missing from library.json")
    fml.LIBRARY_PATH.write_text(json.dumps(lib, indent=2) + "\n", encoding="utf-8")


def _existing_compatible(root: Path, fp: str) -> bool:
    marker = root / "fingerprint.json"
    if not marker.is_file() or not (root / "images").is_dir():
        return False
    try:
        data = json.loads(marker.read_text(encoding="utf-8"))
    except Exception:
        return False
    return data.get("fingerprint") == fp and any((root / "images").glob("*.png"))


def generate_master(symbol: str, *, force: bool = False, update_library: bool = True) -> Dict[str, Any]:
    """Generate or reuse one master dataset, then write year manifests."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    cfg = _gen_cfg()
    symbol = symbol.upper().strip()
    est = estimate_symbol(symbol)
    fp = est["fingerprint"]
    dataset_id = _dataset_id(symbol, fp)
    root = fml.DATASETS_DIR / dataset_id
    work = fml.LIBRARY_DIR / "_work" / dataset_id
    end = date.fromisoformat(est["period_end"])
    period_start = date.fromisoformat(est["period_start"])
    max_years = int(est["max_years"])

    if root.exists() and _existing_compatible(root, fp) and not force:
        print(f"[{symbol}] Reusing compatible dataset {dataset_id}")
        report = _validate_dataset(root)
        names = sorted(p.name for p in (root / "images").glob("*.png"))
        years_ready = _write_year_manifests(symbol, dataset_id, end, max_years, names)
        if update_library:
            # coverage from earliest decision in filenames
            decisions = [fml.parse_image_decision(n) for n in names]
            decisions = [d for d in decisions if d]
            cov_start = min(decisions).isoformat() if decisions else est["period_start"]
            _update_library(symbol, dataset_id, years_ready, cov_start, end.isoformat(), max_years)
        return {
            "symbol": symbol,
            "dataset_id": dataset_id,
            "reused": True,
            "years_ready": years_ready,
            **report,
        }

    if root.exists() and force:
        shutil.rmtree(root)
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True, exist_ok=True)
    out_dir = work / "images"
    out_dir.mkdir(parents=True, exist_ok=True)

    df = _load_ohlcv_frame(symbol)
    params = plan.PlanParams(
        timeframe=str(cfg["timeframe"]),
        lookback_unit=str(cfg["lookback_unit"]),
        lookback_count=int(cfg["lookback_count"]),
        horizon=int(cfg["horizon_bars"]),
        tp=float(cfg["take_profit_fraction"]),
        sl=float(cfg["stop_loss_fraction"]),
        per_class=0,
        end_date=end,
        start_date=period_start,
        floor_date=None,
        extend=False,
    )
    candles = bool(cfg.get("use_candles", True))
    img_dim = int(cfg["image_dimension"])
    w = int(cfg["horizon_bars"])
    spec = outcomes.OutcomeSpec(
        horizon_bars=w,
        tp_frac=float(cfg["take_profit_fraction"]),
        sl_frac=float(cfg["stop_loss_fraction"]),
        timeframe=str(cfg["timeframe"]),
    )

    print(f"[{symbol}] Planning master dataset → {dataset_id}")
    print(f"  period {period_start} → {end}  (~{max_years}y)  est images {est['master_images']}")
    t0 = time.time()
    sp = plan.plan_symbol(symbol, df, params, use_candles=candles)
    bars = plan.prepare_bars(df, str(cfg["timeframe"]), end, None)
    times = _adj.SampleTimes(
        str(out_dir),
        {
            "label_method": outcomes.LABEL_METHOD_V2,
            "outcome": spec.as_dict(),
            "timeframe": cfg["timeframe"],
            "horizon_bars": w,
            "tp_frac": float(cfg["take_profit_fraction"]),
            "sl_frac": float(cfg["stop_loss_fraction"]),
            "lookback": {"unit": cfg["lookback_unit"], "count": int(cfg["lookback_count"])},
            "symbols": [symbol],
            "dataset_end": end.isoformat(),
            "training_start": period_start.isoformat(),
            "research_floor": None,
            "extend_history": False,
            "balance_mode": cfg.get("balance_mode"),
            "data_source": {
                "provider": "shared_first_model_ohlcv",
                "path": f"shared/first_model/ohlcv/{symbol}.csv",
                "adjustment": "yfinance_auto_adjust",
                "interval": cfg["timeframe"],
            },
            "kind": "training",
            "first_model": True,
            "fingerprint": fp,
        },
    )

    rendered = {0: 0, 1: 0}
    failed = 0
    fig_mpl, ax_mpl = _adj._make_figure_pair(img_dim)
    try:
        total = max(len(sp.selections), 1)
        for i, sel in enumerate(sp.selections, start=1):
            data = bars.iloc[sel.lo : sel.pos + 1]
            decision_ts = bars.index[sel.pos]
            outcome = outcomes.resolve_outcome(bars, decision_ts, spec)
            label = outcomes.label_for_method(outcome, outcomes.LABEL_METHOD_V2)
            if label != sel.label:
                failed += 1
                continue
            future = bars.iloc[sel.pos + 1 : sel.pos + 1 + w]
            which = _adj._EXIT_NAMES.get(outcome.exit_reason)
            filename = f"{out_dir}/{symbol}_{sel.window_start}_to_{sel.decision_date}_label{label}.png"
            try:
                if candles and all(c in data for c in ("Open", "High", "Low", "Close")):
                    _adj.render_candlestick_png(fig_mpl, ax_mpl, data, img_dim, filename)
                else:
                    _adj.render_line_png(fig_mpl, ax_mpl, data, img_dim, filename)
            except Exception as exc:  # noqa: BLE001
                print(f"  render error {sel.decision_date}: {exc}")
                failed += 1
                continue
            rendered[label] += 1
            times.add(
                {
                    "image_id": os.path.basename(filename),
                    "symbol": symbol,
                    "timeframe": cfg["timeframe"],
                    "observation_start": data.index[0].isoformat(),
                    "observation_end": decision_ts.isoformat(),
                    "decision_ts": decision_ts.isoformat(),
                    "earliest_entry_ts": future.index[0].isoformat() if len(future) else None,
                    "horizon_end_ts": future.index[-1].isoformat() if len(future) else None,
                    "horizon_bars_available": int(len(future)),
                    "horizon_bars": w,
                    "label": int(label),
                    "label_method": outcomes.LABEL_METHOD_V2,
                    "exit_reason": which,
                    "exit_ts": outcome.exit_ts.isoformat() if which and outcome.exit_ts is not None else None,
                    "outcome": outcome.to_record(),
                }
            )
            if i % 500 == 0 or i == total:
                print(f"  rendered {i}/{total} ({rendered[0]+rendered[1]} ok, {failed} failed)")
    finally:
        plt.close(fig_mpl)
        times.close()

    elapsed = time.time() - t0

    # Generator stages provenance under images/_provenance; library layout expects
    # datasets/<id>/{images,provenance}/ (same as registered Generator datasets).
    staged = out_dir / "_provenance"
    final_prov = work / "provenance"
    if staged.is_dir():
        if final_prov.exists():
            shutil.rmtree(final_prov)
        shutil.move(str(staged), str(final_prov))
    final_prov.mkdir(parents=True, exist_ok=True)
    ohlcv_dst = final_prov / "ohlcv"
    ohlcv_dst.mkdir(parents=True, exist_ok=True)
    shutil.copy2(fml.OHLCV_DIR / f"{symbol}.csv", ohlcv_dst / f"{symbol}.csv")

    # Promote work → library dataset root
    fml.DATASETS_DIR.mkdir(parents=True, exist_ok=True)
    if root.exists():
        shutil.rmtree(root)
    shutil.move(str(work), str(root))

    names = sorted(p.name for p in (root / "images").glob("*.png"))
    summary = {
        "dataset_id": dataset_id,
        "ticker": symbol,
        "kind": "training",
        "source": "first_model_provisioner",
        "fingerprint": fp,
        "total_images": len(names),
        "label_distribution": {"0": rendered[0], "1": rendered[1]},
        "render_failed": failed,
        "generator": cfg,
        "period_start": period_start.isoformat(),
        "period_end": end.isoformat(),
        "max_years": max_years,
        "elapsed_s": round(elapsed, 2),
        "created_at": datetime.now(timezone.utc).isoformat(),
        "ohlcv_source": f"shared/first_model/ohlcv/{symbol}.csv",
    }
    (root / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    (root / "fingerprint.json").write_text(
        json.dumps({"fingerprint": fp, "dataset_id": dataset_id, "symbol": symbol}, indent=2) + "\n",
        encoding="utf-8",
    )

    report = _validate_dataset(root, expected_min=fml.MIN_SUBSET_IMAGES)
    years_ready = _write_year_manifests(symbol, dataset_id, end, max_years, names)
    if not years_ready:
        raise RuntimeError(f"{symbol}: no year subsets met MIN_SUBSET_IMAGES={fml.MIN_SUBSET_IMAGES}")

    decisions = [fml.parse_image_decision(n) for n in names]
    decisions_f = [d for d in decisions if d]
    cov_start = min(decisions_f).isoformat() if decisions_f else period_start.isoformat()
    if update_library:
        _update_library(symbol, dataset_id, years_ready, cov_start, end.isoformat(), max_years)

    print(
        f"[{symbol}] Done: {report['image_count']} images, "
        f"{report['disk_mb']} MB, {elapsed:.1f}s, years_ready={years_ready[0]}..{years_ready[-1]}"
    )
    return {
        "symbol": symbol,
        "dataset_id": dataset_id,
        "reused": False,
        "years_ready": years_ready,
        "elapsed_s": round(elapsed, 2),
        **report,
    }


def main(argv: Optional[Sequence[str]] = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--ticker", action="append", dest="tickers", help="Ticker to process (repeatable)")
    p.add_argument("--all", action="store_true", help="Process all ten homepage instruments")
    p.add_argument("--estimate", action="store_true", help="Print resource estimates only (default if no --generate)")
    p.add_argument("--generate", action="store_true", help="Actually generate chart images (required to write datasets)")
    p.add_argument("--force", action="store_true", help="Regenerate even when a compatible dataset exists")
    p.add_argument("--skip-library-update", action="store_true", help="Do not set ready:true in library.json")
    args = p.parse_args(argv)

    tickers = [t.upper() for t in (args.tickers or [])]
    if args.all:
        tickers = list(TICKERS)
    if not tickers:
        tickers = list(TICKERS)

    unknown = [t for t in tickers if t not in TICKERS]
    if unknown:
        print(f"Unknown tickers (not in homepage set): {unknown}", file=sys.stderr)
        return 2

    est = estimate_all(tickers)
    print(json.dumps({k: est[k] for k in est if k != "instruments"}, indent=2))
    print("\nPer instrument:")
    for row in est["instruments"]:
        print(
            f"  {row['symbol']}: master={row['master_images']}  "
            f"disk≈{row['disk_mb_est']}MB  time≈{row['gen_seconds_est']}s  "
            f"max_years={row['max_years']}  "
            f"y1={row['year_subset_images'].get(1)} y8={row['year_subset_images'].get(8)}"
        )

    if not args.generate:
        print("\nNo generation performed. Re-run with --generate after approval.")
        print("Pilot example:")
        print("  .venv/bin/python scripts/provision_first_model_datasets.py --ticker MSFT --generate")
        return 0

    results = []
    for t in tickers:
        results.append(
            generate_master(
                t,
                force=args.force,
                update_library=not args.skip_library_update,
            )
        )
    print("\nGeneration summary:")
    print(json.dumps(results, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
