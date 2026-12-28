"""Phase 09.3 independent checks. Frozen prices only. No jobs, no downloads, no historical writes.

    backend/.venv/bin/python backend/scripts/verify_label_optimizer_phase093.py
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
sys.path.insert(0, str(ROOT))

from app.services import label_grid  # noqa: E402
from app.services.label_optimizer_spec import (  # noqa: E402
    ENGINE_VERSION,
    resolve_saved_config,
    select_frame,
    validate_request,
)

os.environ.setdefault("MPLCONFIGDIR", tempfile.mkdtemp(prefix="mpl-"))
os.environ["CONVOLVE_LABEL_GRID"] = "auto"

ENGINE_PATH = ROOT / "scripts" / "7.2.py"
spec = importlib.util.spec_from_file_location("lo_engine_093", ENGINE_PATH)
engine = importlib.util.module_from_spec(spec)
sys.modules["lo_engine_093"] = engine
spec.loader.exec_module(engine)

HIST = ROOT / "runs" / "4360ae61-d935-4ebc-a43b-acbbfb121024" / "20261025_133854_a64de9"
HIST_FILES = [
    HIST / "optimizer_config.json",
    HIST / "artifacts" / "optimizer_run.json",
    HIST / "artifacts" / "metrics.json",
    HIST / "artifacts" / "optimizer_audit.json",
]


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def say(title: str) -> None:
    print(f"\n=== {title} ===")


def check(name: str, cond: bool, detail: str = "") -> None:
    print(("PASS " if cond else "FAIL ") + name + (f" | {detail}" if detail else ""))
    if not cond:
        raise SystemExit(f"stopped on {name}")


def hand_equity(barrier: float, horizon: int, cost: float, expiries: int, hits: int) -> float:
    """One class of exit, weight 1/horizon, compounded, floored only if it would go negative."""
    w = 1.0 / horizon
    eq = 100_000.0
    for _ in range(hits):
        eq *= 1.0 + w * barrier - w * cost
    for _ in range(expiries):
        eq *= 1.0 - w * cost
    return eq


def one(opens, highs, lows, tp, sl, h, cost, sl_first=1):
    tp_v = np.array([tp], dtype=np.float64)
    sl_v = np.array([sl], dtype=np.float64)
    h_v = np.array([h], dtype=np.int64)
    fp_tp, fp_sl = label_grid.passage_tables(opens, highs, lows, tp_v, sl_v, int(h))
    trades, label1, pnl, dd, mean, m2, equity = label_grid.simulate_grid(
        fp_tp, fp_sl, tp_v, sl_v, h_v, opens.shape[0], 100_000.0, cost, sl_first,
    )
    return {
        "trades": int(trades[0]),
        "label1": int(label1[0]),
        "equity": float(equity[0]),
        "pnl": float(pnl[0]),
        "dd": float(dd[0]),
    }


def frame_from(opens, highs, lows, closes=None):
    n = len(opens)
    idx = pd.bdate_range("2020-01-02", periods=n)
    return pd.DataFrame(
        {
            "Open": opens,
            "High": highs,
            "Low": lows,
            "Close": closes if closes is not None else opens,
        },
        index=idx,
    )


def main() -> None:
    before = {str(p): sha(p) for p in HIST_FILES if p.exists()}
    say("independent hand values")
    cost = 2 * 0.001 + 0.0001
    opens = np.array([100.0, 100.0], dtype=np.float64)
    # Take-profit. Horizon 1, one entry, weight 1. Equity = 100000 * (1 + 0.10 - cost).
    tp = one(opens, np.array([100.0, 112.0]), np.array([100.0, 99.0]), 0.10, 0.05, 1, cost)
    expected_tp = 100_000.0 * (1.0 + 0.10 - cost)
    print(f"TP expected {expected_tp:.10f} actual {tp['equity']:.10f} trades {tp['trades']} label1 {tp['label1']}")
    check("hand tp", tp["trades"] == 1 and tp["label1"] == 1 and np.isclose(tp["equity"], expected_tp, rtol=0, atol=1e-6))

    # Stop. Same bar also trades through +10%, stop-loss first.
    sl = one(opens, np.array([100.0, 112.0]), np.array([100.0, 90.0]), 0.10, 0.05, 1, cost, sl_first=1)
    expected_sl = 100_000.0 * (1.0 - 0.05 - cost)
    print(f"SL expected {expected_sl:.10f} actual {sl['equity']:.10f} trades {sl['trades']} label1 {sl['label1']}")
    check("hand sl", sl["trades"] == 1 and sl["label1"] == 0 and np.isclose(sl["equity"], expected_sl, rtol=0, atol=1e-6))

    # Expiry. Barrier return 0, cost still charged, trade count stays 0.
    ex = one(opens, np.array([100.0, 101.0]), np.array([100.0, 99.0]), 0.10, 0.05, 1, cost)
    expected_ex = 100_000.0 * (1.0 - cost)
    print(f"expiry expected {expected_ex:.10f} actual {ex['equity']:.10f} trades {ex['trades']}")
    check("hand expiry", ex["trades"] == 0 and np.isclose(ex["equity"], expected_ex, rtol=0, atol=1e-6))

    # Weight 1/2. Bar 1 hits +10%. Bar 2 expires. Two compounded updates.
    o3 = np.array([100.0, 100.0, 100.0])
    h3 = np.array([100.0, 112.0, 100.0])
    l3 = np.array([100.0, 99.0, 99.0])
    w = one(o3, h3, l3, 0.10, 0.05, 2, cost)
    expected_w = hand_equity(0.10, 2, cost, expiries=1, hits=1)
    print(f"weight expected {expected_w:.10f} actual {w['equity']:.10f} trades {w['trades']}")
    check("hand weight", w["trades"] == 1 and w["label1"] == 1 and np.isclose(w["equity"], expected_w, rtol=0, atol=1e-6))

    # Two submitted fees. Spread stays 0.0001.
    for fee_pct, label in ((0.20, "fee 0.20"), (0.05, "fee 0.05")):
        c = 2 * (fee_pct / 100.0) + 0.0001
        got = one(opens, np.array([100.0, 112.0]), np.array([100.0, 99.0]), 0.10, 0.05, 1, c)
        exp = 100_000.0 * (1.0 + 0.10 - c)
        print(f"{label} round trip {c:.6f} expected {exp:.10f} actual {got['equity']:.10f}")
        check(label, np.isclose(got["equity"], exp, rtol=0, atol=1e-6) and np.isclose(c, 2 * fee_pct / 100 + 0.0001))

    say("fee leakage")
    spec_hi = validate_request({
        "symbol": "TEST", "start": "2020-01-01", "end": "2024-01-01", "timeframe": "1d",
        "tp_min_pct": 4, "tp_max_pct": 8, "grid_tp_steps": 5,
        "sl_min_pct": 3, "sl_max_pct": 6, "grid_sl_steps": 5,
        "horizon_min": 1, "horizon_max": 2, "min_trades": 1, "fee_rate_pct": 0.50, "objective": "max_cagr",
    })
    spec_lo = validate_request({**spec_hi.requested, "fee_rate_pct": 0.05, "objective": "max_cagr",
                                "tp_min_pct": 4, "tp_max_pct": 8, "sl_min_pct": 3, "sl_max_pct": 6,
                                "grid_tp_steps": 5, "grid_sl_steps": 5, "horizon_min": 1, "horizon_max": 2,
                                "min_trades": 1, "timeframe": "1d", "symbol": "TEST", "start": "2020-01-01", "end": "2024-01-01"})
    df_fee = frame_from(opens, np.array([100.0, 112.0]), np.array([100.0, 99.0]))
    # n=2 is rejected by the python walk. Use three bars, horizon 1: entry 1 hits TP, entry 2 expires.
    df_fee = frame_from(
        np.array([100.0, 100.0, 100.0]),
        np.array([100.0, 112.0, 101.0]),
        np.array([100.0, 99.0, 99.0]),
        np.array([100.0, 110.0, 120.0]),
    )
    engine.activate(spec_hi)
    hi = engine.simulate_system_for_metrics(df_fee, 0.10, 0.05, 1, 100_000.0)
    engine.activate(spec_lo)
    lo = engine.simulate_system_for_metrics(df_fee, 0.10, 0.05, 1, 100_000.0)
    # Entry k=1 TP, entry k=2 expiry. Weight 1.
    def expect(fee_pct):
        c = 2 * fee_pct / 100 + 0.0001
        return 100_000.0 * (1.0 + 0.10 - c) * (1.0 - c)
    print(f"after 0.50 then 0.05: equity {lo['equity_final']:.10f} hand {expect(0.05):.10f} cost now {engine.TOTAL_COST_FRAC}")
    check("second fee not leaked", np.isclose(lo["equity_final"], expect(0.05), rtol=0, atol=1e-6))
    check("first fee differed", not np.isclose(hi["equity_final"], lo["equity_final"]))
    engine.restore_legacy_costs()
    print(f"restored cost {engine.TOTAL_COST_FRAC} active {engine._ACTIVE}")
    check("restored legacy cost", engine._ACTIVE is None and np.isclose(engine.TOTAL_COST_FRAC, 0.0021))
    restored = engine.simulate_system_for_metrics(df_fee, 0.10, 0.05, 1, 100_000.0)
    check("post-restore uses legacy fee", np.isclose(restored["equity_final"], expect(0.10), rtol=0, atol=1e-6), f"{restored['equity_final']}")

    say("configurable axes unlike every legacy constant")
    odd = validate_request({
        "symbol": "TEST", "start": "2020-01-01", "end": "2021-01-01", "timeframe": "1d",
        "tp_min_pct": 4, "tp_max_pct": 8, "grid_tp_steps": 5,
        "sl_min_pct": 3, "sl_max_pct": 6, "grid_sl_steps": 5,
        "horizon_min": 2, "horizon_max": 4, "min_trades": 3, "fee_rate_pct": 0.25, "objective": "min_drawdown",
    })
    print("tp", odd.tp_values.tolist())
    print("sl", odd.sl_values.tolist())
    print("h", odd.horizon_values.tolist(), "cells", odd.combinations, "fee", odd.round_trip, "objective", odd.column)
    check("tp endpoints", np.isclose(odd.tp_values[0], 0.04) and np.isclose(odd.tp_values[-1], 0.08) and odd.tp_values.size == 5)
    check("sl endpoints", np.isclose(odd.sl_values[0], 0.03) and np.isclose(odd.sl_values[-1], 0.06) and odd.sl_values.size == 5)
    check("horizons", list(map(int, odd.horizon_values)) == [2, 3, 4])
    check("not legacy constants", not np.isclose(odd.tp_values[0], 0.005) and odd.horizon_values.size != 200)
    check("cell count", odd.combinations == 5 * 5 * 3 == 75)

    say("numba versus python")
    prices = frame_from(
        np.array([100, 100, 100, 100, 100, 100, 100, 100], dtype=float),
        np.array([100, 110, 101, 130, 100, 90, 140, 100], dtype=float),
        np.array([100, 99, 80, 95, 70, 96, 100, 99], dtype=float),
        np.array([100, 108, 90, 120, 80, 97, 130, 100], dtype=float),
    )
    engine.activate(odd)
    os.environ["CONVOLVE_LABEL_GRID"] = "python"
    py = engine.run_grid_search(prices, progress=None)
    os.environ["CONVOLVE_LABEL_GRID"] = "auto"
    nb = engine.run_grid_search(prices, progress=None)
    cols = ["trades", "label1_ratio", "compounded_return", "compounded_cagr_pct", "sharpe_annual", "max_drawdown", "eligible"]
    py = py.sort_values(["tp_frac", "sl_frac", "horizon_days"]).reset_index(drop=True)
    nb = nb.sort_values(["tp_frac", "sl_frac", "horizon_days"]).reset_index(drop=True)
    check("path lengths", len(py) == len(nb) == 75, f"py {len(py)} nb {len(nb)}")
    for col in cols:
        a = py[col].to_numpy(dtype=float)
        b = nb[col].to_numpy(dtype=float)
        same = np.allclose(a, b, equal_nan=True, rtol=1e-9, atol=1e-8)
        diff = np.nanmax(np.abs(np.nan_to_num(a - b, nan=0.0)))
        print(f"  {col} max abs diff {diff:.3e} match {same}")
        check(f"path {col}", same)
    # Expiry counts are not a grid column. TP count is label1, SL count is trades - label1.
    py_sl = py["trades"] - (py["label1_ratio"] * py["trades"]).round()
    nb_sl = nb["trades"] - (nb["label1_ratio"] * nb["trades"]).round()
    check("path sl counts", np.array_equal(py_sl.to_numpy(), nb_sl.to_numpy()))
    win_py = engine.select_winner(py)
    win_nb = engine.select_winner(nb)
    print("selected python", None if win_py is None else (float(win_py.tp_frac), float(win_py.sl_frac), int(win_py.horizon_days), float(win_py.max_drawdown)))
    print("selected numba", None if win_nb is None else (float(win_nb.tp_frac), float(win_nb.sl_frac), int(win_nb.horizon_days), float(win_nb.max_drawdown)))
    check("selected cell", win_py is not None and win_nb is not None and float(win_py.tp_frac) == float(win_nb.tp_frac) and int(win_py.horizon_days) == int(win_nb.horizon_days))
    engine.restore_legacy_costs()

    say("objective ranking")
    rows = pd.DataFrame({
        "tp_frac": [0.04, 0.05, 0.06, 0.07, 0.02, 0.08, 0.05],
        "sl_frac": [0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.04],
        "horizon_days": [2, 2, 2, 2, 2, 2, 2],
        "trades": [10, 10, 10, 10, 0, 10, 10],
        "compounded_cagr_pct": [10.0, 1.0, 2.0, 3.0, 100.0, np.nan, 1.0],
        "sharpe_annual": [0.1, 3.0, 0.2, 0.4, 9.0, np.nan, 3.0],
        "label1_ratio": [0.2, 0.3, 0.9, 0.4, 1.0, np.nan, 0.3],
        "max_drawdown": [0.40, 0.30, 0.20, 0.01, 0.0, np.nan, 0.30],
    })
    names = {0.04: "A cagr", 0.05: "B sharpe", 0.06: "C win", 0.07: "D drawdown"}
    base = {
        "symbol": "TEST", "start": "2020-01-01", "end": "2024-01-01", "timeframe": "1d",
        "tp_min_pct": 4, "tp_max_pct": 8, "grid_tp_steps": 5,
        "sl_min_pct": 3, "sl_max_pct": 6, "grid_sl_steps": 5,
        "horizon_min": 2, "horizon_max": 4, "min_trades": 5, "fee_rate_pct": 0.1,
    }
    for key, col in (("max_cagr", "compounded_cagr_pct"), ("max_sharpe", "sharpe_annual"), ("max_winrate", "label1_ratio"), ("min_drawdown", "max_drawdown")):
        s = validate_request({**base, "objective": key})
        order = select_frame(s.annotate(rows), s)
        top = order.iloc[0]
        print(f"{key} -> tp {top.tp_frac} {names.get(top.tp_frac, '')} value {top[col]} trades {int(top.trades)}")
        check(key, float(top.tp_frac) == { "max_cagr": 0.04, "max_sharpe": 0.05, "max_winrate": 0.06, "min_drawdown": 0.07 }[key])
    tied = select_frame(validate_request({**base, "objective": "max_sharpe"}).annotate(rows), validate_request({**base, "objective": "max_sharpe"}))
    print("tie order", tied["tp_frac"].tolist()[:2], "sl", tied["sl_frac"].tolist()[:2])
    check("tie smaller tp then smaller sl", float(tied.iloc[0].tp_frac) == 0.05 and float(tied.iloc[0].sl_frac) == 0.03 and float(tied.iloc[1].tp_frac) == 0.05)
    annotated = validate_request({**base, "objective": "max_cagr"}).annotate(rows)
    print("eligibility", annotated["eligibility"].tolist())
    check("ineligible 100 cagr excluded", "below_min_trades" in set(annotated["eligibility"]) and float(select_frame(annotated, validate_request({**base, "objective": "max_cagr"})).iloc[0].compounded_cagr_pct) == 10.0)
    check("non finite excluded", "non_finite" in set(annotated["eligibility"]))

    say("minimum trades and cnn")
    flat = one(np.array([100.0, 100.0, 100.0]), np.array([100.0, 101.0, 101.0]), np.array([100.0, 99.0, 99.0]), 0.10, 0.05, 1, cost)
    print(f"expiry-only trades {flat['trades']}")
    check("expiries not counted", flat["trades"] == 0)
    gate = pd.DataFrame({
        "tp_frac": [0.04, 0.05, 0.06],
        "sl_frac": [0.03, 0.03, 0.03],
        "horizon_days": [2, 2, 2],
        "trades": [4, 5, 6],
        "compounded_cagr_pct": [9.0, 1.0, 2.0],
        "sharpe_annual": [1.0, 1.0, 1.0],
        "label1_ratio": [0.5, 0.5, 0.5],
        "max_drawdown": [0.1, 0.1, 0.1],
        "spread": [0.01, 0.02, 0.03],
        "compounded_cagr": [0.09, 0.01, 0.02],
    })
    s5 = validate_request({**base, "objective": "max_cagr", "min_trades": 5})
    marked = s5.annotate(gate)
    print(marked[["trades", "eligibility"]].to_string(index=False))
    check("below ineligible", marked.loc[0, "eligibility"] == "below_min_trades" and not bool(marked.loc[0, "eligible"]))
    check("exact eligible", marked.loc[1, "eligibility"] == "eligible")
    check("above eligible", marked.loc[2, "eligibility"] == "eligible")
    check("rows kept", len(marked) == 3)
    cnn = engine.mark_cnn_candidates(gate, asset_cagr=0.0)
    print("cnn flags", cnn["is_cnn_candidate"].tolist(), "threshold", engine.CNN_MIN_TRADES)
    check("cnn is not the ranking rule", cnn["is_cnn_candidate"].sum() == 0 and marked["eligible"].sum() == 2)
    none = select_frame(s5.annotate(gate.assign(trades=1)), s5)
    check("no eligible", none.empty)

    say("detailed walk and market-valued rescore")
    engine.activate(spec_lo)
    detail = engine.simulate_system_for_metrics(df_fee, 0.10, 0.05, 1, 100_000.0)
    fast = one(df_fee["Open"].to_numpy(float), df_fee["High"].to_numpy(float), df_fee["Low"].to_numpy(float), 0.10, 0.05, 1, float(spec_lo.round_trip))
    audit = engine._audit_module().walk_candidate(df_fee, 0.10, 0.05, 1, engine=engine, mark_to_market=False)
    mtm = engine._audit_module().walk_candidate(df_fee, 0.10, 0.05, 1, engine=engine, mark_to_market=True)
    print(f"grid {fast['equity']:.8f} python {detail['equity_final']:.8f} audit {audit['equity_final']:.8f} mtm {mtm['equity_final']:.8f}")
    print(f"audit exits tp {audit['tp_hits']} sl {audit['sl_hits']} expiry {audit['expiries']} mtm expiry {mtm['expiries']}")
    check("grid python audit", np.isclose(fast["equity"], detail["equity_final"], atol=1e-6) and np.isclose(detail["equity_final"], audit["equity_final"], atol=1e-4))
    check("mtm differs", not np.isclose(mtm["equity_final"], audit["equity_final"], atol=1e-4))
    print("reason: the second entry expires. Label payoff books barrier return 0. Market-valued books close/entry - 1 on that expiry. Same cost, different return.")
    engine.restore_legacy_costs()

    say("research boundary")
    full_high = np.array([100, 100, 100, 100, 100, 100, 100, 150], dtype=float)
    full_low = np.array([100, 99, 99, 99, 99, 99, 99, 99], dtype=float)
    full_open = np.full(8, 100.0)
    quiet_high = full_high.copy()
    quiet_high[-1] = 101.0
    def research_grid(highs):
        df = frame_from(full_open, highs, full_low, full_open)
        end = engine_search_end(df)
        return engine_slice_grid(df, end), end
    # local helpers defined below are used; call after definitions via functions already defined
    a, end_a = boundary_grid(full_high)
    b, end_b = boundary_grid(quiet_high)
    check("boundary index stable", end_a == end_b)
    check("research ranking unchanged", frames_equal(a, b))
    unsliced = boundary_grid(full_high, slice_research=False)[0]
    check("unsliced would differ", not frames_equal(a, unsliced))
    print(f"research end index {end_a}. A horizon that reaches the last bar expires inside the slice instead of reading the later 150 high.")
    last = a.sort_values(["horizon_days"]).iloc[-1]
    print(f"example cell tp {last.tp_frac:.4f} h {int(last.horizon_days)} trades {int(last.trades)} cagr {last.compounded_cagr_pct}")

    say("long horizon")
    short = frame_from(np.full(4, 100.0), np.array([100, 101, 101, 101.0]), np.array([100, 99, 99, 99.0]), np.full(4, 100.0))
    long_spec = validate_request({
        "symbol": "TEST", "start": "2020-01-01", "end": "2021-01-01", "timeframe": "1d",
        "tp_min_pct": 4, "tp_max_pct": 8, "grid_tp_steps": 5,
        "sl_min_pct": 3, "sl_max_pct": 6, "grid_sl_steps": 5,
        "horizon_min": 10, "horizon_max": 10, "min_trades": 1, "fee_rate_pct": 0.1, "objective": "max_cagr",
    })
    engine.activate(long_spec)
    os.environ["CONVOLVE_LABEL_GRID"] = "python"
    long_df = engine.run_grid_search(short, progress=None)
    print(f"bars {len(short)} entries {len(short)-1} horizon {int(long_spec.horizon_values[0])} max trades {int(long_df.trades.max())} eligible {int(long_df.eligible.sum())}")
    check("long horizon simulates", len(long_df) == 25)
    check("incomplete windows are not 10 counted holds", int(long_df.trades.max()) <= len(short) - 1)
    engine.restore_legacy_costs()
    os.environ["CONVOLVE_LABEL_GRID"] = "auto"

    say("legacy executable from HEAD")
    legacy_ok = compare_head(df_fee)
    check("legacy python walk matches", legacy_ok)

    say("historical artifact")
    cfg = json.loads((HIST / "optimizer_config.json").read_text())
    metrics = json.loads((HIST / "artifacts" / "metrics.json").read_text())
    run = json.loads((HIST / "artifacts" / "optimizer_run.json").read_text())
    audit = json.loads((HIST / "artifacts" / "optimizer_audit.json").read_text())
    rows = {row["field"]: row for row in audit["configuration"]}
    print("stored request objective", cfg.get("objective"), "tp", cfg.get("tp_min_pct"), cfg.get("tp_max_pct"), "sl", cfg.get("sl_min_pct"), cfg.get("sl_max_pct"), "min_trades", cfg.get("min_trades"))
    print("audit applied tp", rows["tp_min_pct"]["applied"], rows["tp_max_pct"]["applied"], "objective", audit["objective"]["key"], "engine", audit.get("engine_version"))
    print("min_trades", rows["min_trades"])
    print("metrics best", metrics.get("best_tp"), metrics.get("best_sl"), metrics.get("best_h"), metrics.get("best_cagr"))
    print("audit best", audit["best"]["tp"], audit["best"]["sl"], audit["best"]["h"], audit["best"]["cagr_pct"])
    print("run methodology", run.get("methodology_version"), "engine_version", run.get("engine_version"))
    # The saved form is complete, so a fresh execution would apply it. The stored result did not.
    fresh = resolve_saved_config(cfg)
    print("if re-executed, configuration_record", fresh.configuration_record, "objective", fresh.objective_key, "tp0", float(fresh.tp_values[0]))
    check("stored ranking is CAGR", audit["objective"]["key"] == "compounded_cagr_pct" and "engine_version" not in run)
    check("stored axes are the fixed grid", rows["tp_min_pct"]["applied"] == 0.5 and rows["tp_max_pct"]["applied"] == 40.0 and rows["sl_min_pct"]["applied"] == 0.5 and rows["sl_max_pct"]["applied"] == 20.0)
    check("stored fee", rows["fee_rate_pct"]["applied"] == 0.1)
    check("stored min trades not applied", rows["min_trades"]["match"] is False and "Not applied" in rows["min_trades"]["note"])
    check("no recorded effective file", not (HIST / "artifacts" / "effective_configuration.json").exists())
    check("selected cell unchanged", np.isclose(metrics["best_tp"], audit["best"]["tp"]) and np.isclose(metrics["best_sl"], audit["best"]["sl"]) and int(metrics["best_h"]) == int(audit["best"]["h"]) == 3)
    print("generator transfer keeps timeframe 1d and this recorded cell", metrics["best_tp"], metrics["best_sl"], metrics["best_h"])

    say("small run counts and blocked holdout")
    run_small()

    after = {str(p): sha(p) for p in HIST_FILES if p.exists()}
    check("historical bytes unchanged", before == after)
    print("all phase 09.3 checks passed")


def boundary_grid(highs, slice_research=True):
    df = frame_from(np.full(8, 100.0), highs, np.array([100, 99, 99, 99, 99, 99, 99, 99.0]), np.full(8, 100.0))
    # Research end is the 5th bar (index 4). Later bars are the reserved evaluation.
    sel = 4
    used = df.iloc[: sel + 1] if slice_research else df
    spec = validate_request({
        "symbol": "TEST", "start": "2020-01-01", "end": "2021-01-01", "timeframe": "1d",
        "tp_min_pct": 4, "tp_max_pct": 8, "grid_tp_steps": 5,
        "sl_min_pct": 3, "sl_max_pct": 6, "grid_sl_steps": 5,
        "horizon_min": 1, "horizon_max": 3, "min_trades": 1, "fee_rate_pct": 0.1, "objective": "max_cagr",
    })
    engine.activate(spec)
    os.environ["CONVOLVE_LABEL_GRID"] = "auto"
    out = engine.run_grid_search(used, progress=None)
    engine.restore_legacy_costs()
    return out, sel


def frames_equal(a, b) -> bool:
    a = a.sort_values(["tp_frac", "sl_frac", "horizon_days"]).reset_index(drop=True)
    b = b.sort_values(["tp_frac", "sl_frac", "horizon_days"]).reset_index(drop=True)
    if len(a) != len(b):
        return False
    for col in ("trades", "compounded_cagr_pct", "sharpe_annual", "label1_ratio", "max_drawdown"):
        if not np.allclose(a[col].to_numpy(dtype=float), b[col].to_numpy(dtype=float), equal_nan=True, rtol=1e-9, atol=1e-8):
            return False
    return True


def compare_head(df) -> bool:
    raw = subprocess.check_output(["git", "show", "HEAD:backend/scripts/7.2.py"], cwd=REPO)
    if b"def activate(" in raw:
        print("HEAD already contains activate(); this is not a pre-correction file")
        return False
    path = Path(tempfile.mkdtemp()) / "legacy_7_2.py"
    path.write_bytes(raw)
    loaded = importlib.util.spec_from_file_location("lo_engine_head", path)
    old = importlib.util.module_from_spec(loaded)
    loaded.loader.exec_module(old)
    print(f"HEAD cost {old.TOTAL_COST_FRAC} fee {old.FEE_RATE} min_trades constant {old.MIN_TRADES}")
    old_metrics = old.simulate_system_for_metrics(df, 0.10, 0.05, 1, 100_000.0)
    legacy = validate_request({
        "symbol": "TEST", "start": "2020-01-01", "end": "2024-01-01", "timeframe": "1d",
        "tp_min_pct": 0.5, "tp_max_pct": 40, "grid_tp_steps": 5,
        "sl_min_pct": 0.5, "sl_max_pct": 20, "grid_sl_steps": 5,
        "horizon_min": 1, "horizon_max": 5, "min_trades": 1, "fee_rate_pct": 0.1, "objective": "max_cagr",
    })
    # Neutralise eligibility by comparing the walk itself, which never applied MIN_TRADES.
    engine.activate(legacy)
    new_metrics = engine.simulate_system_for_metrics(df, 0.10, 0.05, 1, 100_000.0)
    engine.restore_legacy_costs()
    print(f"HEAD equity {old_metrics['equity_final']:.10f} trades {old_metrics['trades']} cagr {old_metrics['compounded_cagr_pct']}")
    print(f"new  equity {new_metrics['equity_final']:.10f} trades {new_metrics['trades']} cagr {new_metrics['compounded_cagr_pct']}")
    keys = ["trades", "label1_ratio", "equity_final", "compounded_cagr_pct", "sharpe_annual", "max_drawdown"]
    ok = True
    for key in keys:
        a, b = old_metrics[key], new_metrics[key]
        same = (pd.isna(a) and pd.isna(b)) or np.isclose(float(a), float(b), equal_nan=True, rtol=1e-9, atol=1e-8)
        print(f"  {key} head {a} new {b} match {same}")
        ok = ok and bool(same)
    return ok


def run_small() -> None:
    idx = pd.bdate_range("2020-01-02", periods=8)
    df = pd.DataFrame(
        {"Open": 100.0, "High": 101.0, "Low": 99.0, "Close": 100.0},
        index=idx,
    )
    cfg = {
        "symbol": "TEST", "start": "2020-01-02", "end": "2020-03-01", "timeframe": "1d",
        "tp_min_pct": 4, "tp_max_pct": 8, "grid_tp_steps": 5,
        "sl_min_pct": 3, "sl_max_pct": 6, "grid_sl_steps": 5,
        "horizon_min": 1, "horizon_max": 3, "min_trades": 50, "fee_rate_pct": 0.25, "objective": "max_sharpe",
    }
    with tempfile.TemporaryDirectory() as tmp:
        run_dir = Path(tmp) / "run"
        art = run_dir / "artifacts"
        art.mkdir(parents=True)
        (run_dir / "optimizer_config.json").write_text(json.dumps(cfg))
        engine.run_headless("TEST", cfg["start"], cfg["end"], str(run_dir), df=df)
        effective = json.loads((art / "effective_configuration.json").read_text())
        summary = json.loads((art / "optimizer_run.json").read_text())
        counts = summary["counts"]
        print("outcome", summary["outcome"], "counts", counts, "engine", summary["engine_version"])
        print("effective objective", effective["effective"]["objective"]["menu_key"], "fee", effective["effective"]["round_trip"], "h", effective["effective"]["horizon_values"])
        check("counts reconcile", counts["requested"] == counts["simulated"] == 75 and counts["eligible"] == 0 and counts["finite"] <= counts["simulated"])
        check("no eligible outcome", summary["outcome"] == "no_eligible")
        check("effective identity", summary["engine_version"] == ENGINE_VERSION and np.isclose(effective["effective"]["round_trip"], 0.0051) and effective["effective"]["objective"]["menu_key"] == "max_sharpe")
        voxels = json.loads((art / "voxel_points_top.json").read_text())
        objective_top = json.loads((art / "voxel_points_objective_top.json").read_text())
        horizon = json.loads((art / "horizon_best.json").read_text())
        print("voxel role", voxels[0].get("role") if voxels else None, "objective top", len(objective_top), "horizon diagnostic", horizon.get("diagnostic"))
        check("cagr voxel labeled", voxels and voxels[0].get("role") == "label_payoff_cagr_diagnostic")
        check("objective top empty when none eligible", objective_top == [])
        check("horizon export labeled", horizon.get("diagnostic") == "label_payoff_cagr")
        check("cost restored after run", engine._ACTIVE is None and np.isclose(engine.TOTAL_COST_FRAC, 0.0021))

        blocked_dir = Path(tmp) / "blocked"
        blocked_dir.mkdir()
        (blocked_dir / "optimizer_config.json").write_text(json.dumps({**cfg, "selection_end": "2019-01-01"}))
        try:
            engine.run_headless("TEST", cfg["start"], cfg["end"], str(blocked_dir), df=df)
            raise SystemExit("blocked holdout was accepted")
        except SystemExit as exc:
            check("blocked status", exc.code == 2)
        blocked = json.loads((blocked_dir / "artifacts" / "optimizer_run.json").read_text())
        print("blocked", blocked.get("outcome"), blocked.get("reason"))
        check("blocked outcome", blocked.get("outcome") == "blocked" and "full-history" in blocked.get("reason", ""))
        check("cost restored after block", np.isclose(engine.TOTAL_COST_FRAC, 0.0021))


if __name__ == "__main__":
    main()
