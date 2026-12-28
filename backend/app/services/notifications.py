"""D9 — Authoritative Notification Events, Preferences & Operational Incident Service.

All notification events originate from committed backend state transitions inside the
existing SQLAlchemy transaction (transactional outbox). This module NEVER performs
external network calls, NEVER sends email/SMS synchronously inside trading/wallet
transactions, and NEVER rolls back an authoritative financial transaction on dedup hit.
"""

from __future__ import annotations

import json
import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from sqlalchemy import and_, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import config
from app.auth import account_email_confirmed
from app.models import (
    Bot,
    BotOperationalIncident,
    BotRun,
    BotTrade,
    NotificationDelivery,
    NotificationEvent,
    NotificationPreference,
    PaperWalletLedgerEntry,
    Profile,
)
from app.services.feedback import usable_contact_email

logger = logging.getLogger(__name__)

TAXONOMY_VERSION = "notifications.v2"
PAYLOAD_VERSION = 1

# --------------------------------------------------------------------------- Taxonomy & Defaults

# Preference sections (D9-R: centralized 4-section organization)
SECTION_RESEARCH = "research"
SECTION_PAPER_TRADING = "paper_trading"
SECTION_OPERATIONAL = "operational_alerts"
SECTION_ACCOUNT = "account"

PREFERENCE_SECTIONS: Tuple[Dict[str, str], ...] = (
    {
        "id": SECTION_RESEARCH,
        "label": "Research",
        "description": "Completed and failed dataset, training, analysis, backtest, improve, and optimizer runs.",
    },
    {
        "id": SECTION_PAPER_TRADING,
        "label": "Paper trading",
        "description": "Simulated paper-bot predictions, entry reservations, positions, and lifecycle changes.",
    },
    {
        "id": SECTION_OPERATIONAL,
        "label": "Operational alerts",
        "description": "Persistent market data outages, staleness, execution errors, reconciliation issues, and recovery.",
    },
    {
        "id": SECTION_ACCOUNT,
        "label": "Account",
        "description": "Beta admission notices and research credit balance updates.",
    },
)

CATEGORY_RESEARCH_COMPLETED = "research_completed"
CATEGORY_RESEARCH_FAILED = "research_failed"
CATEGORY_BUY_SIGNALS = "buy_signals"
CATEGORY_POSITION_OPENED = "position_opened"
CATEGORY_POSITION_CLOSED = "position_closed"
CATEGORY_OPERATIONAL_ALERTS = "operational_alerts"
CATEGORY_LIFECYCLE_EVENTS = "lifecycle_events"
CATEGORY_NO_BUY_DECISIONS = "no_buy_decisions"
CATEGORY_CAPITAL_EVENTS = "capital_events"
CATEGORY_PORTFOLIO_SUMMARIES = "portfolio_summaries"
CATEGORY_ACCOUNT_CREDITS = "account_credits"
CATEGORY_ACCOUNT_NOTICES = "account_notices"

PRIMARY_CATEGORIES: Tuple[str, ...] = (
    CATEGORY_RESEARCH_COMPLETED,
    CATEGORY_RESEARCH_FAILED,
    CATEGORY_BUY_SIGNALS,
    CATEGORY_POSITION_OPENED,
    CATEGORY_POSITION_CLOSED,
    CATEGORY_OPERATIONAL_ALERTS,
    CATEGORY_LIFECYCLE_EVENTS,
    CATEGORY_ACCOUNT_CREDITS,
    CATEGORY_ACCOUNT_NOTICES,
)

SECONDARY_CATEGORIES: Tuple[str, ...] = (
    CATEGORY_NO_BUY_DECISIONS,
    CATEGORY_CAPITAL_EVENTS,
    CATEGORY_PORTFOLIO_SUMMARIES,
)

ALL_CATEGORIES: Tuple[str, ...] = PRIMARY_CATEGORIES + SECONDARY_CATEGORIES

CATEGORY_META: Dict[str, Dict[str, Any]] = {
    CATEGORY_RESEARCH_COMPLETED: {
        "label": "Research runs completed",
        "group": "primary",
        "section": SECTION_RESEARCH,
        "mandatory_in_app": False,
        "description": "Generator, training, analysis, backtest, improve, and labeling optimizer completions.",
        "defaults": {"in_app": True, "email": False, "sms": False},
    },
    CATEGORY_RESEARCH_FAILED: {
        "label": "Research runs failed",
        "group": "primary",
        "section": SECTION_RESEARCH,
        "mandatory_in_app": False,
        "description": "Failed or interrupted research runs requiring attention.",
        "defaults": {"in_app": True, "email": False, "sms": False},
    },
    CATEGORY_BUY_SIGNALS: {
        "label": "BUY signals & entry reservations",
        "group": "primary",
        "section": SECTION_PAPER_TRADING,
        "mandatory_in_app": False,
        "description": "Model-generated BUY predictions, pending entry reservations, and rejected or cancelled entries.",
        "defaults": {"in_app": True, "email": False, "sms": False},
    },
    CATEGORY_POSITION_OPENED: {
        "label": "Positions opened",
        "group": "primary",
        "section": SECTION_PAPER_TRADING,
        "mandatory_in_app": False,
        "description": "Committed simulated paper positions opened on validated market bars.",
        "defaults": {"in_app": True, "email": False, "sms": False},
    },
    CATEGORY_POSITION_CLOSED: {
        "label": "Positions closed",
        "group": "primary",
        "section": SECTION_PAPER_TRADING,
        "mandatory_in_app": False,
        "description": "Committed paper exits at take profit, stop loss, horizon, or manual closure.",
        "defaults": {"in_app": True, "email": False, "sms": False},
    },
    CATEGORY_LIFECYCLE_EVENTS: {
        "label": "Bot lifecycle",
        "group": "primary",
        "section": SECTION_PAPER_TRADING,
        "mandatory_in_app": False,
        "description": "Paper bot deployment, pause, resume, expiration, and settlement closure.",
        "defaults": {"in_app": True, "email": False, "sms": False},
    },
    CATEGORY_OPERATIONAL_ALERTS: {
        "label": "Operational alerts & recovery",
        "group": "primary",
        "section": SECTION_OPERATIONAL,
        "mandatory_in_app": False,
        "description": "Execution failures, exhausted retries, persistent data outages or staleness, accounting discrepancies, and recovery.",
        "defaults": {"in_app": True, "email": False, "sms": False},
    },
    CATEGORY_NO_BUY_DECISIONS: {
        "label": "NO BUY evaluations",
        "group": "secondary",
        "section": SECTION_PAPER_TRADING,
        "mandatory_in_app": False,
        "description": "Completed scheduled evaluations that did not trigger a BUY signal.",
        "defaults": {"in_app": False, "email": False, "sms": False},
    },
    CATEGORY_CAPITAL_EVENTS: {
        "label": "Virtual capital transfers",
        "group": "secondary",
        "section": SECTION_PAPER_TRADING,
        "mandatory_in_app": False,
        "description": "Virtual paper capital allocations, idle returns, and final closure returns.",
        "defaults": {"in_app": False, "email": False, "sms": False},
    },
    CATEGORY_PORTFOLIO_SUMMARIES: {
        "label": "Portfolio summaries",
        "group": "secondary",
        "section": SECTION_PAPER_TRADING,
        "mandatory_in_app": False,
        "description": "Optional periodic paper-account summaries (disabled by default).",
        "defaults": {"in_app": False, "email": False, "sms": False},
    },
    CATEGORY_ACCOUNT_CREDITS: {
        "label": "Research credits",
        "group": "primary",
        "section": SECTION_ACCOUNT,
        "mandatory_in_app": False,
        "description": "Credit grants, low research credit balance warnings, and credit exhaustion notices.",
        "defaults": {"in_app": True, "email": False, "sms": False},
    },
    CATEGORY_ACCOUNT_NOTICES: {
        "label": "Beta admission & account status",
        "group": "primary",
        "section": SECTION_ACCOUNT,
        "mandatory_in_app": True,
        "description": "Essential beta admission and account access notices. In-app delivery stays active; external email remains opt-in.",
        "defaults": {"in_app": True, "email": False, "sms": False},
    },
}

