"""
Deterministic, versioned paper-trading engine for deployed bots on completed bars.

Supports two engine versions:
- ``paper_next_open_v1`` (legacy): Single position per bot, sized off realised cash,
  liquidation-basis mark-to-market. Retained untouched for historical v1 bots.
- ``paper_multi_lot_v2`` (D3 canonical): Supports both ``single_position_per_symbol`` and
  ``multiple_positions_per_symbol`` with exact BT-05 (``price_sim_v2``) mathematical parity:
  * Each qualifying BUY creates an independent lot with its own ID, quantity, raw/slipped
    entry price, entry commission, TP/SL anchored to raw entry open, and holding horizon.
  * Strictly chronological bar-by-bar settlement: Bar-T open entries (using T-1 close equity
    and pre-exit cash) precede Bar-T exits (settled independently via ``trade_outcomes``).
  * Sizing = ``position_size_pct`` of previous-close portfolio equity (never silently resized).
  * Cash-backed long-only accounting: ``available_cash = current_cash - reserved_cash``,
    ``total_equity = current_cash + open_market_value`` (reserved cash never double-counted).
  * Corporate-action / historical price-basis drift guard: blocks synthetic settlement if a
    lot's stored ``raw_entry_price`` diverges materially from the current adjusted series.
"""

from __future__ import annotations

import json
import math
import uuid
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import pandas as pd
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import Bot, BotRun, BotTrade
from app.services import trade_outcomes as to
from app.services.bot_schedule import timeframe_of, utc
from app.services.market_data.calendars import calendar_supported, next_session
from app.services.trade_lifecycle import (
    EXIT_EXPIRY,
    EXIT_SL,
    EXIT_TP,
    TRADE_EXPIRED,
    TRADE_LOST,
    TRADE_OPEN,
    TRADE_WON,
    all_closed_trade_statuses,
)

ENGINE_VERSION_V1 = "paper_next_open_v1"
ENGINE_VERSION_V2 = "paper_multi_lot_v2"
ENGINE_VERSION = ENGINE_VERSION_V2

POLICY_SINGLE = "single_position_per_symbol"
POLICY_MULTIPLE = "multiple_positions_per_symbol"
VALID_POSITION_POLICIES = (POLICY_SINGLE, POLICY_MULTIPLE)

SIZING_PREV_CLOSE_EQUITY = "prev_close_equity"
SIZING_REALIZED_CASH = "realized_cash"

ENTRY_PENDING = "pending"
ENTRY_FILLED = "filled"
ENTRY_SKIPPED_OPEN = "skipped_position_open"
ENTRY_REJECTED = "rejected"
ENTRY_CANCELLED = "cancelled"

# Canonical BT-05 skip / rejection codes
SKIP_SYMBOL_OPEN = "symbol_position_open"
SKIP_SYMBOL_MAX_POSITIONS = "symbol_max_positions"
SKIP_MAX_CONCURRENT = "max_concurrent_positions"
SKIP_EXPOSURE = "exposure_cap"
SKIP_CASH = "insufficient_cash"
SKIP_NO_ENTRY_BAR = "no_entry_bar"
SKIP_MISSING_INTENDED_SESSION = "missing_intended_entry_session"
SKIP_INVALID_DATA = "invalid_market_data"

_EXIT_REASON = {to.EXIT_TP: EXIT_TP, to.EXIT_SL: EXIT_SL, to.EXIT_TIMEOUT: EXIT_EXPIRY}
_STATUS = {to.EXIT_TP: TRADE_WON, to.EXIT_SL: TRADE_LOST, to.EXIT_TIMEOUT: TRADE_EXPIRED}

# Flag retroactive corporate-action / adjustment-basis drift above 0.5% on an open lot's entry bar.
_PRICE_BASIS_DRIFT_TOL = 0.005


@dataclass(frozen=True)
class PortfolioState:
    starting_capital: float
    current_equity: float
    current_cash: float
    reserved_cash: float
    available_cash: float
    open_market_value: float
    invested_cost_open: float
    gross_exposure_pct: float
    realized_pnl: float
    unrealized_pnl: float
    estimated_liquidation_value: float
    estimated_exit_costs: float
    total_commissions: float
    open_positions_count: int
    pending_entries_count: int
    valuation_basis: str
    valuation_stale: bool
    price_basis: Optional[str]
    accounting_warning: Optional[str] = None
    # D4: Bot capital flows (keeping starting_capital strictly immutable)
    additional_capital_contributed: float = 0.0
    capital_returned: float = 0.0
    net_contributed_capital: float = 0.0
    returnable_cash: float = 0.0

    def as_dict(self) -> Dict[str, Any]:
        return asdict(self)


def net_contributed_capital(bot: Bot) -> float:
    """Net capital currently contributed to a bot: immutable starting_capital + additions - returns."""
    start = float(bot.starting_capital or 0.0)
    added = float(getattr(bot, "additional_capital_contributed", None) or 0.0)
    returned = float(getattr(bot, "capital_returned", None) or 0.0)
    return start + added - returned


def engine_version_of(bot: Bot) -> str:
    ev = getattr(bot, "engine_version", None)
    if ev == ENGINE_VERSION_V2:
        return ENGINE_VERSION_V2
    return ENGINE_VERSION_V1


def position_policy_of(bot: Bot) -> str:
    pol = getattr(bot, "position_policy", None)
    return pol if pol in VALID_POSITION_POLICIES else POLICY_SINGLE


