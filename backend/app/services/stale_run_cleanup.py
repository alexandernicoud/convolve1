"""Lease-aware crash recovery for abandoned running ``BotRun`` claims (D5).

Reclaims runs whose ``lease_expires_at`` has elapsed (or legacy runs without a lease older than
``stale_after_minutes``), increments ``lease_generation`` to fence out any resumed stale worker,
classifies the interruption as ``recoverable_operational``, and schedules bounded retry backoff.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session

from app.models import Bot, BotRun
from app.services.bot_execution import (
    CLASS_RECOVERABLE,
    MAX_ATTEMPTS,
    _next_retry_for_attempt,
    record_execution_attempt,
    sync_bot_run_summary,
)

logger = logging.getLogger(__name__)


def cleanup_stale_running_runs(
    db: Session,
    *,
    stale_after_minutes: int,
    now_utc: datetime | None = None,
) -> int:
    """Recover running ``BotRun`` rows whose distributed lease expired, fencing out stale workers."""
    if stale_after_minutes <= 0:
        return 0

    now = now_utc or datetime.now(timezone.utc)
    threshold = now - timedelta(minutes=stale_after_minutes)
    ref = func.coalesce(BotRun.heartbeat_at, BotRun.run_started_at, BotRun.run_at)

    stale = (
        db.query(BotRun)
        .filter(
            BotRun.status == "running",
            or_(
                and_(BotRun.lease_expires_at.isnot(None), BotRun.lease_expires_at <= now),
                and_(BotRun.lease_expires_at.is_(None), ref < threshold),
            ),
        )
        .order_by(BotRun.run_at.asc())
        .all()
    )

    if not stale:
        return 0

    count = 0
    for run in stale:
        attempts = int(run.attempts or 1)
        prev_gen = int(run.lease_generation or 1)
        exhausted = attempts >= MAX_ATTEMPTS
        msg = (
            f"Execution lease expired after worker interruption (attempt {attempts}/{MAX_ATTEMPTS}). "
            + ("Max retries exhausted; manual inspection required." if exhausted else "Queued for bounded retry.")
        )
        # Increment lease_generation so any resumed zombie worker is strictly fenced out!
        run.lease_generation = prev_gen + 1
        run.status = "error"
        run.execution_stage = "failed"
        run.failure_class = CLASS_RECOVERABLE
        run.next_retry_at = None if exhausted else _next_retry_for_attempt(attempts, now)
        run.run_finished_at = now
        run.error_message = msg
        db.add(run)

        bot = db.query(Bot).filter(Bot.id == run.bot_id).first()
        if bot is not None:
            sync_bot_run_summary(db, bot, run)
            record_execution_attempt(
                db,
                bot,
                trigger="recovery",
                started_at=now,
                bot_run_id=run.id,
                worker_id=run.worker_id,
                attempt_number=attempts,
                lease_generation=run.lease_generation,
                decision_session_id=run.decision_session_id,
                execution_stage="failed",
                outcome_class=CLASS_RECOVERABLE,
                outcome_code="lease_expired_recovered",
                prediction_status="error",
                reason=msg,
            )
        count += 1

    db.commit()
    logger.warning("Recovered %s expired-lease bot_runs (fenced previous workers)", count)
    return count
