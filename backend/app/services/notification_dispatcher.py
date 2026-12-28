"""D9 — Bounded Asynchronous Notification Delivery Processor & Provider Adapters.

Consumes pending ``notification_deliveries`` records outside trading/wallet transactions.
Key invariants:
- Re-evaluates live user preferences & recipient email verification immediately before dispatch.
- Enforces per-user hourly/daily and global daily cost-control quotas.
- Local ``disabled`` and ``preview`` adapters NEVER contact external hosts and NEVER mark
  deliveries as ``delivered``.
- Uncertain network responses (timeouts/ambiguous transport errors) are recorded as
  ``uncertain`` rather than falsely claiming exactly-once external delivery.
"""

from __future__ import annotations

import html
import json
import logging
import os
import socket
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import httpx
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session

from app import config
from app.models import NotificationDelivery, NotificationEvent
from app.services.notifications import (
    build_canonical_url,
    resolve_effective_preferences,
    resolve_verified_account_email,
    sanitize_text,
)

logger = logging.getLogger(__name__)

DISPATCHER_WORKER_ID = f"notif:{socket.gethostname()}:{os.getpid()}"
LEASE_DURATION = timedelta(minutes=3)
RETRY_BACKOFF_SECONDS = (60, 300, 900, 3600)


@dataclass
class AdapterOutcome:
    state: str  # "delivered" | "previewed" | "suppressed" | "failed_retrying" | "failed_permanent" | "uncertain"
    provider_name: str
    provider_ref: Optional[str] = None
    failure_category: Optional[str] = None
    failure_detail: Optional[str] = None


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _backoff_for_attempt(attempt: int) -> timedelta:
    idx = max(0, min(len(RETRY_BACKOFF_SECONDS) - 1, attempt - 1))
    return timedelta(seconds=RETRY_BACKOFF_SECONDS[idx])


# --------------------------------------------------------------------------- Safe Email Template Rendering

def render_email_message(
    ev: NotificationEvent,
    *,
    include_monetary: bool,
) -> Dict[str, str]:
    """Render safe escaped plain-text and HTML email content solely from authoritative payload fields."""
    try:
        payload = json.loads(ev.payload_json or "{}")
    except Exception:
        payload = {}

    title = sanitize_text(ev.title, max_len=160)
    summary = sanitize_text(ev.summary, max_len=400)
    if not include_monetary and payload.get("has_monetary"):
        # Privacy-conscious default: redact exact monetary values from external email previews
        bot_name = sanitize_text(payload.get("bot_name") or payload.get("symbol") or "your paper bot", max_len=80)
        summary = f"Update recorded for {bot_name}. Open Convolve to inspect exact paper trading figures."

    occurred = ev.occurred_at or _now_utc()
    if occurred.tzinfo is None:
        occurred = occurred.replace(tzinfo=timezone.utc)
    ts_utc = occurred.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    url = build_canonical_url(ev.action_path)
    ev_type = str(ev.event_type or "")
    is_research = ev_type.startswith("research.")
    is_account = ev_type.startswith("account.")
    if is_research:
        disclaimer = (
            "Research workflow notification from Convolve. "
            "Manage notification preferences in Account → Preferences."
        )
    elif is_account:
        disclaimer = (
            "Account notification from Convolve. "
            "Manage optional notification preferences in Account → Preferences."
        )
    else:
        disclaimer = (
            "Simulated paper trading notification from Convolve. This reflects virtual simulation state only — "
            "not live brokerage execution or investment advice. Manage preferences in Account → Preferences."
        )

    text_body = f"{title}\n{ts_utc}\n\n{summary}\n\nOpen in Convolve: {url}\n\n---\n{disclaimer}\n"
    html_body = (
        "<div style=\"font-family:Inter,-apple-system,sans-serif;background:#050505;color:#FAFAFA;padding:24px;\">"
        f"<h2 style=\"margin:0 0 4px 0;font-size:16px;font-weight:600;\">{html.escape(title)}</h2>"
        f"<p style=\"margin:0 0 12px 0;font-size:11px;color:#8E8E93;\">{html.escape(ts_utc)}</p>"
        f"<p style=\"margin:0 0 16px 0;font-size:14px;line-height:1.5;color:#D4D4D8;\">{html.escape(summary)}</p>"
        f"<p style=\"margin:0 0 20px 0;\"><a href=\"{html.escape(url, quote=True)}\" "
        "style=\"display:inline-block;padding:8px 14px;border-radius:6px;background:#FAFAFA;color:#050505;"
        "text-decoration:none;font-size:13px;font-weight:600;\">View in Convolve</a></p>"
        f"<p style=\"margin:0;font-size:11px;line-height:1.4;color:#8E8E93;\">{html.escape(disclaimer)}</p>"
        "</div>"
    )
    return {
        "subject": f"[Convolve] {title}"[:160],
        "text": text_body,
        "html": html_body,
    }