def max_concurrent_of(bot: Bot) -> int:
    pol = position_policy_of(bot)
    raw = getattr(bot, "max_concurrent_positions", None)
    if pol == POLICY_SINGLE:
        return 1
    return max(1, int(raw)) if raw is not None else 10


def max_gross_exposure_of(bot: Bot) -> float:
    raw = getattr(bot, "max_gross_exposure_pct", None)
    if raw is not None and 0 < float(raw) <= 100:
        return float(raw)
    return 100.0


def max_positions_per_symbol_of(bot: Bot) -> Optional[int]:
    pol = position_policy_of(bot)
    if pol == POLICY_SINGLE:
        return 1
    raw = getattr(bot, "max_positions_per_symbol", None)
    return max(1, int(raw)) if raw is not None else None


def assumptions(bot: Bot) -> dict[str, Any]:
    """What a run of this bot assumes; stored on every run and shown in the UI."""
    tf = timeframe_of(bot)
    ev = engine_version_of(bot)
    pol = position_policy_of(bot)
    max_conc = max_concurrent_of(bot)
    max_exp = max_gross_exposure_of(bot)
    max_sym = max_positions_per_symbol_of(bot)
    if ev == ENGINE_VERSION_V2:
        sizing_desc = (
            f"{bot.position_size_pct}% of previous-close portfolio equity (no silent resizing); "
            f"policy={pol}; max concurrent={max_conc}; max gross exposure={max_exp:g}%"
            + (f"; max per symbol={max_sym}" if max_sym is not None else "")
        )
        marking_desc = (
            "latest completed close (gross mark-to-market matching Backtester price_sim_v2; "
            "estimated exit slippage/commission disclosed separately)"
        )
    else:
        sizing_desc = f"{bot.position_size_pct}% of cash at the fill; long only; one position at a time"
        marking_desc = "latest completed close x (1 - slippage), net of both commissions (v1 liquidation basis)"
    return {
        "engine": ev,
        "position_policy": pol,
        "sizing_basis": getattr(bot, "sizing_basis", None) or (SIZING_PREV_CLOSE_EQUITY if ev == ENGINE_VERSION_V2 else SIZING_REALIZED_CASH),
        "outcome_convention": to.OUTCOME_CONVENTION,
        "timeframe": tf,
        "decision": "close of the latest completed bar",
        "entry": "open of the next bar x (1 + slippage), filled once that bar has completed",
        "exits": "TP/SL from the raw entry open, checked independently per lot on every bar from the entry bar; "
        "SL first when both touch one bar; an open through the stop fills at the open; timeout at close of last horizon bar",
        "horizon": f"{int(bot.horizon_days)} bars ({tf}), entry bar counts as bar 1",
        "costs": f"commission {bot.commission_pct}% per side on traded notional; slippage {bot.slippage_pct}% per side",
        "sizing": sizing_desc,
        "marking": marking_desc,
        "price_adjustment": getattr(bot, "price_adjustment", None) or "yfinance_auto_adjust",
        "data": "Provider-independent validated OHLCV with exchange-calendar session boundaries (currently Yahoo Finance dev adapter)",
    }


def outcome_spec(bot: Bot) -> to.OutcomeSpec:
    return to.OutcomeSpec(
        horizon_bars=max(1, int(bot.horizon_days)),
        tp_frac=float(bot.tp_pct) / 100.0,
        sl_frac=float(bot.sl_pct) / 100.0,
        timeframe=timeframe_of(bot),
    )


def realized_pnl(db: Session, bot: Bot) -> float:
    total = (
        db.query(func.coalesce(func.sum(BotTrade.pnl_amount), 0.0))
        .filter(BotTrade.bot_id == bot.id, BotTrade.status.in_(all_closed_trade_statuses()))
        .scalar()
    )
    return float(total or 0.0)


def open_trades(db: Session, bot: Bot) -> list[BotTrade]:
    return (
        db.query(BotTrade)
        .filter(BotTrade.bot_id == bot.id, BotTrade.status == TRADE_OPEN)
        .order_by(BotTrade.entry_date.asc(), BotTrade.created_at.asc(), BotTrade.id.asc())
        .all()
    )


def pending_entries(db: Session, bot: Bot) -> list[BotRun]:
    return (
        db.query(BotRun)
        .filter(BotRun.bot_id == bot.id, BotRun.entry_state == ENTRY_PENDING)
        .order_by(BotRun.decision_bar_at.asc(), BotRun.created_at.asc(), BotRun.id.asc())
        .all()
    )


def earliest_needed_bar(db: Session, bot: Bot) -> Optional[date]:
    """Oldest decision/entry date an open position or pending entry still depends on."""
    refs: List[date] = []
    for r in pending_entries(db, bot):
        if r.decision_session_id:
            try:
                refs.append(date.fromisoformat(r.decision_session_id))
                continue
            except ValueError:
                pass
        if r.decision_bar_at is not None:
            refs.append(utc(r.decision_bar_at).date())
    for t in open_trades(db, bot):
        if t.decision_session_id:
            try:
                refs.append(date.fromisoformat(t.decision_session_id))
                continue
            except ValueError:
                pass
        if t.decision_bar_at is not None:
            refs.append(utc(t.decision_bar_at).date())
        else:
            refs.append(t.entry_date)
    return min(refs) if refs else None


