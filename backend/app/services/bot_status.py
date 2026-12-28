"""Derived UI/backend operational status for a bot from persisted state, leases & scheduling helpers (D5)."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Optional

from app.models import Bot, BotRun
from app.services.bot_execution import is_runtime_expired
from app.services.bot_schedule import is_due, next_slot, utc


def derive_bot_status(
    bot: Bot,
    *,
    now_utc: datetime,
    latest_run: Optional[BotRun],
) -> str:
    """Display status for UI. Combines persisted lifecycle_state with lease-aware runtime state.

    Returns one of: archived, closed, closing, expired, paused, running, error, due, waiting.
    """
    ls = getattr(bot, "lifecycle_state", None) or "active"
    if ls in ("archived", "closed", "closing", "paused"):
        return ls
    if ls == "expired" or is_runtime_expired(bot, now_utc):
        return "expired"

    lr = latest_run
    if lr and lr.status == "running":
        lease_exp = utc(getattr(lr, "lease_expires_at", None))
        if lease_exp is not None and lease_exp > now_utc:
            return "running"
        started = utc(lr.heartbeat_at or lr.run_started_at or lr.run_at)
        if started and now_utc - started < timedelta(minutes=30):
            return "running"
    if lr and lr.status == "error":
        return "error"
    if is_due(bot, now_utc):
        return "due"
    return "waiting"


def derive_operational_condition(
    bot: Bot,
    *,
    now_utc: datetime,
    latest_run: Optional[BotRun],
    open_positions_count: int = 0,
) -> str:
    """Authoritative D5 operational condition distinct from lifecycle_state.

    Returns one of:
    - ``healthy``
    - ``waiting_market_data``
    - ``executing``
    - ``retrying``
    - ``blocked``
    - ``closing_pending_settlement``
    - ``paused_managing_positions``
    - ``paused``
    - ``closed``
    - ``archived``
    """
    ls = (getattr(bot, "lifecycle_state", None) or "active").lower()
    if ls == "archived":
        return "archived"
    if ls == "closed":
        return "closed"
    if ls == "closing":
        return "closing_pending_settlement"
    if ls in ("paused", "expired"):
        return "paused_managing_positions" if open_positions_count > 0 else "paused"

    if latest_run and latest_run.status == "running":
        lease_exp = utc(getattr(latest_run, "lease_expires_at", None))
        if lease_exp is None or lease_exp > now_utc:
            return "executing"

    persisted = getattr(bot, "operational_state", None)
    if persisted in ("waiting_market_data", "waiting_capacity", "blocked", "retrying", "healthy"):
        return persisted

    if latest_run and latest_run.status == "error":
        fc = getattr(latest_run, "failure_class", None)
        if fc == "permanent_configuration" or int(latest_run.attempts or 1) >= 3:
            return "blocked"
        return "retrying"
    return "healthy"


def next_scheduled_run_iso(
    bot: Bot,
    now_utc: datetime,
    latest_run: Optional[BotRun] = None,
) -> Optional[str]:
    """Next scheduled check (UTC ISO); None when the bot is not scheduled."""
    del latest_run
    ls = getattr(bot, "lifecycle_state", None) or "active"
    if ls != "active" or is_runtime_expired(bot, now_utc):
        return None
    if is_due(bot, now_utc):
        return utc(now_utc).isoformat()
    return next_slot(bot, now_utc).isoformat()