# Canonical typed event registry: event_type -> category
EVENT_TYPE_TO_CATEGORY: Dict[str, str] = {
    # Research events (D9-R)
    "research.generator.completed": CATEGORY_RESEARCH_COMPLETED,
    "research.generator.failed": CATEGORY_RESEARCH_FAILED,
    "research.trainer.completed": CATEGORY_RESEARCH_COMPLETED,
    "research.trainer.failed": CATEGORY_RESEARCH_FAILED,
    "research.analysis.completed": CATEGORY_RESEARCH_COMPLETED,
    "research.analysis.failed": CATEGORY_RESEARCH_FAILED,
    "research.backtester.completed": CATEGORY_RESEARCH_COMPLETED,
    "research.backtester.failed": CATEGORY_RESEARCH_FAILED,
    "research.improve.completed": CATEGORY_RESEARCH_COMPLETED,
    "research.improve.failed": CATEGORY_RESEARCH_FAILED,
    "research.optimizer.completed": CATEGORY_RESEARCH_COMPLETED,
    "research.optimizer.failed": CATEGORY_RESEARCH_FAILED,
    "research.testdata.completed": CATEGORY_RESEARCH_COMPLETED,
    "research.testdata.failed": CATEGORY_RESEARCH_FAILED,
    # Paper trading: model predictions & entry reservations (never conflated with executed trades)
    "prediction.buy": CATEGORY_BUY_SIGNALS,
    "prediction.entry_reserved": CATEGORY_BUY_SIGNALS,
    "prediction.no_buy": CATEGORY_NO_BUY_DECISIONS,
    "prediction.buy_rejected": CATEGORY_BUY_SIGNALS,
    "prediction.entry_cancelled": CATEGORY_BUY_SIGNALS,
    # Paper trading: simulated position execution
    "trade.opened": CATEGORY_POSITION_OPENED,
    "trade.closed_tp": CATEGORY_POSITION_CLOSED,
    "trade.closed_sl": CATEGORY_POSITION_CLOSED,
    "trade.closed_horizon": CATEGORY_POSITION_CLOSED,
    "trade.closed_manual": CATEGORY_POSITION_CLOSED,
    # Operational alerts & recovery
    "ops.permanent_failure": CATEGORY_OPERATIONAL_ALERTS,
    "ops.retry_exhausted": CATEGORY_OPERATIONAL_ALERTS,
    "ops.market_data_unavailable": CATEGORY_OPERATIONAL_ALERTS,
    "ops.model_incompatible": CATEGORY_OPERATIONAL_ALERTS,
    "ops.reconciliation_failure": CATEGORY_OPERATIONAL_ALERTS,
    "ops.stale_valuation": CATEGORY_OPERATIONAL_ALERTS,
    "ops.stale_operational": CATEGORY_OPERATIONAL_ALERTS,
    "ops.recovered": CATEGORY_OPERATIONAL_ALERTS,
    # Paper bot lifecycle
    "lifecycle.deployed": CATEGORY_LIFECYCLE_EVENTS,
    "lifecycle.paused": CATEGORY_LIFECYCLE_EVENTS,
    "lifecycle.resumed": CATEGORY_LIFECYCLE_EVENTS,
    "lifecycle.expired": CATEGORY_LIFECYCLE_EVENTS,
    "lifecycle.closing_pending_settlement": CATEGORY_LIFECYCLE_EVENTS,
    "lifecycle.closed": CATEGORY_LIFECYCLE_EVENTS,
    # Virtual capital transfers
    "capital.allocated": CATEGORY_CAPITAL_EVENTS,
    "capital.idle_returned": CATEGORY_CAPITAL_EVENTS,
    "capital.final_returned": CATEGORY_CAPITAL_EVENTS,
    "capital.reconciliation_failure": CATEGORY_CAPITAL_EVENTS,
    # Account & beta credit events (D9-R + BETA-01)
    "account.beta_admitted": CATEGORY_ACCOUNT_NOTICES,
    "account.credits_granted": CATEGORY_ACCOUNT_CREDITS,
    "account.credits_low": CATEGORY_ACCOUNT_CREDITS,
    "account.credits_exhausted": CATEGORY_ACCOUNT_CREDITS,
}

_SENSITIVE_PATH_RE = re.compile(r"(/Users/[^\s]+|/var/[^\s]+|/tmp/[^\s]+|[A-Za-z]:\\[^\s]+|gcs://[^\s]+)")
_SEVERITY_RANK = {"info": 0, "recovery": 0, "warning": 1, "critical": 2}


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def sanitize_text(value: Optional[str], *, max_len: int = 280) -> str:
    """Strip stack-trace noise, local filesystem paths, and control characters."""
    if not value:
        return ""
    line = str(value).replace("\r", " ").replace("\n", " ").strip()
    line = _SENSITIVE_PATH_RE.sub("[redacted-path]", line)
    line = re.sub(r"\s+", " ", line)
    return line[:max_len]


def default_categories_map() -> Dict[str, Dict[str, bool]]:
    return {cat: dict(meta["defaults"]) for cat, meta in CATEGORY_META.items()}


def _normalize_categories(raw: Optional[Dict[str, Any]], *, fallback: Optional[Dict[str, Dict[str, bool]]] = None) -> Dict[str, Dict[str, bool]]:
    base = {k: dict(v) for k, v in (fallback or default_categories_map()).items()}
    if not isinstance(raw, dict):
        return base
    for cat in ALL_CATEGORIES:
        entry = raw.get(cat)
        meta = CATEGORY_META.get(cat, {})
        if isinstance(entry, dict):
            if "in_app" in entry:
                base[cat]["in_app"] = bool(entry["in_app"])
            if "email" in entry:
                base[cat]["email"] = bool(entry["email"])
            # SMS cannot be turned on while provider is unconfigured
            if "sms" in entry:
                base[cat]["sms"] = bool(entry["sms"]) if is_sms_channel_configurable() else False
        if meta.get("mandatory_in_app"):
            base[cat]["in_app"] = True
    return base


def _parse_categories_json(raw_json: Optional[str]) -> Dict[str, Dict[str, bool]]:
    if not raw_json:
        return default_categories_map()
    try:
        parsed = json.loads(raw_json)
    except Exception:
        return default_categories_map()
    return _normalize_categories(parsed)


def is_email_provider_configured() -> bool:
    if config.NOTIFICATIONS_EMAIL_PROVIDER == "preview":
        return True
    if config.NOTIFICATIONS_EMAIL_PROVIDER == "resend":
        return bool(config.RESEND_API_KEY and config.NOTIFICATIONS_FROM_EMAIL)
    return False


def is_email_live_enabled() -> bool:
    return bool(
        config.NOTIFICATIONS_DISPATCH_ENABLED
        and config.NOTIFICATIONS_EMAIL_PROVIDER == "resend"
        and config.RESEND_API_KEY
        and config.NOTIFICATIONS_FROM_EMAIL
    )