def _bar_at(bars: pd.DataFrame, when: datetime) -> Optional[pd.Timestamp]:
    """The bar whose date equals ``when``'s date in the bars' timezone."""
    target = pd.Timestamp(when)
    if bars.index.tz is not None:
        target = target.tz_convert(bars.index.tz) if target.tzinfo else target.tz_localize(bars.index.tz)
    matches = bars.index[bars.index.normalize() == target.normalize()]
    return matches[0] if len(matches) else None


def _bar_for_session(bars: pd.DataFrame, session_id: Optional[str], fallback_dt: Optional[datetime]) -> Optional[pd.Timestamp]:
    if session_id:
        try:
            d = date.fromisoformat(session_id)
            matches = [ts for ts in bars.index if pd.Timestamp(ts).date() == d]
            if matches:
                return matches[0]
        except ValueError:
            pass
    if fallback_dt is not None:
        return _bar_at(bars, utc(fallback_dt))
    return None


def _costs(bot: Bot) -> tuple[float, float]:
    return float(bot.commission_pct) / 100.0, float(bot.slippage_pct) / 100.0


def lot_quantity(trade: BotTrade) -> float:
    if trade.quantity is not None and trade.quantity > 0:
        return float(trade.quantity)
    return float(trade.position_notional) / float(trade.entry_price) if trade.entry_price > 0 else 0.0


def lot_entry_commission(bot: Bot, trade: BotTrade) -> float:
    if trade.entry_commission is not None:
        return float(trade.entry_commission)
    c, _ = _costs(bot)
    return float(trade.position_notional) * c


def detect_price_basis_drift(trade: BotTrade, bars: Optional[pd.DataFrame]) -> Optional[str]:
    """Detect material retroactive revision of an open lot's entry-bar Open (e.g. unadjusted split)."""
    if bars is None or bars.empty or trade.raw_entry_price is None or trade.raw_entry_price <= 0:
        return None
    matches = [ts for ts in bars.index if pd.Timestamp(ts).date() == trade.entry_date]
    if not matches:
        return None
    cur_open = float(bars.loc[matches[0], "Open"])
    if not math.isfinite(cur_open) or cur_open <= 0:
        return None
    rel_diff = abs(cur_open - float(trade.raw_entry_price)) / float(trade.raw_entry_price)
    if rel_diff > _PRICE_BASIS_DRIFT_TOL:
        return (
            f"Historical price-basis revision detected on {trade.entry_date.isoformat()}: "
            f"recorded raw open {trade.raw_entry_price:.4f} vs current series open {cur_open:.4f} "
            f"({rel_diff * 100:.2f}% drift; possible split or dividend adjustment). Synthetic settlement blocked."
        )
    return None


def unrealized(bot: Bot, trade: BotTrade, close: float) -> float:
    """Per-lot unrealised P&L according to the bot's engine version."""
    c, s = _costs(bot)
    qty = lot_quantity(trade)
    entry_comm = lot_entry_commission(bot, trade)
    if engine_version_of(bot) == ENGINE_VERSION_V2:
        # Exact BT-05 price_sim_v2 parity: gross close valuation minus entry notional & entry commission.
        return qty * float(close) - float(trade.position_notional) - entry_comm
    # Legacy v1 liquidation basis: close x (1 - slippage) net of both commissions.
    ratio = float(close) * (1.0 - s) / float(trade.entry_price)
    return float(trade.position_notional) * (ratio - 1.0) - entry_comm - float(trade.position_notional) * ratio * c


def _close(
    trade: BotTrade,
    *,
    bot: Bot,
    raw_exit: float,
    exit_ts: pd.Timestamp,
    reason: str,
    status: str,
    exit_run_id: Optional[str],
    bars_held: Optional[int],
) -> float:
    c, s = _costs(bot)
    qty = lot_quantity(trade)
    entry_comm = lot_entry_commission(bot, trade)
    exit_fill = float(raw_exit) * (1.0 - s)
    proceeds = qty * exit_fill
    exit_comm = proceeds * c
    total_entry_cost = float(trade.position_notional) + entry_comm
    net_pnl = proceeds - exit_comm - total_entry_cost

    trade.raw_exit_price = float(raw_exit)
    trade.exit_price = exit_fill
    trade.exit_commission = exit_comm
    trade.exit_date = pd.Timestamp(exit_ts).date()
    trade.exit_reason = reason
    trade.exit_run_id = exit_run_id
    trade.status = status
    trade.pnl_amount = net_pnl
    trade.pnl_pct = (net_pnl / total_entry_cost * 100.0) if total_entry_cost > 0 else 0.0
    trade.bars_held = bars_held
    trade.last_settled_session_id = pd.Timestamp(exit_ts).date().isoformat()
    trade.exit_settled_at = datetime.now(timezone.utc)
    return net_pnl


def _estimated_expiry(entry: date, horizon: int, timeframe: str) -> date:
    """Calendar estimate for display; the exit itself counts completed bars."""
    if timeframe == "1wk":
        return entry + pd.Timedelta(weeks=horizon - 1)
    if timeframe == "1mo":
        return (pd.Timestamp(entry) + pd.DateOffset(months=horizon - 1)).date()
    return (pd.Timestamp(entry) + pd.offsets.BDay(horizon - 1)).date()


