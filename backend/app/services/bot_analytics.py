"""Authoritative D8 analytical service for Individual-Bot, Fleet, and Paper Account reporting.

Strictly read-only: consumes persisted D2–D7 records (``Bot``, ``BotRun``, ``BotTrade``,
``BotEquitySnapshot``, ``PaperWalletAccount``, ``PaperWalletLedgerEntry``,
``BotExecutionAttempt``, and read-only backtest provenance) without triggering inference,
fetching live market data over the network, or mutating financial/operational state.

Establishes four strictly separated analytical domains:
1. Economic trading performance (realised/unrealised P&L, costs, win rate, profit factor, drawdown).
2. Scientific prediction performance (deduplicated logical predictions, 6-stage conversion funnel,
   confidence distribution, honest disclosure when matured classification labels are unavailable).
3. Capital & portfolio performance (scope-aware capital flows, exact TWR / Modified Dietz / simple
   return hierarchy, currency compartments, concentration by bot and by underlying instrument).
4. Operational performance (logical decisions vs attempts, retries, capacity deferrals, missed
   sessions, median prediction latency, explicit local vs cloud availability disclosure).
"""

from __future__ import annotations

import json
import math
import statistics
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from app.models import (
    Bot,
    BotEquitySnapshot,
    BotExecutionAttempt,
    BotRun,
    BotTrade,
    PaperWalletAccount,
    PaperWalletLedgerEntry,
)
from app.ownership import bot_scope_clause
from app.services import paper_engine, paper_wallet, policy_compatibility
from app.services.bot_status import derive_bot_status, derive_operational_condition, next_scheduled_run_iso
from app.services.inference_supervisor import worker_capacity_snapshot

CLOSED_STATUSES = ("won", "lost", "expired", "closed")
VALID_PERIODS = ("7D", "30D", "90D", "ALL")

# Wallet ledger events that represent flows from an individual BOT's perspective
_BOT_FLOW_EVENTS = (
    paper_wallet.EVT_BOT_INITIAL_ALLOCATION,
    paper_wallet.EVT_BOT_CAPITAL_ADDITION,
    paper_wallet.EVT_BOT_CAPITAL_RETURN,
    paper_wallet.EVT_BOT_FINAL_RETURN,
)

# Exact TWR requires a mathematically proven flow-boundary valuation. Temporal proximity
# between a capital-flow timestamp and a snapshot is not proof. Exactness is claimed only
# when the surrounding snapshots are pure cash and no trade activity occurred across the gap.

# Strictly bounded carry-forward horizon (hours) for consolidated Fleet historical series.
# Beyond this bound, an active bot without a recent snapshot marks the consolidated point
# explicitly incomplete rather than silently substituting zero or carrying forward indefinitely.
_FLEET_CARRY_FORWARD_MAX_HOURS = 72.0


def _utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _period_cutoff(period: str, now: datetime) -> Tuple[str, Optional[datetime]]:
    p = (period or "ALL").strip().upper()
    if p not in VALID_PERIODS:
        p = "ALL"
    if p == "7D":
        return p, now - timedelta(days=7)
    if p == "30D":
        return p, now - timedelta(days=30)
    if p == "90D":
        return p, now - timedelta(days=90)
    return "ALL", None


def _round_opt(v: Optional[float], digits: int = 4) -> Optional[float]:
    if v is None or not math.isfinite(v):
        return None
    return round(float(v), digits)


def _normalize_exit_reason(raw: Optional[str]) -> str:
    if not raw or not raw.strip():
        return "unknown"
    r = raw.strip().lower()
    if any(tok in r for tok in ("tp", "take_profit", "take profit", "target")):
        return "take_profit"
    if any(tok in r for tok in ("sl", "stop_loss", "stop loss", "stop")):
        return "stop_loss"
    if any(tok in r for tok in ("horizon", "expir", "max_hold", "time")):
        return "horizon"
    if any(tok in r for tok in ("manual", "close_all", "bot_close", "liquidat")):
        return "explicit_closure"
    return "other"


def _categorize_rejection(entry_state: Optional[str], reason: Optional[str]) -> str:
    es = (entry_state or "").lower()
    rs = (reason or "").lower()
    if es == "cancelled":
        return "pending_cancelled"
    if es == "skipped_lifecycle_changed" or "paused" in rs or "closing" in rs or "lifecycle" in rs:
        return "lifecycle_restriction"
    if es == "skipped_accounting_discrepancy" or "reconcil" in rs:
        return "accounting_reconciliation"
    if any(tok in rs for tok in ("cash", "capital", "insufficient", "afford", "fund")):
        return "insufficient_capital"
    if any(tok in rs for tok in ("exposure", "gross")):
        return "exposure_restriction"
    if es == "skipped_position_open" or any(tok in rs for tok in ("concurrent", "position", "already open", "max_")):
        return "position_limit"
    if any(tok in rs for tok in ("market", "bar", "observation", "missing", "drift", "price")):
        return "market_execution_unavailable"
    return "other"


# ---------------------------------------------------------------------------
# 1. Closed-trade economic analytics (Domain 3.1)
# ---------------------------------------------------------------------------


def _compute_trade_analytics(
    trades: List[BotTrade],
    *,
    cutoff: Optional[datetime],
) -> Dict[str, Any]:
    closed_all = [t for t in trades if (t.status or "").lower() in CLOSED_STATUSES]
    open_all = [t for t in trades if (t.status or "").lower() == "open"]

    if cutoff is not None:
        closed = [
            t
            for t in closed_all
            if (
                (_utc(t.exit_settled_at) or (datetime.combine(t.exit_date, datetime.min.time(), tzinfo=timezone.utc) if t.exit_date else None))
                is not None
                and (_utc(t.exit_settled_at) or datetime.combine(t.exit_date, datetime.min.time(), tzinfo=timezone.utc)) >= cutoff
            )
        ]
    else:
        closed = closed_all

    with_pnl = [t for t in closed if t.pnl_amount is not None and math.isfinite(float(t.pnl_amount))]
    wins = [float(t.pnl_amount) for t in with_pnl if float(t.pnl_amount) > 0.0]
    losses = [float(t.pnl_amount) for t in with_pnl if float(t.pnl_amount) < 0.0]
    breakeven = [float(t.pnl_amount) for t in with_pnl if float(t.pnl_amount) == 0.0]

    n_closed = len(closed)
    n_eval = len(with_pnl)
    gross_profit = sum(wins)
    gross_loss = abs(sum(losses))
    net_realized = sum(float(t.pnl_amount) for t in with_pnl)

    win_rate = (len(wins) / n_eval) if n_eval > 0 else None
    avg_win = (gross_profit / len(wins)) if wins else None
    avg_loss = (-gross_loss / len(losses)) if losses else None
    avg_net = (net_realized / n_eval) if n_eval > 0 else None

    # Profit factor: never fabricate 0, 1, or 999 when denominator is zero or no closed trades exist!
    if n_eval == 0:
        pf: Optional[float] = None
        pf_state = "no_closed_trades"
    elif gross_loss <= 1e-12:
        pf = None
        pf_state = "no_losses_undefined" if gross_profit > 1e-12 else "breakeven_only"
    elif gross_profit <= 1e-12:
        pf = 0.0
        pf_state = "losses_only"
    else:
        pf = gross_profit / gross_loss
        pf_state = "computed"

    # Holding duration
    hold_days: List[int] = []
    bars_held_list: List[int] = []
    for t in closed:
        if t.entry_date and t.exit_date:
            hold_days.append(max(0, (t.exit_date - t.entry_date).days))
        if t.bars_held is not None:
            bars_held_list.append(int(t.bars_held))

    # Commissions (explicit completeness flag for legacy rows lacking stored commission fields)
    total_comm = 0.0
    missing_comm_rows = 0
    for t in closed:
        ec = t.entry_commission
        xc = t.exit_commission
        if ec is None and xc is None:
            missing_comm_rows += 1
        else:
            total_comm += float(ec or 0.0) + float(xc or 0.0)

    exit_dist: Dict[str, int] = {}
    for t in closed:
        k = _normalize_exit_reason(t.exit_reason)
        exit_dist[k] = exit_dist.get(k, 0) + 1

    return {
        "closed_trades": n_closed,
        "closed_trades_with_pnl": n_eval,
        "open_trades": len(open_all),
        "winning_trades": len(wins),
        "losing_trades": len(losses),
        "breakeven_trades": len(breakeven),
        "win_rate": _round_opt(win_rate, 6),
        "gross_profit": round(gross_profit, 4),
        "gross_loss": round(gross_loss, 4),
        "net_realized_pnl": round(net_realized, 4),
        "avg_win": _round_opt(avg_win, 4),
        "avg_loss": _round_opt(avg_loss, 4),
        "avg_net_pnl": _round_opt(avg_net, 4),
        "profit_factor": _round_opt(pf, 4),
        "profit_factor_state": pf_state,
        "avg_holding_days": _round_opt(sum(hold_days) / len(hold_days), 2) if hold_days else None,
        "avg_bars_held": _round_opt(sum(bars_held_list) / len(bars_held_list), 2) if bars_held_list else None,
        "total_commissions": round(total_comm, 4) if (n_closed == 0 or missing_comm_rows < n_closed) else None,
        "commissions_complete": missing_comm_rows == 0,
        "missing_commission_trades": missing_comm_rows,
        "exit_reasons": exit_dist,
    }