def is_sms_channel_configurable() -> bool:
    return config.NOTIFICATIONS_SMS_PROVIDER not in ("unconfigured", "disabled")


def resolve_verified_account_email(db: Session, user_id: str) -> Tuple[Optional[str], bool]:
    """Return ``(usable_email, confirmed)`` strictly from server-side Profile & auth.users."""
    try:
        uid = uuid.UUID(str(user_id))
    except Exception:
        return None, False
    profile = db.get(Profile, uid)
    email = usable_contact_email(getattr(profile, "email", None)) if profile is not None else None
    if not email:
        return None, False
    confirmed = account_email_confirmed(str(uid))
    # In non-Postgres local dev where auth.users does not exist, account_email_confirmed returns None.
    # Treat as unverified for live external delivery unless explicitly confirmed.
    return email, confirmed is True


def channel_capabilities(db: Session, user_id: str) -> Dict[str, Any]:
    """Honest, server-authoritative capability descriptor for each notification channel."""
    email_addr, email_confirmed = resolve_verified_account_email(db, user_id)
    email_configured = is_email_provider_configured()
    email_live = is_email_live_enabled()

    if config.NOTIFICATIONS_EMAIL_PROVIDER == "disabled":
        email_reason = "Email delivery is currently disabled in this environment."
    elif config.NOTIFICATIONS_EMAIL_PROVIDER == "preview":
        email_reason = "Local preview mode only — no external emails are sent."
    elif not email_configured:
        email_reason = "Transactional email provider is not configured."
    elif not config.NOTIFICATIONS_DISPATCH_ENABLED:
        email_reason = "Email provider is configured, but external dispatch is paused by system configuration."
    elif not email_addr or not email_confirmed:
        email_reason = "A verified account email is required for external email delivery."
    else:
        email_reason = None

    return {
        "in_app": {
            "configured": True,
            "available": True,
            "mode": "active",
            "reason": None,
        },
        "email": {
            "configured": email_configured,
            "available": bool(email_configured and (email_live or config.NOTIFICATIONS_EMAIL_PROVIDER == "preview")),
            "live_delivery": email_live,
            "provider": config.NOTIFICATIONS_EMAIL_PROVIDER,
            "recipient_verified": bool(email_addr and email_confirmed),
            "recipient_hint": _mask_email(email_addr) if email_addr else None,
            "reason": email_reason,
            "quotas": {
                "max_per_hour": config.NOTIFICATIONS_EMAIL_MAX_PER_USER_HOUR,
                "max_per_day": config.NOTIFICATIONS_EMAIL_MAX_PER_USER_DAY,
            },
        },
        "sms": {
            "configured": False,
            "available": False,
            "live_delivery": False,
            "provider": config.NOTIFICATIONS_SMS_PROVIDER,
            "reason": "SMS is not configured. It remains disabled until an approved provider, verified recipient number, and beta quotas are enabled.",
            "quotas": {
                "max_per_day": config.NOTIFICATIONS_SMS_MAX_PER_USER_DAY,
            },
        },
    }


def _mask_email(addr: str) -> str:
    local, _, domain = addr.partition("@")
    if not domain:
        return addr
    if len(local) <= 2:
        masked = local[0] + "*"
    else:
        masked = f"{local[0]}{'*' * min(4, len(local) - 2)}{local[-1]}"
    return f"{masked}@{domain}"


# --------------------------------------------------------------------------- Preferences

def _get_pref_row(db: Session, user_id: str, bot_id: Optional[str]) -> Optional[NotificationPreference]:
    q = db.query(NotificationPreference).filter(NotificationPreference.user_id == str(user_id))
    if bot_id is None:
        q = q.filter(NotificationPreference.bot_id.is_(None))
    else:
        q = q.filter(NotificationPreference.bot_id == str(bot_id))
    return q.first()