def portfolio_state(
    db: Session,
    bot: Bot,
    bars: Optional[pd.DataFrame],
    *,
    valuation_stale: bool = False,
) -> PortfolioState:
    """Compute authoritative, reconciled per-bot capital & portfolio accounting."""
    c, s = _costs(bot)
    ev = engine_version_of(bot)
    start_cap = float(bot.starting_capital)
    added_cap = float(getattr(bot, "additional_capital_contributed", None) or 0.0)
    returned_cap = float(getattr(bot, "capital_returned", None) or 0.0)
    net_contrib = start_cap + added_cap - returned_cap
    realized = realized_pnl(db, bot)
    opens = open_trades(db, bot)
    pendings = pending_entries(db, bot)

    invested_cost_open = sum(float(t.position_notional) + lot_entry_commission(bot, t) for t in opens)
    current_cash = net_contrib + realized - invested_cost_open
    reserved_cash = sum(float(r.reserved_notional or 0.0) + float(r.reserved_commission or 0.0) for r in pendings)
    available_cash = current_cash - reserved_cash

    has_price = bars is not None and not bars.empty and "Close" in bars.columns
    close_px = float(bars["Close"].iloc[-1]) if has_price else None

    open_mv = 0.0
    est_liq = 0.0
    total_unreal = 0.0
    for t in opens:
        qty = lot_quantity(t)
        px = close_px if (close_px is not None and math.isfinite(close_px) and close_px > 0) else float(t.entry_price)
        gross_mv = qty * px
        liq_mv = qty * px * (1.0 - s) * (1.0 - c)
        est_liq += liq_mv
        if ev == ENGINE_VERSION_V2:
            open_mv += gross_mv
            total_unreal += gross_mv - (float(t.position_notional) + lot_entry_commission(bot, t))
        else:
            # v1 marks open positions on liquidation basis
            open_mv += liq_mv
            total_unreal += unrealized(bot, t, px)

    if ev == ENGINE_VERSION_V2:
        total_equity = current_cash + open_mv
        val_basis = "gross_close_bt05"
    else:
        total_equity = net_contrib + realized + total_unreal
        val_basis = "liquidation_v1"

    gross_exp_pct = (open_mv / total_equity * 100.0) if total_equity > 0 else 0.0
    est_exit_costs = max(0.0, open_mv - est_liq)

    # Total commissions booked across all open + closed trades
    all_trades = db.query(BotTrade).filter(BotTrade.bot_id == bot.id).all()
    total_comm = sum(
        lot_entry_commission(bot, t) + float(t.exit_commission or 0.0)
        for t in all_trades
    )

    warning: Optional[str] = None
    if current_cash < -1e-6:
        warning = f"Negative cash balance detected ({current_cash:.2f}); manual accounting review required."
    elif available_cash < -1e-6:
        warning = f"Reserved capital ({reserved_cash:.2f}) exceeds current cash ({current_cash:.2f})."

    # Only genuinely idle, unreserved, reconciled cash is returnable to the paper wallet (never unrealised P&L).
    returnable_cash = max(0.0, available_cash) if (warning is None and available_cash > 1e-6) else 0.0

    return PortfolioState(
        starting_capital=start_cap,
        current_equity=total_equity,
        current_cash=current_cash,
        reserved_cash=reserved_cash,
        available_cash=available_cash,
        open_market_value=open_mv,
        invested_cost_open=invested_cost_open,
        gross_exposure_pct=gross_exp_pct,
        realized_pnl=realized,
        unrealized_pnl=total_unreal,
        estimated_liquidation_value=est_liq,
        estimated_exit_costs=est_exit_costs,
        total_commissions=total_comm,
        open_positions_count=len(opens),
        pending_entries_count=len(pendings),
        valuation_basis=val_basis,
        valuation_stale=valuation_stale or (len(opens) > 0 and not has_price),
        price_basis=getattr(bot, "price_adjustment", None) or "yfinance_auto_adjust",
        accounting_warning=warning,
        additional_capital_contributed=added_cap,
        capital_returned=returned_cap,
        net_contributed_capital=net_contrib,
        returnable_cash=returnable_cash,
    )


def mark_to_market(db: Session, bot: Bot, bars: Optional[pd.DataFrame]) -> tuple[float, float, float]:
    """(total_equity, realized_pnl, unrealized_pnl) at the latest completed close."""
    st = portfolio_state(db, bot, bars)
    return st.current_equity, st.realized_pnl, st.unrealized_pnl


def _resolve_legacy(trade: BotTrade, bars: pd.DataFrame) -> Optional[tuple[str, float, pd.Timestamp, int, list]]:
    """Trades opened by the pre-next-open engine (entered at a close, no decision bar recorded)."""
    after = bars[bars.index.normalize() > pd.Timestamp(trade.entry_date).tz_localize(bars.index.tz)]
    window = after.iloc[: int(trade.horizon_days)]
    flags: list = ["legacy_entry_at_close"]
    for k, (ts, row) in enumerate(window.iterrows()):
        o, h, l = float(row["Open"]), float(row["High"]), float(row["Low"])
        if trade.sl_price is not None and l <= trade.sl_price:
            if trade.tp_price is not None and h >= trade.tp_price:
                flags.append(to.FLAG_AMBIGUOUS)
            px = o if o <= trade.sl_price else trade.sl_price
            return to.EXIT_SL, px, ts, k + 1, flags
        if trade.tp_price is not None and h >= trade.tp_price:
            return to.EXIT_TP, float(trade.tp_price), ts, k + 1, flags
    if len(window) >= int(trade.horizon_days) and len(window):
        return to.EXIT_TIMEOUT, float(window["Close"].iloc[-1]), window.index[-1], len(window), flags
    return None


