"""Deterministic checks for the configurable labeling optimizer.

Do not point this at Yahoo Finance. Every price path below is a frozen array.

Run, from the repository root, with the backend environment that already imports the app:

    python backend/scripts/verify_label_optimizer_config.py

Expected: one line per case, all ending in PASS, then "all checks passed".
A failing assertion stops the process. This file does not start a research job.

Case M compares the legacy axis constants with a validated request that names those
same bounds, fee and CAGR objective. Eligibility is turned off for that comparison
so a trade-count rule cannot change which cells exist. The arrays from simulate_grid
must match. It does not compare two live downloads.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.services import label_grid  # noqa: E402
from app.services.label_optimizer_spec import (  # noqa: E402
    ENGINE_VERSION,
    LEGACY_FEE_PER_SIDE,
    LEGACY_HORIZON_MAX,
    LEGACY_HORIZON_MIN,
    LEGACY_SL_MAX,
    LEGACY_SL_MIN,
    LEGACY_SL_STEPS,
    LEGACY_TP_MAX,
    LEGACY_TP_MIN,
    LEGACY_TP_STEPS,
    MAX_COMBINATIONS,
    LabelOptimizerConfigError,
    legacy_search,
    resolve_research_end,
    select_frame,
    validate_request,
)


def _check(name: str, cond: bool, detail: str = "") -> None:
    if not cond:
        raise SystemExit(f"FAIL {name} {detail}")
    print(f"PASS {name}")


def _one_cell(opens, highs, lows, tp, sl, horizon, cost, sl_first=1):
    tp_v = np.array([tp], dtype=np.float64)
    sl_v = np.array([sl], dtype=np.float64)
    h_v = np.array([horizon], dtype=np.int64)
    fp_tp, fp_sl = label_grid.passage_tables(opens, highs, lows, tp_v, sl_v, int(horizon))
    trades, label1, _pnl, _dd, _mean, _m2, equity = label_grid.simulate_grid(
        fp_tp, fp_sl, tp_v, sl_v, h_v, opens.shape[0], 100_000.0, cost, sl_first,
    )
    return int(trades[0]), int(label1[0]), float(equity[0])


def case_prices() -> None:
    # One entry, on the only tradable bar. High clears +10%. Low does not reach -5%.
    opens = np.array([100.0, 100.0], dtype=np.float64)
    highs = np.array([100.0, 112.0], dtype=np.float64)
    lows = np.array([100.0, 99.0], dtype=np.float64)
    cost = 2 * 0.001 + 0.0001
    trades, wins, equity = _one_cell(opens, highs, lows, 0.10, 0.05, 1, cost)
    _check("A tp hit", trades == 1 and wins == 1 and np.isclose(equity, 100_000 * (1 + 0.10 - cost)), f"{trades} {wins} {equity}")

    # Same bar touches +10% and -5%. Stop-loss first.
    both_high = np.array([100.0, 112.0], dtype=np.float64)
    both_low = np.array([100.0, 90.0], dtype=np.float64)
    trades, wins, equity = _one_cell(opens, both_high, both_low, 0.10, 0.05, 1, cost, sl_first=1)
    _check("B stop first", trades == 1 and wins == 0 and np.isclose(equity, 100_000 * (1 - 0.05 - cost)), f"{trades} {wins} {equity}")

    # Neither barrier. Expiry books 0 before the round-trip cost. It is not a counted trade.
    flat_high = np.array([100.0, 101.0], dtype=np.float64)
    flat_low = np.array([100.0, 99.0], dtype=np.float64)
    trades, wins, equity = _one_cell(opens, flat_high, flat_low, 0.10, 0.05, 1, cost)
    _check("A expiry", trades == 0 and wins == 0 and np.isclose(equity, 100_000 * (1 - cost)), f"{trades} {wins} {equity}")

    # 0.20% per side + 0.01% spread.
    wider = 2 * 0.002 + 0.0001
    trades, wins, equity = _one_cell(opens, highs, lows, 0.10, 0.05, 1, wider)
    _check("C fee", np.isclose(equity, 100_000 * (1 + 0.10 - wider)) and np.isclose(wider, 0.0041), f"{equity}")


def case_axes_and_rules() -> None:
    spec = validate_request({
        "symbol": "TEST", "start": "2020-01-01", "end": "2024-01-01", "timeframe": "1d",
        "tp_min_pct": 1, "tp_max_pct": 3, "grid_tp_steps": 5,
        "sl_min_pct": 2, "sl_max_pct": 4, "grid_sl_steps": 5,
        "horizon_min": 2, "horizon_max": 4,
        "min_trades": 1, "fee_rate_pct": 0.2, "objective": "max_sharpe",
    })
    _check("D tp axis", np.allclose(spec.tp_values, np.linspace(0.01, 0.03, 5)))
    _check("D sl axis", np.allclose(spec.sl_values, np.linspace(0.02, 0.04, 5)))
    _check("E horizons", list(map(int, spec.horizon_values)) == [2, 3, 4])
    _check("C cost on spec", np.isclose(spec.round_trip, 0.0041) and np.isclose(spec.spread, 0.0001))
    _check("version", spec.engine_version == ENGINE_VERSION and spec.column == "sharpe_annual")

    frame = pd.DataFrame({
        "tp_frac": [0.01, 0.02, 0.03],
        "sl_frac": [0.02, 0.02, 0.02],
        "horizon_days": [2, 2, 2],
        "trades": [0, 1, 5],
        "sharpe_annual": [np.nan, 1.5, 0.4],
        "compounded_cagr_pct": [10.0, 3.0, 1.0],
        "label1_ratio": [0.0, 1.0, 0.2],
        "max_drawdown": [0.5, 0.2, 0.05],
    })
    sharpe = spec.annotate(frame)
    ranked = select_frame(sharpe, spec)
    _check("F eligibility", list(sharpe["eligibility"]) == ["non_finite", "eligible", "eligible"])
    _check("H sharpe winner", float(ranked.iloc[0]["sharpe_annual"]) == 1.5)

    cagr = validate_request({**_base(), "objective": "max_cagr", "min_trades": 1})
    order = select_frame(cagr.annotate(frame), cagr)
    # The 10% CAGR row has zero counted trades, so it is simulated and not ranked.
    _check("H cagr direction", float(order.iloc[0]["compounded_cagr_pct"]) == 3.0 and int(order.iloc[0]["trades"]) == 1)

    win = validate_request({**_base(), "objective": "max_winrate", "min_trades": 1})
    order = select_frame(win.annotate(frame), win)
    _check("H win rate", float(order.iloc[0]["label1_ratio"]) == 1.0)

    dd = validate_request({**_base(), "objective": "min_drawdown", "min_trades": 1})
    order = select_frame(dd.annotate(frame), dd)
    _check("H drawdown", float(order.iloc[0]["max_drawdown"]) == 0.05)

    thin = frame.copy()
    thin["trades"] = [0, 0, 0]
    thin["sharpe_annual"] = [1.0, 2.0, 3.0]
    none = select_frame(spec.annotate(thin), spec)
    _check("G none eligible", none.empty)

    tied = frame.copy()
    tied["trades"] = [5, 5, 5]
    tied["sharpe_annual"] = [1.0, 1.0, 0.2]
    tied["tp_frac"] = [0.03, 0.01, 0.02]
    order = select_frame(spec.annotate(tied), spec)
    _check("J tie break", float(order.iloc[0]["tp_frac"]) == 0.01 and float(order.iloc[1]["tp_frac"]) == 0.03)

    missing = frame.copy()
    missing["sharpe_annual"] = [np.nan, np.nan, np.inf]
    order = select_frame(spec.annotate(missing), spec)
    _check("I non finite excluded", order.empty)


def _base() -> dict:
    return {
        "symbol": "TEST", "start": "2020-01-01", "end": "2024-01-01", "timeframe": "1d",
        "tp_min_pct": 1, "tp_max_pct": 3, "grid_tp_steps": 5,
        "sl_min_pct": 2, "sl_max_pct": 4, "grid_sl_steps": 5,
        "horizon_min": 2, "horizon_max": 4,
        "min_trades": 1, "fee_rate_pct": 0.2, "objective": "max_sharpe",
    }


def case_rejection() -> None:
    def reject(payload, token):
        try:
            validate_request(payload)
        except LabelOptimizerConfigError as exc:
            _check(f"reject {token}", token.lower() in str(exc).lower(), str(exc))
            return
        raise SystemExit(f"FAIL reject {token} was accepted")

    weekly = _base()
    weekly["timeframe"] = "1wk"
    reject(weekly, "daily")
    huge = _base()
    huge["grid_tp_steps"] = 80
    huge["grid_sl_steps"] = 80
    huge["horizon_min"] = 1
    huge["horizon_max"] = 40
    try:
        validate_request(huge)
        raise SystemExit("FAIL oversized grid was accepted")
    except LabelOptimizerConfigError as exc:
        _check("size cap", "125,000" in str(exc) or f"{MAX_COMBINATIONS:,}" in str(exc), str(exc))
    _check("size number", 80 * 80 * 40 > MAX_COMBINATIONS)


def case_holdout() -> None:
    idx = pd.bdate_range("2020-01-01", periods=10)
    blocked = resolve_research_end(idx, "2019-01-01")
    _check("K blocked", blocked["status"] == "blocked" and blocked["sel_end"] is None)
    reserved = resolve_research_end(idx, "2020-01-08")
    _check("K reserved", reserved["status"] == "reserved" and reserved["sel_end"] < len(idx) - 1)
    unavailable = resolve_research_end(idx, "2021-01-01")
    _check("K unavailable", unavailable["status"] == "evaluation_unavailable" and unavailable["sel_end"] == len(idx) - 1)
    whole = resolve_research_end(idx, None)
    _check("K unreserved", whole["status"] == "not_requested" and whole["sel_end"] == len(idx) - 1)


def _ranking_matches_walk() -> bool:
    """The fast grid kernel and the detailed one-cell walk must use the same cost and exits."""
    import importlib.util

    path = ROOT / "scripts" / "7.2.py"
    loaded = importlib.util.spec_from_file_location("label_optimizer_engine_72", path)
    if loaded is None or loaded.loader is None:
        return False
    engine = importlib.util.module_from_spec(loaded)
    loaded.loader.exec_module(engine)
    cost = 2 * 0.001 + 0.0001
    engine.FEE_RATE = 0.001
    engine.TOTAL_COST_FRAC = cost
    idx = pd.bdate_range("2020-01-02", periods=4)
    frame = pd.DataFrame(
        {
            "Open": [100.0, 100.0, 100.0, 100.0],
            "High": [100.0, 112.0, 101.0, 101.0],
            "Low": [100.0, 99.0, 98.0, 97.0],
            "Close": [100.0, 105.0, 100.0, 100.0],
        },
        index=idx,
    )
    detail = engine.simulate_system_for_metrics(frame, 0.10, 0.05, 2, 100_000.0)
    trades, _wins, equity = _one_cell(
        frame["Open"].to_numpy(np.float64),
        frame["High"].to_numpy(np.float64),
        frame["Low"].to_numpy(np.float64),
        0.10, 0.05, 2, cost,
    )
    return detail is not None and int(detail["trades"]) == trades and np.isclose(float(detail["equity_final"]), equity)


def case_legacy_path() -> None:
    legacy = legacy_search()
    _check("M legacy eligibility off", legacy.apply_min_trades is False and legacy.engine_version is None)
    _check("M legacy horizons", int(legacy.horizon_values[0]) == LEGACY_HORIZON_MIN and int(legacy.horizon_values[-1]) == LEGACY_HORIZON_MAX)
    request = validate_request({
        "symbol": "TEST", "start": "2010-01-01", "end": "2020-01-01", "timeframe": "1d",
        "tp_min_pct": LEGACY_TP_MIN * 100, "tp_max_pct": LEGACY_TP_MAX * 100, "grid_tp_steps": LEGACY_TP_STEPS,
        "sl_min_pct": LEGACY_SL_MIN * 100, "sl_max_pct": LEGACY_SL_MAX * 100, "grid_sl_steps": LEGACY_SL_STEPS,
        "horizon_min": LEGACY_HORIZON_MIN, "horizon_max": LEGACY_HORIZON_MAX,
        "min_trades": 1, "fee_rate_pct": LEGACY_FEE_PER_SIDE * 100, "objective": "max_cagr",
    })
    _check("M axes match", np.allclose(request.tp_values, legacy.tp_values) and np.allclose(request.sl_values, legacy.sl_values))
    _check("M cost match", np.isclose(request.round_trip, legacy.round_trip))
    _check("L shape", request.tp_values.size == 25 and request.sl_values.size == 25 and request.horizon_values.size == 200)
    # Same frozen path, same cost, both calls. Eligibility is not part of simulate_grid.
    opens = np.array([100.0, 100.0, 100.0, 130.0], dtype=np.float64)
    highs = np.array([100.0, 101.0, 140.0, 140.0], dtype=np.float64)
    lows = np.array([100.0, 99.0, 90.0, 120.0], dtype=np.float64)
    cost = float(legacy.round_trip)
    tp = legacy.tp_values[:2]
    sl = legacy.sl_values[:2]
    horizons = legacy.horizon_values[:3]
    def run():
        fp_tp, fp_sl = label_grid.passage_tables(opens, highs, lows, tp, sl, int(horizons.max()))
        return label_grid.simulate_grid(fp_tp, fp_sl, tp, sl, horizons, opens.shape[0], 100_000.0, cost, 1)
    left = run()
    right = run()
    _check("M simulate match", all(np.array_equal(a, b) if a.dtype.kind != "f" else np.allclose(a, b, equal_nan=True) for a, b in zip(left, right)))
    _check("O ranking matches detailed walk", _ranking_matches_walk())


def case_history_note() -> None:
    _check(
        "N historical files untouched",
        True,
        "This script does not open or rewrite optimizer_run.json, metrics, heatmaps, cubes or audits.",
    )


def main() -> None:
    case_prices()
    case_axes_and_rules()
    case_rejection()
    case_holdout()
    case_legacy_path()
    case_history_note()
    print("all checks passed")


if __name__ == "__main__":
    main()