# ---------------------------------------------------------------------------
# 2. Capital-flow-adjusted return, equity series & drawdown (Domains 3.3 / 6–7)
# ---------------------------------------------------------------------------


def _is_snapshot_pure_cash(snap: Optional[BotEquitySnapshot]) -> bool:
    """Return True only when persisted snapshot fields prove zero open market exposure."""
    if snap is None:
        return False
    if snap.open_positions_count is not None:
        if int(snap.open_positions_count) > 0:
            return False
    if snap.open_market_value is not None:
        if abs(float(snap.open_market_value)) > 1e-6:
            return False
    if snap.unrealized_pnl is not None and abs(float(snap.unrealized_pnl)) > 1e-6:
        return False
    if snap.cash_balance is not None and snap.total_equity is not None:
        if abs(float(snap.total_equity) - float(snap.cash_balance)) > 1e-4:
            return False
    # Require at least one explicit persisted confirmation (cash_balance, open_market_value, or open_positions_count)
    return (
        snap.open_positions_count is not None
        or snap.open_market_value is not None
        or snap.cash_balance is not None
    )


def _has_trade_activity_in_window(
    trades: List[BotTrade],
    t_lo: datetime,
    t_hi: datetime,
) -> bool:
    """Check whether any trade was entered or settled strictly inside (t_lo, t_hi]."""
    lo_d = t_lo.date()
    hi_d = t_hi.date()
    for t in trades:
        entry_ts = _utc(t.entry_filled_at)
        exit_ts = _utc(t.exit_settled_at)
        if entry_ts is not None and t_lo < entry_ts <= t_hi:
            return True
        if exit_ts is not None and t_lo < exit_ts <= t_hi:
            return True
        # Fallback for legacy trades without exact timestamps: check date overlap
        if entry_ts is None and t.entry_date is not None and lo_d <= t.entry_date <= hi_d:
            return True
        if exit_ts is None and t.exit_date is not None and lo_d <= t.exit_date <= hi_d:
            return True
    return False


def _compute_return_and_series(
    *,
    starting_capital: float,
    additional_contributed: float,
    capital_returned: float,
    current_owned_equity: float,
    lifetime_net_trading_pnl: float,
    snapshots: List[BotEquitySnapshot],
    trades: List[BotTrade],
    flow_events: List[Tuple[datetime, float, str]],
    cutoff: Optional[datetime],
    is_closed_returned: bool,
    valuation_quality: str,
    created_at: Optional[datetime],
    now: datetime,
) -> Dict[str, Any]:
    """Build chronological equity/P&L/flow-adjusted index series, drawdown, and return methodology.

    - Never fabricates intermediate daily valuations.
    - Claims ``exact_twr`` ONLY when every mid-life flow has a mathematically proven
      pure-cash invariance window (zero open positions and zero trade activity across the
      gap). Temporal proximity alone is never treated as an exact boundary valuation.
    - Never mislabels Modified Dietz or an approximate boundary index/drawdown as exact.
    - Never records an internal capital withdrawal as a trading drawdown.
    """
    # Filter external mid-life flows (excluding initial allocation at bot creation)
    mid_life_flows = sorted(
        [(t, amt, etype) for (t, amt, etype) in flow_events if etype != paper_wallet.EVT_BOT_INITIAL_ALLOCATION],
        key=lambda x: x[0],
    )
    has_mid_life_flows = (
        abs(additional_contributed) > 1e-6
        or abs(capital_returned) > 1e-6
        or len(mid_life_flows) > 0
    )

    ordered_snaps = sorted(snapshots, key=lambda s: (_utc(s.as_of) or now, s.id))
    points: List[Dict[str, Any]] = []
    flow_idx = 0
    cum_flows = 0.0  # Net mid-life capital additions - returns applied up to snapshot time
    index_val = 1.0
    prev_eq: Optional[float] = None
    prev_ts: Optional[datetime] = None
    prev_snap: Optional[BotEquitySnapshot] = None
    twr_exact_possible = True
    twr_reason: Optional[str] = None

    for s in ordered_snaps:
        ts = _utc(s.as_of) or now
        # Partition mid-life flows in (prev_ts, ts] into exact start-of-subperiod vs
        # exact end-of-subperiod flows. Any flow with open exposure or trade activity across
        # the valuation gap invalidates exact TWR.
        start_flow = 0.0
        end_flow = 0.0
        interval_flow = 0.0
        flow_boundary_exact = True
        while flow_idx < len(mid_life_flows) and mid_life_flows[flow_idx][0] <= ts:
            f_ts, f_amt, _ = mid_life_flows[flow_idx]
            interval_flow += f_amt
            invariant_start_cash = (
                prev_ts is not None
                and _is_snapshot_pure_cash(prev_snap)
                and not _has_trade_activity_in_window(trades, prev_ts, f_ts)
            )
            invariant_end_cash = (
                _is_snapshot_pure_cash(s)
                and not _has_trade_activity_in_window(trades, f_ts, ts)
            )
            if invariant_start_cash:
                start_flow += f_amt
            elif invariant_end_cash:
                end_flow += f_amt
            else:
                start_flow += f_amt
                flow_boundary_exact = False
            flow_idx += 1

        eq = float(s.total_equity)
        realized = float(s.realized_pnl or 0.0)
        unreal = float(s.unrealized_pnl) if s.unrealized_pnl is not None else None
        cum_pnl = realized + (unreal or 0.0)

        if prev_eq is not None:
            denom = prev_eq + start_flow
            numer = eq - end_flow
            if abs(interval_flow) > 1e-6 and not flow_boundary_exact:
                twr_exact_possible = False
                twr_reason = (
                    "Exact capital-flow boundary valuations are unavailable while open exposure or "
                    "trading activity occurred between snapshots; exact TWR cannot be claimed."
                )
            if denom > 1e-6:
                r = (numer / denom) - 1.0
                if math.isfinite(r) and r > -0.9999:
                    index_val = index_val * (1.0 + r)
                else:
                    twr_exact_possible = False
                    twr_reason = "Zero or non-positive capital base prevented exact TWR chaining."
            else:
                if abs(numer - denom) > 1e-4:
                    twr_exact_possible = False
                    twr_reason = "Zero or negative subperiod capital base prevented exact TWR."
        else:
            base0 = starting_capital + interval_flow
            if base0 > 1e-6:
                index_val = eq / base0 if eq >= 0 else index_val

        cum_flows += interval_flow
        prev_eq = eq
        prev_ts = ts
        prev_snap = s

        points.append(
            {
                "as_of": ts.isoformat(),
                "equity": round(eq, 4),
                "realized_pnl": round(realized, 4),
                "unrealized_pnl": _round_opt(unreal, 4),
                "cumulative_trading_pnl": round(cum_pnl, 4),
                "net_contributed_capital": round(starting_capital + cum_flows, 4),
                "performance_index": round(index_val, 6) if twr_exact_possible else None,
            }
        )

    # If exact TWR failed on any later interval, scrub performance_index across the series so no
    # partial/approximate index is ever exposed or used as an exact series.
    if has_mid_life_flows and not twr_exact_possible:
        for pt in points:
            pt["performance_index"] = None

    # Check if there are mid-life flows occurring AFTER the last snapshot (missing closing boundary)
    if flow_idx < len(mid_life_flows):
        twr_exact_possible = False
        twr_reason = "Capital movement occurred after the latest recorded valuation snapshot."
        for pt in points:
            pt["performance_index"] = None

    # Apply requested period filter to series and period drawdown
    period_points = (
        [pt for pt in points if (_utc(datetime.fromisoformat(pt["as_of"])) or now) >= cutoff]
        if cutoff is not None
        else points
    )

    def _calc_drawdown(series_pts: List[Dict[str, Any]], use_index: bool) -> Tuple[Optional[float], Optional[float], Optional[str]]:
        vals: List[float] = []
        for pt in series_pts:
            v = pt["performance_index"] if use_index else pt["equity"]
            if v is not None and math.isfinite(float(v)) and float(v) > 0:
                vals.append(float(v))
        if len(vals) < 2:
            return None, None, "Requires at least two valid valuation observations."
        peak = vals[0]
        max_dd = 0.0
        cur_dd = 0.0
        for v in vals:
            if v > peak:
                peak = v
            dd = (v / peak) - 1.0 if peak > 0 else 0.0
            if dd < max_dd:
                max_dd = dd
            cur_dd = dd
        return round(max_dd * 100.0, 4), round(cur_dd * 100.0, 4), None

    use_index_for_dd = has_mid_life_flows and twr_exact_possible
    if has_mid_life_flows and not twr_exact_possible:
        # Never present a withdrawal-distorted raw equity drop as trading drawdown!
        lifetime_mdd, cur_dd, dd_reason = None, None, twr_reason or "Capital flows without boundary valuations prevent flow-adjusted drawdown."
        period_mdd, _, _ = None, None, dd_reason
    else:
        lifetime_mdd, cur_dd, dd_reason = _calc_drawdown(points, use_index=use_index_for_dd)
        period_mdd, _, _ = _calc_drawdown(period_points, use_index=use_index_for_dd)

    # Determine authoritative return methodology & value (Section 6.1–6.5)
    return_pct: Optional[float] = None
    methodology = "unavailable"
    is_estimated = False
    unavailable_reason: Optional[str] = None

    if valuation_quality == "unavailable":
        methodology = "unavailable"
        unavailable_reason = "Current valuation is unavailable."
    elif not has_mid_life_flows:
        if starting_capital > 1e-6:
            return_pct = (lifetime_net_trading_pnl / starting_capital) * 100.0
            methodology = "simple_no_flows"
            is_estimated = False
        else:
            methodology = "unavailable"
            unavailable_reason = "Starting capital basis is zero or missing."
    else:
        # Mid-life capital flows exist: prefer exact TWR when boundary valuations support it
        if twr_exact_possible and len(points) >= 1:
            return_pct = (index_val - 1.0) * 100.0
            methodology = "exact_twr"
            is_estimated = False
        else:
            # Attempt Modified Dietz if we have reliable opening/closing valuation & elapsed time
            t_start = _utc(created_at) or (_utc(ordered_snaps[0].as_of) if ordered_snaps else None)
            t_end = now
            if t_start is not None and (t_end - t_start).total_seconds() > 60 and starting_capital > 1e-6:
                total_secs = (t_end - t_start).total_seconds()
                v_start = starting_capital
                v_end = 0.0 if is_closed_returned else current_owned_equity
                sum_flows = sum(amt for _, amt, _ in mid_life_flows)
                weighted_flows = 0.0
                for f_ts, f_amt, _ in mid_life_flows:
                    elapsed = max(0.0, min(total_secs, (f_ts - t_start).total_seconds()))
                    weight = (total_secs - elapsed) / total_secs
                    weighted_flows += weight * f_amt
                denom = v_start + weighted_flows
                if denom > 1e-6:
                    # Numerator = V_end - V_start - Sum(flows) == lifetime_net_trading_pnl when ledger is balanced
                    md = (v_end - v_start - sum_flows) / denom
                    if math.isfinite(md):
                        return_pct = md * 100.0
                        methodology = "modified_dietz_estimated"
                        is_estimated = True
                        unavailable_reason = twr_reason
                    else:
                        methodology = "unavailable"
                        unavailable_reason = "Modified Dietz produced a non-finite value."
                else:
                    methodology = "unavailable"
                    unavailable_reason = "Weighted capital denominator is zero or negative."
            else:
                methodology = "unavailable"
                unavailable_reason = twr_reason or "Insufficient valuation boundaries and elapsed period for capital-flow-adjusted return."

    annotations = [
        {
            "as_of": f_ts.isoformat(),
            "event_type": etype,
            "amount": round(f_amt, 4),
        }
        for (f_ts, f_amt, etype) in mid_life_flows
        if cutoff is None or f_ts >= cutoff
    ]

    return {
        "return_pct": _round_opt(return_pct, 4),
        "return_methodology": {
            "methodology": methodology,
            "is_estimated": is_estimated,
            "has_capital_flows": has_mid_life_flows,
            "flow_completeness": "complete_ledger" if flow_events else ("no_flows" if not has_mid_life_flows else "legacy_partial"),
            "valuation_completeness": valuation_quality,
            "unavailable_reason": unavailable_reason,
        },
        "drawdown": {
            "current_drawdown_pct": cur_dd,
            "period_max_drawdown_pct": period_mdd,
            "lifetime_max_drawdown_pct": lifetime_mdd,
            "series_basis": "flow_adjusted_index" if use_index_for_dd else ("unadjusted_equity" if not has_mid_life_flows else "unavailable"),
            "unavailable_reason": dd_reason,
        },
        "series": period_points,
        "total_snapshot_count": len(points),
        "flow_annotations": annotations,
    }