def _settle_v1(db: Session, bot: Bot, bars: pd.DataFrame, *, exit_run_id: Optional[str]) -> dict:
    """Preserved legacy v1 single-position settlement semantics for historical bots."""
    events: dict = {"filled": [], "closed": [], "cancelled": [], "rejected": [], "blocked_basis_drift": []}
    spec = outcome_spec(bot)
    c, s = _costs(bot)

    for run in pending_entries(db, bot):
        if open_trades(db, bot):
            run.entry_state = ENTRY_SKIPPED_OPEN
            run.entry_rejection_reason = SKIP_SYMBOL_OPEN
            continue
        decision = _bar_for_session(bars, run.decision_session_id, run.decision_bar_at)
        if decision is None:
            run.entry_state = ENTRY_CANCELLED
            run.entry_rejection_reason = SKIP_INVALID_DATA
            events["cancelled"].append({"run_id": run.id, "reason": "decision bar missing from market data"})
            continue
        oc = to.resolve_outcome(bars, decision, spec)
        if oc.status == to.STATUS_INVALID:
            run.entry_state = ENTRY_CANCELLED
            run.entry_rejection_reason = SKIP_INVALID_DATA
            events["cancelled"].append({"run_id": run.id, "reason": oc.invalid_reason})
            continue
        if oc.entry_ts is None:
            continue
        cash = net_contributed_capital(bot) + realized_pnl(db, bot)
        notional = cash * float(bot.position_size_pct) / 100.0
        if notional <= 0 or notional * (1.0 + c) > cash + 1e-9:
            run.entry_state = ENTRY_CANCELLED
            run.entry_rejection_reason = SKIP_CASH
            events["cancelled"].append({"run_id": run.id, "reason": "insufficient cash"})
            continue
        entry_date = pd.Timestamp(oc.entry_ts).date()
        eff_entry = float(oc.entry_price) * (1.0 + s)
        trade = BotTrade(
            id=str(uuid.uuid4()),
            bot_id=bot.id,
            prediction_run_id=run.id,
            decision_bar_at=utc(pd.Timestamp(decision).to_pydatetime()),
            decision_session_id=pd.Timestamp(decision).date().isoformat(),
            entry_date=entry_date,
            raw_entry_price=float(oc.entry_price),
            entry_price=eff_entry,
            quantity=notional / eff_entry,
            position_notional=notional,
            requested_notional=notional,
            entry_commission=notional * c,
            tp_price=oc.tp_price,
            sl_price=oc.sl_price,
            horizon_days=spec.horizon_bars,
            expiry_date=_estimated_expiry(entry_date, spec.horizon_bars, spec.timeframe),
            status=TRADE_OPEN,
            policy_version=ENGINE_VERSION_V1,
            price_adjustment=getattr(bot, "price_adjustment", None) or "yfinance_auto_adjust",
            entry_filled_at=datetime.now(timezone.utc),
            model_artifact_ref=bot.model_filename or bot.model_path,
        )
        db.add(trade)
        run.entry_state = ENTRY_FILLED
        run.reserved_notional = 0.0
        run.reserved_commission = 0.0
        db.flush()
        events["filled"].append({"trade_id": trade.id, "run_id": run.id, "entry_date": entry_date.isoformat()})

    realized = 0.0
    for trade in open_trades(db, bot):
        if trade.decision_bar_at is None:
            res = _resolve_legacy(trade, bars)
            if res is None:
                continue
            reason, px, ts, held, flags = res
        else:
            decision = _bar_for_session(bars, trade.decision_session_id, trade.decision_bar_at)
            if decision is None:
                continue
            oc = to.resolve_outcome(bars, decision, spec)
            trade.bars_held = oc.bars_available
            if oc.status != to.STATUS_RESOLVED or oc.exit_reason not in _EXIT_REASON:
                continue
            reason, px, ts, held, flags = oc.exit_reason, float(oc.exit_price), oc.exit_ts, oc.bars_held, oc.flags
        realized += _close(
            trade, bot=bot, raw_exit=px, exit_ts=ts, reason=_EXIT_REASON[reason], status=_STATUS[reason],
            exit_run_id=exit_run_id, bars_held=held,
        )
        trade.outcome_flags = json.dumps(flags) if flags else None
        events["closed"].append({"trade_id": trade.id, "reason": _EXIT_REASON[reason], "exit_date": trade.exit_date.isoformat()})

    events["realized"] = realized
    db.flush()
    return events


