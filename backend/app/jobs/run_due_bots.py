"""Deterministic scheduled dispatcher for paper bots (Cloud Run Job + local poller) (D5).

    python -m app.jobs.run_due_bots

Features:
- Single authoritative eligibility evaluator distinguishing:
  * ``FULL_CYCLE``: active, due, entitled bots -> settlement + CNN inference + fenced entry.
  * ``SETTLEMENT_ONLY``: paused/expired bots with open lots or pending entries -> validated TP/SL/horizon exits only.
  * ``FINALIZE_CLOSING``: closing bots -> liquidate on validated bars + once-only final wallet capital return.
- Bounded batch size (``MAX_BATCH_SIZE``) and per-account fairness cap (``MAX_PER_ACCOUNT_PER_TICK``)
  with deterministic round-robin ordering so no single account or slow bot starves others.
- Deferred bots are recorded honestly under ``deferred_capacity`` (never misclassified as failed predictions).
"""

from __future__ import annotations

import json
import logging
import os
import sys
from collections import deque
from datetime import datetime, timezone
from enum import Enum
from typing import Optional

from sqlalchemy import or_

from app import config, ml_versions
from app.config import configure_logging
from app.db import SessionLocal, init_db
from app.models import Bot
from app.services import paper_engine
from app.services.bot_execution import (
    CLASS_PERMANENT,
    MAX_ATTEMPTS,
    WORKER_ID,
    BotNotExecutable,
    BotRunOutcome,
    MarketDataUnavailable,
    execute_bot_run,
    finalize_closing_bot,
    is_runtime_expired,
    settle_bot_positions_only,
)
from app.services.bot_schedule import RETRY_AFTER, is_due, latest_slot, utc
from app.services.stale_run_cleanup import cleanup_stale_running_runs

logger = logging.getLogger(__name__)

MAX_BATCH_SIZE = max(1, int(os.environ.get("BOT_SCHEDULER_MAX_BATCH", "25")))
MAX_PER_ACCOUNT_PER_TICK = max(1, int(os.environ.get("BOT_SCHEDULER_MAX_PER_ACCOUNT", "5")))
SETTLEMENT_CHECK_INTERVAL_MINUTES = 30


class WorkKind(str, Enum):
    NONE = "none"
    FULL_CYCLE = "full_cycle"
    SETTLEMENT_ONLY = "settlement_only"
    FINALIZE_CLOSING = "finalize_closing"
    EXPIRE_TRANSITION = "expire_transition"


def is_bot_due_now(bot: Bot, now_utc: datetime) -> bool:
    return is_due(bot, now_utc)


def evaluate_bot_work_eligibility(db, bot: Bot, now: datetime) -> WorkKind:
    """Single authoritative eligibility check distinguishing new inference from existing-position settlement."""
    ls = (bot.lifecycle_state or "active").lower()
    if ls in ("closed", "archived"):
        return WorkKind.NONE
    if ls == "closing":
        return WorkKind.FINALIZE_CLOSING
    if ls == "active" and is_runtime_expired(bot, now):
        return WorkKind.EXPIRE_TRANSITION
    if ls in ("paused", "expired"):
        has_open = len(paper_engine.open_trades(db, bot)) > 0
        has_pending = len(paper_engine.pending_entries(db, bot)) > 0
        if not (has_open or has_pending):
            return WorkKind.NONE
        last_settle = utc(getattr(bot, "last_settlement_at", None))
        if last_settle is None or (now - last_settle).total_seconds() >= SETTLEMENT_CHECK_INTERVAL_MINUTES * 60:
            return WorkKind.SETTLEMENT_ONLY
        return WorkKind.NONE
    if ls == "active":
        if is_due(bot, now):
            return WorkKind.FULL_CYCLE
        return WorkKind.NONE
    return WorkKind.NONE


def _empty_summary() -> dict[str, int]:
    return {
        "candidates": 0,
        "due": 0,
        "skipped_schedule": 0,
        "skipped_idempotent": 0,
        "skipped_in_progress": 0,
        "no_new_data": 0,
        "deactivated_expired": 0,
        "settlement_only_runs": 0,
        "closing_finalized": 0,
        "closing_pending": 0,
        "deferred_capacity": 0,
        "fenced_out": 0,
        "success": 0,
        "error": 0,
        "stale_runs_cleaned": 0,
        "skipped_unentitled": 0,
        "skipped_market_data": 0,
        "skipped_new_risk": 0,
    }