# --------------------------------------------------------------------------- Provider Adapters

class EmailAdapter:
    """Adapter interface for transactional email delivery."""

    name = "disabled"

    def send(self, *, to_email: str, subject: str, text: str, html_body: str, idempotency_key: str) -> AdapterOutcome:
        raise NotImplementedError


class DisabledEmailAdapter(EmailAdapter):
    name = "disabled"

    def send(self, *, to_email: str, subject: str, text: str, html_body: str, idempotency_key: str) -> AdapterOutcome:
        return AdapterOutcome(
            state="suppressed",
            provider_name="disabled",
            failure_category="provider_disabled",
            failure_detail="External email delivery is disabled in configuration.",
        )


class PreviewEmailAdapter(EmailAdapter):
    """Safe local-dev adapter: never contacts external networks and never reports as 'delivered'."""

    name = "preview"

    def send(self, *, to_email: str, subject: str, text: str, html_body: str, idempotency_key: str) -> AdapterOutcome:
        logger.info("[D9 preview email] key=%s subject=%s", idempotency_key, subject)
        return AdapterOutcome(
            state="previewed",
            provider_name="preview",
            provider_ref=f"preview:{idempotency_key}",
            failure_category="local_preview_only",
            failure_detail="Recorded in local preview mode; no external email was sent.",
        )


class ResendEmailAdapter(EmailAdapter):
    """Reuses existing Resend HTTP boundary via httpx only when explicitly configured and enabled."""

    name = "resend"

    def send(self, *, to_email: str, subject: str, text: str, html_body: str, idempotency_key: str) -> AdapterOutcome:
        if not config.NOTIFICATIONS_DISPATCH_ENABLED:
            return AdapterOutcome(
                state="suppressed",
                provider_name="resend",
                failure_category="dispatch_disabled",
                failure_detail="External notification dispatch is disabled.",
            )
        if not (config.RESEND_API_KEY and config.NOTIFICATIONS_FROM_EMAIL):
            return AdapterOutcome(
                state="failed_permanent",
                provider_name="resend",
                failure_category="provider_unconfigured",
                failure_detail="RESEND_API_KEY or NOTIFICATIONS_FROM_EMAIL is not configured.",
            )
        try:
            resp = httpx.post(
                "https://api.resend.com/emails",
                headers={
                    "Authorization": f"Bearer {config.RESEND_API_KEY}",
                    "Idempotency-Key": idempotency_key[:128],
                },
                json={
                    "from": config.NOTIFICATIONS_FROM_EMAIL,
                    "to": [to_email],
                    "subject": subject,
                    "text": text,
                    "html": html_body,
                },
                timeout=config.NOTIFICATIONS_DELIVERY_TIMEOUT_SECONDS,
            )
        except httpx.TimeoutException:
            # Provider may or may not have accepted the request — record explicitly as uncertain!
            return AdapterOutcome(
                state="uncertain",
                provider_name="resend",
                failure_category="timeout_uncertain",
                failure_detail="Provider request timed out after dispatch; delivery outcome is uncertain.",
            )
        except httpx.TransportError as exc:
            return AdapterOutcome(
                state="failed_retrying",
                provider_name="resend",
                failure_category="provider_unavailable",
                failure_detail=sanitize_text(type(exc).__name__, max_len=160),
            )

        if 200 <= resp.status_code < 300:
            ref = None
            try:
                ref = str((resp.json() or {}).get("id") or "") or None
            except Exception:
                ref = None
            return AdapterOutcome(state="delivered", provider_name="resend", provider_ref=ref)
        if resp.status_code == 429 or resp.status_code >= 500:
            return AdapterOutcome(
                state="failed_retrying",
                provider_name="resend",
                failure_category="provider_rate_limited" if resp.status_code == 429 else "provider_unavailable",
                failure_detail=f"Provider HTTP {resp.status_code}",
            )
        return AdapterOutcome(
            state="failed_permanent",
            provider_name="resend",
            failure_category="provider_rejected",
            failure_detail=f"Provider rejected message (HTTP {resp.status_code}).",
        )


