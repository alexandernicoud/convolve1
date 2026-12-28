"""Deterministic paper-bot execution engine with distributed leases, fencing tokens & stage separation (D5).

Used by the scheduled job (Cloud Scheduler -> Cloud Run), the local poller, the deploy hook,
and manual runs: one canonical execution contract.

Key guarantees:
1. Three distinct identities:
   - Scheduler invocation (caller tick)
   - Scientific decision identity: ``(bot_id, execution_key = "<timeframe>:<decision_session_id>")``
   - Execution attempt identity: ``BotExecutionAttempt`` row + monotonic ``lease_generation``
2. Zero long-lived database or wallet row locks during CNN inference:
   - Stage 2 (settlement) commits in a short transaction BEFORE inference.
   - Stage 3 (distributed lease claim) commits ``worker_id`` + incremented ``lease_generation`` + ``lease_expires_at``.
   - Stage 4 (CNN inference) runs completely outside any DB write lock with periodic fenced lease heartbeats.
   - Stage 5 (fenced final commit) opens a fresh short transaction, verifies ``(worker_id, lease_generation)``,
     revalidates ``bot.lifecycle_state``, revalidates wallet reconciliation & current cash/exposure,
     and commits atomically.
3. Stale-worker fencing: any worker whose lease was reclaimed cannot commit predictions, reserve cash,
   open lots, or overwrite the newer worker's status.
4. Explicit retry classification (``recoverable_operational``, ``normal_waiting``,
   ``permanent_configuration``, ``scientific_outcome``) with bounded exponential backoff.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import threading
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from enum import Enum
from pathlib import Path
from typing import Any, Optional

import pandas as pd
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import APP_PROFILE, BOT_DATA_DIR
from app.models import Bot, BotExecutionAttempt, BotRun
from app.services import bot_inference, paper_engine, paper_wallet
from app.services.inference_contracts import (
    EXIT_CANCELLED,
    EXIT_CAPACITY_DEFERRED,
    EXIT_FENCED_OUT,
    EXIT_OK,
    EXIT_OOM_SUSPECTED,
    EXIT_PERMANENT_MODEL_ERROR,
    EXIT_INVALID_OUTPUT,
    EXPLANATION_AVAILABLE,
    EXPLANATION_UNAVAILABLE,
)
from app.services.inference_supervisor import run_isolated_inference, worker_capacity_snapshot
from app.services.bot_schedule import (
    explicit_chart_span,
    timeframe_of,
    utc,
)
from app.services.market_data.calendars import calendar_supported, sessions_in_range
from app.services.market_data.contracts import (
    RECOVERABLE_WAITING_STATES,
    ExecutionState,
    PreparedMarketData,
    PriceAdjustmentPolicy,
)
from app.services.market_data.service import prepare_inference_bars, resolve_model_input_spec
from app.services.model_paths import require_bot_model_file
from app.services.trade_lifecycle import record_equity_snapshot

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 3
LEASE_TTL = timedelta(minutes=10)
STALE_AFTER = timedelta(minutes=15)
HEARTBEAT_INTERVAL_SECONDS = 45.0
MAX_LEASE_RENEWAL_WINDOW = timedelta(minutes=25)
BACKOFF_SCHEDULE_MINUTES = (5, 15, 45)

# Failure / outcome classifications (D5 Section 17)
CLASS_SCIENTIFIC = "scientific_outcome"
CLASS_WAITING = "normal_waiting"
CLASS_RECOVERABLE = "recoverable_operational"
CLASS_PERMANENT = "permanent_configuration"
CLASS_SETTLEMENT_ONLY = "settlement_only"
CLASS_SKIPPED_CLAIMED = "skipped_claimed"

PERMANENT_EXECUTION_STATES = frozenset({
    ExecutionState.INCOMPATIBLE_CHART_SPECIFICATION,
    ExecutionState.UNSUPPORTED_CALENDAR,
    ExecutionState.UNSUPPORTED_INSTRUMENT,
    ExecutionState.UNSUPPORTED_TIMEFRAME,
})

# Stable per-process worker identifier for distributed lease ownership diagnostics
WORKER_ID = f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"

# Per-bot in-process serialization locks for settlement transactions (D7 Section 16;
# complements PostgreSQL SELECT ... FOR UPDATE on bots row).
_bot_settle_locks_guard = threading.Lock()
_bot_settle_locks: dict[str, threading.Lock] = {}


def _bot_settlement_lock(bot_id: str) -> threading.Lock:
    with _bot_settle_locks_guard:
        lock = _bot_settle_locks.get(bot_id)
        if lock is None:
            lock = threading.Lock()
            _bot_settle_locks[bot_id] = lock
        return lock


class BotNotExecutable(Exception):
    """Raised when lifecycle_state does not permit the requested execution."""


class FencedOutError(Exception):
    """Raised when a worker loses lease ownership before committing authoritative results."""


class MarketDataUnavailable(Exception):
    """No completed/validated bar could be loaded; nothing was claimed, so a later attempt may succeed."""

    def __init__(self, message: str, *, state: ExecutionState = ExecutionState.PROVIDER_UNAVAILABLE):
        super().__init__(message)
        self.state = state
        self.recoverable_waiting = state in RECOVERABLE_WAITING_STATES
        self.permanent = state in PERMANENT_EXECUTION_STATES


class BotRunOutcome(str, Enum):
    SKIPPED_ALREADY_RAN = "skipped_already_ran"
    SKIPPED_IN_PROGRESS = "skipped_in_progress"
    CREATED_SUCCESS = "created_success"
    CREATED_ERROR = "created_error"
    FENCED_OUT = "fenced_out"


def _is_postgres(db: Session) -> bool:
    try:
        bind = db.get_bind()
        return bind is not None and bind.dialect.name == "postgresql"
    except Exception:
        return False


def _sanitize_reason(msg: Optional[str]) -> Optional[str]:
    if not msg:
        return None
    line = str(msg).strip().splitlines()[0]
    return line[:260]


def _next_retry_for_attempt(attempt: int, now: datetime) -> Optional[datetime]:
    if attempt >= MAX_ATTEMPTS:
        return None
    idx = min(max(0, attempt - 1), len(BACKOFF_SCHEDULE_MINUTES) - 1)
    return now + timedelta(minutes=BACKOFF_SCHEDULE_MINUTES[idx])


def record_execution_attempt(
    db: Session,
    bot: Bot,
    *,
    trigger: str,
    started_at: datetime,
    outcome_class: str,
    outcome_code: str,
    bot_run_id: Optional[str] = None,
    worker_id: Optional[str] = WORKER_ID,
    attempt_number: Optional[int] = 1,
    lease_generation: Optional[int] = None,
    scheduled_slot_at: Optional[datetime] = None,
    decision_session_id: Optional[str] = None,
    execution_stage: Optional[str] = None,
    prediction_status: Optional[str] = None,
    settlement_events: Optional[dict[str, Any]] = None,
    pending_entry_result: Optional[str] = None,
    reason: Optional[str] = None,
    inference_request_id: Optional[str] = None,
    input_fingerprint: Optional[str] = None,
    model_checksum: Optional[str] = None,
    worker_exit_class: Optional[str] = None,
    explanation_status: Optional[str] = None,
    peak_rss_mb: Optional[float] = None,
    stage_timings: Optional[dict[str, Any]] = None,
) -> BotExecutionAttempt:
    finished = datetime.now(timezone.utc)
    dur_ms = max(0, int((finished - started_at).total_seconds() * 1000))
    summary_json = None
    if settlement_events is not None:
        summary_json = json.dumps({
            "filled": len(settlement_events.get("filled") or []),
            "closed": len(settlement_events.get("closed") or []),
            "cancelled": len(settlement_events.get("cancelled") or []),
            "rejected": len(settlement_events.get("rejected") or []),
            "realized": round(float(settlement_events.get("realized") or 0.0), 4),
        })
    row = BotExecutionAttempt(
        id=str(uuid.uuid4()),
        bot_id=bot.id,
        user_id=bot.user_id,
        bot_run_id=bot_run_id,
        trigger=trigger,
        worker_id=worker_id,
        attempt_number=attempt_number,
        lease_generation=lease_generation,
        scheduled_slot_at=scheduled_slot_at,
        started_at=started_at,
        finished_at=finished,
        duration_ms=dur_ms,
        decision_session_id=decision_session_id,
        execution_stage=execution_stage,
        outcome_class=outcome_class,
        outcome_code=outcome_code,
        prediction_status=prediction_status,
        settlement_summary_json=summary_json,
        pending_entry_result=pending_entry_result,
        reason=_sanitize_reason(reason),
        inference_request_id=inference_request_id,
        input_fingerprint=input_fingerprint,
        model_checksum=model_checksum,
        worker_exit_class=worker_exit_class,
        explanation_status=explanation_status,
        peak_rss_mb=peak_rss_mb,
        stage_timings_json=json.dumps(stage_timings, sort_keys=True) if stage_timings else None,
    )
    db.add(row)
    return row


def sync_bot_run_summary(db: Session, bot: Bot, run: BotRun) -> None:
    bot.last_run_at = run.run_finished_at or run.run_at
    if run.execution_state:
        bot.last_execution_state = run.execution_state
    if run.status == "success":
        bot.last_signal = run.signal or run.label
        bot.last_confidence = run.confidence
        bot.last_chart_date = run.chart_date
        bot.last_inference_at = run.run_finished_at or run.run_at
        if run.decision_session_id:
            bot.last_inference_session_id = run.decision_session_id
            bot.last_observed_session_id = run.decision_session_id
        bot.last_error = None
        if (bot.lifecycle_state or "active") == "active":
            bot.operational_state = "healthy"
    elif run.status == "error":
        bot.last_error = _sanitize_reason(run.error_message)
        if run.failure_class == CLASS_PERMANENT or int(run.attempts or 1) >= MAX_ATTEMPTS:
            bot.operational_state = "blocked"
        else:
            bot.operational_state = "retrying"
    db.add(bot)


def _bot_adjustment_policy(bot: Bot) -> PriceAdjustmentPolicy:
    raw = getattr(bot, "price_adjustment", None)
    if raw:
        try:
            return PriceAdjustmentPolicy(raw)
        except ValueError:
            pass
    return PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST


def _resolve_bot_chart_span(bot: Bot) -> Optional[tuple[str, int]]:
    span = explicit_chart_span(bot)
    if span is not None:
        return span
    if getattr(bot, "source_model_id", None) or getattr(bot, "source_training_run_id", None):
        spec = resolve_model_input_spec(
            bot.user_id,
            model_id=getattr(bot, "source_model_id", None),
            training_run_id=getattr(bot, "source_training_run_id", None),
        )
        if spec.lookback_unit and spec.lookback_count:
            return spec.lookback_unit, spec.lookback_count
    return None


def _resolve_bot_chart_type(bot: Bot) -> str:
    ct = getattr(bot, "chart_type", None)
    if ct in ("candlestick", "line"):
        return ct
    if getattr(bot, "source_model_id", None) or getattr(bot, "source_training_run_id", None):
        spec = resolve_model_input_spec(
            bot.user_id,
            model_id=getattr(bot, "source_model_id", None),
            training_run_id=getattr(bot, "source_training_run_id", None),
        )
        if spec.chart_type in ("candlestick", "line"):
            return spec.chart_type
    return "candlestick"


def _count_missed_decisions(bot: Bot, current_session_id: str) -> int:
    """Count strictly skipped eligible daily trading sessions (excluding weekends/holidays) between last inference and current.

    Conservative D5 policy: missed decisions are recorded for observability only — NEVER retroactively traded.
    """
    if timeframe_of(bot) != "1d":
        return 0
    prev_id = getattr(bot, "last_inference_session_id", None)
    cal_id = getattr(bot, "exchange_calendar", None)
    if not prev_id or not cal_id or not calendar_supported(cal_id):
        return 0
    try:
        prev_d = date.fromisoformat(prev_id)
        curr_d = date.fromisoformat(current_session_id)
    except ValueError:
        return 0
    if curr_d <= prev_d + timedelta(days=1):
        return 0
    between = sessions_in_range(cal_id, prev_d + timedelta(days=1), curr_d - timedelta(days=1))
    return len(between)


def prepare_bot_market_data(db: Session, bot: Bot, now_utc: datetime) -> PreparedMarketData:
    """Provider-independent, calendar-aware, quality-validated market-data preparation for one bot."""
    tf = timeframe_of(bot)
    span = _resolve_bot_chart_span(bot)
    if span is None:
        raise MarketDataUnavailable(
            "Model chart history could not be established; configure an explicit chart lookback before running.",
            state=ExecutionState.INCOMPATIBLE_CHART_SPECIFICATION,
        )
    unit, count = span
    earliest_needed = paper_engine.earliest_needed_bar(db, bot)
    prepared = prepare_inference_bars(
        symbol=bot.symbol,
        timeframe=tf,
        lookback_unit=unit,
        lookback_count=count,
        adjustment=_bot_adjustment_policy(bot),
        exchange_hint=getattr(bot, "exchange_calendar", None) or getattr(bot, "exchange", None),
        now_utc=now_utc,
        earliest_needed_date=earliest_needed,
    )
    if prepared.state != ExecutionState.READY_FOR_INFERENCE or prepared.settlement_bars is None or prepared.chart_bars is None:
        raise MarketDataUnavailable(prepared.message, state=prepared.state)
    return prepared


def load_completed_bars(db: Session, bot: Bot, now_utc: datetime) -> pd.DataFrame:
    """Return validated completed settlement bars (used by close_bot_lifecycle and trade settlement)."""
    prepared = prepare_bot_market_data(db, bot, now_utc)
    return prepared.settlement_bars


def _claim_with_lease(
    db: Session,
    bot: Bot,
    key: str,
    decision_at: datetime,
    decision_session_id: str,
    trigger: str,
    now: datetime,
    *,
    worker_id: str = WORKER_ID,
) -> tuple[Optional[BotRun], BotRun, int]:
    """Atomically claim or reclaim a decision cycle with a persistent distributed lease & fencing generation.

    Returns ``(claimed_run_or_None, run_row, lease_generation)``.
    Commits immediately so no DB write lock is held while CNN inference runs.
    """
    lease_until = now + LEASE_TTL
    run = BotRun(
        id=str(uuid.uuid4()),
        bot_id=bot.id,
        run_at=now,
        run_started_at=now,
        status="running",
        execution_key=key,
        trigger=trigger,
        attempts=1,
        decision_bar_at=decision_at,
        decision_session_id=decision_session_id,
        execution_state=ExecutionState.READY_FOR_INFERENCE.value,
        worker_id=worker_id,
        lease_generation=1,
        lease_expires_at=lease_until,
        heartbeat_at=now,
        execution_stage="claimed",
    )
    db.add(run)
    try:
        db.commit()
        return run, run, 1
    except IntegrityError:
        db.rollback()

    existing = db.query(BotRun).filter(BotRun.bot_id == bot.id, BotRun.execution_key == key).one()
    attempts = int(existing.attempts or 1)
    prev_gen = int(existing.lease_generation or 1)
    started = utc(existing.run_started_at or existing.run_at)
    lease_exp = utc(existing.lease_expires_at)

    # Never auto-retry a permanent configuration error (unless explicitly invoked manually)
    if existing.status == "error":
        if existing.failure_class == CLASS_PERMANENT and trigger != "manual":
            return None, existing, prev_gen
        nxt_retry = utc(existing.next_retry_at)
        if nxt_retry is not None and now < nxt_retry and trigger != "manual":
            return None, existing, prev_gen
        retryable = BotRun.status == "error"
    elif existing.status == "running":
        expired_by_lease = lease_exp is not None and lease_exp <= now
        expired_by_age = lease_exp is None and started is not None and now - started >= STALE_AFTER
        if not (expired_by_lease or expired_by_age):
            return None, existing, prev_gen
        if lease_exp is not None:
            retryable = (BotRun.status == "running") & (BotRun.lease_expires_at <= now)
        else:
            retryable = (BotRun.status == "running") & (func.coalesce(BotRun.run_started_at, BotRun.run_at) <= now - STALE_AFTER)
    else:
        return None, existing, prev_gen

    if attempts >= MAX_ATTEMPTS and trigger != "manual":
        if existing.status == "running":
            existing.status = "error"
            existing.run_finished_at = now
            existing.execution_stage = "failed"
            existing.failure_class = CLASS_RECOVERABLE
            existing.lease_generation = prev_gen + 1
            existing.error_message = "Lease expired: the previous worker stopped before finishing and max retries were reached."
            db.commit()
        return None, existing, prev_gen

    new_gen = prev_gen + 1
    won = (
        db.query(BotRun)
        .filter(
            BotRun.id == existing.id,
            retryable,
            or_(BotRun.lease_generation == prev_gen, BotRun.lease_generation.is_(None)),
        )
        .update(
            {
                BotRun.status: "running",
                BotRun.attempts: attempts + 1,
                BotRun.run_started_at: now,
                BotRun.run_finished_at: None,
                BotRun.error_message: None,
                BotRun.trigger: trigger,
                BotRun.worker_id: worker_id,
                BotRun.lease_generation: new_gen,
                BotRun.lease_expires_at: lease_until,
                BotRun.heartbeat_at: now,
                BotRun.execution_stage: "claimed",
                BotRun.failure_class: None,
                BotRun.next_retry_at: None,
            },
            synchronize_session=False,
        )
    )
    db.commit()
    db.refresh(existing)
    return (existing if won == 1 else None), existing, new_gen


def _renew_lease(db: Session, run_id: str, worker_id: str, lease_gen: int, *, stage: Optional[str] = None) -> bool:
    """Compare-and-set lease renewal; returns False if ownership was lost to another worker."""
    now = datetime.now(timezone.utc)
    vals: dict[Any, Any] = {
        BotRun.heartbeat_at: now,
        BotRun.lease_expires_at: now + LEASE_TTL,
    }
    if stage:
        vals[BotRun.execution_stage] = stage
    updated = (
        db.query(BotRun)
        .filter(
            BotRun.id == run_id,
            BotRun.status == "running",
            BotRun.worker_id == worker_id,
            BotRun.lease_generation == lease_gen,
        )
        .update(vals, synchronize_session=False)
    )
    db.commit()
    return updated == 1


def _assert_lease_owner(db: Session, run_id: str, worker_id: str, lease_gen: int) -> BotRun:
    """Verify worker still holds the active fencing generation inside the committing transaction."""
    q = db.query(BotRun).filter(BotRun.id == run_id)
    if _is_postgres(db):
        q = q.with_for_update()
    run = q.one()
    if run.status != "running" or run.worker_id != worker_id or int(run.lease_generation or 0) != lease_gen:
        raise FencedOutError(
            f"Stale worker {worker_id} (gen={lease_gen}) fenced out by {run.worker_id} (gen={run.lease_generation}, status={run.status})."
        )
    return run


def _persist_artifact(bot: Bot, run_id: str, local_path: Optional[str], name: str) -> Optional[str]:
    if not local_path or APP_PROFILE != "cloud":
        return local_path
    from app.services.durable_outputs import get_artifact_store

    owner = bot.user_id or "shared"
    return get_artifact_store().put_file(f"users/{owner}/bots/{bot.id}/runs/{run_id}/{name}", Path(local_path))


def _settle_existing_positions(db: Session, bot_id: str, prepared: PreparedMarketData, now: datetime) -> dict[str, Any]:
    """Stage 2: Independently settle pending entries & open positions in a serialized short transaction before inference."""
    with _bot_settlement_lock(bot_id):
        q = db.query(Bot).filter(Bot.id == bot_id)
        if _is_postgres(db):
            q = q.with_for_update()
        bot = q.one()
        bars = prepared.settlement_bars
        assert bars is not None
        events = paper_engine.settle(db, bot, bars, exit_run_id=None)
        bot.last_settlement_at = now
        if prepared.decision_candle is not None:
            bot.last_settlement_session_id = prepared.decision_candle.session_id
            bot.last_observed_session_id = prepared.decision_candle.session_id
        if events.get("filled") or events.get("closed") or events.get("rejected") or events.get("cancelled"):
            record_equity_snapshot(db, bot, market_data=bars, bot_run_id=None)
        db.add(bot)
        db.commit()
        return events


def settle_bot_positions_only(
    db: Session,
    bot: Bot,
    *,
    trigger: str = "settlement_only",
    now_utc: Optional[datetime] = None,
) -> dict[str, Any]:
    """Run validated chronological TP/SL/horizon settlement for paused or expired bots without generating new entries."""
    now = utc(now_utc) or datetime.now(timezone.utc)
    started = datetime.now(timezone.utc)
    try:
        prepared = prepare_bot_market_data(db, bot, now)
    except MarketDataUnavailable as exc:
        bot.last_execution_state = exc.state.value
        record_execution_attempt(
            db, bot, trigger=trigger, started_at=started,
            outcome_class=CLASS_WAITING if exc.recoverable_waiting else (CLASS_PERMANENT if exc.permanent else CLASS_RECOVERABLE),
            outcome_code=exc.state.value, execution_stage="market_data", reason=str(exc),
        )
        db.commit()
        return {"settled": False, "state": exc.state.value, "reason": str(exc)}

    events = _settle_existing_positions(db, bot.id, prepared, now)
    fresh = db.get(Bot, bot.id)
    opens_left = len(paper_engine.open_trades(db, fresh))
    ls = (fresh.lifecycle_state or "active").lower()
    if ls == "paused":
        fresh.operational_state = "paused_managing_positions" if opens_left > 0 else "paused"
    elif ls == "expired":
        fresh.operational_state = "paused_managing_positions" if opens_left > 0 else "expired"
    record_execution_attempt(
        db, fresh, trigger=trigger, started_at=started,
        outcome_class=CLASS_SETTLEMENT_ONLY,
        outcome_code="positions_settled" if (events.get("closed") or events.get("filled")) else "positions_checked",
        decision_session_id=prepared.decision_candle.session_id if prepared.decision_candle else None,
        execution_stage="settling",
        settlement_events=events,
        reason=f"Checked open positions under '{ls}' policy (no new discretionary entries). Open lots remaining: {opens_left}.",
    )
    db.commit()
    return {"settled": True, "events": events, "open_positions_remaining": opens_left}


def finalize_closing_bot(
    db: Session,
    bot: Bot,
    *,
    trigger: str = "lifecycle_close",
    now_utc: Optional[datetime] = None,
) -> dict[str, Any]:
    """Orderly settlement + once-only final capital return for a bot in ``closing`` state.

    Preserves canonical D4 lock ordering: PaperWalletAccount -> Bot.
    If validated bars are unavailable, keeps ``closing`` / ``closing_pending_settlement`` (never fabricates fills).
    """
    now = utc(now_utc) or datetime.now(timezone.utc)
    started = datetime.now(timezone.utc)
    try:
        prepared = prepare_bot_market_data(db, bot, now)
    except MarketDataUnavailable as exc:
        bot.operational_state = "closing_pending_settlement"
        bot.last_execution_state = exc.state.value
        record_execution_attempt(
            db, bot, trigger=trigger, started_at=started,
            outcome_class=CLASS_WAITING if exc.recoverable_waiting else CLASS_RECOVERABLE,
            outcome_code="closing_awaiting_market_data",
            execution_stage="settling",
            reason=f"Cannot liquidate open positions yet: {exc}",
        )
        db.commit()
        return {"closed": False, "state": "closing_pending_settlement", "reason": str(exc)}

    bars = prepared.settlement_bars
    assert bars is not None
    owner_id = bot.user_id or ""
    ccy = paper_wallet.normalize_currency(paper_wallet.bot_currency_of(bot))

    # Canonical lock order: PaperWalletAccount FIRST, Bot SECOND!
    paper_wallet._lock_or_create_wallet(db, owner_id, ccy)
    bq = db.query(Bot).filter(Bot.id == bot.id)
    if _is_postgres(db):
        bq = bq.with_for_update()
    locked_bot = bq.one()

    cancelled = paper_engine.cancel_pending_entries(db, locked_bot, reason="Cancelled during bot closure")
    paper_engine.close_all(db, locked_bot, bars)
    db.flush()
    record_equity_snapshot(db, locked_bot, market_data=bars, bot_run_id=None)
    ret_entry = paper_wallet.return_final_bot_capital_in_tx(db, owner_id, bot=locked_bot, market_data=bars)
    locked_bot.lifecycle_state = "closed"
    locked_bot.is_active = False
    locked_bot.operational_state = "closed"
    locked_bot.lifecycle_changed_at = now
    locked_bot.last_settlement_at = now
    from app.services import notifications as notif_svc
    notif_svc.emit_lifecycle_event_in_tx(
        db,
        locked_bot,
        event_type="lifecycle.closed",
        actor="system",
        transition_ref=f"close_finalized:{locked_bot.id}",
    )
    if prepared.decision_candle is not None:
        locked_bot.last_settlement_session_id = prepared.decision_candle.session_id
    record_execution_attempt(
        db, locked_bot, trigger=trigger, started_at=started,
        outcome_class=CLASS_SETTLEMENT_ONLY,
        outcome_code="closing_finalized",
        decision_session_id=prepared.decision_candle.session_id if prepared.decision_candle else None,
        execution_stage="completed",
        reason=(
            f"Finalized closure: cancelled {len(cancelled)} pending entry(ies), settled open positions, "
            + (
                f"returned {paper_wallet.from_minor(ret_entry.amount_minor):,.2f} {ccy} to wallet."
                if ret_entry is not None
                else "no remaining positive cash to return."
            )
        ),
    )
    db.commit()
    return {"closed": True, "returned_entry_id": ret_entry.id if ret_entry else None}


def execute_bot_run(
    db: Session,
    bot: Bot,
    *,
    trigger: str = "schedule",
    now_utc: Optional[datetime] = None,
    scheduled_slot_at: Optional[datetime] = None,
    worker_id: str = WORKER_ID,
) -> tuple[BotRun, BotRunOutcome]:
    """Execute one deterministic paper-bot cycle (Stage 2 settlement -> Stage 3 lease -> Stage 4 inference -> Stage 5 fenced commit)."""
    now = utc(now_utc) or datetime.now(timezone.utc)
    started = datetime.now(timezone.utc)
    ls = (getattr(bot, "lifecycle_state", None) or "active").lower()
    if ls != "active":
        raise BotNotExecutable(f"Bot lifecycle_state is '{ls}' (must be active for new inference).")
    from app.services import beta_policy
    risk_block = beta_policy.scheduled_new_risk_block_reason(db, bot.user_id)
    if risk_block:
        raise BotNotExecutable(
            f"New inference is blocked ({risk_block}). Existing positions remain eligible for settlement."
        )

    try:
        prepared = prepare_bot_market_data(db, bot, now)
    except MarketDataUnavailable as exc:
        bot.last_execution_state = exc.state.value
        if exc.recoverable_waiting:
            bot.operational_state = "waiting_market_data"
            oc = CLASS_WAITING
        elif exc.permanent:
            bot.operational_state = "blocked"
            bot.last_error = _sanitize_reason(str(exc))
            oc = CLASS_PERMANENT
        else:
            bot.operational_state = "retrying"
            bot.last_error = _sanitize_reason(str(exc))
            oc = CLASS_RECOVERABLE
        record_execution_attempt(
            db, bot, trigger=trigger, started_at=started,
            worker_id=worker_id, scheduled_slot_at=scheduled_slot_at,
            outcome_class=oc, outcome_code=exc.state.value,
            execution_stage="market_data", reason=str(exc),
        )
        # Never alert for ordinary waiting states (exchange closed, waiting for candle/publication).
        if not exc.recoverable_waiting:
            from app.services import notifications as notif_svc
            notif_svc.record_operational_incident_in_tx(
                db,
                bot,
                incident_category="market_data_unavailable",
                severity="critical" if exc.permanent else "warning",
                detail=str(exc),
                source_entity_type="bot",
                source_entity_id=bot.id,
            )
        db.add(bot)
        db.commit()
        raise

    # Persist resolved exchange & provider metadata if previously unknown (additive; never invents history)
    if prepared.instrument and prepared.instrument.resolution_status == "resolved":
        if not bot.exchange:
            bot.exchange = prepared.instrument.exchange_code
        if not bot.exchange_calendar:
            bot.exchange_calendar = prepared.instrument.calendar_id
        if not bot.exchange_timezone:
            bot.exchange_timezone = prepared.instrument.exchange_timezone
        if not bot.market_data_provider:
            bot.market_data_provider = prepared.provider_id

    tf = timeframe_of(bot)
    decision_candle = prepared.decision_candle
    assert decision_candle is not None
    session_id = decision_candle.session_id
    key = f"{tf}:{session_id}"
    decision_at = decision_candle.close_time_utc

    # Record missed eligible trading sessions conservatively (observability only; never retroactively trades!)
    missed = _count_missed_decisions(bot, session_id)
    if missed > 0:
        bot.missed_decisions_count = int(bot.missed_decisions_count or 0) + missed
        db.add(bot)
        db.commit()

    # Stage 2: Independent committed settlement BEFORE inference so failed inference never rolls back valid exits.
    settlement_events = _settle_existing_positions(db, bot.id, prepared, now)

    # Stage 3: Atomic distributed lease claim (commits immediately; no lock held during CNN inference!).
    run, existing, lease_gen = _claim_with_lease(
        db, bot, key, decision_at, session_id, trigger, now, worker_id=worker_id
    )
    if run is None:
        outcome = BotRunOutcome.SKIPPED_IN_PROGRESS if existing.status == "running" else BotRunOutcome.SKIPPED_ALREADY_RAN
        if outcome == BotRunOutcome.SKIPPED_ALREADY_RAN:
            bot.last_execution_state = ExecutionState.ALREADY_PROCESSED.value
            if existing.status == "success":
                bot.operational_state = "healthy"
            record_execution_attempt(
                db, bot, trigger=trigger, started_at=started, bot_run_id=existing.id,
                worker_id=worker_id, attempt_number=int(existing.attempts or 1),
                lease_generation=int(existing.lease_generation or 1),
                scheduled_slot_at=scheduled_slot_at, decision_session_id=session_id,
                execution_stage="claimed", outcome_class=CLASS_WAITING,
                outcome_code="already_evaluated" if existing.status == "success" else "retry_backoff_or_permanent",
                settlement_events=settlement_events,
                reason=(
                    "The latest completed candle has already been evaluated."
                    if existing.status == "success"
                    else f"Prior attempt status='{existing.status}' (class={existing.failure_class or 'unknown'})."
                ),
            )
            db.add(bot)
            db.commit()
        else:
            record_execution_attempt(
                db, bot, trigger=trigger, started_at=started, bot_run_id=existing.id,
                worker_id=worker_id, attempt_number=int(existing.attempts or 1),
                lease_generation=int(existing.lease_generation or 1),
                scheduled_slot_at=scheduled_slot_at, decision_session_id=session_id,
                execution_stage="claimed", outcome_class=CLASS_SKIPPED_CLAIMED,
                outcome_code="execution_in_progress",
                settlement_events=settlement_events,
                reason=f"Execution is already owned by worker {existing.worker_id or 'unknown'}.",
            )
            db.commit()
        return existing, outcome

    # Mark bot executing outside any long-lived write lock
    bot_live = db.get(Bot, bot.id)
    if bot_live is not None and (bot_live.lifecycle_state or "active") == "active":
        bot_live.operational_state = "executing"
        db.commit()

    # Stage 4: Run CNN inference OUTSIDE any database transaction/row lock with periodic fenced heartbeat!
    try:
        return _run_inference_and_commit_fenced(
            db,
            bot_id=bot.id,
            run_id=run.id,
            worker_id=worker_id,
            lease_gen=lease_gen,
            prepared=prepared,
            now=now,
            started=started,
            trigger=trigger,
            scheduled_slot_at=scheduled_slot_at,
            settlement_events=settlement_events,
        )
    except FencedOutError as exc:
        logger.warning("Bot %s: %s", bot.id, exc)
        db.rollback()
        fresh_bot = db.get(Bot, bot.id)
        latest_run = db.get(BotRun, run.id)
        if fresh_bot is not None:
            record_execution_attempt(
                db, fresh_bot, trigger=trigger, started_at=started, bot_run_id=run.id,
                worker_id=worker_id, lease_generation=lease_gen,
                scheduled_slot_at=scheduled_slot_at, decision_session_id=session_id,
                execution_stage="fenced_out", outcome_class=CLASS_SKIPPED_CLAIMED,
                outcome_code="fenced_out", reason=str(exc),
            )
            db.commit()
        return latest_run, BotRunOutcome.FENCED_OUT
    except Exception as exc:
        logger.exception("Bot %s: execution of %s failed", bot.id, key)
        db.rollback()
        # Fenced error write: NEVER overwrite status if another worker already reclaimed ownership!
        try:
            failed = _assert_lease_owner(db, run.id, worker_id, lease_gen)
        except FencedOutError:
            db.rollback()
            return db.get(BotRun, run.id), BotRunOutcome.FENCED_OUT
        fail_now = datetime.now(timezone.utc)
        failed.status = "error"
        failed.run_finished_at = fail_now
        failed.execution_stage = "failed"
        failed.failure_class = CLASS_RECOVERABLE
        failed.next_retry_at = _next_retry_for_attempt(int(failed.attempts or 1), fail_now)
        failed.duration_ms = max(0, int((fail_now - started).total_seconds() * 1000))
        failed.error_message = _sanitize_reason(f"Execution failed: {exc}")
        fresh = db.get(Bot, bot.id)
        sync_bot_run_summary(db, fresh, failed)
        record_execution_attempt(
            db, fresh, trigger=trigger, started_at=started, bot_run_id=failed.id,
            worker_id=worker_id, attempt_number=int(failed.attempts or 1),
            lease_generation=lease_gen, scheduled_slot_at=scheduled_slot_at,
            decision_session_id=session_id, execution_stage="failed",
            outcome_class=CLASS_RECOVERABLE, outcome_code="execution_error",
            prediction_status="error", settlement_events=settlement_events,
            reason=str(exc),
        )
        db.commit()
        return failed, BotRunOutcome.CREATED_ERROR


def _run_inference_and_commit_fenced(
    db: Session,
    *,
    bot_id: str,
    run_id: str,
    worker_id: str,
    lease_gen: int,
    prepared: PreparedMarketData,
    now: datetime,
    started: datetime,
    trigger: str,
    scheduled_slot_at: Optional[datetime],
    settlement_events: dict[str, Any],
) -> tuple[BotRun, BotRunOutcome]:
    # Snapshot immutable inference inputs in a read-only query, then close transaction before spawning isolated worker!
    bot_snap = db.get(Bot, bot_id)
    run_snap = db.get(BotRun, run_id)
    assert bot_snap is not None and run_snap is not None
    bars = prepared.settlement_bars
    chart_bars = prepared.chart_bars
    assert bars is not None and chart_bars is not None

    span = _resolve_bot_chart_span(bot_snap)
    chart_type = _resolve_bot_chart_type(bot_snap)
    bot_model_path = bot_snap.model_path
    expected_checksum = getattr(bot_snap, "model_checksum", None)
    prior_fingerprint = getattr(run_snap, "input_fingerprint", None)
    attempt_num = int(run_snap.attempts or 1)
    decision_session_id = run_snap.decision_session_id or (
        prepared.decision_candle.session_id if prepared.decision_candle else pd.Timestamp(bars.index[-1]).strftime("%Y-%m-%d")
    )
    decision_bar_at = run_snap.decision_bar_at or (
        prepared.decision_candle.close_time_utc if prepared.decision_candle else now
    )
    bot_symbol = bot_snap.symbol
    bot_tf = timeframe_of(bot_snap)
    bot_conf = bot_snap.confidence_threshold
    bot_img_size = bot_snap.img_size
    bot_adj = _bot_adjustment_policy(bot_snap).value
    bot_assumptions = paper_engine.assumptions(bot_snap)

    if not _renew_lease(db, run_id, worker_id, lease_gen, stage="materializing_model"):
        raise FencedOutError("Lease lost before isolated inference began.")

    # Release any read transaction snapshot while the isolated subprocess executes
    db.rollback()

    hb_deadline = datetime.now(timezone.utc) + MAX_LEASE_RENEWAL_WINDOW

    def _on_heartbeat() -> bool:
        if datetime.now(timezone.utc) >= hb_deadline:
            return False
        from app.db import SessionLocal

        hb_db = SessionLocal()
        try:
            return _renew_lease(hb_db, run_id, worker_id, lease_gen)
        except Exception:
            logger.debug("Lease heartbeat error for run %s", run_id, exc_info=True)
            return True  # Transient DB hiccup should not prematurely kill a healthy worker
        finally:
            hb_db.close()

    def _on_cancel_check() -> bool:
        from app.db import SessionLocal

        c_db = SessionLocal()
        try:
            b = c_db.get(Bot, bot_id)
            if b is None:
                return True
            return (b.lifecycle_state or "active").lower() != "active"
        except Exception:
            return False
        finally:
            c_db.close()

    def _on_stage_update(stage: str) -> None:
        from app.db import SessionLocal

        s_db = SessionLocal()
        try:
            _renew_lease(s_db, run_id, worker_id, lease_gen, stage=stage)
        except Exception:
            pass
        finally:
            s_db.close()

    publish_dir = Path(BOT_DATA_DIR) / "runs" / bot_id / decision_session_id / run_id
    sup = run_isolated_inference(
        bot_id=bot_id,
        run_id=run_id,
        attempt_number=attempt_num,
        worker_id=worker_id,
        lease_generation=lease_gen,
        stored_model_path=bot_model_path,
        expected_model_checksum=expected_checksum,
        symbol=bot_symbol,
        timeframe=bot_tf,
        decision_session_id=decision_session_id,
        decision_bar_at=decision_bar_at,
        chart_bars=chart_bars,
        chart_type=chart_type,
        img_size=bot_img_size,
        price_adjustment=bot_adj,
        confidence_threshold=bot_conf,
        output_publish_dir=publish_dir,
        on_heartbeat=_on_heartbeat,
        on_cancel_check=_on_cancel_check,
        on_stage_update=_on_stage_update,
        heartbeat_interval_s=HEARTBEAT_INTERVAL_SECONDS,
        generate_gradcam=True,
    )

    if sup.exit_class == EXIT_FENCED_OUT:
        raise FencedOutError("Lease ownership transferred during isolated inference.")

    # Stage 5: Short fenced transaction — revalidate ownership, lifecycle, wallet reconciliation & live capital!
    run = _assert_lease_owner(db, run_id, worker_id, lease_gen)
    bq = db.query(Bot).filter(Bot.id == bot_id)
    if _is_postgres(db):
        bq = bq.with_for_update()
    bot = bq.one()

    fin_now = datetime.now(timezone.utc)
    dur_ms = max(0, int((fin_now - started).total_seconds() * 1000))

    # Resource admission deferral: release claim cleanly without burning failure retries!
    if sup.exit_class == EXIT_CAPACITY_DEFERRED:
        run.status = "error"
        run.execution_stage = "waiting_capacity"
        run.failure_class = CLASS_WAITING
        run.worker_exit_class = EXIT_CAPACITY_DEFERRED
        run.inference_request_id = sup.request_id
        run.input_fingerprint = sup.input_fingerprint
        run.attempts = max(0, int(run.attempts or 1) - 1)  # Do not burn retry budget on admission deferral
        run.next_retry_at = fin_now + timedelta(minutes=1)
        run.run_finished_at = fin_now
        run.duration_ms = dur_ms
        run.error_message = _sanitize_reason(sup.error_message)
        if (bot.lifecycle_state or "active").lower() == "active":
            bot.operational_state = "waiting_capacity"
        record_execution_attempt(
            db, bot, trigger=trigger, started_at=started, bot_run_id=run.id,
            worker_id=worker_id, attempt_number=attempt_num, lease_generation=lease_gen,
            scheduled_slot_at=scheduled_slot_at, decision_session_id=decision_session_id,
            execution_stage="waiting_capacity", outcome_class=CLASS_WAITING,
            outcome_code="capacity_deferred", prediction_status="deferred",
            settlement_events=settlement_events, reason=sup.error_message,
            inference_request_id=sup.request_id, input_fingerprint=sup.input_fingerprint,
            model_checksum=sup.model_checksum, worker_exit_class=EXIT_CAPACITY_DEFERRED,
        )
        db.commit()
        db.refresh(run)
        return run, BotRunOutcome.SKIPPED_IN_PROGRESS

    # Lifecycle cancelled mid-inference (bot paused or closed by user)
    if sup.exit_class == EXIT_CANCELLED:
        cur_ls = (bot.lifecycle_state or "active").lower()
        run.status = "error"
        run.execution_stage = "cancelled"
        run.failure_class = CLASS_WAITING
        run.worker_exit_class = EXIT_CANCELLED
        run.inference_request_id = sup.request_id
        run.input_fingerprint = sup.input_fingerprint
        run.model_checksum = sup.model_checksum
        run.run_finished_at = fin_now
        run.duration_ms = dur_ms
        run.error_message = _sanitize_reason(sup.error_message)
        record_execution_attempt(
            db, bot, trigger=trigger, started_at=started, bot_run_id=run.id,
            worker_id=worker_id, attempt_number=attempt_num, lease_generation=lease_gen,
            scheduled_slot_at=scheduled_slot_at, decision_session_id=decision_session_id,
            execution_stage="cancelled", outcome_class=CLASS_WAITING,
            outcome_code=f"cancelled_lifecycle_{cur_ls}", prediction_status="cancelled",
            settlement_events=settlement_events, reason=sup.error_message,
            inference_request_id=sup.request_id, input_fingerprint=sup.input_fingerprint,
            model_checksum=sup.model_checksum, worker_exit_class=EXIT_CANCELLED,
            stage_timings=sup.stage_timings_ms,
        )
        db.commit()
        db.refresh(run)
        return run, BotRunOutcome.SKIPPED_ALREADY_RAN

    # Persist immutable model checksum once established (never mutates an already-established checksum!)
    if sup.model_checksum and not getattr(bot, "model_checksum", None):
        bot.model_checksum = sup.model_checksum

    # Detect input-data revision between retry attempts (D6 Section 4.2)
    input_drift_warning: Optional[str] = None
    if prior_fingerprint and sup.input_fingerprint and prior_fingerprint != sup.input_fingerprint:
        input_drift_warning = (
            f"Market-data input fingerprint changed between attempt {attempt_num - 1} and attempt {attempt_num} "
            "(historical bar values revised by provider)."
        )

    meta: dict[str, Any] = {
        "execution_key": run.execution_key,
        "decision_session_id": run.decision_session_id,
        "trigger": run.trigger,
        "attempt": run.attempts,
        "worker_id": worker_id,
        "lease_generation": lease_gen,
        "inference_request_id": sup.request_id,
        "model_checksum": sup.model_checksum,
        "input_fingerprint": sup.input_fingerprint,
        "model_cache_hit": sup.cache_hit,
        "worker_exit_class": sup.exit_class,
        "explanation_status": sup.explanation_status,
        "runtime_version": sup.runtime_version,
        "peak_rss_mb": sup.peak_rss_mb,
        "stage_timings_ms": sup.stage_timings_ms or {},
        "decision_bar": prepared.decision_candle.close_time_utc.isoformat() if prepared.decision_candle else pd.Timestamp(bars.index[-1]).isoformat(),
        "bars_used": int(len(bars)),
        "chart_bars_used": int(len(chart_bars)),
        "market_data_provider": prepared.provider_id,
        "cache_hit": prepared.cache_hit,
        "exchange_calendar": prepared.instrument.calendar_id if prepared.instrument else None,
        "price_adjustment": bot_adj,
        "assumptions": bot_assumptions,
        "settlement": settlement_events,
    }
    if input_drift_warning:
        meta["input_drift_warning"] = input_drift_warning
    if span is not None:
        meta["chart_span"] = f"{span[1]} {span[0]}"
    meta["chart_type"] = chart_type

    diagnostics_payload = {
        "inference_request_id": sup.request_id,
        "model_checksum": sup.model_checksum,
        "input_fingerprint": sup.input_fingerprint,
        "model_cache_hit": sup.cache_hit,
        "worker_exit_class": sup.exit_class,
        "explanation_status": sup.explanation_status,
        "runtime_version": sup.runtime_version,
        "peak_rss_mb": sup.peak_rss_mb,
        "stage_timings_ms": sup.stage_timings_ms or {},
        "warnings": (sup.result.warnings if sup.result else []) + ([input_drift_warning] if input_drift_warning else []),
    }

    run.run_finished_at = fin_now
    run.duration_ms = dur_ms
    run.inference_request_id = sup.request_id
    run.model_checksum = sup.model_checksum
    run.input_fingerprint = sup.input_fingerprint
    run.worker_exit_class = sup.exit_class
    run.explanation_status = sup.explanation_status
    run.runtime_diagnostics_json = json.dumps(diagnostics_payload, default=str)

    pending_entry_result: Optional[str] = None
    attempt_class = CLASS_SCIENTIFIC
    attempt_code = "prediction_recorded"
    attempt_reason: Optional[str] = None

    if sup.ok and sup.result is not None:
        wres = sup.result
        run.label = wres.label_legacy
        run.signal = wres.signal
        run.confidence = wres.probability
        run.chart_path = _persist_artifact(bot, run.id, sup.chart_path, "chart.png")
        run.heatmap_path = _persist_artifact(bot, run.id, sup.heatmap_path, "heatmap.png")
        run.chart_date = run.decision_bar_at
        run.status = "success"
        run.execution_state = ExecutionState.READY_FOR_INFERENCE.value
        run.execution_stage = "completed"
        run.failure_class = CLASS_SCIENTIFIC
        run.error_message = None
        meta["gradcam_ok"] = sup.explanation_status == EXPLANATION_AVAILABLE
        meta["gradcam_error"] = wres.explanation_error
        meta["model_io"] = {
            "input_shape": wres.model_input_shape,
            "output_shape": wres.model_output_shape,
            "head": wres.model_head,
            "preprocess": wres.preprocess_version,
        }
        meta["raw_probability"] = wres.probability

        # Revalidate lifecycle, operational restrictions & wallet accounting BEFORE accepting any new entry!
        cur_ls = (bot.lifecycle_state or "active").lower()
        from app.services import beta_policy
        risk_block = beta_policy.scheduled_new_risk_block_reason(db, bot.user_id)
        if wres.signal == "BUY":
            if cur_ls != "active":
                run.entry_state = "skipped_lifecycle_changed"
                run.entry_rejection_reason = f"Bot transitioned to '{cur_ls}' during inference; entry not accepted."
                pending_entry_result = run.entry_state
                attempt_code = "signal_skipped_lifecycle"
                attempt_reason = run.entry_rejection_reason
            elif risk_block:
                run.entry_state = "skipped_new_risk_blocked"
                run.entry_rejection_reason = (
                    f"New entries are blocked ({risk_block}); the recorded prediction was retained "
                    "and existing positions remain eligible for settlement."
                )
                pending_entry_result = run.entry_state
                attempt_code = "signal_blocked_new_risk"
                attempt_reason = run.entry_rejection_reason
            else:
                wallet_check = paper_wallet.get_account_summary(db, bot.user_id or "")["reconciliation"]
                if not wallet_check["reconciled"]:
                    run.entry_state = "skipped_accounting_discrepancy"
                    run.entry_rejection_reason = "Account paper wallet has an unresolved reconciliation discrepancy; new entries paused."
                    pending_entry_result = run.entry_state
                    attempt_code = "signal_blocked_reconciliation"
                    attempt_reason = run.entry_rejection_reason
                else:
                    # Re-reads live post-transfer cash, reserves, open positions & exposure inside this transaction!
                    pending_entry_result = paper_engine.queue_entry(db, bot, run, bars=bars)
                    meta["entry"] = pending_entry_result
                    meta["entry_rejection_reason"] = run.entry_rejection_reason
                    meta["reserved_notional"] = run.reserved_notional
                    meta["reserved_commission"] = run.reserved_commission
                    attempt_code = f"buy_{pending_entry_result}"
                    attempt_reason = run.entry_rejection_reason or f"BUY signal ({float(wres.probability or 0.0):.3f}) -> {pending_entry_result}"
        else:
            attempt_code = "hold_signal"
            attempt_reason = f"Model predicted {wres.signal or 'NO_BUY'} (probability {float(wres.probability or 0.0):.3f})."
    else:
        permanent_failure = (not sup.recoverable) or sup.exit_class in (EXIT_PERMANENT_MODEL_ERROR, EXIT_INVALID_OUTPUT)
        run.status = "error"
        run.execution_stage = "failed"
        run.failure_class = CLASS_PERMANENT if permanent_failure else CLASS_RECOVERABLE
        run.next_retry_at = None if permanent_failure else _next_retry_for_attempt(int(run.attempts or 1), fin_now)
        run.error_message = _sanitize_reason(sup.error_message or "Isolated inference worker failed")
        attempt_class = run.failure_class
        attempt_code = sup.exit_class or ("permanent_error" if permanent_failure else "inference_error")
        attempt_reason = run.error_message

    st = paper_engine.portfolio_state(db, bot, bars)
    meta["portfolio_state"] = st.as_dict()
    run.pnl = float(settlement_events.get("realized") or 0.0)
    run.equity = st.current_equity
    run.run_metadata_json = json.dumps(meta, default=str)
    record_equity_snapshot(db, bot, market_data=bars, bot_run_id=run.id)
    sync_bot_run_summary(db, bot, run)
    record_execution_attempt(
        db, bot, trigger=trigger, started_at=started, bot_run_id=run.id,
        worker_id=worker_id, attempt_number=int(run.attempts or 1),
        lease_generation=lease_gen, scheduled_slot_at=scheduled_slot_at,
        decision_session_id=run.decision_session_id, execution_stage=run.execution_stage,
        outcome_class=attempt_class, outcome_code=attempt_code,
        prediction_status=run.status, settlement_events=settlement_events,
        pending_entry_result=pending_entry_result, reason=attempt_reason,
        inference_request_id=sup.request_id, input_fingerprint=sup.input_fingerprint,
        model_checksum=sup.model_checksum, worker_exit_class=sup.exit_class,
        explanation_status=sup.explanation_status, peak_rss_mb=sup.peak_rss_mb,
        stage_timings=sup.stage_timings_ms,
    )
    # D9: Authoritative in-transaction notification events & operational incident lifecycle
    from app.services import notifications as notif_svc
    if run.status == "success":
        notif_svc.emit_prediction_event_in_tx(
            db,
            bot,
            run,
            entry_result=pending_entry_result,
            rejection_reason=run.entry_rejection_reason,
        )
        # D9-R: Emit distinct entry reservation event when a BUY signal establishes a pending
        # simulated entry reservation (never conflated with BUY prediction or executed trade).
        if pending_entry_result == paper_engine.ENTRY_PENDING:
            notif_svc.emit_entry_reserved_in_tx(
                db,
                bot,
                run_id=str(run.id),
                symbol=str(bot.symbol or ""),
                confidence=float(run.probability) if run.probability is not None else None,
                reserved_notional=float(run.reserved_notional) if run.reserved_notional is not None else None,
            )
        if pending_entry_result == "skipped_accounting_discrepancy":
            notif_svc.record_operational_incident_in_tx(
                db,
                bot,
                incident_category="reconciliation_failure",
                severity="critical",
                detail=run.entry_rejection_reason or "Account paper wallet has an unresolved reconciliation discrepancy.",
                source_entity_type="bot_run",
                source_entity_id=run.id,
            )
        else:
            notif_svc.resolve_operational_incidents_in_tx(
                db,
                bot,
                categories=["permanent_failure", "retry_exhausted", "market_data_unavailable", "model_incompatible"],
            )
    elif run.status == "error":
        if run.failure_class == CLASS_PERMANENT:
            inc_cat = (
                "model_incompatible"
                if sup.exit_class in (EXIT_PERMANENT_MODEL_ERROR, EXIT_INVALID_OUTPUT)
                else "permanent_failure"
            )
            notif_svc.record_operational_incident_in_tx(
                db,
                bot,
                incident_category=inc_cat,
                severity="critical",
                detail=run.error_message or "Permanent execution failure.",
                source_entity_type="bot_run",
                source_entity_id=run.id,
            )
        elif int(run.attempts or 1) >= MAX_ATTEMPTS:
            notif_svc.record_operational_incident_in_tx(
                db,
                bot,
                incident_category="retry_exhausted",
                severity="critical",
                detail=run.error_message or f"Execution failed after {int(run.attempts or 1)} attempts.",
                source_entity_type="bot_run",
                source_entity_id=run.id,
            )
    db.commit()
    db.refresh(run)
    return run, (BotRunOutcome.CREATED_SUCCESS if run.status == "success" else BotRunOutcome.CREATED_ERROR)


def is_runtime_expired(bot: Bot, now_utc: datetime) -> bool:
    if bot.runtime_days is None:
        return False
    created_at = utc(bot.created_at) or utc(now_utc)
    return utc(now_utc) > created_at + timedelta(days=bot.runtime_days)