def _settle_v2(db: Session, bot: Bot, bars: pd.DataFrame, *, exit_run_id: Optional[str]) -> dict:
    """Chronological BT-05 parity settlement for single- and multiple-position v2 bots.

    Walks completed bars strictly in ascending order:
      1. Bar-T open entries (using T-1 close equity/mv and pre-exit cash)
      2. Bar-T exits (evaluated independently per lot; proceeds unavailable to Bar-T opens)
    """
    events: dict = {"filled": [], "closed": [], "cancelled": [], "rejected": [], "blocked_basis_drift": [], "realized": 0.0}
    spec = outcome_spec(bot)
    c, s = _costs(bot)
    pol = position_policy_of(bot)
    max_conc = max_concurrent_of(bot)
    max_sym = max_positions_per_symbol_of(bot)
    exp_cap_frac = max_gross_exposure_of(bot) / 100.0
    size_frac = float(bot.position_size_pct) / 100.0

    # Map each pending run to its exact next completed bar T after its decision bar
    pendings_by_bar: Dict[pd.Timestamp, List[tuple[BotRun, pd.Timestamp]]] = {}
    for run in pending_entries(db, bot):
        decision_ts = _bar_for_session(bars, run.decision_session_id, run.decision_bar_at)
        if decision_ts is None:
            run.entry_state = ENTRY_CANCELLED
            run.entry_rejection_reason = SKIP_INVALID_DATA
            run.reserved_notional = 0.0
            run.reserved_commission = 0.0
            events["cancelled"].append({"run_id": run.id, "reason": SKIP_INVALID_DATA})
            continue
        pos = int(bars.index.get_loc(decision_ts))
        if pos + 1 >= len(bars.index):
            continue  # Intended entry bar has not completed yet — keep pending & reserved
        next_ts = bars.index[pos + 1]
        next_session_str = pd.Timestamp(next_ts).date().isoformat()
        # Do not silently consume a later arbitrary bar if intended entry session was skipped/missing
        if run.intended_entry_session and next_session_str != run.intended_entry_session:
            if next_session_str > run.intended_entry_session:
                run.entry_state = ENTRY_CANCELLED
                run.entry_rejection_reason = SKIP_MISSING_INTENDED_SESSION
                run.reserved_notional = 0.0
                run.reserved_commission = 0.0
                events["cancelled"].append({
                    "run_id": run.id,
                    "reason": SKIP_MISSING_INTENDED_SESSION,
                    "intended": run.intended_entry_session,
                    "observed": next_session_str,
                })
                continue
        pendings_by_bar.setdefault(next_ts, []).append((run, decision_ts))

    # Determine starting bar index to walk chronologically
    start_dates: List[date] = [pd.Timestamp(ts).date() for ts in pendings_by_bar.keys()]
    for t in open_trades(db, bot):
        if t.last_settled_session_id:
            try:
                start_dates.append(date.fromisoformat(t.last_settled_session_id))
                continue
            except ValueError:
                pass
        start_dates.append(t.entry_date)

    if not start_dates:
        db.flush()
        return events

    earliest_d = min(start_dates)
    walk_indices = [idx for idx, ts in enumerate(bars.index) if pd.Timestamp(ts).date() >= earliest_d]
    total_realized = 0.0

    for idx in walk_indices:
        bar_ts = bars.index[idx]
        bar_session = pd.Timestamp(bar_ts).date().isoformat()
        prev_close = float(bars["Close"].iloc[idx - 1]) if idx > 0 else float(bars["Open"].iloc[idx])

        # --- Step 1: Entries at bar_ts's Open (strictly before any exits on bar_ts settle into cash) ---
        todays_pending = pendings_by_bar.get(bar_ts, [])
        if todays_pending:
            cur_opens = open_trades(db, bot)
            invested_open = sum(float(t.position_notional) + lot_entry_commission(bot, t) for t in cur_opens)
            cash_pre_exit = net_contributed_capital(bot) + realized_pnl(db, bot) - invested_open
            mv_ref = sum(lot_quantity(t) * prev_close for t in cur_opens)
            equity_ref = cash_pre_exit + mv_ref

            for run, decision_ts in todays_pending:
                # Re-check uniqueness: one prediction run may never open duplicate lots
                existing_lot = db.query(BotTrade).filter(BotTrade.prediction_run_id == run.id).first()
                if existing_lot is not None:
                    run.entry_state = ENTRY_FILLED
                    run.reserved_notional = 0.0
                    run.reserved_commission = 0.0
                    continue

                open_count = len(cur_opens)
                reject_reason: Optional[str] = None
                if pol == POLICY_SINGLE and open_count > 0:
                    reject_reason = SKIP_SYMBOL_OPEN
                elif pol == POLICY_MULTIPLE and max_sym is not None and open_count >= max_sym:
                    reject_reason = SKIP_SYMBOL_MAX_POSITIONS
                elif open_count >= max_conc:
                    reject_reason = SKIP_MAX_CONCURRENT

                requested_notional = equity_ref * size_frac
                comm = requested_notional * c
                if reject_reason is None:
                    if requested_notional <= 0:
                        reject_reason = SKIP_CASH
                    elif mv_ref + requested_notional > equity_ref * exp_cap_frac + 1e-9:
                        reject_reason = SKIP_EXPOSURE
                    elif requested_notional + comm > cash_pre_exit + 1e-9:
                        reject_reason = SKIP_CASH

                if reject_reason is not None:
                    run.entry_state = ENTRY_SKIPPED_OPEN if reject_reason == SKIP_SYMBOL_OPEN else ENTRY_REJECTED
                    run.entry_rejection_reason = reject_reason
                    run.reserved_notional = 0.0
                    run.reserved_commission = 0.0
                    events["rejected"].append({"run_id": run.id, "reason": reject_reason, "requested_notional": requested_notional})
                    continue

                raw_open = float(bars.loc[bar_ts, "Open"])
                if not math.isfinite(raw_open) or raw_open <= 0:
                    run.entry_state = ENTRY_CANCELLED
                    run.entry_rejection_reason = SKIP_INVALID_DATA
                    run.reserved_notional = 0.0
                    run.reserved_commission = 0.0
                    events["cancelled"].append({"run_id": run.id, "reason": SKIP_INVALID_DATA})
                    continue

                eff_entry = raw_open * (1.0 + s)
                qty = requested_notional / eff_entry
                tp_price = raw_open * (1.0 + spec.tp_frac)
                sl_price = raw_open * (1.0 - spec.sl_frac)
                entry_date = pd.Timestamp(bar_ts).date()

                trade = BotTrade(
                    id=str(uuid.uuid4()),
                    bot_id=bot.id,
                    prediction_run_id=run.id,
                    decision_bar_at=utc(pd.Timestamp(decision_ts).to_pydatetime()),
                    decision_session_id=pd.Timestamp(decision_ts).date().isoformat(),
                    entry_date=entry_date,
                    raw_entry_price=raw_open,
                    entry_price=eff_entry,
                    quantity=qty,
                    position_notional=requested_notional,
                    requested_notional=requested_notional,
                    entry_commission=comm,
                    tp_price=tp_price,
                    sl_price=sl_price,
                    horizon_days=spec.horizon_bars,
                    expiry_date=_estimated_expiry(entry_date, spec.horizon_bars, spec.timeframe),
                    status=TRADE_OPEN,
                    bars_held=0,
                    policy_version=ENGINE_VERSION_V2,
                    price_adjustment=getattr(bot, "price_adjustment", None) or "yfinance_auto_adjust",
                    entry_filled_at=datetime.now(timezone.utc),
                    model_artifact_ref=bot.model_filename or bot.model_path,
                )
                db.add(trade)
                run.entry_state = ENTRY_FILLED
                run.reserved_notional = 0.0
                run.reserved_commission = 0.0
                run.entry_rejection_reason = None
                db.flush()
                from app.services import notifications as notif_svc
                notif_svc.emit_trade_opened_in_tx(db, bot, trade)

                cur_opens.append(trade)
                cash_pre_exit -= requested_notional + comm
                mv_ref += requested_notional
                events["filled"].append({
                    "trade_id": trade.id,
                    "run_id": run.id,
                    "entry_date": entry_date.isoformat(),
                    "raw_entry_price": raw_open,
                    "effective_entry_price": eff_entry,
                    "quantity": qty,
                    "notional": requested_notional,
                    "entry_commission": comm,
                })

        # --- Step 2: Independent Per-Lot Exits on bar_ts (strictly after entries on bar_ts) ---
        bars_slice = bars.iloc[: idx + 1]
        for trade in open_trades(db, bot):
            if trade.entry_date > pd.Timestamp(bar_ts).date():
                continue
            if trade.last_settled_session_id and trade.last_settled_session_id >= bar_session:
                continue  # Idempotent settlement cursor: already processed through this bar

            drift_msg = detect_price_basis_drift(trade, bars_slice)
            if drift_msg:
                events["blocked_basis_drift"].append({"trade_id": trade.id, "warning": drift_msg})
                continue

            if trade.decision_bar_at is None:
                res = _resolve_legacy(trade, bars_slice)
                if res is None:
                    trade.last_settled_session_id = bar_session
                    continue
                reason, px, ts, held, flags = res
            else:
                decision_ts = _bar_for_session(bars_slice, trade.decision_session_id, trade.decision_bar_at)
                if decision_ts is None:
                    continue
                oc = to.resolve_outcome(bars_slice, decision_ts, spec)
                trade.bars_held = oc.bars_available
                if oc.status != to.STATUS_RESOLVED or oc.exit_reason not in _EXIT_REASON:
                    trade.last_settled_session_id = bar_session
                    continue
                reason, px, ts, held, flags = oc.exit_reason, float(oc.exit_price), oc.exit_ts, oc.bars_held, oc.flags

            if pd.Timestamp(ts).date() == pd.Timestamp(bar_ts).date():
                pnl = _close(
                    trade,
                    bot=bot,
                    raw_exit=px,
                    exit_ts=ts,
                    reason=_EXIT_REASON[reason],
                    status=_STATUS[reason],
                    exit_run_id=exit_run_id,
                    bars_held=held,
                )
                trade.outcome_flags = json.dumps(flags) if flags else None
                total_realized += pnl
                from app.services import notifications as notif_svc
                notif_svc.emit_trade_closed_in_tx(db, bot, trade)
                events["closed"].append({
                    "trade_id": trade.id,
                    "reason": _EXIT_REASON[reason],
                    "exit_date": trade.exit_date.isoformat(),
                    "raw_exit_price": px,
                    "effective_exit_price": trade.exit_price,
                    "pnl_amount": pnl,
                })
        db.flush()

    events["realized"] = total_realized
    return events