def resolve_email_adapter() -> EmailAdapter:
    if config.NOTIFICATIONS_EMAIL_PROVIDER == "preview":
        return PreviewEmailAdapter()
    if config.NOTIFICATIONS_EMAIL_PROVIDER == "resend" and config.NOTIFICATIONS_DISPATCH_ENABLED:
        return ResendEmailAdapter()
    return DisabledEmailAdapter()


# --------------------------------------------------------------------------- Quotas & Rate Limits

def _check_email_quotas(db: Session, user_id: str, now: datetime) -> Optional[str]:
    day_ago = now - timedelta(hours=24)
    hour_ago = now - timedelta(hours=1)
    counted_states = ("delivered", "uncertain")

    if config.NOTIFICATIONS_EMAIL_MAX_GLOBAL_DAY <= 0 or config.NOTIFICATIONS_EMAIL_MAX_PER_USER_DAY <= 0:
        return "quota_zero"

    global_day = (
        db.query(func.count(NotificationDelivery.id))
        .filter(
            NotificationDelivery.channel == "email",
            NotificationDelivery.state.in_(counted_states),
            NotificationDelivery.updated_at >= day_ago,
        )
        .scalar()
        or 0
    )
    if int(global_day) >= config.NOTIFICATIONS_EMAIL_MAX_GLOBAL_DAY:
        return "global_daily_quota"

    user_day = (
        db.query(func.count(NotificationDelivery.id))
        .filter(
            NotificationDelivery.user_id == str(user_id),
            NotificationDelivery.channel == "email",
            NotificationDelivery.state.in_(counted_states),
            NotificationDelivery.updated_at >= day_ago,
        )
        .scalar()
        or 0
    )
    if int(user_day) >= config.NOTIFICATIONS_EMAIL_MAX_PER_USER_DAY:
        return "user_daily_quota"

    if config.NOTIFICATIONS_EMAIL_MAX_PER_USER_HOUR > 0:
        user_hour = (
            db.query(func.count(NotificationDelivery.id))
            .filter(
                NotificationDelivery.user_id == str(user_id),
                NotificationDelivery.channel == "email",
                NotificationDelivery.state.in_(counted_states),
                NotificationDelivery.updated_at >= hour_ago,
            )
            .scalar()
            or 0
        )
        if int(user_hour) >= config.NOTIFICATIONS_EMAIL_MAX_PER_USER_HOUR:
            return "user_hourly_quota"
    return None


# --------------------------------------------------------------------------- Bounded Batch Processor