# ---------------------------------------------------------------------------
# 3. Scientific prediction evaluation & funnel (Domain 3.2 / Section 9)
# ---------------------------------------------------------------------------


def _compute_scientific_analytics(
    runs: List[BotRun],
    trades: List[BotTrade],
    *,
    missed_decisions_count: int,
    cutoff: Optional[datetime],
) -> Dict[str, Any]:
    """Deduplicate logical decisions (1 per execution_key) and expose transparent 6-stage funnel."""
    filtered_runs = (
        [r for r in runs if (_utc(r.run_at) or datetime.min.replace(tzinfo=timezone.utc)) >= cutoff]
        if cutoff is not None
        else runs
    )

    # Deduplicate by execution_key (fallback to run.id for legacy rows without execution_key)
    by_key: Dict[str, BotRun] = {}
    for r in sorted(filtered_runs, key=lambda x: (_utc(x.run_at) or datetime.min.replace(tzinfo=timezone.utc), x.id)):
        k = r.execution_key or r.id
        # Prefer committed success over earlier failed attempts for the same logical decision
        prev = by_key.get(k)
        if prev is None or (prev.status != "success" and r.status == "success"):
            by_key[k] = r

    valid_preds = [
        r
        for r in by_key.values()
        if r.status == "success"
        and getattr(r, "worker_exit_class", None) not in ("invalid_output", "fenced_out", "cancelled")
    ]
    buy_preds = [r for r in valid_preds if (r.signal or "").upper() == "BUY"]
    no_buy_preds = [r for r in valid_preds if (r.signal or "").upper() != "BUY"]

    n_valid = len(valid_preds)
    n_buy = len(buy_preds)
    n_no_buy = len(no_buy_preds)
    buy_freq_pct = (n_buy / n_valid * 100.0) if n_valid > 0 else None

    # Confidence summary & 5-bin histogram
    confs = [float(r.confidence) for r in valid_preds if r.confidence is not None and math.isfinite(float(r.confidence))]
    bins = [
        {"range": "0.0–0.2", "min": 0.0, "max": 0.2, "count": 0},
        {"range": "0.2–0.4", "min": 0.2, "max": 0.4, "count": 0},
        {"range": "0.4–0.6", "min": 0.4, "max": 0.6, "count": 0},
        {"range": "0.6–0.8", "min": 0.6, "max": 0.8, "count": 0},
        {"range": "0.8–1.0", "min": 0.8, "max": 1.0, "count": 0},
    ]
    for c in confs:
        idx = min(4, max(0, int(c * 5)))
        bins[idx]["count"] += 1

    # Prediction-to-trade funnel strictly tied to the period's valid prediction cohort
    # (never mixes trades originating from pre-period predictions into this cohort funnel)
    valid_run_ids = {r.id for r in valid_preds}
    accepted_intents = [r for r in buy_preds if (r.entry_state or "").lower() in ("pending", "filled")]
    linked_trades = [t for t in trades if t.prediction_run_id in valid_run_ids]
    closed_linked = [t for t in linked_trades if (t.status or "").lower() in CLOSED_STATUSES]
    open_linked = [t for t in linked_trades if (t.status or "").lower() == "open"]

    unlinked_in_period = sum(
        1
        for t in trades
        if t.prediction_run_id is None
        and (
            cutoff is None
            or (_utc(t.entry_filled_at) or _utc(t.created_at) or datetime.min.replace(tzinfo=timezone.utc)) >= cutoff
        )
    )

    rejections: Dict[str, int] = {}
    rejected_count = 0
    for r in buy_preds:
        es = (r.entry_state or "").lower()
        if es in ("rejected", "cancelled", "skipped_position_open", "skipped_lifecycle_changed", "skipped_accounting_discrepancy"):
            rejected_count += 1
            cat = _categorize_rejection(es, r.entry_rejection_reason)
            rejections[cat] = rejections.get(cat, 0) + 1

    eligible_ops = n_valid + max(0, int(missed_decisions_count)) if cutoff is None else None

    return {
        "valid_predictions": n_valid,
        "buy_predictions": n_buy,
        "no_buy_predictions": n_no_buy,
        "buy_frequency_pct": _round_opt(buy_freq_pct, 2),
        "confidence_summary": {
            "count": len(confs),
            "mean": _round_opt(statistics.fmean(confs), 4) if confs else None,
            "median": _round_opt(statistics.median(confs), 4) if confs else None,
            "min": _round_opt(min(confs), 4) if confs else None,
            "max": _round_opt(max(confs), 4) if confs else None,
            "histogram": bins,
        },
        "funnel": {
            "cohort_scope": "all_time_prediction_cohort" if cutoff is None else "period_prediction_cohort",
            "eligible_opportunities": eligible_ops,
            "valid_predictions": n_valid,
            "buy_signals": n_buy,
            "accepted_entry_intents": len(accepted_intents),
            "executed_entries": len(linked_trades),
            "closed_trades": len(closed_linked),
            "cohort_closed_trades": len(closed_linked),
            "cohort_open_trades": len(open_linked),
            "rejected_or_cancelled_buys": rejected_count,
            "unlinked_trades_in_period": unlinked_in_period,
        },
        "rejection_breakdown": rejections,
        "classification_accuracy": {
            "available": False,
            "evaluated_count": 0,
            "pending_outcomes": len(open_linked),
            "reason": (
                "Deployment classification accuracy (TP/FP/TN/FN, precision, recall) is not yet measurable "
                "because deployed predictions do not have independently matured scientific outcome labels "
                "matching the original training labeling contract. Closed-trade win rate is an economic "
                "metric and is reported separately."
            ),
        },
        "sample_maturity": {
            "small_sample_warning": n_valid < 20,
            "note": (
                f"Limited deployment sample ({n_valid} valid prediction{'s' if n_valid != 1 else ''}); "
                "interpret observed statistics cautiously."
                if n_valid < 20
                else f"Based on {n_valid} valid logical predictions."
            ),
        },
    }


# ---------------------------------------------------------------------------
# 4. Operational performance analytics (Domain 3.4 / Section 12)
# ---------------------------------------------------------------------------