def settle(db: Session, bot: Bot, bars: pd.DataFrame, *, exit_run_id: Optional[str]) -> dict:
    """Fill pending entries and resolve open trades on completed bars. Caller commits."""
    if bars is None or bars.empty:
        return {"filled": [], "closed": [], "cancelled": [], "rejected": [], "blocked_basis_drift": [], "realized": 0.0}
    if engine_version_of(bot) == ENGINE_VERSION_V2:
        return _settle_v2(db, bot, bars, exit_run_id=exit_run_id)
    return _settle_v1(db, bot, bars, exit_run_id=exit_run_id)


def _next_intended_session(bot: Bot, run: BotRun) -> Optional[str]:
    """Compute the next eligible entry period start for daily, weekly, or monthly bots.

    - 1d: next exchange trading session after decision_session_id.
    - 1wk: first exchange trading session of the next ISO week (matching Backtester weekly open).
    - 1mo: first exchange trading session of the next calendar month (matching Backtester monthly open).
    """
    cal_id = getattr(bot, "exchange_calendar", None)
    if not cal_id or not calendar_supported(cal_id):
        return None
    base_date: Optional[date] = None
    if run.decision_session_id:
        try:
            base_date = date.fromisoformat(run.decision_session_id)
        except ValueError:
            base_date = None
    if base_date is None and run.decision_bar_at is not None:
        base_date = utc(run.decision_bar_at).date()
    if base_date is None:
        return None
    tf = timeframe_of(bot)
    if tf == "1d":
        return next_session(cal_id, base_date).isoformat()
    if tf == "1wk":
        # Anchor at Sunday of the decision week, then advance to the first exchange session of next week.
        week_end_sunday = base_date + timedelta(days=6 - base_date.weekday())
        return next_session(cal_id, week_end_sunday).isoformat()
    if tf == "1mo":
        # Anchor at the last calendar day of the decision month, then advance to the first exchange session of next month.
        next_month_first = (base_date.replace(day=1) + timedelta(days=32)).replace(day=1)
        month_end = next_month_first - timedelta(days=1)
        return next_session(cal_id, month_end).isoformat()
    return None