def process_pending_deliveries(
    db: Session,
    *,
    batch_size: Optional[int] = None,
    worker_id: str = DISPATCHER_WORKER_ID,
    email_adapter: Optional[EmailAdapter] = None,
) -> Dict[str, int]:
    """Claim and process a bounded batch of due external notification deliveries."""
    limit = max(1, int(batch_size or config.NOTIFICATIONS_DISPATCH_BATCH_SIZE))
    now = _now_utc()
    adapter = email_adapter or resolve_email_adapter()

    summary: Dict[str, int] = {
        "claimed": 0,
        "delivered": 0,
        "previewed": 0,
        "suppressed": 0,
        "retrying": 0,
        "failed_permanent": 0,
        "uncertain": 0,
    }

    due_rows = (
        db.query(NotificationDelivery)
        .filter(
            NotificationDelivery.channel.in_(("email", "sms")),
            or_(
                and_(
                    NotificationDelivery.state.in_(("pending", "failed_retrying")),
                    or_(NotificationDelivery.next_attempt_at.is_(None), NotificationDelivery.next_attempt_at <= now),
                ),
                and_(
                    NotificationDelivery.state == "claiming",
                    NotificationDelivery.lease_expires_at.isnot(None),
                    NotificationDelivery.lease_expires_at <= now,
                ),
            ),
        )
        .order_by(NotificationDelivery.created_at.asc())
        .limit(limit)
        .all()
    )

    for row in due_rows:
        # Lease-fenced claim
        claimed = (
            db.query(NotificationDelivery)
            .filter(
                NotificationDelivery.id == row.id,
                or_(
                    NotificationDelivery.state.in_(("pending", "failed_retrying")),
                    and_(
                        NotificationDelivery.state == "claiming",
                        NotificationDelivery.lease_expires_at <= now,
                    ),
                ),
            )
            .update(
                {
                    NotificationDelivery.state: "claiming",
                    NotificationDelivery.claimed_by: worker_id,
                    NotificationDelivery.lease_expires_at: now + LEASE_DURATION,
                    NotificationDelivery.updated_at: now,
                },
                synchronize_session=False,
            )
        )
        db.commit()
        if claimed != 1:
            continue

        summary["claimed"] += 1
        delivery = db.get(NotificationDelivery, row.id)
        if delivery is None:
            continue
        ev = db.get(NotificationEvent, delivery.event_id)
        if ev is None:
            delivery.state = "suppressed"
            delivery.last_failure_category = "missing_event"
            delivery.claimed_by = None
            delivery.lease_expires_at = None
            db.commit()
            summary["suppressed"] += 1
            continue

        # SMS remains strictly unconfigured/disabled
        if delivery.channel == "sms":
            delivery.state = "suppressed"
            delivery.provider_name = config.NOTIFICATIONS_SMS_PROVIDER
            delivery.last_failure_category = "channel_unconfigured"
            delivery.last_failure_detail = "SMS delivery provider is not configured."
            delivery.claimed_by = None
            delivery.lease_expires_at = None
            delivery.updated_at = _now_utc()
            db.commit()
            summary["suppressed"] += 1
            continue

        # Scenario E: Re-evaluate current live preferences immediately before dispatch!
        prefs = resolve_effective_preferences(db, delivery.user_id, ev.bot_id)
        cat_pref = prefs["categories"].get(ev.category, {})
        if prefs["external_paused"] or not bool(cat_pref.get("email", False)):
            delivery.state = "suppressed"
            delivery.last_failure_category = "preference_disabled"
            delivery.last_failure_detail = "Suppressed because email notifications are disabled for this preference."
            delivery.claimed_by = None
            delivery.lease_expires_at = None
            delivery.updated_at = _now_utc()
            db.commit()
            summary["suppressed"] += 1
            continue

        # Verify recipient account email strictly from server-side identity
        to_email, confirmed = resolve_verified_account_email(db, delivery.user_id)
        if adapter.name == "resend" and (not to_email or not confirmed):
            delivery.state = "suppressed"
            delivery.last_failure_category = "unverified_recipient"
            delivery.last_failure_detail = "Recipient account email is missing or not confirmed."
            delivery.claimed_by = None
            delivery.lease_expires_at = None
            delivery.updated_at = _now_utc()
            db.commit()
            summary["suppressed"] += 1
            continue

        # Cost-control quotas before calling live provider
        if adapter.name == "resend":
            quota_hit = _check_email_quotas(db, delivery.user_id, _now_utc())
            if quota_hit:
                delivery.attempt_count = int(delivery.attempt_count or 0) + 1
                delivery.last_failure_category = quota_hit
                delivery.last_failure_detail = f"Deferred due to rate limit ({quota_hit})."
                delivery.claimed_by = None
                delivery.lease_expires_at = None
                if delivery.attempt_count >= int(delivery.max_attempts or config.NOTIFICATIONS_MAX_DELIVERY_ATTEMPTS):
                    delivery.state = "suppressed"
                    summary["suppressed"] += 1
                else:
                    delivery.state = "failed_retrying"
                    delivery.next_attempt_at = _now_utc() + _backoff_for_attempt(delivery.attempt_count)
                    summary["retrying"] += 1
                delivery.updated_at = _now_utc()
                db.commit()
                continue

        msg = render_email_message(ev, include_monetary=bool(prefs["include_monetary_in_external"]))
        outcome = adapter.send(
            to_email=to_email or "preview@local.invalid",
            subject=msg["subject"],
            text=msg["text"],
            html_body=msg["html"],
            idempotency_key=f"convolve-notif-{delivery.id}",
        )

        fin = _now_utc()
        delivery.provider_name = outcome.provider_name
        delivery.provider_ref = outcome.provider_ref
        delivery.last_failure_category = outcome.failure_category
        delivery.last_failure_detail = sanitize_text(outcome.failure_detail, max_len=280) or None
        delivery.claimed_by = None
        delivery.lease_expires_at = None
        delivery.updated_at = fin

        if outcome.state == "delivered":
            delivery.attempt_count = int(delivery.attempt_count or 0) + 1
            delivery.state = "delivered"
            delivery.delivered_at = fin
            delivery.next_attempt_at = None
            summary["delivered"] += 1
        elif outcome.state == "previewed":
            delivery.attempt_count = int(delivery.attempt_count or 0) + 1
            delivery.state = "previewed"
            delivery.next_attempt_at = None
            summary["previewed"] += 1
        elif outcome.state == "suppressed":
            delivery.state = "suppressed"
            delivery.next_attempt_at = None
            summary["suppressed"] += 1
        elif outcome.state == "uncertain":
            # Never auto-retry blindly on uncertain provider timeout without provider idempotency certainty
            delivery.attempt_count = int(delivery.attempt_count or 0) + 1
            delivery.state = "uncertain"
            delivery.next_attempt_at = None
            summary["uncertain"] += 1
        elif outcome.state == "failed_retrying":
            delivery.attempt_count = int(delivery.attempt_count or 0) + 1
            if delivery.attempt_count >= int(delivery.max_attempts or config.NOTIFICATIONS_MAX_DELIVERY_ATTEMPTS):
                delivery.state = "failed_permanent"
                delivery.next_attempt_at = None
                summary["failed_permanent"] += 1
            else:
                delivery.state = "failed_retrying"
                delivery.next_attempt_at = fin + _backoff_for_attempt(delivery.attempt_count)
                summary["retrying"] += 1
        else:
            delivery.attempt_count = int(delivery.attempt_count or 0) + 1
            delivery.state = "failed_permanent"
            delivery.next_attempt_at = None
            summary["failed_permanent"] += 1

        db.commit()

    return summary