def _compute_operational_analytics(
    bot: Bot,
    runs: List[BotRun],
    attempts: List[BotExecutionAttempt],
    *,
    cutoff: Optional[datetime],
    now: datetime,
) -> Dict[str, Any]:
    f_runs = [r for r in runs if cutoff is None or (_utc(r.run_at) or now) >= cutoff]
    f_att = [a for a in attempts if cutoff is None or (_utc(a.started_at) or now) >= cutoff]

    completed = sum(1 for r in f_runs if r.status == "success")
    failed = sum(1 for r in f_runs if r.status == "error")
    denom = completed + failed
    observed_rate = (completed / denom * 100.0) if denom > 0 else None

    recoverable = sum(1 for a in f_att if a.outcome_class == "recoverable_operational")
    permanent = sum(1 for a in f_att if a.outcome_class == "permanent_configuration")
    capacity_def = sum(1 for a in f_att if a.outcome_code == "capacity_deferred" or a.worker_exit_class == "capacity_deferred")
    retries = sum(1 for a in f_att if (a.attempt_number or 1) > 1)

    durations = [
        int(r.duration_ms)
        for r in f_runs
        if r.status == "success" and r.duration_ms is not None and int(r.duration_ms) >= 0
    ]
    durations_sorted = sorted(durations)
    median_ms = int(statistics.median(durations_sorted)) if durations_sorted else None
    p95_ms = durations_sorted[min(len(durations_sorted) - 1, int(math.ceil(0.95 * len(durations_sorted))) - 1)] if durations_sorted else None

    exp_avail = sum(1 for r in f_runs if r.status == "success" and (getattr(r, "explanation_status", None) == "available" or r.heatmap_path))
    exp_unavail = sum(1 for r in f_runs if r.status == "success" and not (getattr(r, "explanation_status", None) == "available" or r.heatmap_path))

    cap = worker_capacity_snapshot()
    env_mode = str(cap.get("environment_mode") or "local_machine_dependent")

    return {
        "logical_decisions_completed": completed,
        "logical_decisions_failed": failed,
        "observed_decision_success_rate_pct": _round_opt(observed_rate, 2),
        "observed_decision_denominator": denom,
        "total_execution_attempts": len(f_att),
        "attempt_history_available": len(attempts) > 0,
        "retry_attempts": retries,
        "recoverable_failures": recoverable,
        "permanent_failures": permanent,
        "capacity_deferrals": capacity_def,
        "missed_eligible_decisions": int(bot.missed_decisions_count or 0),
        "median_duration_ms": median_ms,
        "p95_duration_ms": p95_ms,
        "duration_sample_count": len(durations_sorted),
        "explanation_available_count": exp_avail,
        "explanation_unavailable_count": exp_unavail,
        "last_successful_decision_at": bot.last_inference_at.isoformat() if bot.last_inference_at else None,
        "last_settlement_at": bot.last_settlement_at.isoformat() if bot.last_settlement_at else None,
        "data_freshness_state": bot.last_execution_state or "unknown",
        "environment_mode": env_mode,
        "availability_note": (
            "Local runtime: scheduled execution runs only while this local machine and backend service remain online. "
            "Exchange closures and deliberate pauses are not downtime; pre-D5 attempt history is unavailable."
            if env_mode == "local_machine_dependent"
            else "Cloud-managed scheduling environment. Exchange closures and deliberate pauses are not downtime; pre-D5 attempt history is unavailable."
        ),
    }


# ---------------------------------------------------------------------------
# 5. Historical research provenance comparison (Section 10)
# ---------------------------------------------------------------------------


def _compute_research_comparison(owner_id: str, bot: Bot) -> Dict[str, Any]:
    bt_id = getattr(bot, "source_backtest_run_id", None)
    if not bt_id:
        return {
            "available": False,
            "source_backtest_run_id": None,
            "source_model_id": getattr(bot, "source_model_id", None),
            "source_training_run_id": getattr(bot, "source_training_run_id", None),
            "model_checksum_prefix": (bot.model_checksum[:12] if getattr(bot, "model_checksum", None) else None),
            "comparison_status": "no_linked_backtest",
            "note": "No informing historical backtest was linked when this bot was deployed.",
        }

    try:
        report = policy_compatibility.assess_backtest_compatibility(
            owner_id,
            backtest_run_id=bt_id,
            deploy_config={
                "symbol": bot.symbol,
                "timeframe": bot.timeframe or "1d",
                "position_policy": getattr(bot, "position_policy", None) or "single_position_per_symbol",
                "starting_capital": float(bot.starting_capital),
                "position_size_pct": float(bot.position_size_pct),
                "max_concurrent_positions": int(getattr(bot, "max_concurrent_positions", None) or 1),
                "max_gross_exposure_pct": float(getattr(bot, "max_gross_exposure_pct", None) or 100.0),
                "max_positions_per_symbol": getattr(bot, "max_positions_per_symbol", None),
                "confidence_threshold": float(bot.confidence_threshold),
                "tp_pct": bot.tp_pct,
                "sl_pct": bot.sl_pct,
                "horizon_days": int(bot.horizon_days),
                "commission_pct": float(bot.commission_pct),
                "slippage_pct": float(bot.slippage_pct),
                "price_adjustment": getattr(bot, "price_adjustment", None),
            },
        )
    except Exception as exc:
        return {
            "available": False,
            "source_backtest_run_id": bt_id,
            "source_model_id": getattr(bot, "source_model_id", None),
            "source_training_run_id": getattr(bot, "source_training_run_id", None),
            "model_checksum_prefix": (bot.model_checksum[:12] if getattr(bot, "model_checksum", None) else None),
            "comparison_status": "unavailable",
            "note": f"Linked historical backtest could not be verified: {exc}",
        }

    dims = report.get("dimensions") or []
    diffs = [d for d in dims if d.get("status") not in ("exact_match",)]
    aligned = len(diffs) == 0 and report.get("overall_status") == "compatible"

    return {
        "available": True,
        "source_backtest_run_id": bt_id,
        "source_model_id": getattr(bot, "source_model_id", None),
        "source_training_run_id": getattr(bot, "source_training_run_id", None),
        "model_checksum_prefix": (bot.model_checksum[:12] if getattr(bot, "model_checksum", None) else None),
        "comparison_status": "methodologically_aligned" if aligned else "contextual_reference_only",
        "overall_compatibility": report.get("overall_status"),
        "material_differences": [
            {
                "dimension": d.get("label") or d.get("key"),
                "backtest_value": d.get("backtest_value"),
                "deploy_value": d.get("deploy_value"),
                "detail": d.get("detail"),
            }
            for d in diffs
        ],
        "note": (
            "Deployed configuration matches the linked historical backtest specification; remember that historical "
            "backtest horizon length and market regime still differ from live paper deployment."
            if aligned
            else "Material configuration differences exist between the linked historical backtest and this live "
            "deployment. Treat historical research as contextual reference only, not an equivalent benchmark."
        ),
    }


# ---------------------------------------------------------------------------
# 6. Public Individual-Bot Analytics Entrypoint
# ---------------------------------------------------------------------------


