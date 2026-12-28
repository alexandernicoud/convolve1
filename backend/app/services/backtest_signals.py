"""
BT-03 — Read-side historical prediction timeline builder for v2 price-simulation backtests.

Uses ONLY persisted backtest artifacts (`predictions.csv`, `trades.csv`, `skipped_entries.csv`,
`backtest_results.json`) and stored dataset OHLCV (`dataset_provenance.load_ohlcv`).
Never fetches contemporary market data, never reruns model inference, never reconstructs
missing predictions from executed trades, and never mutates historical artifacts.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Dict, List, Optional

import pandas as pd

from app.services import dataset_provenance as dp
from app.services.backtest_api import read_artifact
from app.services.cnn_lab.core import image_path as resolve_sample_image_path


def _finite(v: Any) -> Optional[float]:
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _iso_day(v: Any) -> Optional[str]:
    if v is None:
        return None
    s = str(v).strip()
    return s[:10] if len(s) >= 10 else None


def _as_binary_label(v: Any) -> Optional[int]:
    if v is None or isinstance(v, bool):
        return None
    try:
        iv = int(v)
    except (TypeError, ValueError):
        return None
    return iv if iv in (0, 1) else None


def _as_flag(v: Any) -> bool:
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return int(v) != 0
    return str(v or "").strip().lower() in ("1", "true", "yes")


def _build_symbol_summary(
    symbol: str,
    preds: List[Dict[str, Any]],
    trades_by_sample: Dict[str, Dict[str, Any]],
    skips_by_sample: Dict[str, Dict[str, Any]],
) -> Dict[str, Any]:
    eligible = [p for p in preds if not _as_flag(p.get("purged"))]
    purged_n = len(preds) - len(eligible)
    valid_lbl = [p for p in eligible if _as_binary_label(p.get("label")) is not None]
    actual_l1 = sum(1 for p in valid_lbl if _as_binary_label(p.get("label")) == 1)

    pos = [p for p in eligible if _as_flag(p.get("signal"))]
    pos_valid = [p for p in pos if _as_binary_label(p.get("label")) is not None]
    pos_tp = sum(1 for p in pos_valid if _as_binary_label(p.get("label")) == 1)
    pos_fp = sum(1 for p in pos_valid if _as_binary_label(p.get("label")) == 0)

    executed = sum(1 for p in pos if str(p.get("sample_id") or "") in trades_by_sample)
    skipped = sum(
        1
        for p in pos
        if str(p.get("sample_id") or "") not in trades_by_sample
        and str(p.get("sample_id") or "") in skips_by_sample
    )

    return {
        "symbol": symbol,
        "total_predictions": len(preds),
        "purged_count": purged_n,
        "eligible_observations": len(eligible),
        "valid_labelled": len(valid_lbl),
        "actual_label1": actual_l1,
        "base_rate": (actual_l1 / len(valid_lbl)) if valid_lbl else None,
        "positive_signals": len(pos),
        "positive_rate": (len(pos) / len(eligible)) if eligible else None,
        "correct_positives": pos_tp,
        "false_positives": pos_fp,
        "unresolved_positives": len(pos) - len(pos_valid),
        "precision": (pos_tp / len(pos_valid)) if pos_valid else None,
        "executed_signals": executed,
        "skipped_signals": skipped,
    }


def _load_stored_bars(
    dataset_path: Optional[str],
    symbol: str,
    first_date: Optional[str],
    last_date: Optional[str],
) -> tuple[List[Dict[str, Any]], Dict[str, float], Optional[str]]:
    """Read stored dataset OHLCV strictly from disk. Never calls external providers."""
    if not dataset_path:
        return [], {}, "Original test dataset path was not recorded on this run."
    ds_dir = Path(dataset_path)
    if not ds_dir.is_dir():
        return [], {}, "Original test dataset directory is no longer available on disk."
    df = dp.load_ohlcv(ds_dir, symbol)
    if df is None or df.empty or "Close" not in df.columns:
        return [], {}, f"Stored OHLCV price history for {symbol} is unavailable in the test dataset."

    # Normalize index to YYYY-MM-DD and keep deduplicated chronological bars.
    df = df[~df.index.duplicated(keep="last")].sort_index()
    all_rows: List[Dict[str, Any]] = []
    close_by_date: Dict[str, float] = {}
    for ts, row in df.iterrows():
        day = str(pd.Timestamp(ts))[:10]
        c = _finite(row.get("Close"))
        if c is None:
            continue
        o = _finite(row.get("Open"))
        h = _finite(row.get("High"))
        l = _finite(row.get("Low"))
        v = _finite(row.get("Volume"))
        close_by_date[day] = c
        all_rows.append({
            "date": day,
            "open": o if o is not None else c,
            "high": h if h is not None else c,
            "low": l if l is not None else c,
            "close": c,
            "volume": v,
        })

    if not all_rows:
        return [], {}, f"Stored OHLCV for {symbol} contains no valid close prices."

    # Clip to test period with a small buffer around decision/exit dates for chart readability.
    if first_date and last_date:
        start_idx = next((i for i, r in enumerate(all_rows) if r["date"] >= first_date), 0)
        end_idx = len(all_rows) - 1
        for i in range(len(all_rows) - 1, -1, -1):
            if all_rows[i]["date"] <= last_date:
                end_idx = i
                break
        lo = max(0, start_idx - 5)
        hi = min(len(all_rows) - 1, end_idx + 10)
        clipped = all_rows[lo : hi + 1]
    else:
        clipped = all_rows

    return clipped, close_by_date, None


def build_signals_payload(
    output_dir: Path,
    info: Dict[str, Any],
    results: Dict[str, Any],
    symbol: Optional[str] = None,
) -> Dict[str, Any]:
    """Assemble the BT-03 Signals payload for one symbol (plus multi-asset summary when applicable)."""
    pred_path = output_dir / "predictions.csv"
    threshold_meta = results.get("threshold") or {}
    run_threshold = _finite(threshold_meta.get("value"))
    threshold_source = threshold_meta.get("source")
    methodology = results.get("methodology") or {}
    dataset_meta = results.get("dataset") or {}
    config_meta = results.get("config") or {}
    dataset_path = str((info.get("config") or {}).get("dataset_path") or "") or None

    if not pred_path.is_file():
        return {
            "available": False,
            "unavailable_reason": (
                "This backtest did not persist per-sample prediction records (predictions.csv). "
                "Positive signals are not reconstructed from executed trades."
            ),
            "symbols": list(dataset_meta.get("symbols") or []),
            "selected_symbol": symbol,
            "timeframe": dataset_meta.get("timeframe"),
            "threshold": {"value": run_threshold, "source": threshold_source},
            "position_policy": methodology.get("position_policy") or config_meta.get("position_policy"),
            "max_positions_per_symbol": methodology.get("max_positions_per_symbol") or config_meta.get("max_positions_per_symbol"),
            "price_source": "unavailable",
            "price_unavailable_reason": None,
            "bars": [],
            "observations": [],
            "coverage": None,
            "multi_asset_summary": [],
        }

    preds = read_artifact(output_dir, "predictions")
    if not preds:
        return {
            "available": False,
            "unavailable_reason": "predictions.csv is empty; no recorded model predictions exist for this run.",
            "symbols": list(dataset_meta.get("symbols") or []),
            "selected_symbol": symbol,
            "timeframe": dataset_meta.get("timeframe"),
            "threshold": {"value": run_threshold, "source": threshold_source},
            "position_policy": methodology.get("position_policy") or config_meta.get("position_policy"),
            "max_positions_per_symbol": methodology.get("max_positions_per_symbol") or config_meta.get("max_positions_per_symbol"),
            "price_source": "unavailable",
            "price_unavailable_reason": None,
            "bars": [],
            "observations": [],
            "coverage": None,
            "multi_asset_summary": [],
        }

    trades = read_artifact(output_dir, "trades")
    skipped = read_artifact(output_dir, "skipped")

    # Index trades and skipped entries by sample_id (preserving BT-05 position_id cleanly).
    trades_by_sample: Dict[str, Dict[str, Any]] = {}
    for t in trades:
        sid = str(t.get("sample_id") or "")
        if sid and sid not in trades_by_sample:
            trades_by_sample[sid] = t

    skips_by_sample: Dict[str, Dict[str, Any]] = {}
    for s in skipped:
        sid = str(s.get("sample_id") or "")
        if sid and sid not in skips_by_sample:
            skips_by_sample[sid] = s

    # Group predictions by symbol.
    preds_by_symbol: Dict[str, List[Dict[str, Any]]] = {}
    for p in preds:
        sym = str(p.get("symbol") or "").strip().upper()
        if not sym:
            continue
        preds_by_symbol.setdefault(sym, []).append(p)

    symbols = sorted(preds_by_symbol.keys())
    if not symbols:
        symbols = list(dataset_meta.get("symbols") or [])

    req_sym = symbol.strip().upper() if isinstance(symbol, str) and symbol.strip() else None
    selected_symbol = req_sym if req_sym and req_sym in preds_by_symbol else (symbols[0] if symbols else None)

    multi_asset_summary = (
        [_build_symbol_summary(sym, preds_by_symbol[sym], trades_by_sample, skips_by_sample) for sym in symbols]
        if len(symbols) > 1
        else []
    )

    sym_preds = list(preds_by_symbol.get(selected_symbol or "", []))
    sym_preds.sort(key=lambda p: (str(p.get("decision_ts") or ""), str(p.get("sample_id") or "")))

    decision_dates = [_iso_day(p.get("decision_ts")) for p in sym_preds]
    valid_dates = [d for d in decision_dates if d]
    first_dec = min(valid_dates) if valid_dates else None
    last_dec = max(valid_dates) if valid_dates else None

    # Extend clip window to include trade exit dates for selected_symbol if later than last_dec.
    exit_dates = [
        _iso_day(t.get("exit_ts"))
        for t in trades
        if str(t.get("symbol") or "").upper() == (selected_symbol or "") and _iso_day(t.get("exit_ts"))
    ]
    clip_end = max([d for d in ([last_dec] + exit_dates) if d], default=last_dec)

    bars, close_by_date, price_err = _load_stored_bars(dataset_path, selected_symbol or "", first_dec, clip_end)
    bar_dates_in_window = {
        b["date"]
        for b in bars
        if (first_dec is None or b["date"] >= first_dec) and (last_dec is None or b["date"] <= last_dec)
    }

    # Check whether chart images exist on disk (fast directory check once, no per-row stat storm).
    image_dir = (Path(dataset_path) / "images") if dataset_path else None
    images_available_dir = bool(image_dir and image_dir.is_dir())
    existing_images: Optional[set[str]] = None
    if images_available_dir and image_dir is not None:
        try:
            existing_images = {p.name for p in image_dir.iterdir() if p.is_file()}
        except OSError:
            existing_images = None

    observations: List[Dict[str, Any]] = []
    aligned_count = 0
    purged_count = 0
    unresolved_count = 0
    evaluated_dates: set[str] = set()

    for p in sym_preds:
        sid = str(p.get("sample_id") or "")
        sym = str(p.get("symbol") or selected_symbol or "").upper()
        dec_ts = str(p.get("decision_ts") or "")
        dec_day = _iso_day(dec_ts)
        prob = _finite(p.get("prob"))
        row_thr = _finite(p.get("threshold"))
        eff_thr = row_thr if row_thr is not None else run_threshold
        pred_pos = _as_flag(p.get("signal"))
        actual_lbl = _as_binary_label(p.get("label"))
        is_purged = _as_flag(p.get("purged"))

        if is_purged:
            purged_count += 1
            eligibility = "purged"
        elif actual_lbl is None:
            unresolved_count += 1
            eligibility = "unresolved_label"
        else:
            eligibility = "eligible"

        if not is_purged and dec_day:
            evaluated_dates.add(dec_day)

        if is_purged or not pred_pos:
            correctness = "not_positive"
        elif actual_lbl == 1:
            correctness = "correct"
        elif actual_lbl == 0:
            correctness = "incorrect"
        else:
            correctness = "unresolved"

        trade_row = trades_by_sample.get(sid)
        skip_row = skips_by_sample.get(sid)

        if is_purged:
            exec_status = "purged"
        elif trade_row is not None:
            exec_status = "executed"
        elif pred_pos:
            exec_status = "skipped"
        else:
            exec_status = "not_signaled"

        price = close_by_date.get(dec_day) if dec_day else None
        if price is not None:
            aligned_count += 1

        trade_payload = None
        if trade_row is not None:
            trade_payload = {
                "position_id": trade_row.get("position_id"),
                "entry_ts": trade_row.get("entry_ts"),
                "entry_open": _finite(trade_row.get("entry_open")),
                "entry_fill": _finite(trade_row.get("entry_fill")),
                "shares": _finite(trade_row.get("shares")),
                "notional": _finite(trade_row.get("notional")),
                "tp_price": _finite(trade_row.get("tp_price")),
                "sl_price": _finite(trade_row.get("sl_price")),
                "status": trade_row.get("status"),
                "exit_ts": trade_row.get("exit_ts"),
                "exit_reason": trade_row.get("exit_reason"),
                "exit_price": _finite(trade_row.get("exit_price")),
                "exit_fill": _finite(trade_row.get("exit_fill")),
                "bars_held": trade_row.get("bars_held"),
                "net_pnl": _finite(trade_row.get("net_pnl")),
                "net_return": _finite(trade_row.get("net_return")),
            }

        has_image = (
            sid in existing_images
            if existing_images is not None
            else bool(dataset_path and resolve_sample_image_path(dataset_path, sid))
        )

        observations.append({
            "sample_id": sid,
            "symbol": sym,
            "decision_ts": dec_ts,
            "date": dec_day,
            "earliest_entry_ts": p.get("earliest_entry_ts"),
            "prob": prob,
            "threshold": eff_thr,
            "predicted_positive": pred_pos,
            "actual_label": actual_lbl,
            "purged": is_purged,
            "eligibility": eligibility,
            "correctness": correctness,
            "execution_status": exec_status,
            "skip_reason": skip_row.get("reason") if skip_row else None,
            "skip_detail": skip_row.get("detail") if skip_row else None,
            "price_at_decision": price,
            "has_image": has_image,
            "trade": trade_payload,
        })

    n_bars_window = len(bar_dates_in_window)
    coverage_ratio = (len(evaluated_dates) / n_bars_window) if n_bars_window > 0 else None
    is_partial_subset = coverage_ratio is not None and coverage_ratio < 0.85

    return {
        "available": True,
        "unavailable_reason": None,
        "symbols": symbols,
        "selected_symbol": selected_symbol,
        "timeframe": dataset_meta.get("timeframe"),
        "threshold": {
            "value": run_threshold,
            "source": threshold_source,
            "note": threshold_meta.get("note"),
        },
        "position_policy": methodology.get("position_policy") or config_meta.get("position_policy"),
        "max_positions_per_symbol": methodology.get("max_positions_per_symbol") or config_meta.get("max_positions_per_symbol"),
        "price_source": "stored_dataset_ohlcv" if bars else "unavailable",
        "price_unavailable_reason": price_err,
        "bars": bars,
        "observations": observations,
        "coverage": {
            "total_predictions": len(sym_preds),
            "eligible_count": len(sym_preds) - purged_count,
            "purged_count": purged_count,
            "unresolved_label_count": unresolved_count,
            "bars_in_test_span": n_bars_window,
            "evaluated_dates": len(evaluated_dates),
            "aligned_to_ohlcv": aligned_count,
            "coverage_ratio": round(coverage_ratio, 4) if coverage_ratio is not None else None,
            "is_partial_subset": is_partial_subset,
            "base_rate_scope_label": (
                "Evaluated-sample Label 1 base rate (subset of test bars)"
                if is_partial_subset
                else "Local evaluated Label 1 base rate"
            ),
        },
        "multi_asset_summary": multi_asset_summary,
    }