def resolve_effective_preferences(
    db: Session,
    user_id: str,
    bot_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Compute effective channel/category preferences, applying account defaults and optional per-bot override."""
    acct = _get_pref_row(db, user_id, None)
    acct_cats = _parse_categories_json(acct.categories_json if acct else None)
    acct_paused = bool(acct.external_paused) if acct else False
    acct_monetary = bool(acct.include_monetary_in_external) if acct else False

    bot_row = _get_pref_row(db, user_id, bot_id) if bot_id else None
    inherit = True if (bot_row is None or bot_row.inherit_account_defaults) else False

    if not inherit and bot_row is not None:
        effective_cats = _normalize_categories(
            json.loads(bot_row.categories_json or "{}") if bot_row.categories_json else {},
            fallback=acct_cats,
        )
        effective_paused = bool(acct_paused or bot_row.external_paused)
    else:
        effective_cats = acct_cats
        effective_paused = acct_paused

    return {
        "inherit_account_defaults": inherit,
        "external_paused": effective_paused,
        "include_monetary_in_external": acct_monetary,
        "categories": effective_cats,
        "account_external_paused": acct_paused,
        "email_opted_in_at": _iso(acct.email_opted_in_at) if acct else None,
        "sms_opted_in_at": _iso(acct.sms_opted_in_at) if acct else None,
    }


def get_account_preferences(db: Session, user_id: str) -> Dict[str, Any]:
    resolved = resolve_effective_preferences(db, user_id, None)
    return {
        "taxonomy_version": TAXONOMY_VERSION,
        "external_paused": resolved["external_paused"],
        "include_monetary_in_external": resolved["include_monetary_in_external"],
        "categories": resolved["categories"],
        "category_meta": CATEGORY_META,
        "sections": list(PREFERENCE_SECTIONS),
        "channels": channel_capabilities(db, user_id),
        "email_opted_in_at": resolved["email_opted_in_at"],
        "sms_opted_in_at": resolved["sms_opted_in_at"],
        "marketing_separate": True,
    }


def update_account_preferences(
    db: Session,
    user_id: str,
    *,
    external_paused: Optional[bool] = None,
    include_monetary_in_external: Optional[bool] = None,
    categories: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    row = _get_pref_row(db, user_id, None)
    now = _now_utc()
    if row is None:
        row = NotificationPreference(
            id=str(uuid.uuid4()),
            user_id=str(user_id),
            bot_id=None,
            inherit_account_defaults=False,
            external_paused=False,
            include_monetary_in_external=False,
            categories_json=json.dumps(default_categories_map()),
        )
        db.add(row)

    current = _parse_categories_json(row.categories_json)
    if categories is not None:
        updated = _normalize_categories(categories, fallback=current)
        # Track explicit email opt-in timestamp separate from marketing communications
        any_email_enabled = any(v.get("email") for v in updated.values())
        if any_email_enabled and row.email_opted_in_at is None:
            row.email_opted_in_at = now
        row.categories_json = json.dumps(updated)
    if external_paused is not None:
        row.external_paused = bool(external_paused)
    if include_monetary_in_external is not None:
        row.include_monetary_in_external = bool(include_monetary_in_external)

    row.updated_at = now
    db.commit()
    return get_account_preferences(db, user_id)


def get_bot_preferences(db: Session, user_id: str, bot_id: str) -> Dict[str, Any]:
    acct_row = _get_pref_row(db, user_id, None)
    acct_cats = _parse_categories_json(acct_row.categories_json if acct_row else None)
    bot_row = _get_pref_row(db, user_id, bot_id)
    resolved = resolve_effective_preferences(db, user_id, bot_id)
    return {
        "bot_id": bot_id,
        "inherit_account_defaults": resolved["inherit_account_defaults"],
        "external_paused": bool(bot_row.external_paused) if bot_row else False,
        "account_external_paused": resolved["account_external_paused"],
        "effective_external_paused": resolved["external_paused"],
        "categories": resolved["categories"],
        "account_categories": acct_cats,
        "category_meta": CATEGORY_META,
        "channels": channel_capabilities(db, user_id),
    }


def update_bot_preferences(
    db: Session,
    user_id: str,
    bot_id: str,
    *,
    inherit_account_defaults: Optional[bool] = None,
    external_paused: Optional[bool] = None,
    categories: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    row = _get_pref_row(db, user_id, bot_id)
    now = _now_utc()
    acct_cats = _parse_categories_json((_get_pref_row(db, user_id, None) or NotificationPreference(categories_json="{}")).categories_json)

    if row is None:
        row = NotificationPreference(
            id=str(uuid.uuid4()),
            user_id=str(user_id),
            bot_id=str(bot_id),
            inherit_account_defaults=True if inherit_account_defaults is None else bool(inherit_account_defaults),
            external_paused=bool(external_paused) if external_paused is not None else False,
            include_monetary_in_external=False,
            categories_json=json.dumps(acct_cats),
        )
        db.add(row)
    else:
        if inherit_account_defaults is not None:
            row.inherit_account_defaults = bool(inherit_account_defaults)
        if external_paused is not None:
            row.external_paused = bool(external_paused)

    if categories is not None:
        base = _parse_categories_json(row.categories_json) if row.categories_json else acct_cats
        row.categories_json = json.dumps(_normalize_categories(categories, fallback=base))
        if inherit_account_defaults is None:
            row.inherit_account_defaults = False

    row.updated_at = now
    db.commit()
    return get_bot_preferences(db, user_id, bot_id)


# --------------------------------------------------------------------------- Transactional Outbox Emitter

def _safe_action_path(path: Optional[str]) -> Optional[str]:
    if not path:
        return None
    p = str(path).strip()
    if not p.startswith("/") or p.startswith("//"):
        return None
    return p[:300]


def build_canonical_url(action_path: Optional[str]) -> str:
    origin = config.NOTIFICATIONS_APP_ORIGIN or "https://www.tradeconvolve.com"
    safe = _safe_action_path(action_path) or "/tools/deploy/fleet"
    return f"{origin}{safe}"


def emit_notification_in_tx(
    db: Session,
    *,
    user_id: Optional[str],
    event_type: str,
    source_entity_type: str,
    source_entity_id: str,
    dedup_key: str,
    title: str,
    summary: str,
    payload: Dict[str, Any],
    bot_id: Optional[str] = None,
    severity: str = "info",
    action_path: Optional[str] = None,
    occurred_at: Optional[datetime] = None,
) -> Optional[NotificationEvent]:
    """Persist a deduplicated notification event + channel delivery records inside the active DB transaction.

    Uses a nested savepoint around insertion so a duplicate ``(user_id, dedup_key)`` hit
    never aborts the caller's financial or execution transaction.
    """
    if not user_id:
        return None
    category = EVENT_TYPE_TO_CATEGORY.get(event_type)
    if not category:
        logger.warning("Ignoring unknown notification event_type=%s", event_type)
        return None

    uid = str(user_id)
    now = occurred_at or _now_utc()
    if not isinstance(now, datetime):
        now = datetime(now.year, now.month, now.day, tzinfo=timezone.utc)
    elif now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)

    # Fast-path idempotency check inside the current transaction
    existing = (
        db.query(NotificationEvent)
        .filter(NotificationEvent.user_id == uid, NotificationEvent.dedup_key == dedup_key)
        .first()
    )
    if existing is not None:
        return existing

    try:
        prefs = resolve_effective_preferences(db, uid, bot_id)
        cat_pref = prefs["categories"].get(category, CATEGORY_META[category]["defaults"])
        in_app_on = bool(cat_pref.get("in_app", False))
        email_on = bool(cat_pref.get("email", False)) and not bool(prefs["external_paused"])

        safe_payload = dict(payload or {})
        safe_payload["taxonomy_version"] = TAXONOMY_VERSION
        safe_payload["event_type"] = event_type
        safe_payload["category"] = category

        with db.begin_nested():
            ev = NotificationEvent(
                id=str(uuid.uuid4()),
                user_id=uid,
                bot_id=str(bot_id) if bot_id else None,
                event_type=event_type,
                category=category,
                severity=severity,
                source_entity_type=str(source_entity_type)[:48],
                source_entity_id=str(source_entity_id)[:128],
                dedup_key=str(dedup_key)[:255],
                occurred_at=now,
                payload_version=PAYLOAD_VERSION,
                title=sanitize_text(title, max_len=200),
                summary=sanitize_text(summary, max_len=500),
                action_path=_safe_action_path(action_path),
                payload_json=json.dumps(safe_payload, default=str),
                in_app_enabled=in_app_on,
                is_read=False,
                read_at=None,
            )
            db.add(ev)
            db.flush()

            # In-app delivery record
            db.add(
                NotificationDelivery(
                    id=str(uuid.uuid4()),
                    event_id=ev.id,
                    user_id=uid,
                    channel="in_app",
                    state="delivered" if in_app_on else "suppressed",
                    attempt_count=1 if in_app_on else 0,
                    max_attempts=1,
                    delivered_at=now if in_app_on else None,
                    last_failure_category=None if in_app_on else "preference_disabled",
                    provider_name="in_app",
                )
            )

            # External email outbox record (only enqueued if user opted into email for this category)
            if email_on:
                db.add(
                    NotificationDelivery(
                        id=str(uuid.uuid4()),
                        event_id=ev.id,
                        user_id=uid,
                        channel="email",
                        state="pending",
                        attempt_count=0,
                        max_attempts=config.NOTIFICATIONS_MAX_DELIVERY_ATTEMPTS,
                        next_attempt_at=now,
                        provider_name=config.NOTIFICATIONS_EMAIL_PROVIDER,
                    )
                )
            db.flush()
            return ev
    except IntegrityError:
        return (
            db.query(NotificationEvent)
            .filter(NotificationEvent.user_id == uid, NotificationEvent.dedup_key == dedup_key)
            .first()
        )
    except Exception:
        # Financial/execution commit must never fail because of notification bookkeeping.
        logger.exception("Notification enqueue failed for user=%s event_type=%s dedup=%s", uid, event_type, dedup_key)
        return None


# --------------------------------------------------------------------------- Domain Event Builders

def _bot_label(bot: Bot) -> str:
    return (bot.name or "").strip() or (bot.symbol or "Paper bot")


def _fmt_money(amount: float, currency: str, *, signed: bool = False) -> str:
    ccy = (currency or "USD").upper()
    sign = ("+" if amount > 0 else "-" if amount < 0 else "") if signed else ("-" if amount < 0 else "")
    return f"{sign}{ccy} {abs(float(amount)):,.2f}"


def emit_prediction_event_in_tx(
    db: Session,
    bot: Bot,
    run: BotRun,
    *,
    entry_result: Optional[str] = None,
    rejection_reason: Optional[str] = None,
) -> Optional[NotificationEvent]:
    """Emit authoritative prediction signal notifications from a committed BotRun.

    A prediction is NEVER framed as an executed trade, and confidence is explicitly
    labelled as a model score.
    """
    if not bot.user_id:
        return None
    sig = (run.signal or "").upper()
    score = float(run.confidence) if run.confidence is not None else None
    tf = (getattr(bot, "timeframe", None) or "1D").upper()
    logical_key = run.execution_key or run.id
    bot_title = _bot_label(bot)

    if sig == "BUY":
        score_str = f"{score:.2f}" if score is not None else "—"
        buy_ev = emit_notification_in_tx(
            db,
            user_id=bot.user_id,
            bot_id=bot.id,
            event_type="prediction.buy",
            source_entity_type="bot_run",
            source_entity_id=run.id,
            dedup_key=f"pred:{bot.id}:{logical_key}:prediction.buy",
            severity="info",
            title=f"{bot.symbol} — BUY signal",
            summary=(
                f"{bot_title} · Model score {score_str} ({tf} completed candle). "
                "Model-generated paper signal, not confirmation of an executed position."
            ),
            action_path=f"/tools/deploy/bots/{bot.id}?tab=predictions",
            payload={
                "bot_name": bot_title,
                "symbol": bot.symbol,
                "timeframe": tf,
                "model_score": round(score, 4) if score is not None else None,
                "signal": "BUY",
                "decision_session_id": run.decision_session_id,
                "entry_result": entry_result,
                "simulated": True,
                "disclaimer": "Model-generated paper trading signal, not confirmation of an executed position.",
            },
            occurred_at=run.run_finished_at or _now_utc(),
        )
        # If BUY could not produce an entry (insufficient funds / exposure / policy / reconciliation), emit rejected notice
        if entry_result and entry_result not in ("queued", "pending", "filled"):
            reason_clean = sanitize_text(rejection_reason or entry_result.replace("_", " "), max_len=200)
            emit_notification_in_tx(
                db,
                user_id=bot.user_id,
                bot_id=bot.id,
                event_type="prediction.buy_rejected",
                source_entity_type="bot_run",
                source_entity_id=run.id,
                dedup_key=f"pred:{bot.id}:{logical_key}:prediction.buy_rejected",
                severity="warning",
                title=f"{bot.symbol} — BUY entry not opened",
                summary=f"{bot_title} · {reason_clean}. No simulated position was opened.",
                action_path=f"/tools/deploy/bots/{bot.id}?tab=predictions",
                payload={
                    "bot_name": bot_title,
                    "symbol": bot.symbol,
                    "timeframe": tf,
                    "model_score": round(score, 4) if score is not None else None,
                    "entry_result": entry_result,
                    "reason": reason_clean,
                    "simulated": True,
                },
                occurred_at=run.run_finished_at or _now_utc(),
            )
        return buy_ev

    # Optional NO BUY decision (disabled by default in preferences)
    score_str = f"{score:.2f}" if score is not None else "—"
    return emit_notification_in_tx(
        db,
        user_id=bot.user_id,
        bot_id=bot.id,
        event_type="prediction.no_buy",
        source_entity_type="bot_run",
        source_entity_id=run.id,
        dedup_key=f"pred:{bot.id}:{logical_key}:prediction.no_buy",
        severity="info",
        title=f"{bot.symbol} — NO BUY decision",
        summary=f"{bot_title} · Model score {score_str} ({tf} completed candle).",
        action_path=f"/tools/deploy/bots/{bot.id}?tab=predictions",
        payload={
            "bot_name": bot_title,
            "symbol": bot.symbol,
            "timeframe": tf,
            "model_score": round(score, 4) if score is not None else None,
            "signal": sig or "NO_BUY",
            "decision_session_id": run.decision_session_id,
            "simulated": True,
        },
        occurred_at=run.run_finished_at or _now_utc(),
    )


def emit_entry_cancelled_in_tx(
    db: Session,
    bot: Bot,
    run: BotRun,
    *,
    reason: Optional[str] = None,
) -> Optional[NotificationEvent]:
    if not bot.user_id:
        return None
    bot_title = _bot_label(bot)
    reason_clean = sanitize_text(reason or "Pending paper entry cancelled", max_len=200)
    return emit_notification_in_tx(
        db,
        user_id=bot.user_id,
        bot_id=bot.id,
        event_type="prediction.entry_cancelled",
        source_entity_type="bot_run",
        source_entity_id=run.id,
        dedup_key=f"entry_cancel:{bot.id}:{run.id}",
        severity="info",
        title=f"{bot.symbol} — Paper entry cancelled",
        summary=f"{bot_title} · {reason_clean}",
        action_path=f"/tools/deploy/bots/{bot.id}?tab=predictions",
        payload={
            "bot_name": bot_title,
            "symbol": bot.symbol,
            "reason": reason_clean,
            "decision_session_id": run.decision_session_id,
            "simulated": True,
        },
    )


def emit_trade_opened_in_tx(
    db: Session,
    bot: Bot,
    trade: BotTrade,
) -> Optional[NotificationEvent]:
    """Emit authoritative simulated position-opened event from a committed BotTrade."""
    if not bot.user_id:
        return None
    ccy = (getattr(bot, "currency", None) or "USD").upper()
    bot_title = _bot_label(bot)
    notional = float(trade.position_notional or 0.0)
    entry_px = float(trade.entry_price or 0.0)
    return emit_notification_in_tx(
        db,
        user_id=bot.user_id,
        bot_id=bot.id,
        event_type="trade.opened",
        source_entity_type="bot_trade",
        source_entity_id=trade.id,
        dedup_key=f"trade_open:{trade.id}",
        severity="info",
        title=f"{bot.symbol} — Paper position opened",
        summary=(
            f"{bot_title} · Simulated fill at {ccy} {entry_px:,.2f} "
            f"({_fmt_money(notional, ccy)} paper notional)."
        ),
        action_path=f"/tools/deploy/bots/{bot.id}?tab=trades",
        payload={
            "bot_name": bot_title,
            "symbol": bot.symbol,
            "currency": ccy,
            "trade_id": trade.id,
            "entry_price": round(entry_px, 6),
            "notional": round(notional, 2),
            "has_monetary": True,
            "simulated": True,
        },
        occurred_at=trade.entry_filled_at or _now_utc(),
    )


def _exit_event_type(status: Optional[str], reason: Optional[str]) -> Tuple[str, str]:
    st = (status or "").lower()
    rs = (reason or "").lower()
    if "tp" in st or "take profit" in rs or "take_profit" in rs:
        return "trade.closed_tp", "Take profit"
    if "sl" in st or "stop loss" in rs or "stop_loss" in rs or "stop" in st:
        return "trade.closed_sl", "Stop loss"
    if "horizon" in st or "expired" in st or "horizon" in rs or "timeout" in rs:
        return "trade.closed_horizon", "Max holding horizon"
    return "trade.closed_manual", "Lifecycle / manual close"


def emit_trade_closed_in_tx(
    db: Session,
    bot: Bot,
    trade: BotTrade,
) -> Optional[NotificationEvent]:
    """Emit authoritative simulated position-closed event from a committed closed BotTrade."""
    if not bot.user_id:
        return None
    ccy = (getattr(bot, "currency", None) or "USD").upper()
    bot_title = _bot_label(bot)
    event_type, exit_label = _exit_event_type(trade.status, trade.exit_reason)
    pnl = float(trade.pnl_amount or 0.0)
    bars = trade.bars_held
    bars_str = f" · {bars} bar{'s' if bars != 1 else ''}" if bars is not None else ""
    return emit_notification_in_tx(
        db,
        user_id=bot.user_id,
        bot_id=bot.id,
        event_type=event_type,
        source_entity_type="bot_trade",
        source_entity_id=trade.id,
        dedup_key=f"trade_close:{trade.id}",
        severity="info",
        title=f"{bot.symbol} — Paper position closed",
        summary=f"{bot_title} · Exit: {exit_label} · Net paper P&L: {_fmt_money(pnl, ccy, signed=True)}{bars_str}.",
        action_path=f"/tools/deploy/bots/{bot.id}?tab=trades",
        payload={
            "bot_name": bot_title,
            "symbol": bot.symbol,
            "currency": ccy,
            "trade_id": trade.id,
            "exit_label": exit_label,
            "exit_reason": sanitize_text(trade.exit_reason, max_len=120),
            "net_pnl": round(pnl, 2),
            "pnl_pct": round(float(trade.pnl_pct), 4) if trade.pnl_pct is not None else None,
            "bars_held": bars,
            "has_monetary": True,
            "simulated": True,
        },
        occurred_at=trade.exit_settled_at or _now_utc(),
    )


def emit_lifecycle_event_in_tx(
    db: Session,
    bot: Bot,
    *,
    event_type: str,
    transition_ref: str,
    actor: str = "user",
    detail: Optional[str] = None,
) -> Optional[NotificationEvent]:
    """Emit bot lifecycle event distinguishing user-requested vs system-driven transitions."""
    if not bot.user_id:
        return None
    bot_title = _bot_label(bot)
    titles = {
        "lifecycle.deployed": f"{bot_title} deployed",
        "lifecycle.paused": f"{bot_title} paused",
        "lifecycle.resumed": f"{bot_title} resumed",
        "lifecycle.expired": f"{bot_title} runtime expired",
        "lifecycle.closing_pending_settlement": f"{bot_title} awaiting final settlement",
        "lifecycle.closed": f"{bot_title} closed",
    }
    default_summaries = {
        "lifecycle.deployed": f"Paper trading bot created for {bot.symbol}.",
        "lifecycle.paused": f"Scheduled inference paused by {actor} for {bot.symbol}. Open paper positions remain monitored.",
        "lifecycle.resumed": f"Scheduled paper inference resumed for {bot.symbol}.",
        "lifecycle.expired": f"Configured runtime duration ended for {bot.symbol}; no new entries will open.",
        "lifecycle.closing_pending_settlement": (
            f"Close requested for {bot.symbol}. Awaiting validated market bars for final paper settlement — not completely closed yet."
        ),
        "lifecycle.closed": f"Paper positions settled and bot closed for {bot.symbol}.",
    }
    summary = sanitize_text(detail, max_len=300) if detail else default_summaries.get(event_type, f"Bot lifecycle updated ({event_type}).")
    severity = "warning" if event_type in ("lifecycle.expired", "lifecycle.closing_pending_settlement") else "info"
    return emit_notification_in_tx(
        db,
        user_id=bot.user_id,
        bot_id=bot.id,
        event_type=event_type,
        source_entity_type="bot",
        source_entity_id=bot.id,
        dedup_key=f"lifecycle:{bot.id}:{event_type}:{transition_ref}",
        severity=severity,
        title=titles.get(event_type, f"{bot_title} lifecycle update"),
        summary=summary,
        action_path=f"/tools/deploy/bots/{bot.id}",
        payload={
            "bot_name": bot_title,
            "symbol": bot.symbol,
            "actor": actor,
            "lifecycle_state": getattr(bot, "lifecycle_state", None),
            "simulated": True,
        },
    )


def emit_capital_event_in_tx(
    db: Session,
    *,
    user_id: Optional[str],
    bot: Optional[Bot],
    ledger_entry: PaperWalletLedgerEntry,
    event_type: str,
) -> Optional[NotificationEvent]:
    """Emit virtual paper-capital transfer notification keyed strictly to the ledger entry ID."""
    if not user_id:
        return None
    ccy = (ledger_entry.currency or "USD").upper()
    amt = abs(int(ledger_entry.amount_minor or 0)) / 100.0
    bot_title = _bot_label(bot) if bot is not None else "Paper bot"
    titles = {
        "capital.allocated": f"Virtual capital allocated — {bot_title}",
        "capital.idle_returned": f"Idle virtual capital returned — {bot_title}",
        "capital.final_returned": f"Final virtual capital returned — {bot_title}",
    }
    summaries = {
        "capital.allocated": f"{_fmt_money(amt, ccy)} in virtual paper funds allocated to {bot_title}.",
        "capital.idle_returned": f"{_fmt_money(amt, ccy)} in idle virtual paper funds returned to your {ccy} paper wallet.",
        "capital.final_returned": f"{_fmt_money(amt, ccy)} in final settled virtual paper funds returned to your {ccy} paper wallet.",
    }
    action_path = f"/tools/deploy/bots/{bot.id}" if bot is not None else "/tools/deploy/fleet"
    return emit_notification_in_tx(
        db,
        user_id=user_id,
        bot_id=bot.id if bot is not None else None,
        event_type=event_type,
        source_entity_type="paper_wallet_ledger",
        source_entity_id=ledger_entry.id,
        dedup_key=f"capital:{ledger_entry.id}:{event_type}",
        severity="info",
        title=titles.get(event_type, f"Virtual paper capital update — {bot_title}"),
        summary=summaries.get(event_type, f"Virtual paper capital transfer recorded ({_fmt_money(amt, ccy)})."),
        action_path=action_path,
        payload={
            "bot_name": bot_title if bot is not None else None,
            "symbol": bot.symbol if bot is not None else None,
            "currency": ccy,
            "amount": round(amt, 2),
            "ledger_entry_id": ledger_entry.id,
            "has_monetary": True,
            "virtual_funds": True,
            "simulated": True,
        },
        occurred_at=ledger_entry.effective_at or _now_utc(),
    )


# --------------------------------------------------------------------------- Operational Incident Lifecycle (Section 10)

_INCIDENT_TO_EVENT_TYPE: Dict[str, str] = {
    "permanent_failure": "ops.permanent_failure",
    "retry_exhausted": "ops.retry_exhausted",
    "market_data_unavailable": "ops.market_data_unavailable",
    "model_incompatible": "ops.model_incompatible",
    "reconciliation_failure": "ops.reconciliation_failure",
    "stale_valuation": "ops.stale_valuation",
}


def record_operational_incident_in_tx(
    db: Session,
    bot: Bot,
    *,
    incident_category: str,
    severity: str = "warning",
    detail: str,
    source_entity_type: str = "bot",
    source_entity_id: Optional[str] = None,
) -> Optional[NotificationEvent]:
    """Track an unresolved operational incident and emit an alert ONLY on first occurrence or severity escalation.

    Repeated identical unresolved failures increment ``occurrence_count`` without sending
    repetitive duplicate notifications (Scenario D).
    """
    if not bot.user_id:
        return None
    event_type = _INCIDENT_TO_EVENT_TYPE.get(incident_category, "ops.permanent_failure")
    now = _now_utc()
    clean_detail = sanitize_text(detail, max_len=280)
    bot_title = _bot_label(bot)

    open_inc = (
        db.query(BotOperationalIncident)
        .filter(
            BotOperationalIncident.bot_id == bot.id,
            BotOperationalIncident.incident_category == incident_category,
            BotOperationalIncident.state == "open",
        )
        .order_by(BotOperationalIncident.first_occurred_at.desc())
        .first()
    )

    if open_inc is not None:
        open_inc.occurrence_count = int(open_inc.occurrence_count or 1) + 1
        open_inc.last_occurred_at = now
        open_inc.latest_detail = clean_detail
        escalated = _SEVERITY_RANK.get(severity, 1) > _SEVERITY_RANK.get(open_inc.severity, 1)
        if not escalated:
            db.flush()
            return None
        # Material escalation (warning -> critical) warrants one escalation notification
        open_inc.severity = severity
        open_inc.last_notified_at = now
        db.flush()
        return emit_notification_in_tx(
            db,
            user_id=bot.user_id,
            bot_id=bot.id,
            event_type=event_type,
            source_entity_type="operational_incident",
            source_entity_id=open_inc.id,
            dedup_key=f"ops_incident:{open_inc.id}:escalated:{severity}",
            severity=severity,
            title=f"{bot_title} requires attention",
            summary=f"Issue escalated: {clean_detail}",
            action_path=f"/tools/deploy/bots/{bot.id}",
            payload={
                "bot_name": bot_title,
                "symbol": bot.symbol,
                "incident_id": open_inc.id,
                "incident_category": incident_category,
                "occurrence_count": open_inc.occurrence_count,
                "escalated": True,
                "detail": clean_detail,
            },
            occurred_at=now,
        )

    inc = BotOperationalIncident(
        id=str(uuid.uuid4()),
        user_id=str(bot.user_id),
        bot_id=bot.id,
        incident_category=incident_category,
        state="open",
        severity=severity,
        occurrence_count=1,
        first_occurred_at=now,
        last_occurred_at=now,
        last_notified_at=now,
        latest_detail=clean_detail,
    )
    db.add(inc)
    db.flush()

    return emit_notification_in_tx(
        db,
        user_id=bot.user_id,
        bot_id=bot.id,
        event_type=event_type,
        source_entity_type=source_entity_type,
        source_entity_id=source_entity_id or inc.id,
        dedup_key=f"ops_incident:{inc.id}:opened",
        severity=severity,
        title=f"{bot_title} requires attention",
        summary=clean_detail,
        action_path=f"/tools/deploy/bots/{bot.id}",
        payload={
            "bot_name": bot_title,
            "symbol": bot.symbol,
            "incident_id": inc.id,
            "incident_category": incident_category,
            "detail": clean_detail,
        },
        occurred_at=now,
    )


def resolve_operational_incidents_in_tx(
    db: Session,
    bot: Bot,
    *,
    categories: Optional[Sequence[str]] = None,
    detail: Optional[str] = None,
) -> List[NotificationEvent]:
    """Close open operational incidents for ``bot`` and emit ONE recovery notification per resolved incident."""
    if not bot.user_id:
        return []
    q = db.query(BotOperationalIncident).filter(
        BotOperationalIncident.bot_id == bot.id,
        BotOperationalIncident.state == "open",
    )
    if categories:
        q = q.filter(BotOperationalIncident.incident_category.in_(list(categories)))
    open_rows = q.all()
    if not open_rows:
        return []

    now = _now_utc()
    bot_title = _bot_label(bot)
    emitted: List[NotificationEvent] = []
    for inc in open_rows:
        inc.state = "resolved"
        inc.resolved_at = now
        inc.updated_at = now
        db.flush()
        msg = sanitize_text(
            detail or f"Previously reported {inc.incident_category.replace('_', ' ')} issue for {bot.symbol} has resolved.",
            max_len=280,
        )
        ev = emit_notification_in_tx(
            db,
            user_id=bot.user_id,
            bot_id=bot.id,
            event_type="ops.recovered",
            source_entity_type="operational_incident",
            source_entity_id=inc.id,
            dedup_key=f"ops_incident:{inc.id}:recovered",
            severity="recovery",
            title=f"{bot_title} recovered",
            summary=msg,
            action_path=f"/tools/deploy/bots/{bot.id}",
            payload={
                "bot_name": bot_title,
                "symbol": bot.symbol,
                "incident_id": inc.id,
                "incident_category": inc.incident_category,
                "occurrence_count": inc.occurrence_count,
            },
            occurred_at=now,
        )
        if ev is not None:
            emitted.append(ev)
    return emitted


# --------------------------------------------------------------------------- D9-R Research, Entry Reservation & Account Emitters

_RESEARCH_TOOL_META: Dict[str, Tuple[str, str, str]] = {
    # tool_slug -> (event_prefix, human_label, default_action_path)
    "generator": ("research.generator", "Dataset generation", "/tools/generator"),
    "training-chart-generator": ("research.generator", "Dataset generation", "/tools/generator"),
    "trainer": ("research.trainer", "Training", "/tools/trainer"),
    "analysis": ("research.analysis", "Analysis", "/tools/analysis"),
    "backtester": ("research.backtester", "Backtest", "/tools/backtester"),
    "improve": ("research.improve", "Improve run", "/tools/improve"),
    "labeling-optimizer": ("research.optimizer", "Labeling optimizer", "/tools/labeling-optimizer"),
    "optimizer": ("research.optimizer", "Labeling optimizer", "/tools/labeling-optimizer"),
    "testdata": ("research.testdata", "Test dataset generation", "/tools/backtester"),
}


def emit_research_run_event_in_tx(
    db: Session,
    *,
    user_id: Optional[str],
    tool: str,
    run_id: str,
    status: str,
    subject_label: Optional[str] = None,
    detail_summary: Optional[str] = None,
    action_path: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
    occurred_at: Optional[datetime] = None,
) -> Optional[NotificationEvent]:
    """Emit a deduplicated research completion or failure notification inside an active transaction.

    Only terminal outcomes (``succeeded``, ``failed``, ``interrupted``) emit notifications.
    Cancelled runs and non-terminal states are ignored so notifications never fire for events
    that did not occur.
    """
    if not user_id or not run_id:
        return None
    norm_status = str(status or "").strip().lower()
    if norm_status == "succeeded":
        outcome = "completed"
        severity = "info"
    elif norm_status in ("failed", "interrupted"):
        outcome = "failed"
        severity = "warning"
    else:
        return None

    tool_key = str(tool or "").strip().lower()
    prefix, human_label, default_path = _RESEARCH_TOOL_META.get(
        tool_key,
        ("research.trainer", "Research run", "/overview"),
    )
    event_type = f"{prefix}.{outcome}"
    if event_type not in EVENT_TYPE_TO_CATEGORY:
        return None

    title = f"{human_label} {'completed' if outcome == 'completed' else 'failed'}"
    parts = [p for p in [sanitize_text(subject_label, max_len=90), sanitize_text(detail_summary, max_len=140)] if p]
    summary = " · ".join(parts) if parts else (
        f"Run {run_id[:8]} finished successfully." if outcome == "completed"
        else f"Run {run_id[:8]} did not complete."
    )
    target_path = action_path or default_path
    payload = {
        "domain": "research",
        "tool": tool_key,
        "run_id": str(run_id),
        "status": norm_status,
        "subject_label": sanitize_text(subject_label, max_len=120) or None,
        **(metadata or {}),
    }
    return emit_notification_in_tx(
        db,
        user_id=str(user_id),
        event_type=event_type,
        dedup_key=f"research:{tool_key}:{run_id}:{outcome}",
        title=title,
        summary=summary,
        severity=severity,
        action_path=target_path,
        source_entity_type="pipeline_run",
        source_entity_id=str(run_id),
        payload=payload,
        occurred_at=occurred_at,
    )


def emit_entry_reserved_in_tx(
    db: Session,
    bot: Bot,
    *,
    run_id: str,
    symbol: str,
    confidence: Optional[float] = None,
    reserved_notional: Optional[float] = None,
    occurred_at: Optional[datetime] = None,
) -> Optional[NotificationEvent]:
    """Emit a distinct entry-reservation notification (separate from BUY prediction & executed trade)."""
    if not bot.user_id:
        return None
    sym = sanitize_text(symbol or bot.symbol or "Instrument", max_len=24)
    bot_title = sanitize_text(bot.name or sym, max_len=80)
    conf_str = f" · {confidence * 100:.1f}% confidence" if isinstance(confidence, (int, float)) else ""
    title = f"Entry reservation placed · {sym}"
    summary = f"{bot_title}{conf_str} · Pending next validated bar (simulated paper trading)."
    return emit_notification_in_tx(
        db,
        user_id=str(bot.user_id),
        bot_id=str(bot.id),
        event_type="prediction.entry_reserved",
        dedup_key=f"prediction:entry_reserved:{bot.id}:{run_id}",
        title=title,
        summary=summary,
        severity="info",
        action_path=f"/tools/deploy/bots/{bot.id}",
        source_entity_type="bot_run",
        source_entity_id=str(run_id),
        payload={
            "domain": "paper_trading",
            "simulated": True,
            "bot_id": str(bot.id),
            "bot_name": bot_title,
            "symbol": sym,
            "run_id": str(run_id),
            "confidence": confidence,
            "reserved_notional": reserved_notional,
            "has_monetary": reserved_notional is not None,
        },
        occurred_at=occurred_at,
    )


def emit_account_event_in_tx(
    db: Session,
    *,
    user_id: str,
    event_type: str,
    dedup_key: str,
    title: str,
    summary: str,
    severity: str = "info",
    action_path: str = "/account/credits",
    source_entity_type: str = "account",
    source_entity_id: Optional[str] = None,
    payload: Optional[Dict[str, Any]] = None,
    occurred_at: Optional[datetime] = None,
) -> Optional[NotificationEvent]:
    """Emit a deduplicated account or research-credit notification inside an active transaction."""
    if not user_id or event_type not in EVENT_TYPE_TO_CATEGORY:
        return None
    full_payload = {"domain": "account", **(payload or {})}
    return emit_notification_in_tx(
        db,
        user_id=str(user_id),
        event_type=event_type,
        dedup_key=dedup_key,
        title=title,
        summary=summary,
        severity=severity,
        action_path=action_path,
        source_entity_type=source_entity_type,
        source_entity_id=source_entity_id or str(user_id),
        payload=full_payload,
        occurred_at=occurred_at,
    )


# --------------------------------------------------------------------------- Read-Only Queries & Mark-Read

def serialize_notification(ev: NotificationEvent) -> Dict[str, Any]:
    try:
        payload = json.loads(ev.payload_json or "{}")
    except Exception:
        payload = {}
    return {
        "id": ev.id,
        "bot_id": ev.bot_id,
        "event_type": ev.event_type,
        "category": ev.category,
        "severity": ev.severity,
        "title": ev.title,
        "summary": ev.summary,
        "action_path": ev.action_path,
        "is_read": bool(ev.is_read),
        "read_at": _iso(ev.read_at),
        "occurred_at": _iso(ev.occurred_at),
        "source_entity_type": ev.source_entity_type,
        "source_entity_id": ev.source_entity_id,
        "payload": payload,
    }


def get_unread_count(db: Session, user_id: str) -> int:
    return int(
        db.query(func.count(NotificationEvent.id))
        .filter(
            NotificationEvent.user_id == str(user_id),
            NotificationEvent.in_app_enabled.is_(True),
            NotificationEvent.is_read.is_(False),
        )
        .scalar()
        or 0
    )


def list_notifications(
    db: Session,
    user_id: str,
    *,
    limit: int = 25,
    offset: int = 0,
    unread_only: bool = False,
    bot_id: Optional[str] = None,
    category: Optional[str] = None,
) -> Dict[str, Any]:
    limit = max(1, min(100, int(limit)))
    offset = max(0, int(offset))
    q = db.query(NotificationEvent).filter(
        NotificationEvent.user_id == str(user_id),
        NotificationEvent.in_app_enabled.is_(True),
    )
    if unread_only:
        q = q.filter(NotificationEvent.is_read.is_(False))
    if bot_id:
        q = q.filter(NotificationEvent.bot_id == str(bot_id))
    if category:
        q = q.filter(NotificationEvent.category == str(category))

    rows = (
        q.order_by(NotificationEvent.occurred_at.desc(), NotificationEvent.created_at.desc())
        .offset(offset)
        .limit(limit + 1)
        .all()
    )
    has_more = len(rows) > limit
    items = [serialize_notification(r) for r in rows[:limit]]
    return {
        "items": items,
        "unread_count": get_unread_count(db, user_id),
        "limit": limit,
        "offset": offset,
        "has_more": has_more,
    }


def mark_notification_read(db: Session, user_id: str, notification_id: str) -> Optional[Dict[str, Any]]:
    row = (
        db.query(NotificationEvent)
        .filter(
            NotificationEvent.id == str(notification_id),
            NotificationEvent.user_id == str(user_id),
        )
        .first()
    )
    if row is None:
        return None
    if not row.is_read:
        row.is_read = True
        row.read_at = _now_utc()
        db.commit()
        db.refresh(row)
    return serialize_notification(row)


def mark_all_read(db: Session, user_id: str, *, bot_id: Optional[str] = None) -> int:
    now = _now_utc()
    q = db.query(NotificationEvent).filter(
        NotificationEvent.user_id == str(user_id),
        NotificationEvent.in_app_enabled.is_(True),
        NotificationEvent.is_read.is_(False),
    )
    if bot_id:
        q = q.filter(NotificationEvent.bot_id == str(bot_id))
    updated = q.update({"is_read": True, "read_at": now}, synchronize_session=False)
    db.commit()
    return int(updated or 0)


# --------------------------------------------------------------------------- D8-Aligned Portfolio Summary Builder (Section 18)

def build_portfolio_summary_payload(db: Session, user_id: str, *, period: str = "7d") -> Dict[str, Any]:
    """Build a currency-segregated paper portfolio summary from D8 authoritative analytics.

    Read-only helper for optional future daily/weekly scheduled summaries (disabled by default).
    Never mixes incompatible currencies and preserves D8 approximate/incomplete designations.
    """
    from app.services.bot_analytics import compute_fleet_analytics

    compartments: List[Dict[str, Any]] = []
    currencies = sorted(
        {
            (getattr(b, "currency", None) or "USD").upper()
            for b in db.query(Bot).filter(Bot.user_id == str(user_id)).all()
        }
    )
    for ccy in currencies:
        fa = compute_fleet_analytics(db, str(user_id), period=period, currency=ccy)
        open_incidents = (
            db.query(func.count(BotOperationalIncident.id))
            .filter(
                BotOperationalIncident.user_id == str(user_id),
                BotOperationalIncident.state == "open",
            )
            .scalar()
            or 0
        )
        compartments.append(
            {
                "currency": ccy,
                "total_paper_equity": fa["capital"]["total_paper_equity"],
                "period_net_trading_pnl": fa["trading"]["period_net_trading_pnl"],
                "closed_trades": fa["trading"]["period_closed_trades"],
                "active_bots": fa["bot_counts"]["active"],
                "open_incidents": int(open_incidents),
                "valuation_incomplete": bool(fa["capital"].get("valuation_incomplete")),
                "simulated": True,
            }
        )
    return {
        "period": period,
        "compartments": compartments,
        "currencies_combined": False,
    }