def get_delivery_health_summary(db: Session, *, recent_limit: int = 15) -> Dict[str, Any]:
    """Read-only delivery status & sanitized failure summary for Admin Console (D9-R / Section 16).

    Never exposes provider secrets, recipient emails, or private notification content.
    """
    counts_rows = (
        db.query(NotificationDelivery.state, func.count(NotificationDelivery.id))
        .group_by(NotificationDelivery.state)
        .all()
    )
    by_state: Dict[str, int] = {
        "pending": 0,
        "delivered": 0,
        "previewed": 0,
        "failed_retrying": 0,
        "failed_permanent": 0,
        "uncertain": 0,
        "suppressed": 0,
    }
    for st, cnt in counts_rows:
        by_state[str(st or "unknown")] = int(cnt or 0)

    total_events = int(db.query(func.count(NotificationEvent.id)).scalar() or 0)
    unread_events = int(
        db.query(func.count(NotificationEvent.id))
        .filter(
            NotificationEvent.in_app_enabled.is_(True),
            NotificationEvent.is_read.is_(False),
        )
        .scalar()
        or 0
    )

    failed_rows = (
        db.query(NotificationDelivery)
        .filter(NotificationDelivery.state.in_(("failed_retrying", "failed_permanent", "uncertain")))
        .order_by(NotificationDelivery.updated_at.desc())
        .limit(max(1, min(50, int(recent_limit))))
        .all()
    )
    recent_failures = [
        {
            "id": r.id,
            "channel": r.channel,
            "provider": r.provider_name,
            "state": r.state,
            "attempt_count": int(r.attempt_count or 0),
            "failure_category": r.last_failure_category,
            "failure_detail": sanitize_text(r.last_failure_detail, max_len=160) or None,
            "updated_at": r.updated_at.isoformat() if r.updated_at else None,
        }
        for r in failed_rows
    ]

    return {
        "email_provider": config.NOTIFICATIONS_EMAIL_PROVIDER,
        "dispatch_enabled": bool(config.NOTIFICATIONS_DISPATCH_ENABLED),
        "email_configured": bool(
            config.NOTIFICATIONS_EMAIL_PROVIDER == "resend"
            and config.RESEND_API_KEY
            and config.NOTIFICATIONS_FROM_EMAIL
        ),
        "canonical_origin": config.NOTIFICATIONS_APP_ORIGIN,
        "total_events": total_events,
        "unread_in_app_events": unread_events,
        "deliveries_by_state": by_state,
        "recent_failures": recent_failures,
    }