def cancel_pending_entries(db: Session, bot: Bot, *, reason: str) -> list[dict[str, Any]]:
    """Cancel all unexecuted pending entries on a bot, releasing their reserved cash exactly once."""
    from app.services import notifications as notif_svc

    cancelled: list[dict[str, Any]] = []
    for p in pending_entries(db, bot):
        released = float(p.reserved_notional or 0.0) + float(p.reserved_commission or 0.0)
        p.entry_state = ENTRY_CANCELLED
        p.entry_rejection_reason = reason[:240]
        p.reserved_notional = 0.0
        p.reserved_commission = 0.0
        db.add(p)
        notif_svc.emit_entry_cancelled_in_tx(db, bot, p, reason=reason)
        cancelled.append({"run_id": p.id, "released_reserved_cash": round(released, 4), "reason": reason})
    if cancelled:
        db.flush()
    return cancelled


def queue_entry(db: Session, bot: Bot, run: BotRun, bars: Optional[pd.DataFrame] = None) -> str:
    """Accept or reject a BUY signal under the bot's versioned execution policy & capital constraints.

    Always preserves ``run.signal == "BUY"`` so scientific prediction metrics remain uncorrupted.
    """
    ev = engine_version_of(bot)
    opens = open_trades(db, bot)
    pendings = [p for p in pending_entries(db, bot) if p.id != run.id]

    if ev == ENGINE_VERSION_V1:
        if opens or pendings:
            run.entry_state = ENTRY_SKIPPED_OPEN
            run.entry_rejection_reason = SKIP_SYMBOL_OPEN
        else:
            run.entry_state = ENTRY_PENDING
            run.intended_entry_session = _next_intended_session(bot, run)
        return run.entry_state

    pol = position_policy_of(bot)
    max_conc = max_concurrent_of(bot)
    max_sym = max_positions_per_symbol_of(bot)
    exp_cap_frac = max_gross_exposure_of(bot) / 100.0
    c, _ = _costs(bot)

    total_active = len(opens) + len(pendings)
    reject_reason: Optional[str] = None
    if pol == POLICY_SINGLE and total_active > 0:
        reject_reason = SKIP_SYMBOL_OPEN
    elif pol == POLICY_MULTIPLE and max_sym is not None and total_active >= max_sym:
        reject_reason = SKIP_SYMBOL_MAX_POSITIONS
    elif total_active >= max_conc:
        reject_reason = SKIP_MAX_CONCURRENT

    st = portfolio_state(db, bot, bars)
    intended_notional = st.current_equity * float(bot.position_size_pct) / 100.0
    intended_comm = intended_notional * c
    pending_notional = sum(float(p.reserved_notional or 0.0) for p in pendings)

    if reject_reason is None:
        if intended_notional <= 0:
            reject_reason = SKIP_CASH
        elif st.open_market_value + pending_notional + intended_notional > st.current_equity * exp_cap_frac + 1e-9:
            reject_reason = SKIP_EXPOSURE
        elif intended_notional + intended_comm > st.available_cash + 1e-9:
            reject_reason = SKIP_CASH

    if reject_reason is not None:
        run.entry_state = ENTRY_SKIPPED_OPEN if reject_reason == SKIP_SYMBOL_OPEN else ENTRY_REJECTED
        run.entry_rejection_reason = reject_reason
        run.reserved_notional = 0.0
        run.reserved_commission = 0.0
        return run.entry_state

    run.entry_state = ENTRY_PENDING
    run.entry_rejection_reason = None
    run.reserved_notional = intended_notional
    run.reserved_commission = intended_comm
    run.intended_entry_session = _next_intended_session(bot, run)
    return run.entry_state


def close_all(db: Session, bot: Bot, bars: pd.DataFrame) -> float:
    """Manual stop: exit all open positions independently at latest completed close; release pending entries."""
    from app.services import notifications as notif_svc
    from app.services.trade_lifecycle import EXIT_MANUAL, TRADE_CLOSED

    for run in pending_entries(db, bot):
        run.entry_state = ENTRY_CANCELLED
        run.entry_rejection_reason = "bot_closed"
        run.reserved_notional = 0.0
        run.reserved_commission = 0.0
        notif_svc.emit_entry_cancelled_in_tx(db, bot, run, reason="Bot closed before entry bar opened")
    if bars is None or bars.empty:
        return 0.0
    ts = bars.index[-1]
    close = float(bars["Close"].iloc[-1])
    total = 0.0
    for t in open_trades(db, bot):
        total += _close(t, bot=bot, raw_exit=close, exit_ts=ts, reason=EXIT_MANUAL, status=TRADE_CLOSED, exit_run_id=None, bars_held=t.bars_held)
        notif_svc.emit_trade_closed_in_tx(db, bot, t)
    return total