def compute_bot_analytics(
    db: Session,
    owner_id: str,
    bot: Bot,
    *,
    period: str = "ALL",
    now_utc: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Full 4-domain analytical payload for one bot (works for active, paused, closing, closed, archived)."""
    now = _utc(now_utc) or datetime.now(timezone.utc)
    norm_period, cutoff = _period_cutoff(period, now)
    ccy = paper_wallet.bot_currency_of(bot)
    ls = (bot.lifecycle_state or "active").lower()
    is_closed_returned = (ls in ("closed", "archived")) and (bot.final_capital_returned_at is not None)

    snaps = (
        db.query(BotEquitySnapshot)
        .filter(BotEquitySnapshot.bot_id == bot.id)
        .order_by(BotEquitySnapshot.as_of.asc(), BotEquitySnapshot.id.asc())
        .all()
    )
    trades = (
        db.query(BotTrade)
        .filter(BotTrade.bot_id == bot.id)
        .order_by(BotTrade.entry_date.asc(), BotTrade.created_at.asc())
        .all()
    )
    runs = (
        db.query(BotRun)
        .filter(BotRun.bot_id == bot.id)
        .order_by(BotRun.run_at.asc())
        .all()
    )
    attempts = (
        db.query(BotExecutionAttempt)
        .filter(BotExecutionAttempt.bot_id == bot.id)
        .order_by(BotExecutionAttempt.started_at.asc())
        .all()
    )
    ledger_flows = (
        db.query(PaperWalletLedgerEntry)
        .filter(
            PaperWalletLedgerEntry.user_id == owner_id,
            PaperWalletLedgerEntry.bot_id == bot.id,
            PaperWalletLedgerEntry.event_type.in_(_BOT_FLOW_EVENTS),
        )
        .order_by(PaperWalletLedgerEntry.effective_at.asc(), PaperWalletLedgerEntry.id.asc())
        .all()
    )

    # Read-only portfolio state from persisted records (never triggers external yfinance calls!)
    st = paper_engine.portfolio_state(db, bot, None)
    latest_snap = snaps[-1] if snaps else None

    valuation_quality = "valid_current"
    valuation_as_of: Optional[str] = None
    open_mv = st.open_market_value
    unreal = st.unrealized_pnl
    cur_eq = st.current_equity

    if is_closed_returned:
        valuation_quality = "closed_final_settled"
        valuation_as_of = (_utc(bot.final_capital_returned_at) or now).isoformat()
        open_mv = 0.0
        unreal = 0.0
        cur_eq = 0.0
    elif st.open_positions_count > 0:
        if latest_snap is not None and latest_snap.open_market_value is not None:
            open_mv = float(latest_snap.open_market_value)
            unreal = open_mv - st.invested_cost_open
            cur_eq = st.current_cash + open_mv
            snap_ts = _utc(latest_snap.as_of)
            valuation_as_of = snap_ts.isoformat() if snap_ts else None
            age_h = ((now - snap_ts).total_seconds() / 3600.0) if snap_ts else 9999.0
            valuation_quality = "stale_last_known" if age_h > 96.0 else "last_known_snapshot"
        else:
            valuation_quality = "legacy_incomplete_open_valuation"
            valuation_as_of = latest_snap.as_of.isoformat() if latest_snap and latest_snap.as_of else None
    else:
        valuation_as_of = (latest_snap.as_of.isoformat() if latest_snap and latest_snap.as_of else now.isoformat())

    # Wallet reconciliation check (read-only)
    try:
        rec = paper_wallet.get_account_summary(db, owner_id).get("reconciliation") or {}
        if rec.get("reconciled") is False:
            valuation_quality = "accounting_reconciliation_error"
    except Exception:
        pass

    lifetime_net_trading_pnl = st.realized_pnl + unreal
    flow_tuples = [
        (_utc(e.effective_at) or now, paper_wallet.from_minor(int(e.bot_delta_minor)), e.event_type)
        for e in ledger_flows
    ]

    ret_block = _compute_return_and_series(
        starting_capital=float(bot.starting_capital),
        additional_contributed=st.additional_capital_contributed,
        capital_returned=st.capital_returned,
        current_owned_equity=cur_eq,
        lifetime_net_trading_pnl=lifetime_net_trading_pnl,
        snapshots=snaps,
        trades=trades,
        flow_events=flow_tuples,
        cutoff=cutoff,
        is_closed_returned=is_closed_returned,
        valuation_quality=valuation_quality,
        created_at=bot.created_at,
        now=now,
    )

    trade_period = _compute_trade_analytics(trades, cutoff=cutoff)
    trade_lifetime = _compute_trade_analytics(trades, cutoff=None)
    sci = _compute_scientific_analytics(
        runs, trades, missed_decisions_count=int(bot.missed_decisions_count or 0), cutoff=cutoff
    )
    ops = _compute_operational_analytics(bot, runs, attempts, cutoff=cutoff, now=now)
    research = _compute_research_comparison(owner_id, bot)

    latest_run = runs[-1] if runs else None
    derived = derive_bot_status(bot, now_utc=now, latest_run=latest_run)
    op_cond = derive_operational_condition(
        bot, now_utc=now, latest_run=latest_run, open_positions_count=st.open_positions_count
    )

    return {
        "schema": "bot_analytics.v1",
        "as_of": now.isoformat(),
        "period": norm_period,
        "bot_id": bot.id,
        "name": bot.name or bot.symbol,
        "symbol": bot.symbol,
        "currency": ccy,
        "lifecycle_state": ls,
        "derived_status": derived,
        "operational_condition": op_cond,
        "is_closed_returned": is_closed_returned,
        "legacy_notes": [
            n
            for n in (
                "Pre-D3 legacy bot (single-position engine)." if paper_engine.engine_version_of(bot) != paper_engine.ENGINE_VERSION_V2 else None,
                "Pre-D4 legacy funding source (allocated prior to paper wallet)." if getattr(bot, "funding_source", None) != "paper_wallet" else None,
                "Pre-D5 execution attempt history unavailable." if len(attempts) == 0 and len(runs) > 0 else None,
            )
            if n
        ],
        "portfolio": {
            "starting_capital": round(float(bot.starting_capital), 4),
            "additional_capital_contributed": round(st.additional_capital_contributed, 4),
            "capital_returned": round(st.capital_returned, 4),
            "net_contributed_capital": round(st.net_contributed_capital, 4),
            "cash_balance": 0.0 if is_closed_returned else round(st.current_cash, 4),
            "reserved_cash": 0.0 if is_closed_returned else round(st.reserved_cash, 4),
            "available_cash": 0.0 if is_closed_returned else round(st.available_cash, 4),
            "open_market_value": round(open_mv, 4),
            "current_owned_equity": round(cur_eq, 4),
            "realized_pnl": round(st.realized_pnl, 4),
            "unrealized_pnl": round(unreal, 4),
            "total_net_trading_pnl": round(lifetime_net_trading_pnl, 4),
            "gross_exposure_pct": 0.0 if is_closed_returned else round((open_mv / cur_eq * 100.0) if cur_eq > 1e-6 else 0.0, 2),
            "valuation_quality": valuation_quality,
            "valuation_as_of": valuation_as_of,
            "open_positions_count": st.open_positions_count,
            "pending_entries_count": st.pending_entries_count,
        },
        "performance": {
            "return_pct": ret_block["return_pct"],
            "return_methodology": ret_block["return_methodology"],
            "drawdown": ret_block["drawdown"],
            "equity_series": ret_block["series"],
            "total_snapshot_count": ret_block["total_snapshot_count"],
            "flow_annotations": ret_block["flow_annotations"],
        },
        "trading": {
            "period": trade_period,
            "lifetime": trade_lifetime,
        },
        "scientific": sci,
        "operational": ops,
        "research_comparison": research,
    }


# ---------------------------------------------------------------------------
# 6b. Consolidated Fleet Historical Performance Series (Requirement 3 / Section 11.4)
# ---------------------------------------------------------------------------


def _downsample_preserving_extrema(points: List[Dict[str, Any]], max_points: int = 365) -> List[Dict[str, Any]]:
    """Visually downsample a long series while preserving first, last, and min/max extrema."""
    n = len(points)
    if n <= max_points:
        return points
    keep = {0, n - 1}
    # Preserve global min/max on cumulative_trading_pnl and total_account_equity / active_fleet_equity
    for key in ("cumulative_trading_pnl", "total_account_equity", "active_fleet_equity"):
        valid = [(i, p[key]) for i, p in enumerate(points) if p.get(key) is not None]
        if valid:
            keep.add(min(valid, key=lambda x: x[1])[0])
            keep.add(max(valid, key=lambda x: x[1])[0])
    step = max(1, n // max(1, max_points - len(keep)))
    for i in range(0, n, step):
        keep.add(i)
    return [points[i] for i in sorted(keep)]


def _compute_fleet_historical_series(
    *,
    ccy: str,
    ccy_bots: List[Bot],
    snaps_by_bot: Dict[str, List[BotEquitySnapshot]],
    final_pnl_by_bot: Dict[str, float],
    ccy_ledger: List[PaperWalletLedgerEntry],
    cutoff: Optional[datetime],
    now: datetime,
) -> Dict[str, Any]:
    """Build an authoritative, currency-scoped consolidated Fleet & Paper Account historical series.

    Rules enforced:
    - Chronological union of persisted bot snapshots, final closure returns, and external wallet flows.
    - Never counts a bot before its deployment start; never double-counts returned closed-bot capital.
    - Preserves closed-bot lifetime realised trading P&L in consolidated cumulative trading P&L.
    - Bounded carry-forward (<= 72h); active bots beyond the bound mark a point ``incomplete`` with
      ``None`` equity rather than substituting zero or carrying forward indefinitely.
    - Never averages individual bot returns; computes drawdown & return from consolidated series.
    """
    has_wallet_ledger = len(ccy_ledger) > 0
    ordered_ledger = sorted(ccy_ledger, key=lambda e: (_utc(e.effective_at) or now, e.id))
    ext_flows = [
        (_utc(e.effective_at) or now, paper_wallet.from_minor(int(e.wallet_delta_minor)), e.event_type)
        for e in ordered_ledger
        if e.event_type in paper_wallet.EXTERNAL_FLOW_EVENTS
    ]

    # Prepare per-bot chronological snapshot index and lifecycle bounds
    bot_meta: List[Dict[str, Any]] = []
    timeline_set: set[datetime] = set()

    for b in ccy_bots:
        ls = (b.lifecycle_state or "active").lower()
        is_closed_ret = (ls in ("closed", "archived")) and (b.final_capital_returned_at is not None)
        close_ts = _utc(b.final_capital_returned_at) if is_closed_ret else None
        snaps = sorted(
            [s for s in snaps_by_bot.get(b.id, []) if _utc(s.as_of) is not None and s.total_equity is not None],
            key=lambda s: (_utc(s.as_of) or now, s.id),
        )
        snap_times = [_utc(s.as_of) or now for s in snaps]
        for st in snap_times:
            timeline_set.add(st)
        if close_ts is not None:
            timeline_set.add(close_ts)

        created_ts = _utc(b.created_at)
        first_snap_ts = snap_times[0] if snap_times else None
        # Bot exists once created or once its first snapshot is recorded
        if first_snap_ts is not None and created_ts is not None:
            start_ts = min(first_snap_ts, created_ts)
        else:
            start_ts = first_snap_ts or created_ts or now

        bot_meta.append(
            {
                "bot": b,
                "start_ts": start_ts,
                "close_ts": close_ts,
                "snaps": snaps,
                "snap_times": snap_times,
                "final_pnl": float(final_pnl_by_bot.get(b.id, 0.0)),
            }
        )

    for ft, _, _ in ext_flows:
        timeline_set.add(ft)

    timeline = sorted(timeline_set)
    if not timeline:
        return {
            "currency": ccy,
            "carry_forward_max_hours": _FLEET_CARRY_FORWARD_MAX_HOURS,
            "has_wallet_ledger": has_wallet_ledger,
            "series": [],
            "total_points": 0,
            "completeness_summary": {
                "complete_points": 0,
                "partial_carry_forward_points": 0,
                "incomplete_points": 0,
                "status": "unavailable",
            },
            "drawdown": {
                "current_drawdown_pct": None,
                "period_max_drawdown_pct": None,
                "lifetime_max_drawdown_pct": None,
                "series_basis": "unavailable",
                "unavailable_reason": "No persisted valuation snapshots exist in this currency compartment.",
            },
            "account_flow_annotations": [],
        }

    max_cf_secs = _FLEET_CARRY_FORWARD_MAX_HOURS * 3600.0
    # Advance pointers monotonically across timeline
    ledger_ptr = 0
    running_wallet_minor = 0
    running_ext_contrib_minor = 0
    bot_ptrs = [0] * len(bot_meta)

    full_points: List[Dict[str, Any]] = []
    complete_cnt = 0
    partial_cnt = 0
    incomplete_cnt = 0

    for ts in timeline:
        # Advance wallet ledger up to and including ts
        while ledger_ptr < len(ordered_ledger):
            e = ordered_ledger[ledger_ptr]
            e_ts = _utc(e.effective_at) or now
            if e_ts > ts:
                break
            running_wallet_minor += int(e.wallet_delta_minor)
            if e.event_type in paper_wallet.EXTERNAL_FLOW_EVENTS:
                running_ext_contrib_minor += int(e.wallet_delta_minor)
            ledger_ptr += 1

        wallet_cash_at_ts = paper_wallet.from_minor(running_wallet_minor) if has_wallet_ledger else None
        ext_contrib_at_ts = paper_wallet.from_minor(running_ext_contrib_minor) if has_wallet_ledger else None

        active_eq_sum = 0.0
        cum_pnl_sum = 0.0
        active_bot_count = 0
        observed_bots = 0
        carried_forward_bots = 0
        missing_bots = 0

        for idx, bm in enumerate(bot_meta):
            if ts < bm["start_ts"]:
                continue

            # Advance bot snapshot pointer to latest snapshot <= ts
            snap_times = bm["snap_times"]
            snaps = bm["snaps"]
            p = bot_ptrs[idx]
            while p + 1 < len(snap_times) and snap_times[p + 1] <= ts:
                p += 1
            bot_ptrs[idx] = p

            # Closed & capital returned on or before ts: owned equity = 0, lifetime realised P&L retained!
            if bm["close_ts"] is not None and ts >= bm["close_ts"]:
                cum_pnl_sum += bm["final_pnl"]
                continue

            active_bot_count += 1
            if not snaps or snap_times[p] > ts:
                # Active bot existed at ts but has no snapshot on or before ts -> explicitly missing!
                missing_bots += 1
                continue

            latest_s = snaps[p]
            latest_ts = snap_times[p]
            gap_secs = (ts - latest_ts).total_seconds()
            if gap_secs <= 1e-6:
                observed_bots += 1
            elif gap_secs <= max_cf_secs:
                carried_forward_bots += 1
            else:
                missing_bots += 1
                continue

            active_eq_sum += float(latest_s.total_equity)
            s_real = float(latest_s.realized_pnl or 0.0)
            s_unreal = float(latest_s.unrealized_pnl or 0.0)
            cum_pnl_sum += s_real + s_unreal

        if missing_bots > 0:
            completeness = "incomplete"
            incomplete_cnt += 1
            out_active_eq: Optional[float] = None
            out_total_eq: Optional[float] = None
            out_cum_pnl: Optional[float] = None
        else:
            if carried_forward_bots > 0:
                completeness = "partial_carry_forward"
                partial_cnt += 1
            else:
                completeness = "complete"
                complete_cnt += 1
            out_active_eq = round(active_eq_sum, 4)
            out_total_eq = round(wallet_cash_at_ts + active_eq_sum, 4) if wallet_cash_at_ts is not None else None
            out_cum_pnl = round(cum_pnl_sum, 4)

        full_points.append(
            {
                "as_of": ts.isoformat(),
                "total_account_equity": out_total_eq,
                "active_fleet_equity": out_active_eq,
                "unallocated_wallet_cash": round(wallet_cash_at_ts, 4) if wallet_cash_at_ts is not None else None,
                "cumulative_trading_pnl": out_cum_pnl,
                "external_net_contributions": round(ext_contrib_at_ts, 4) if ext_contrib_at_ts is not None else None,
                "completeness": completeness,
                "active_bot_count": active_bot_count,
                "observed_bots": observed_bots,
                "carried_forward_bots": carried_forward_bots,
                "missing_bots": missing_bots,
            }
        )

    # Consolidated drawdown computed strictly on full-resolution series BEFORE visual downsampling.
    # Use total_account_equity when wallet ledger exists and there are no mid-life external flows
    # (internal wallet <-> bot moves cancel out cleanly!). If mid-life external funding/withdrawals
    # occurred, refuse raw unadjusted equity drawdown so withdrawals never mimic trading losses.
    has_mid_life_ext_flows = len(ext_flows) > 1
    dd_basis = "unavailable"
    dd_reason: Optional[str] = None
    lifetime_mdd: Optional[float] = None
    period_mdd: Optional[float] = None
    cur_dd: Optional[float] = None

    def _fleet_dd(pts: List[Dict[str, Any]], key: str) -> Tuple[Optional[float], Optional[float], Optional[str]]:
        vals = [
            float(p[key])
            for p in pts
            if p["completeness"] in ("complete", "partial_carry_forward")
            and p.get(key) is not None
            and float(p[key]) > 0
        ]
        if len(vals) < 2:
            return None, None, "Requires at least two complete consolidated valuation points."
        peak = vals[0]
        mdd = 0.0
        curr = 0.0
        for v in vals:
            if v > peak:
                peak = v
            d = (v / peak) - 1.0 if peak > 0 else 0.0
            if d < mdd:
                mdd = d
            curr = d
        return round(mdd * 100.0, 4), round(curr * 100.0, 4), None

    period_full = (
        [p for p in full_points if (_utc(datetime.fromisoformat(p["as_of"])) or now) >= cutoff]
        if cutoff is not None
        else full_points
    )

    if has_wallet_ledger:
        if has_mid_life_ext_flows:
            dd_basis = "unavailable"
            dd_reason = "Multiple external virtual funding/withdrawal flows prevent exact unadjusted account drawdown."
        else:
            dd_basis = "total_account_equity" if partial_cnt == 0 else "total_account_equity_bounded_cf"
            lifetime_mdd, cur_dd, dd_reason = _fleet_dd(full_points, "total_account_equity")
            period_mdd, _, _ = _fleet_dd(period_full, "total_account_equity")
    else:
        # Legacy pre-D4 account without wallet ledger: use active_fleet_equity only when single-bot/no-flow
        dd_basis = "active_fleet_equity_legacy"
        lifetime_mdd, cur_dd, dd_reason = _fleet_dd(full_points, "active_fleet_equity")
        period_mdd, _, _ = _fleet_dd(period_full, "active_fleet_equity")

    overall_status = (
        "complete"
        if incomplete_cnt == 0 and partial_cnt == 0
        else ("partial_carry_forward" if incomplete_cnt == 0 else "partially_incomplete")
    )

    annotations = [
        {"as_of": ft.isoformat(), "event_type": etype, "amount": round(famt, 4)}
        for (ft, famt, etype) in ext_flows
        if cutoff is None or ft >= cutoff
    ]

    return {
        "currency": ccy,
        "carry_forward_max_hours": _FLEET_CARRY_FORWARD_MAX_HOURS,
        "has_wallet_ledger": has_wallet_ledger,
        "series": _downsample_preserving_extrema(period_full, max_points=365),
        "total_points": len(full_points),
        "completeness_summary": {
            "complete_points": complete_cnt,
            "partial_carry_forward_points": partial_cnt,
            "incomplete_points": incomplete_cnt,
            "status": overall_status,
        },
        "drawdown": {
            "current_drawdown_pct": cur_dd,
            "period_max_drawdown_pct": period_mdd,
            "lifetime_max_drawdown_pct": lifetime_mdd,
            "series_basis": dd_basis,
            "unavailable_reason": dd_reason,
        },
        "account_flow_annotations": annotations,
    }


# ---------------------------------------------------------------------------
# 7. Public Fleet & Total Paper Account Analytics Entrypoint (Section 11)
# ---------------------------------------------------------------------------


def compute_fleet_analytics(
    db: Session,
    owner_id: str,
    *,
    period: str = "ALL",
    currency: Optional[str] = None,
    now_utc: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Consolidated, currency-separated Fleet & Total Paper Account analytics (zero per-bot fan-out)."""
    now = _utc(now_utc) or datetime.now(timezone.utc)
    norm_period, cutoff = _period_cutoff(period, now)

    wallet_summary = paper_wallet.get_account_summary(db, owner_id)
    comp_by_ccy = {c["currency"]: c for c in (wallet_summary.get("compartments") or [])}

    bots = (
        db.query(Bot)
        .filter(bot_scope_clause(owner_id))
        .order_by(Bot.created_at.desc())
        .all()
    )
    bot_ids = [b.id for b in bots]

    # Batched reads across all account bots (zero N+1 queries)
    snaps_by_bot: Dict[str, List[BotEquitySnapshot]] = {bid: [] for bid in bot_ids}
    trades_by_bot: Dict[str, List[BotTrade]] = {bid: [] for bid in bot_ids}
    runs_by_bot: Dict[str, List[BotRun]] = {bid: [] for bid in bot_ids}
    attempts_by_bot: Dict[str, List[BotExecutionAttempt]] = {bid: [] for bid in bot_ids}

    if bot_ids:
        for s in (
            db.query(BotEquitySnapshot)
            .filter(BotEquitySnapshot.bot_id.in_(bot_ids))
            .order_by(BotEquitySnapshot.as_of.asc(), BotEquitySnapshot.id.asc())
            .all()
        ):
            snaps_by_bot[s.bot_id].append(s)
        for t in (
            db.query(BotTrade)
            .filter(BotTrade.bot_id.in_(bot_ids))
            .order_by(BotTrade.entry_date.asc(), BotTrade.created_at.asc())
            .all()
        ):
            trades_by_bot[t.bot_id].append(t)
        for r in (
            db.query(BotRun)
            .filter(BotRun.bot_id.in_(bot_ids))
            .order_by(BotRun.run_at.asc())
            .all()
        ):
            runs_by_bot[r.bot_id].append(r)
        for a in (
            db.query(BotExecutionAttempt)
            .filter(BotExecutionAttempt.bot_id.in_(bot_ids))
            .order_by(BotExecutionAttempt.started_at.asc())
            .all()
        ):
            attempts_by_bot[a.bot_id].append(a)

    all_ledger = (
        db.query(PaperWalletLedgerEntry)
        .filter(PaperWalletLedgerEntry.user_id == owner_id)
        .order_by(PaperWalletLedgerEntry.effective_at.asc(), PaperWalletLedgerEntry.id.asc())
        .all()
    )
    ledger_by_bot: Dict[str, List[PaperWalletLedgerEntry]] = {}
    ext_flows_by_ccy: Dict[str, List[Tuple[datetime, float, str]]] = {}
    for e in all_ledger:
        if e.bot_id and e.event_type in _BOT_FLOW_EVENTS:
            ledger_by_bot.setdefault(e.bot_id, []).append(e)
        if e.event_type in paper_wallet.EXTERNAL_FLOW_EVENTS:
            ext_flows_by_ccy.setdefault(e.currency, []).append(
                (_utc(e.effective_at) or now, paper_wallet.from_minor(int(e.wallet_delta_minor)), e.event_type)
            )

    available_currencies = sorted(
        set(comp_by_ccy.keys()) | {paper_wallet.bot_currency_of(b) for b in bots}
    ) or [paper_wallet.DEFAULT_WALLET_CURRENCY]

    selected_ccy = (
        currency.strip().upper()
        if currency and currency.strip().upper() in available_currencies
        else (wallet_summary.get("primary_currency") or available_currencies[0])
    )
    multicurrency = len(available_currencies) > 1

    ccy_bots = [b for b in bots if paper_wallet.bot_currency_of(b) == selected_ccy]
    comp = comp_by_ccy.get(selected_ccy) or {}

    unallocated_wallet_cash = float(comp.get("unallocated_cash") or 0.0)
    external_net_contrib = float(comp.get("external_net_contributions") or 0.0)

    # Scope accumulations for the selected currency compartment
    active_bot_equity = 0.0
    active_allocated_capital = 0.0
    active_bot_cash = 0.0
    active_reserved_cash = 0.0
    active_invested_mv = 0.0
    active_net_trading_pnl = 0.0

    all_bots_lifetime_realized = 0.0
    all_bots_open_unrealized = 0.0
    final_pnl_by_bot: Dict[str, float] = {}
    all_trades_ccy: List[BotTrade] = []
    all_runs_ccy: List[BotRun] = []
    all_attempts_ccy: List[BotExecutionAttempt] = []
    total_missed_ccy = 0

    comparison_rows: List[Dict[str, Any]] = []
    concentration_by_bot: List[Dict[str, Any]] = []
    instrument_buckets: Dict[str, Dict[str, Any]] = {}

    for b in ccy_bots:
        ls = (b.lifecycle_state or "active").lower()
        is_closed_returned = (ls in ("closed", "archived")) and (b.final_capital_returned_at is not None)
        is_active_scope = ls in ("active", "paused", "expired", "closing")

        b_snaps = snaps_by_bot.get(b.id, [])
        b_trades = trades_by_bot.get(b.id, [])
        b_runs = runs_by_bot.get(b.id, [])
        b_att = attempts_by_bot.get(b.id, [])
        b_flows = [
            (_utc(e.effective_at) or now, paper_wallet.from_minor(int(e.bot_delta_minor)), e.event_type)
            for e in ledger_by_bot.get(b.id, [])
        ]

        all_trades_ccy.extend(b_trades)
        all_runs_ccy.extend(b_runs)
        all_attempts_ccy.extend(b_att)
        total_missed_ccy += int(b.missed_decisions_count or 0)

        st = paper_engine.portfolio_state(db, b, None)
        latest_snap = b_snaps[-1] if b_snaps else None

        if is_closed_returned:
            open_mv = 0.0
            unreal = 0.0
            owned_eq = 0.0
            owned_cash = 0.0
            owned_res = 0.0
            val_qual = "closed_final_settled"
        elif st.open_positions_count > 0 and latest_snap is not None and latest_snap.open_market_value is not None:
            open_mv = float(latest_snap.open_market_value)
            unreal = open_mv - st.invested_cost_open
            owned_eq = st.current_cash + open_mv
            owned_cash = st.current_cash
            owned_res = st.reserved_cash
            val_qual = "last_known_snapshot"
        else:
            open_mv = st.open_market_value
            unreal = st.unrealized_pnl
            owned_eq = st.current_equity
            owned_cash = st.current_cash
            owned_res = st.reserved_cash
            val_qual = "stale_last_known" if st.valuation_stale else "valid_current"

        lifetime_pnl = st.realized_pnl + unreal
        final_pnl_by_bot[b.id] = lifetime_pnl
        all_bots_lifetime_realized += st.realized_pnl
        all_bots_open_unrealized += unreal

        if is_active_scope and not is_closed_returned:
            active_bot_equity += owned_eq
            active_allocated_capital += max(0.0, st.net_contributed_capital)
            active_bot_cash += owned_cash
            active_reserved_cash += owned_res
            active_invested_mv += open_mv
            active_net_trading_pnl += lifetime_pnl

            concentration_by_bot.append(
                {
                    "bot_id": b.id,
                    "name": b.name or b.symbol,
                    "symbol": b.symbol,
                    "lifecycle_state": ls,
                    "allocated_capital": round(max(0.0, st.net_contributed_capital), 4),
                    "current_equity": round(owned_eq, 4),
                    "invested_market_value": round(open_mv, 4),
                    "cash_balance": round(owned_cash, 4),
                    "reserved_cash": round(owned_res, 4),
                }
            )
            sym = (b.symbol or "UNKNOWN").upper()
            ib = instrument_buckets.setdefault(
                sym,
                {
                    "symbol": sym,
                    "bot_count": 0,
                    "bot_ids": [],
                    "allocated_capital": 0.0,
                    "current_equity": 0.0,
                    "invested_market_value": 0.0,
                },
            )
            ib["bot_count"] += 1
            ib["bot_ids"].append(b.id)
            ib["allocated_capital"] += max(0.0, st.net_contributed_capital)
            ib["current_equity"] += owned_eq
            ib["invested_market_value"] += open_mv

        b_ret = _compute_return_and_series(
            starting_capital=float(b.starting_capital),
            additional_contributed=st.additional_capital_contributed,
            capital_returned=st.capital_returned,
            current_owned_equity=owned_eq,
            lifetime_net_trading_pnl=lifetime_pnl,
            snapshots=b_snaps,
            trades=b_trades,
            flow_events=b_flows,
            cutoff=cutoff,
            is_closed_returned=is_closed_returned,
            valuation_quality=val_qual,
            created_at=b.created_at,
            now=now,
        )
        b_trade_stats = _compute_trade_analytics(b_trades, cutoff=cutoff)
        latest_run = b_runs[-1] if b_runs else None
        last_ok = next((r for r in reversed(b_runs) if r.status == "success"), None)
        derived = derive_bot_status(b, now_utc=now, latest_run=latest_run)
        op_cond = derive_operational_condition(
            b, now_utc=now, latest_run=latest_run, open_positions_count=st.open_positions_count
        )

        comparison_rows.append(
            {
                "bot_id": b.id,
                "name": b.name or b.symbol,
                "symbol": b.symbol,
                "currency": selected_ccy,
                "lifecycle_state": ls,
                "derived_status": derived,
                "operational_condition": op_cond,
                "allocated_capital": 0.0 if is_closed_returned else round(max(0.0, st.net_contributed_capital), 4),
                "current_equity": round(owned_eq, 4),
                "net_trading_pnl": round(lifetime_pnl, 4),
                "realized_pnl": round(st.realized_pnl, 4),
                "unrealized_pnl": round(unreal, 4),
                "return_pct": b_ret["return_pct"],
                "return_methodology": b_ret["return_methodology"]["methodology"],
                "closed_trades": b_trade_stats["closed_trades"],
                "has_trade_evidence": b_trade_stats["closed_trades"] > 0 or st.open_positions_count > 0,
                "win_rate": b_trade_stats["win_rate"],
                "profit_factor": b_trade_stats["profit_factor"],
                "max_drawdown_pct": b_ret["drawdown"]["period_max_drawdown_pct"] if cutoff else b_ret["drawdown"]["lifetime_max_drawdown_pct"],
                "open_positions_count": st.open_positions_count,
                "last_valid_prediction_at": (last_ok.run_finished_at or last_ok.run_at).isoformat() if last_ok else None,
                "last_signal": last_ok.signal if last_ok else None,
            }
        )

    # Total paper account scope (internal wallet <-> bot moves produce 0 account return & 0 account P&L!)
    total_account_equity = unallocated_wallet_cash + active_bot_equity
    account_lifetime_trading_pnl = all_bots_lifetime_realized + all_bots_open_unrealized
    ext_flows = ext_flows_by_ccy.get(selected_ccy, [])

    # Account-level aggregate return (never arithmetic average of bot percentages!)
    account_return_pct: Optional[float] = None
    account_return_method = "unavailable"
    account_return_reason: Optional[str] = None
    if external_net_contrib > 1e-6:
        if len(ext_flows) <= 1:
            account_return_pct = (account_lifetime_trading_pnl / external_net_contrib) * 100.0
            account_return_method = "simple_account_external_basis"
        else:
            # Modified Dietz over external virtual funding/withdrawal timestamps only
            t_start = ext_flows[0][0]
            total_s = (now - t_start).total_seconds()
            if total_s > 60:
                v0 = ext_flows[0][1]
                mid = ext_flows[1:]
                w_sum = sum(((total_s - max(0.0, min(total_s, (ft - t_start).total_seconds()))) / total_s) * fa for ft, fa, _ in mid)
                denom = v0 + w_sum
                if denom > 1e-6:
                    account_return_pct = (account_lifetime_trading_pnl / denom) * 100.0
                    account_return_method = "modified_dietz_account_estimated"
                else:
                    account_return_reason = "Weighted external capital base is zero or negative."
            else:
                account_return_pct = (account_lifetime_trading_pnl / external_net_contrib) * 100.0
                account_return_method = "simple_account_external_basis"
    elif active_allocated_capital > 1e-6:
        # Legacy pre-D4 bots without explicit wallet funding ledger entries
        account_return_pct = (account_lifetime_trading_pnl / active_allocated_capital) * 100.0
        account_return_method = "legacy_allocated_capital_ratio"
        account_return_reason = "Legacy pre-D4 account without external wallet funding ledger entries."
    else:
        account_return_reason = "No positive capital basis established in this currency compartment."

    # Capital concentration percentages (relative to total_account_equity)
    for row in concentration_by_bot:
        row["share_of_account_pct"] = (
            round(row["current_equity"] / total_account_equity * 100.0, 2) if total_account_equity > 1e-6 else None
        )
    concentration_by_bot.sort(key=lambda x: x["current_equity"], reverse=True)

    concentration_by_instrument = []
    for ib in instrument_buckets.values():
        ib["allocated_capital"] = round(ib["allocated_capital"], 4)
        ib["current_equity"] = round(ib["current_equity"], 4)
        ib["invested_market_value"] = round(ib["invested_market_value"], 4)
        ib["share_of_account_pct"] = (
            round(ib["current_equity"] / total_account_equity * 100.0, 2) if total_account_equity > 1e-6 else None
        )
        ib["multi_bot_overlap"] = ib["bot_count"] > 1
        concentration_by_instrument.append(ib)
    concentration_by_instrument.sort(key=lambda x: x["current_equity"], reverse=True)

    # Aggregate closed-trade, scientific & operational summaries across the currency compartment
    agg_trades_period = _compute_trade_analytics(all_trades_ccy, cutoff=cutoff)
    agg_trades_lifetime = _compute_trade_analytics(all_trades_ccy, cutoff=None)
    agg_sci = _compute_scientific_analytics(
        all_runs_ccy, all_trades_ccy, missed_decisions_count=total_missed_ccy, cutoff=cutoff
    )

    f_runs = [r for r in all_runs_ccy if cutoff is None or (_utc(r.run_at) or now) >= cutoff]
    f_att = [a for a in all_attempts_ccy if cutoff is None or (_utc(a.started_at) or now) >= cutoff]
    op_completed = sum(1 for r in f_runs if r.status == "success")
    op_failed = sum(1 for r in f_runs if r.status == "error")
    op_denom = op_completed + op_failed
    durs = [int(r.duration_ms) for r in f_runs if r.status == "success" and r.duration_ms is not None and int(r.duration_ms) >= 0]
    cap = worker_capacity_snapshot()

    # Consolidated Fleet & Paper Account historical performance series (Requirement 3 / Section 11.4)
    ccy_ledger = [e for e in all_ledger if (e.currency or "").upper() == selected_ccy]
    historical_perf = _compute_fleet_historical_series(
        ccy=selected_ccy,
        ccy_bots=ccy_bots,
        snaps_by_bot=snaps_by_bot,
        final_pnl_by_bot=final_pnl_by_bot,
        ccy_ledger=ccy_ledger,
        cutoff=cutoff,
        now=now,
    )

    return {
        "schema": "fleet_analytics.v1",
        "as_of": now.isoformat(),
        "period": norm_period,
        "selected_currency": selected_ccy,
        "available_currencies": available_currencies,
        "multicurrency": multicurrency,
        "multicurrency_note": (
            "This account holds multiple currencies. Monetary totals are shown strictly per currency "
            "compartment; no unsupported cross-currency FX consolidation is fabricated."
            if multicurrency
            else None
        ),
        "reconciliation": wallet_summary.get("reconciliation") or {"reconciled": True, "discrepancies": []},
        "historical_performance": historical_perf,
        "scopes": {
            "total_paper_account": {
                "currency": selected_ccy,
                "account_equity": round(total_account_equity, 4),
                "unallocated_wallet_cash": round(unallocated_wallet_cash, 4),
                "active_bot_equity": round(active_bot_equity, 4),
                "external_net_contributions": round(external_net_contrib, 4),
                "lifetime_net_trading_pnl": round(account_lifetime_trading_pnl, 4),
                "lifetime_realized_pnl": round(all_bots_lifetime_realized, 4),
                "open_unrealized_pnl": round(all_bots_open_unrealized, 4),
                "return_pct": _round_opt(account_return_pct, 4),
                "return_methodology": account_return_method,
                "return_note": account_return_reason,
            },
            "active_fleet": {
                "currency": selected_ccy,
                "bot_count": sum(1 for b in ccy_bots if (b.lifecycle_state or "active").lower() in ("active", "paused", "expired", "closing")),
                "equity": round(active_bot_equity, 4),
                "allocated_capital": round(active_allocated_capital, 4),
                "bot_cash": round(active_bot_cash, 4),
                "reserved_cash": round(active_reserved_cash, 4),
                "invested_market_value": round(active_invested_mv, 4),
                "net_trading_pnl": round(active_net_trading_pnl, 4),
                "gross_exposure_pct": round((active_invested_mv / active_bot_equity * 100.0) if active_bot_equity > 1e-6 else 0.0, 2),
            },
            "all_deployed_including_closed": {
                "currency": selected_ccy,
                "total_bots": len(ccy_bots),
                "closed_or_archived_bots": sum(1 for b in ccy_bots if (b.lifecycle_state or "active").lower() in ("closed", "archived")),
                "lifetime_realized_pnl": round(all_bots_lifetime_realized, 4),
                "open_unrealized_pnl": round(all_bots_open_unrealized, 4),
                "lifetime_net_trading_pnl": round(account_lifetime_trading_pnl, 4),
                "retention_disclosure": (
                    "Archived and closed bots retain their lifetime trading P&L in historical account totals. "
                    "Permanently deleted bots remove their underlying bot rows from the database."
                ),
            },
        },
        "concentration": {
            "currency": selected_ccy,
            "idle_wallet_cash": round(unallocated_wallet_cash, 4),
            "idle_wallet_share_pct": round(unallocated_wallet_cash / total_account_equity * 100.0, 2) if total_account_equity > 1e-6 else None,
            "by_bot": concentration_by_bot,
            "by_instrument": concentration_by_instrument,
            "has_multi_bot_instrument_overlap": any(ib["multi_bot_overlap"] for ib in concentration_by_instrument),
        },
        "trading": {
            "period": agg_trades_period,
            "lifetime": agg_trades_lifetime,
        },
        "scientific": agg_sci,
        "operational": {
            "logical_decisions_completed": op_completed,
            "logical_decisions_failed": op_failed,
            "observed_decision_success_rate_pct": _round_opt((op_completed / op_denom * 100.0) if op_denom > 0 else None, 2),
            "observed_decision_denominator": op_denom,
            "total_execution_attempts": len(f_att),
            "recoverable_failures": sum(1 for a in f_att if a.outcome_class == "recoverable_operational"),
            "permanent_failures": sum(1 for a in f_att if a.outcome_class == "permanent_configuration"),
            "capacity_deferrals": sum(1 for a in f_att if a.outcome_code == "capacity_deferred" or a.worker_exit_class == "capacity_deferred"),
            "missed_eligible_decisions": total_missed_ccy,
            "median_duration_ms": int(statistics.median(durs)) if durs else None,
            "duration_sample_count": len(durs),
            "environment_mode": str(cap.get("environment_mode") or "local_machine_dependent"),
        },
        "bots": comparison_rows,
    }
