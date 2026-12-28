"""BT-05 targeted deterministic synthetic verification for position execution policies.

Covers all 12 scientific verification requirements in BT-05 Section 15 without
touching any real database, model training, or historical backtest artifacts.
"""

from __future__ import annotations

import math
from typing import Dict, List, Tuple

import pandas as pd
import pytest

from app.services import trade_outcomes as to
from app.services.backtest_engine import incremental as inc
from app.services.backtest_engine.simulation import (
    POLICY_MULTIPLE_PER_SYMBOL,
    POLICY_SINGLE_PER_SYMBOL,
    SKIP_CASH,
    SKIP_DUPLICATE_SIGNAL,
    SKIP_EXPOSURE,
    SKIP_MAX_CONCURRENT,
    SKIP_SYMBOL_MAX_POSITIONS,
    SKIP_SYMBOL_OPEN,
    Signal,
    SimConfig,
    simulate,
)


def _bars(rows: List[Tuple[str, float, float, float, float]]) -> pd.DataFrame:
    idx = pd.to_datetime([r[0] for r in rows])
    return pd.DataFrame(
        {
            "Open": [r[1] for r in rows],
            "High": [r[2] for r in rows],
            "Low": [r[3] for r in rows],
            "Close": [r[4] for r in rows],
            "Volume": [1_000_000] * len(rows),
        },
        index=idx,
    )


def _flat_bars(n: int = 15, price: float = 100.0, start: str = "2025-01-02") -> pd.DataFrame:
    dates = pd.bdate_range(start, periods=n)
    return _bars([(d.strftime("%Y-%m-%d"), price, price * 1.005, price * 0.995, price) for d in dates])


# --------------------------------------------------------------------------- 1 & 2. Legacy vs Multiple (5 coexisting lots)

def test_01_legacy_single_position_blocks_same_symbol_overlap():
    df = _flat_bars(15, 100.0)
    dates = df.index
    spec = to.OutcomeSpec(tp_frac=0.10, sl_frac=0.10, horizon_bars=10)
    sigs = [Signal(f"nvda_{i}", "NVDA", dates[i], 0.90) for i in range(5)]
    cfg = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=20.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_SINGLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    assert len(res.trades) == 1
    assert res.diagnostics["skipped_by_reason"] == {SKIP_SYMBOL_OPEN: 4}
    assert res.diagnostics["peak_concurrent_positions"] == 1
    assert res.diagnostics["peak_positions_per_symbol"] == 1
    assert res.diagnostics["position_policy"] == POLICY_SINGLE_PER_SYMBOL


def test_02_multiple_positions_allows_five_simultaneous_same_symbol_lots():
    df = _flat_bars(15, 100.0)
    dates = df.index
    spec = to.OutcomeSpec(tp_frac=0.10, sl_frac=0.10, horizon_bars=10)
    sigs = [Signal(f"nvda_{i}", "NVDA", dates[i], 0.90) for i in range(5)]
    cfg = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=20.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    assert len(res.trades) == 5
    assert len({t["position_id"] for t in res.trades}) == 5
    assert res.diagnostics["skipped_by_reason"] == {}
    assert res.diagnostics["peak_concurrent_positions"] == 5
    assert res.diagnostics["peak_positions_per_symbol"] == 5
    assert res.diagnostics["entries_admitted_above_cap"] == 0
    assert res.diagnostics["accounting"]["identity_equity_eq_cash_plus_positions"] is True
    assert res.diagnostics["accounting"]["daily_reconciliation_ok"] is True
    assert res.diagnostics["accounting"]["pnl_reconciliation_ok"] is True


# --------------------------------------------------------------------------- 3. Position limit (6th lot rejected & per-symbol cap)

def test_03_sixth_simultaneous_lot_rejected_and_optional_per_symbol_cap():
    df = _flat_bars(16, 100.0)
    dates = df.index
    spec = to.OutcomeSpec(tp_frac=0.10, sl_frac=0.10, horizon_bars=10)
    sigs = [Signal(f"nvda_{i}", "NVDA", dates[i], 0.90) for i in range(6)]

    # Global max_concurrent_positions = 5 with 15% sizing (exposure would only be 90% for 6 lots, so cap of 5 binds).
    cfg = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=15.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    assert len(res.trades) == 5
    assert res.diagnostics["skipped_by_reason"] == {SKIP_MAX_CONCURRENT: 1}
    assert res.diagnostics["peak_concurrent_positions"] == 5

    # Subordinate optional per-symbol cap = 3 while global max_concurrent_positions = 5.
    cfg_sym = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=15.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        max_positions_per_symbol=3,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res_sym = simulate(sigs, {"NVDA": df}, spec, cfg_sym, threshold=0.5)
    assert len(res_sym.trades) == 3
    assert res_sym.diagnostics["skipped_by_reason"] == {SKIP_SYMBOL_MAX_POSITIONS: 3}
    assert res_sym.diagnostics["peak_positions_per_symbol"] == 3


