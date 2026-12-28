"""Assemble full GET /api/bots/{id}/trading response (read-only aggregation)."""

from __future__ import annotations

import logging
from datetime import date, datetime, timezone
from typing import Optional

import pandas as pd
from sqlalchemy.orm import Session

from app.models import Bot, BotEquitySnapshot, BotRun, BotTrade
from app.schemas.bot import (
    BotConfigSectionOut,
    BotEquityPointOut,
    BotOpenTradeRowOut,
    BotOut,
    BotPendingEntryRowOut,
    BotPerformanceSectionOut,
    BotPortfolioSummaryOut,
    BotPredictionHistoryRowOut,
    BotRunOut,
    BotSummarySectionOut,
    BotTradeOut,
    BotTradingDetailFullOut,
)
from app.services import paper_engine
from app.services.bot_execution import load_completed_bars
from app.services.bot_status import derive_bot_status, next_scheduled_run_iso
from app.services.fleet_db import trade_win_rate_db
from app.services.trade_lifecycle import (
    TRADE_OPEN,
    _last_bar_ohlc,
    all_closed_trade_statuses,
    count_closed_trades,
    win_rate_wins_over_total_closed,
)

logger = logging.getLogger(__name__)


def _per_trade_unrealized(bot: Bot, trade: BotTrade, market_data: pd.DataFrame) -> float:
    if market_data is None or market_data.empty:
        return 0.0
    return paper_engine.unrealized(bot, trade, float(market_data["Close"].iloc[-1]))