def _take_slot(db, bot_id: str, slot: datetime, now: datetime) -> bool:
    """Record this attempt; False when another worker attempted the slot moments ago."""
    won = (
        db.query(Bot)
        .filter(
            Bot.id == bot_id,
            or_(Bot.last_slot_at.is_(None), Bot.last_slot_at < slot),
            or_(Bot.last_attempt_at.is_(None), Bot.last_attempt_at < slot, Bot.last_attempt_at <= now - RETRY_AFTER),
        )
        .update({Bot.last_attempt_at: now}, synchronize_session=False)
    )
    db.commit()
    return won == 1


def _finish_slot(db, bot_id: str, slot: datetime) -> None:
    db.query(Bot).filter(Bot.id == bot_id).update({Bot.last_slot_at: slot}, synchronize_session=False)
    db.commit()


def _fair_round_robin(items: list[tuple[Bot, WorkKind]]) -> list[tuple[Bot, WorkKind]]:
    """Deterministic account-fair round-robin ordering (oldest-attempted first per account)."""
    buckets: dict[str, deque[tuple[Bot, WorkKind]]] = {}
    for bot, kind in sorted(
        items,
        key=lambda pair: (
            utc(pair[0].last_attempt_at) or datetime.min.replace(tzinfo=timezone.utc),
            pair[0].id,
        ),
    ):
        acct = bot.user_id or "_shared"
        buckets.setdefault(acct, deque()).append((bot, kind))

    ordered: list[tuple[Bot, WorkKind]] = []
    acct_keys = sorted(buckets.keys())
    while acct_keys:
        next_keys: list[str] = []
        for k in acct_keys:
            q = buckets[k]
            if q:
                ordered.append(q.popleft())
            if q:
                next_keys.append(k)
        acct_keys = next_keys
    return ordered