# --------------------------------------------------------------------------- 4. Independent exits on same symbol

def test_04_independent_same_symbol_lots_exit_independently():
    """Three NVDA lots opened on Mon/Tue/Wed at distinct entry prices:
    - Lot A (Mon, entry 100, TP 105, SL 95) hits TP on Thu (High=106, Low=101).
    - Lot B (Tue, entry 104, TP 109.2, SL 98.8) hits SL on Fri (High=104, Low=98).
    - Lot C (Wed, entry 102, TP 107.1, SL 96.9) survives both Thu and Fri and remains open until horizon timeout.
    """
    df = _bars([
        ("2025-01-03", 100.0, 100.5, 99.5, 100.0),  # Fri decision -> Mon entry (Lot A)
        ("2025-01-06", 100.0, 104.5, 99.5, 104.0),  # Mon: Lot A enters @100; decision for Lot B
        ("2025-01-07", 104.0, 104.5, 101.5, 102.0), # Tue: Lot B enters @104; decision for Lot C
        ("2025-01-08", 102.0, 104.5, 100.0, 103.0), # Wed: Lot C enters @102 (A, B, C all open!)
        ("2025-01-09", 103.0, 106.0, 101.0, 104.0), # Thu: Lot A hits TP (105); B & C remain open
        ("2025-01-10", 103.5, 104.0, 98.0, 100.0),  # Fri: Lot B hits SL (98.8); C (SL 96.9) remains open!
        ("2025-01-13", 100.0, 101.0, 99.0, 100.5),  # Mon: Lot C still open
        ("2025-01-14", 100.5, 101.5, 99.5, 101.0),  # Tue: Lot C still open (bar 5 -> timeout)
    ])
    spec = to.OutcomeSpec(tp_frac=0.05, sl_frac=0.05, horizon_bars=5)
    sigs = [
        Signal("lot_A", "NVDA", pd.Timestamp("2025-01-03"), 0.90),
        Signal("lot_B", "NVDA", pd.Timestamp("2025-01-06"), 0.88),
        Signal("lot_C", "NVDA", pd.Timestamp("2025-01-07"), 0.86),
    ]
    cfg = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=20.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    assert len(res.trades) == 3
    by_id = {t["sample_id"]: t for t in res.trades}

    # Lot A: entered Mon @100, exited Thu @105 (TP)
    assert by_id["lot_A"]["exit_reason"] == "tp"
    assert by_id["lot_A"]["exit_ts"].startswith("2025-01-09")
    assert math.isclose(by_id["lot_A"]["exit_price"], 105.0, rel_tol=1e-9)

    # Lot B: entered Tue @104, exited Fri @98.8 (SL)
    assert by_id["lot_B"]["exit_reason"] == "sl"
    assert by_id["lot_B"]["exit_ts"].startswith("2025-01-10")
    assert math.isclose(by_id["lot_B"]["exit_price"], 98.8, rel_tol=1e-9)

    # Lot C: entered Wed @102, unaffected by A or B exits, timed out at close of bar 5 (2025-01-14 @101.0)
    assert by_id["lot_C"]["exit_reason"] == "timeout"
    assert by_id["lot_C"]["exit_ts"].startswith("2025-01-14")
    assert math.isclose(by_id["lot_C"]["exit_price"], 101.0, rel_tol=1e-9)
    assert by_id["lot_C"]["bars_held"] == 5

    # All 3 have distinct position IDs and peak concurrency reached 3
    assert len({t["position_id"] for t in res.trades}) == 3
    assert res.diagnostics["peak_concurrent_positions"] == 3
    assert res.diagnostics["peak_positions_per_symbol"] == 3
    assert res.diagnostics["accounting"]["pnl_reconciliation_ok"] is True


# --------------------------------------------------------------------------- 5. Capital constraints (insufficient cash, no silent resize, no negative cash)