def build_trading_detail_full(
    db: Session,
    bot: Bot,
    *,
    market_data: Optional[pd.DataFrame] = None,
) -> BotTradingDetailFullOut:
    valuation_stale = False
    if market_data is None:
        try:
            market_data = load_completed_bars(db, bot, datetime.now(timezone.utc))
        except Exception as exc:
            logger.warning(
                "Market-data refresh unavailable for symbol=%s bot=%s: %s",
                bot.symbol,
                bot.id,
                exc,
            )
            market_data = pd.DataFrame()
            valuation_stale = True

    st = paper_engine.portfolio_state(db, bot, market_data, valuation_stale=valuation_stale)
    total_eq, realized, unreal = st.current_equity, st.realized_pnl, st.unrealized_pnl
    total_trading_pnl = realized + unreal
    has_external_flows = (
        abs(st.additional_capital_contributed) > 1e-6 or abs(st.capital_returned) > 1e-6
    )
    if has_external_flows:
        # Cash-flow-adjusted return: divide trading P&L (realised + unrealised) by gross contributed capital
        # so adding or returning capital never fabricates trading profit or loss.
        gross_contrib = float(bot.starting_capital) + st.additional_capital_contributed
        denom = st.net_contributed_capital if st.net_contributed_capital > 1e-6 else gross_contrib
        total_return_pct = (total_trading_pnl / denom * 100.0) if denom > 1e-6 else 0.0
        return_methodology = "cash_flow_adjusted_pnl_over_capital"
    else:
        start = float(bot.starting_capital)
        total_return_pct = (total_trading_pnl / start * 100.0) if start > 1e-6 else 0.0
        return_methodology = "simple_no_flows"

    latest_run = (
        db.query(BotRun)
        .filter(BotRun.bot_id == bot.id)
        .order_by(BotRun.run_at.desc())
        .first()
    )
    now_utc = datetime.now(timezone.utc)
    derived = derive_bot_status(bot, now_utc=now_utc, latest_run=latest_run)
    next_iso = next_scheduled_run_iso(bot, now_utc, latest_run)

    created = bot.created_at
    if created and created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    started_days = max(0, (now_utc - created).days) if created else 0

    pred_count = db.query(BotRun).filter(BotRun.bot_id == bot.id, BotRun.status == "success").count()

    open_rows: list[BotOpenTradeRowOut] = []
    bar_date: Optional[date] = None
    last_close: Optional[float] = None
    if market_data is not None and not market_data.empty:
        bar_date, _o, _h, _l, last_close = _last_bar_ohlc(market_data)

    open_trades = (
        db.query(BotTrade)
        .filter(BotTrade.bot_id == bot.id, BotTrade.status == TRADE_OPEN)
        .order_by(BotTrade.entry_date.desc(), BotTrade.created_at.desc())
        .all()
    )
    for t in open_trades:
        qty = paper_engine.lot_quantity(t)
        entry_comm = paper_engine.lot_entry_commission(bot, t)
        entry_cost = float(t.position_notional) + entry_comm
        u = _per_trade_unrealized(bot, t, market_data) if market_data is not None and not market_data.empty else 0.0
        cur_mv = (qty * last_close) if last_close is not None else None
        unreal_pct = (u / entry_cost * 100.0) if entry_cost > 0 else None
        days_held = max(0, (bar_date - t.entry_date).days) if bar_date else 0
        bars_held = int(t.bars_held) if t.bars_held is not None else None
        horizon = int(t.horizon_days) if t.horizon_days is not None else None
        remaining = max(0, horizon - bars_held) if (horizon is not None and bars_held is not None) else None
        drift_warn = paper_engine.detect_price_basis_drift(t, market_data)
        open_rows.append(
            BotOpenTradeRowOut(
                id=t.id,
                symbol=bot.symbol,
                prediction_run_id=t.prediction_run_id,
                decision_session_id=t.decision_session_id,
                entry_date=t.entry_date,
                entry_price=t.entry_price,
                raw_entry_price=t.raw_entry_price,
                quantity=qty,
                position_notional=float(t.position_notional),
                entry_commission=entry_comm,
                tp_price=t.tp_price,
                sl_price=t.sl_price,
                current_price=last_close,
                current_market_value=cur_mv,
                unrealized_pnl=u,
                unrealized_return_pct=unreal_pct,
                days_held=days_held,
                bars_held=bars_held,
                horizon_days=horizon,
                remaining_bars=remaining,
                status=t.status,
                price_basis_warning=drift_warn,
            )
        )

    pending_runs = paper_engine.pending_entries(db, bot)
    pending_rows = [
        BotPendingEntryRowOut(
            run_id=r.id,
            decision_session_id=r.decision_session_id,
            signal=r.signal,
            confidence=r.confidence,
            intended_entry_session=r.intended_entry_session,
            reserved_notional=r.reserved_notional,
            reserved_commission=r.reserved_commission,
            entry_state=r.entry_state or paper_engine.ENTRY_PENDING,
            rejection_reason=r.entry_rejection_reason,
            created_at=r.created_at,
        )
        for r in pending_runs
    ]

    closed_trades = (
        db.query(BotTrade)
        .filter(BotTrade.bot_id == bot.id, BotTrade.status.in_(all_closed_trade_statuses()))
        .order_by(BotTrade.exit_date.desc(), BotTrade.created_at.desc())
        .all()
    )

    snaps = (
        db.query(BotEquitySnapshot)
        .filter(BotEquitySnapshot.bot_id == bot.id)
        .order_by(BotEquitySnapshot.as_of.asc())
        .all()
    )
    equity_points = [
        BotEquityPointOut(
            as_of=s.as_of,
            total_equity=s.total_equity,
            realized_pnl=s.realized_pnl,
            unrealized_pnl=s.unrealized_pnl,
        )
        for s in snaps
    ]

    runs = (
        db.query(BotRun)
        .filter(BotRun.bot_id == bot.id)
        .order_by(BotRun.run_at.desc())
        .all()
    )
    trade_by_run: dict[str, str] = {}
    for tr in (
        db.query(BotTrade)
        .filter(BotTrade.bot_id == bot.id, BotTrade.prediction_run_id.isnot(None))
        .all()
    ):
        if tr.prediction_run_id:
            trade_by_run[tr.prediction_run_id] = tr.id

    pred_rows: list[BotPredictionHistoryRowOut] = []
    for r in runs:
        tid = trade_by_run.get(r.id)
        exp_status = getattr(r, "explanation_status", None)
        if not exp_status:
            if r.heatmap_path:
                exp_status = "available"
            elif r.status == "success":
                exp_status = "unavailable"
        pred_rows.append(
            BotPredictionHistoryRowOut(
                run_id=r.id,
                run_at=r.run_at,
                chart_date=r.chart_date,
                decision_session_id=r.decision_session_id,
                signal=r.signal,
                confidence=r.confidence,
                label=r.label,
                status=r.status,
                execution_state=r.execution_state,
                entry_state=r.entry_state,
                entry_rejection_reason=r.entry_rejection_reason,
                trade_opened=bool(tid),
                linked_trade_id=tid,
                explanation_status=exp_status,
                worker_exit_class=getattr(r, "worker_exit_class", None),
                duration_ms=getattr(r, "duration_ms", None),
            )
        )

    bot_out = BotOut.model_validate(bot)
    if latest_run:
        bot_out.latest_run = BotRunOut.model_validate(latest_run)
    bot_out = bot_out.model_copy(
        update={
            "derived_status": derived,
            "next_scheduled_run_iso": next_iso,
            "lifecycle_state": getattr(bot, "lifecycle_state", "active"),
            "execution_assumptions": paper_engine.assumptions(bot),
        }
    )

    summary = BotSummarySectionOut(
        id=bot.id,
        symbol=bot.symbol,
        model_filename=bot.model_filename,
        started_at=created,
        runtime_days=bot.runtime_days,
        lifecycle_state=getattr(bot, "lifecycle_state", "active"),
        derived_status=derived,
        next_scheduled_run_iso=next_iso,
        days_running=started_days,
    )

    config = BotConfigSectionOut(
        starting_capital=bot.starting_capital,
        tp_pct=bot.tp_pct,
        sl_pct=bot.sl_pct,
        horizon_days=bot.horizon_days,
        position_size_pct=bot.position_size_pct,
        commission_pct=bot.commission_pct,
        slippage_pct=bot.slippage_pct,
        run_time=bot.run_time,
        timezone=bot.timezone,
        engine_version=paper_engine.engine_version_of(bot),
        position_policy=paper_engine.position_policy_of(bot),
        sizing_basis=getattr(bot, "sizing_basis", None) or (
            paper_engine.SIZING_PREV_CLOSE_EQUITY
            if paper_engine.engine_version_of(bot) == paper_engine.ENGINE_VERSION_V2
            else paper_engine.SIZING_REALIZED_CASH
        ),
        max_concurrent_positions=paper_engine.max_concurrent_of(bot),
        max_gross_exposure_pct=paper_engine.max_gross_exposure_of(bot),
        max_positions_per_symbol=paper_engine.max_positions_per_symbol_of(bot),
    )

    bot_currency = (getattr(bot, "currency", None) or "USD").upper()
    portfolio = BotPortfolioSummaryOut(
        **st.as_dict(),
        currency=bot_currency,
        return_methodology=return_methodology,
    )

    trade_wr, _, trade_wr_n = trade_win_rate_db(db, [bot.id])
    perf = BotPerformanceSectionOut(
        trade_win_rate=trade_wr,
        trade_win_sample=trade_wr_n,
        current_equity=total_eq,
        realized_pnl=realized,
        unrealized_pnl=unreal,
        total_return_pct=total_return_pct,
        accuracy_winning_trades_over_total_closed=win_rate_wins_over_total_closed(db, bot.id),
        closed_trades_count=count_closed_trades(db, bot.id),
        open_trades_count=len(open_trades),
        pending_entries_count=len(pending_rows),
        predictions_count=int(pred_count),
    )

    return BotTradingDetailFullOut(
        bot=bot_out,
        summary=summary,
        config=config,
        portfolio=portfolio,
        performance=perf,
        open_trades_detail=open_rows,
        pending_entries=pending_rows,
        closed_trades=[BotTradeOut.model_validate(t) for t in closed_trades],
        prediction_history=pred_rows,
        equity_history=equity_points,
        recent_runs=[BotRunOut.model_validate(r) for r in runs[:80]],
    )
