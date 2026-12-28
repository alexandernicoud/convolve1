"""In-process paper-bot scheduler for local development with inspectable status & clean reload shutdown (D5).

Polls ``run_due_bots_once`` on an interval so local ``uvicorn`` keeps bots running without
Cloud Run Jobs. Overlapping ticks are skipped in-process; cross-process mutual exclusion and
stale-worker fencing are enforced in the database via ``bot_execution`` leases.
"""

from __future__ import annotations

import logging
import threading
from datetime import datetime, timezone
from typing import Any, Optional

from app.config import (
    BOT_INPROCESS_SCHEDULER,
    BOT_POLL_INTERVAL_SECONDS,
    LIVE_DEPLOY_ENABLED,
    SCHEDULED_BOTS_ENABLED,
)
from app.services.bot_execution import WORKER_ID

logger = logging.getLogger(__name__)

_lock = threading.Lock()
_started = False
_stop = threading.Event()
_thread: Optional[threading.Thread] = None
_tick_lock = threading.Lock()
_last_tick_at: Optional[datetime] = None
_last_summary: Optional[dict[str, int]] = None


def _tick() -> None:
    global _last_tick_at, _last_summary
    from app.jobs.run_due_bots import run_due_bots_once

    if not _tick_lock.acquire(blocking=False):
        logger.info("Bot scheduler tick skipped (previous tick still running)")
        return
    try:
        summary = run_due_bots_once()
        _last_tick_at = datetime.now(timezone.utc)
        _last_summary = summary
        logger.info("Bot scheduler tick: %s", summary)
    except Exception:
        logger.exception("Bot scheduler tick failed")
    finally:
        _tick_lock.release()


def _loop() -> None:
    if not _stop.is_set():
        _tick()
    while not _stop.wait(BOT_POLL_INTERVAL_SECONDS):
        _tick()


def start_bot_scheduler() -> bool:
    """Start the daemon poller if live + scheduled flags are on. Idempotent."""
    global _started, _thread
    if not BOT_INPROCESS_SCHEDULER:
        logger.info("In-process bot scheduler disabled (BOT_INPROCESS_SCHEDULER=false); use the run_due_bots job")
        return False
    if not LIVE_DEPLOY_ENABLED or not SCHEDULED_BOTS_ENABLED:
        logger.info(
            "Bot scheduler not started (LIVE_DEPLOY_ENABLED=%s, SCHEDULED_BOTS_ENABLED=%s)",
            LIVE_DEPLOY_ENABLED,
            SCHEDULED_BOTS_ENABLED,
        )
        return False
    with _lock:
        if _started and _thread is not None and _thread.is_alive():
            return True
        _stop.clear()
        _thread = threading.Thread(
            target=_loop,
            name="convolve-bot-scheduler",
            daemon=True,
        )
        _thread.start()
        _started = True
        logger.info(
            "Bot scheduler started (interval=%ss, worker=%s). Paper bots run in this API process.",
            BOT_POLL_INTERVAL_SECONDS,
            WORKER_ID,
        )
        return True


def stop_bot_scheduler() -> None:
    global _started
    _stop.set()
    with _lock:
        _started = False


def scheduler_status() -> dict[str, Any]:
    """Read-only diagnostics for local in-process scheduler observability."""
    running = bool(_started and _thread is not None and _thread.is_alive() and not _stop.is_set())
    return {
        "mode": "in_process" if BOT_INPROCESS_SCHEDULER else "external_job",
        "enabled": bool(LIVE_DEPLOY_ENABLED and SCHEDULED_BOTS_ENABLED),
        "inprocess_running": running,
        "poll_interval_seconds": int(BOT_POLL_INTERVAL_SECONDS),
        "worker_id": WORKER_ID,
        "last_tick_at": _last_tick_at.isoformat() if _last_tick_at else None,
        "last_summary": _last_summary,
    }