def test_05_insufficient_cash_blocks_entry_without_leverage_or_resizing():
    df = _flat_bars(12, 100.0)
    dates = df.index
    spec = to.OutcomeSpec(tp_frac=0.10, sl_frac=0.10, horizon_bars=10)
    # 5 signals at 19.9% size with 1% commission: exposure for 5 lots stays <= 99.6% (passes exposure_cap),
    # while total cash required (notional + 1% entry commission) exceeds remaining cash on lot 5 -> insufficient_cash!
    sigs = [Signal(f"nvda_{i}", "NVDA", dates[i], 0.90) for i in range(5)]
    cfg = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=19.9,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=1.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    assert len(res.trades) == 4
    assert res.diagnostics["skipped_by_reason"] == {SKIP_CASH: 1}
    assert (res.equity["cash"] >= -1e-9).all()
    assert res.diagnostics["accounting"]["identity_equity_eq_cash_plus_positions"] is True


# --------------------------------------------------------------------------- 6. Multiple assets share global lot and exposure limits

def test_06_multi_asset_global_position_and_exposure_limits():
    nvda = _flat_bars(12, 100.0)
    aapl = _flat_bars(12, 200.0)
    dates = nvda.index
    spec = to.OutcomeSpec(tp_frac=0.10, sl_frac=0.10, horizon_bars=10)
    sigs = [
        Signal("n1", "NVDA", dates[0], 0.95),
        Signal("n2", "NVDA", dates[1], 0.94),
        Signal("a1", "AAPL", dates[1], 0.90),  # 3rd total lot (2 NVDA + 1 AAPL)
        Signal("a2", "AAPL", dates[2], 0.92),  # 4th total lot -> hits global max_concurrent_positions=3
    ]
    cfg = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=25.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=3,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": nvda, "AAPL": aapl}, spec, cfg, threshold=0.5)
    assert len(res.trades) == 3
    assert res.diagnostics["skipped_by_reason"] == {SKIP_MAX_CONCURRENT: 1}
    assert res.diagnostics["peak_concurrent_positions"] == 3
    assert res.diagnostics["peak_positions_per_symbol"] == 2

    # Exposure cap binding across multiple assets (50% cap with 30% size -> 1 lot fits, 2nd would be 60% -> exposure_cap)
    cfg_exp = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=30.0,
        max_exposure_pct=50.0,
        max_concurrent_positions=5,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res_exp = simulate(sigs, {"NVDA": nvda, "AAPL": aapl}, spec, cfg_exp, threshold=0.5)
    assert len(res_exp.trades) == 1
    assert res_exp.diagnostics["skipped_by_reason"] == {SKIP_EXPOSURE: 3}


# --------------------------------------------------------------------------- 7. Signal duplication protection

def test_07_duplicate_signal_rows_never_create_duplicate_lots():
    df = _flat_bars(10, 100.0)
    dates = df.index
    spec = to.OutcomeSpec(tp_frac=0.10, sl_frac=0.10, horizon_bars=5)
    sigs = [
        Signal("sig_1", "NVDA", dates[0], 0.92),
        Signal("sig_1", "NVDA", dates[0], 0.92),            # exact duplicate sample_id
        Signal("sig_1_copy", "NVDA", dates[0], 0.91),       # duplicate (symbol, decision_ts)
        Signal("sig_2", "NVDA", dates[1], 0.89),            # distinct legitimate signal on next bar
    ]
    cfg = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=20.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    assert len(res.trades) == 2
    assert res.diagnostics["skipped_by_reason"] == {SKIP_DUPLICATE_SIGNAL: 2}
    assert res.diagnostics["positive_signals"] == 4
    assert res.diagnostics["candidates"] == 2


# --------------------------------------------------------------------------- 8. Fees and slippage per independent lot