def run_due_bots_once(now_utc: Optional[datetime] = None) -> dict[str, int]:
    summary = _empty_summary()
    if not config.LIVE_DEPLOY_ENABLED or not config.SCHEDULED_BOTS_ENABLED:
        logger.info(
            "run_due_bots_once: no-op (LIVE_DEPLOY_ENABLED=%s, SCHEDULED_BOTS_ENABLED=%s)",
            config.LIVE_DEPLOY_ENABLED,
            config.SCHEDULED_BOTS_ENABLED,
        )
        return summary

    init_db()
    now = utc(now_utc) or datetime.now(timezone.utc)
    db = SessionLocal()
    try:
        summary["stale_runs_cleaned"] = cleanup_stale_running_runs(
            db, stale_after_minutes=config.STALE_RUNNING_RUN_MINUTES, now_utc=now
        )
        query = db.query(Bot).filter(Bot.lifecycle_state.in_(("active", "paused", "closing", "expired")))
        if not config.AUTH_REQUIRED:
            query = query.filter(or_(Bot.user_id == config.USER_ID, Bot.user_id.is_(None)))
        bots = query.all()
        summary["candidates"] = len(bots)

        unentitled: set = set()
        if config.BILLING_MODE != "off":
            from app.billing import entitlements

            unentitled = entitlements.owners_without_access(db, [b.user_id for b in bots], now)

        from app.services import market_data_access

        eligible: list[tuple[Bot, WorkKind]] = []
        for bot in bots:
            kind = evaluate_bot_work_eligibility(db, bot, now)
            if kind == WorkKind.NONE:
                summary["skipped_schedule"] += 1
                continue
            # Never block closing/settlement of existing open positions solely on plan expiry!
            if kind == WorkKind.FULL_CYCLE:
                if bot.user_id in unentitled or (config.BILLING_MODE != "off" and not bot.user_id):
                    summary["skipped_unentitled"] += 1
                    continue
                if not market_data_access.allowed(bot.user_id):
                    summary["skipped_market_data"] += 1
                    continue
                from app.services import beta_policy

                block_reason = beta_policy.scheduled_new_risk_block_reason(db, bot.user_id)
                if block_reason:
                    summary["skipped_new_risk"] += 1
                    has_open = len(paper_engine.open_trades(db, bot)) > 0
                    has_pending = len(paper_engine.pending_entries(db, bot)) > 0
                    if has_open or has_pending:
                        kind = WorkKind.SETTLEMENT_ONLY
                    else:
                        continue
            eligible.append((bot, kind))

        ordered = _fair_round_robin(eligible)
        processed_total = 0
        processed_per_acct: dict[str, int] = {}

        for bot, kind in ordered:
            acct = bot.user_id or "_shared"
            if processed_total >= MAX_BATCH_SIZE or processed_per_acct.get(acct, 0) >= MAX_PER_ACCOUNT_PER_TICK:
                summary["deferred_capacity"] += 1
                continue

            if kind == WorkKind.EXPIRE_TRANSITION:
                logger.info("Bot %s runtime expired; cancelling pending entries & marking expired", bot.id)
                paper_engine.cancel_pending_entries(db, bot, reason="Bot runtime period expired")
                opens_left = len(paper_engine.open_trades(db, bot))
                bot.lifecycle_state = "expired"
                bot.is_active = False
                bot.lifecycle_changed_at = now
                bot.operational_state = "paused_managing_positions" if opens_left > 0 else "expired"
                from app.services import notifications as notif_svc
                notif_svc.emit_lifecycle_event_in_tx(
                    db, bot, event_type="lifecycle.expired", actor="system", transition_ref=f"expired:{bot.id}"
                )
                db.commit()
                summary["deactivated_expired"] += 1
                continue

            if kind == WorkKind.FINALIZE_CLOSING:
                processed_total += 1
                processed_per_acct[acct] = processed_per_acct.get(acct, 0) + 1
                try:
                    res = finalize_closing_bot(db, bot, trigger="lifecycle_close", now_utc=now)
                    if res.get("closed"):
                        summary["closing_finalized"] += 1
                    else:
                        summary["closing_pending"] += 1
                except Exception:
                    logger.exception("Bot %s: closing finalization failed", bot.id)
                    db.rollback()
                    summary["error"] += 1
                continue

            if kind == WorkKind.SETTLEMENT_ONLY:
                processed_total += 1
                processed_per_acct[acct] = processed_per_acct.get(acct, 0) + 1
                try:
                    settle_bot_positions_only(db, bot, trigger="settlement_only", now_utc=now)
                    summary["settlement_only_runs"] += 1
                except Exception:
                    logger.exception("Bot %s: settlement-only check failed", bot.id)
                    db.rollback()
                    summary["error"] += 1
                continue

            # FULL_CYCLE for active due bot
            slot = latest_slot(bot, now)
            if not _take_slot(db, bot.id, slot, now):
                summary["skipped_in_progress"] += 1
                continue
            processed_total += 1
            processed_per_acct[acct] = processed_per_acct.get(acct, 0) + 1
            summary["due"] += 1
            db.refresh(bot)
            finished = True
            try:
                run, outcome = execute_bot_run(
                    db, bot, trigger="schedule", now_utc=now, scheduled_slot_at=slot, worker_id=WORKER_ID
                )
                if outcome == BotRunOutcome.CREATED_SUCCESS:
                    summary["success"] += 1
                elif outcome == BotRunOutcome.CREATED_ERROR:
                    summary["error"] += 1
                    finished = (run.failure_class == CLASS_PERMANENT) or (int(run.attempts or 1) >= MAX_ATTEMPTS)
                elif outcome == BotRunOutcome.SKIPPED_IN_PROGRESS:
                    summary["skipped_in_progress"] += 1
                    finished = False
                elif outcome == BotRunOutcome.FENCED_OUT:
                    summary["fenced_out"] += 1
                    finished = False
                elif run.status == "success":
                    summary["no_new_data"] += 1
                else:
                    summary["skipped_idempotent"] += 1
            except MarketDataUnavailable as exc:
                if getattr(exc, "recoverable_waiting", False):
                    logger.info("Bot %s waiting (%s): %s", bot.id, exc.state.value, exc)
                    summary["no_new_data"] += 1
                else:
                    logger.warning("Bot %s unavailable (%s): %s", bot.id, exc.state.value, exc)
                    summary["error"] += 1
                finished = bool(getattr(exc, "permanent", False))
            except BotNotExecutable:
                logger.info("Bot %s: lifecycle changed before execution", bot.id)
            except Exception:
                logger.exception("Bot %s: unexpected failure", bot.id)
                db.rollback()
                summary["error"] += 1
                finished = False
            if finished:
                _finish_slot(db, bot.id, slot)
    finally:
        db.close()

    logger.info("run_due_bots summary %s", json.dumps(summary, sort_keys=True))
    return summary


def main() -> int:
    configure_logging()
    logger.info(
        "run_due_bots job start (worker=%s live=%s scheduled=%s auth_required=%s batch_cap=%s per_acct_cap=%s)",
        WORKER_ID,
        config.LIVE_DEPLOY_ENABLED,
        config.SCHEDULED_BOTS_ENABLED,
        config.AUTH_REQUIRED,
        MAX_BATCH_SIZE,
        MAX_PER_ACCOUNT_PER_TICK,
    )
    problems = ml_versions.version_mismatches()
    if problems:
        logger.error("ML package versions do not match requirements.txt; models may not load: %s", "; ".join(problems))
    try:
        run_due_bots_once()
    except Exception:
        logger.exception("run_due_bots job failed (database or configuration)")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