def test_08_fees_and_slippage_charged_per_independent_lot():
    df = _bars([
        ("2025-01-02", 100.0, 100.5, 99.5, 100.0),
        ("2025-01-03", 100.0, 100.5, 99.5, 100.0),  # Lot 1 enters @100
        ("2025-01-06", 100.0, 100.5, 99.5, 100.0),  # Lot 2 enters @100
        ("2025-01-07", 100.0, 100.5, 99.5, 100.0),  # Lot 1 timeout @100
        ("2025-01-08", 100.0, 100.5, 99.5, 100.0),  # Lot 2 timeout @100
    ])
    spec = to.OutcomeSpec(tp_frac=0.10, sl_frac=0.10, horizon_bars=3)
    sigs = [
        Signal("s1", "NVDA", pd.Timestamp("2025-01-02"), 0.90),
        Signal("s2", "NVDA", pd.Timestamp("2025-01-03"), 0.90),
    ]
    cfg = SimConfig(
        starting_capital=10_000.0,
        position_size_pct=20.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.5,  # 0.5% per side
        slippage_pct=0.2,    # 0.2% per side
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    assert len(res.trades) == 2
    for t in res.trades:
        assert t["commission"] > 0
        assert t["slippage_cost"] > 0
        assert t["net_pnl"] < 0
    total_trade_comm = sum(t["commission"] for t in res.trades)
    total_trade_slip = sum(t["slippage_cost"] for t in res.trades)
    assert math.isclose(res.equity["commission_cum"].iloc[-1], total_trade_comm, rel_tol=1e-9)
    assert math.isclose(res.equity["slippage_cum"].iloc[-1], total_trade_slip, rel_tol=1e-9)
    assert res.diagnostics["accounting"]["pnl_reconciliation_ok"] is True


# --------------------------------------------------------------------------- 9. Gap-through-stop and ambiguous bar per lot

def test_09_gap_and_ambiguous_same_bar_handling_preserved_per_lot():
    df = _bars([
        ("2025-01-02", 100.0, 100.5, 99.5, 100.0),
        ("2025-01-03", 100.0, 100.5, 99.5, 100.0),  # Lot 1 enters @100 (TP 105, SL 95)
        ("2025-01-06", 100.0, 100.5, 99.5, 100.0),  # Lot 2 enters @100 (TP 105, SL 95)
        # Day 4: gaps open at 92 (< 95 SL!) AND ranges up to 108 (> 105 TP!)
        # Existing Lot 1 & Lot 2 must gap-fill at open 92 with FLAG_GAP_STOP!
        ("2025-01-07", 92.0, 108.0, 90.0, 100.0),
        # Day 5: Lot 3 enters @100 (TP 105, SL 95) and same bar touches BOTH High=106 and Low=94 -> conservative SL!
        ("2025-01-08", 100.0, 106.0, 94.0, 101.0),
    ])
    spec = to.OutcomeSpec(tp_frac=0.05, sl_frac=0.05, horizon_bars=5)
    sigs = [
        Signal("gap_1", "NVDA", pd.Timestamp("2025-01-02"), 0.90),
        Signal("gap_2", "NVDA", pd.Timestamp("2025-01-03"), 0.89),
        Signal("ambig_3", "NVDA", pd.Timestamp("2025-01-07"), 0.88),
    ]
    cfg = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=20.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    by_id = {t["sample_id"]: t for t in res.trades}
    for k in ("gap_1", "gap_2"):
        assert by_id[k]["exit_reason"] == "sl"
        assert math.isclose(by_id[k]["exit_price"], 92.0, rel_tol=1e-9)
        assert to.FLAG_GAP_STOP in by_id[k]["flags"]
    assert by_id["ambig_3"]["exit_reason"] == "sl"
    assert math.isclose(by_id["ambig_3"]["exit_price"], 95.0, rel_tol=1e-9)
    assert to.FLAG_AMBIGUOUS in by_id["ambig_3"]["flags"]


# --------------------------------------------------------------------------- 10. Causal event ordering (later exit proceeds cannot fund earlier open entry)

def test_10_same_day_exit_proceeds_cannot_fund_earlier_open_entry():
    """Lot 1 uses 100% of cash on Day 1 and exits via TP intrabar on Day 2.
    A new signal trying to enter at Day 2's OPEN must be rejected (cash/exposure),
    while a signal entering at Day 3's OPEN succeeds because Day 2's exit has settled.
    """
    df = _bars([
        ("2025-01-02", 100.0, 100.5, 99.5, 100.0),  # Decision for Lot 1
        ("2025-01-03", 100.0, 101.0, 99.5, 100.5),  # Lot 1 enters @100 (uses 100% of cash); decision for Lot 2
        ("2025-01-06", 100.5, 106.0, 100.0, 105.0), # Lot 2 tries open @100.5 -> MUST skip! Lot 1 hits TP @105 intrabar; decision for Lot 3
        ("2025-01-07", 105.0, 106.0, 104.0, 105.5), # Lot 3 enters @105 with settled cash!
        ("2025-01-08", 105.5, 106.0, 105.0, 105.5),
    ])
    spec = to.OutcomeSpec(tp_frac=0.05, sl_frac=0.05, horizon_bars=5)
    sigs = [
        Signal("lot_1", "NVDA", pd.Timestamp("2025-01-02"), 0.90),
        Signal("lot_2_same_day_as_exit", "NVDA", pd.Timestamp("2025-01-03"), 0.90),
        Signal("lot_3_next_day", "NVDA", pd.Timestamp("2025-01-06"), 0.90),
    ]
    cfg = SimConfig(
        starting_capital=10_000.0,
        position_size_pct=100.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    executed_ids = [t["sample_id"] for t in res.trades]
    assert executed_ids == ["lot_1", "lot_3_next_day"]
    assert len(res.skipped) == 1
    assert res.skipped[0]["sample_id"] == "lot_2_same_day_as_exit"
    assert res.skipped[0]["reason"] in (SKIP_EXPOSURE, SKIP_CASH)


# --------------------------------------------------------------------------- 11. Full equity reconciliation including open_at_end multi-lots

def test_11_equity_reconciliation_with_open_at_end_and_mark_to_market_drift():
    df = _bars([
        ("2025-01-02", 100.0, 100.5, 99.5, 100.0),
        ("2025-01-03", 100.0, 101.0, 99.5, 101.0),  # Lot 1 enters @100
        ("2025-01-06", 101.0, 103.0, 100.5, 102.0), # Lot 2 enters @101
        ("2025-01-07", 102.0, 104.0, 101.5, 103.5), # Lot 3 enters @102
        ("2025-01-08", 103.5, 104.5, 103.0, 104.0), # All 3 remain open at end (horizon=10)
    ])
    spec = to.OutcomeSpec(tp_frac=0.10, sl_frac=0.10, horizon_bars=10)
    sigs = [
        Signal("o1", "NVDA", pd.Timestamp("2025-01-02"), 0.90),
        Signal("o2", "NVDA", pd.Timestamp("2025-01-03"), 0.90),
        Signal("o3", "NVDA", pd.Timestamp("2025-01-06"), 0.90),
    ]
    cfg = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=25.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.1,
        slippage_pct=0.05,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    res = simulate(sigs, {"NVDA": df}, spec, cfg, threshold=0.5)
    assert len(res.trades) == 3
    assert all(t["status"] == "open_at_end" for t in res.trades)
    assert all(t["net_pnl"] is None for t in res.trades)
    assert all(t["unrealized_pnl"] is not None for t in res.trades)
    assert res.diagnostics["open_at_end"] == 3
    assert res.diagnostics["accounting"]["identity_equity_eq_cash_plus_positions"] is True
    assert res.diagnostics["accounting"]["daily_reconciliation_ok"] is True
    assert res.diagnostics["accounting"]["pnl_reconciliation_ok"] is True
    # Exact sum of individual unrealised P&Ls equals equity change since realised P&L is 0.
    total_unreal = sum(t["unrealized_pnl"] for t in res.trades)
    final_eq = res.equity["equity"].iloc[-1]
    assert math.isclose(final_eq - cfg.starting_capital, total_unreal, abs_tol=1e-6)


# --------------------------------------------------------------------------- 12. Legacy default unchanged & benchmark parity

def test_12_default_policy_is_legacy_single_and_benchmarks_match_active_policy():
    default_cfg = SimConfig()
    assert default_cfg.position_policy == POLICY_SINGLE_PER_SYMBOL

    df = _flat_bars(15, 100.0)
    dates = df.index
    spec = to.OutcomeSpec(tp_frac=0.10, sl_frac=0.10, horizon_bars=8)
    sigs = [Signal(f"nvda_{i}", "NVDA", dates[i], 0.90 if i < 5 else 0.20) for i in range(8)]
    outcomes = {s.sample_id: to.resolve_outcome(df, s.decision_ts, spec) for s in sigs}

    cfg_multi = SimConfig(
        starting_capital=100_000.0,
        position_size_pct=20.0,
        max_exposure_pct=100.0,
        max_concurrent_positions=5,
        commission_pct=0.0,
        slippage_pct=0.0,
        position_policy=POLICY_MULTIPLE_PER_SYMBOL,
    )
    cnn_res = simulate(sigs, {"NVDA": df}, spec, cfg_multi, threshold=0.5, outcomes=outcomes)
    inc_out = inc.compute_incremental(
        signals=sigs,
        bars={"NVDA": df},
        spec=spec,
        cfg=cfg_multi,
        threshold=0.5,
        start=None,
        purged=set(),
        outcomes=outcomes,
        cnn_res=cnn_res,
        cnn_metrics={"executed_trades": len(cnn_res.trades), "closed_trades": len(cnn_res.trades)},
        benchmarks={},
        timeframe="1d",
        evaluation_class="independent_test",
        draws=10,
    )
    assert inc_out["position_policy"] == POLICY_MULTIPLE_PER_SYMBOL
    # Under multiple_positions_per_symbol, always_eligible opens >= 5 lots (not capped at 1 per symbol!).
    assert inc_out["always_eligible"]["executed_trades"] >= 5
