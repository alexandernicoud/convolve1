"""Persisted platform operating mode: closed beta versus commercial.

``BetaPolicyConfig`` is the single source of truth. Environment variables remain
deployment-level safety ceilings (billing infrastructure, live-key approval,
legacy FREE_BETA). They do not silently reverse an administrator's persisted
mode decision.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app import config
from app.billing import catalog
from app.models import AdminAuditLog, BetaPolicyConfig, UserPlan

logger = logging.getLogger(__name__)

MODE_CLOSED_BETA = "closed_beta"
MODE_COMMERCIAL = "commercial"
VALID_MODES = (MODE_CLOSED_BETA, MODE_COMMERCIAL)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def normalize_mode(value: Optional[str], *, closed_beta_enabled: bool = False) -> str:
    raw = str(value or "").strip().lower()
    if raw in VALID_MODES:
        return raw
    return MODE_CLOSED_BETA if closed_beta_enabled else MODE_COMMERCIAL


def _secret_kind(secret: str) -> str:
    if secret.startswith(("sk_live_", "rk_live_")):
        return "live"
    if secret.startswith(("sk_test_", "rk_test_")):
        return "test"
    return "missing" if not secret else "unknown"


def payment_readiness() -> Dict[str, Any]:
    """Inspect payment infrastructure without creating a charge or checkout session."""
    missing: List[Dict[str, str]] = []
    provider = (config.BILLING_PROVIDER or "simulator").strip().lower()
    billing_mode = config.BILLING_MODE
    stripe_secret = os.getenv("STRIPE_SECRET_KEY", "").strip()
    webhook_secret = os.getenv("STRIPE_WEBHOOK_SECRET", "").strip()
    stripe_env = _secret_kind(stripe_secret)
    return_url = (config.BILLING_RETURN_URL or "").strip()

    if billing_mode == "off":
        missing.append(
            {
                "code": "billing_mode_off",
                "message": "BILLING_MODE is off. This deployment ceiling keeps checkout unavailable until billing infrastructure is enabled.",
            }
        )
    if billing_mode == "live" and not config.BILLING_LIVE_APPROVED:
        missing.append(
            {
                "code": "live_billing_unapproved",
                "message": "Live billing is not approved. BILLING_LIVE_APPROVED must be set before live customer payments.",
            }
        )

    cat = catalog.load()
    available_tiers = [t for t in cat.get("tiers", []) if t.get("availability") == "available" and t.get("price")]
    available_packs = [p for p in cat.get("packs", []) if p.get("availability", "available") != "hidden" and p.get("price")]
    if not available_tiers:
        missing.append({"code": "catalog_tiers_missing", "message": "No available commercial subscription tier is configured."})
    if not available_packs:
        missing.append({"code": "catalog_packs_missing", "message": "No commercial credit pack is configured."})

    if not return_url or "account" not in return_url:
        missing.append(
            {
                "code": "return_url_invalid",
                "message": "BILLING_RETURN_URL must be the canonical account plan URL used for checkout success and cancellation.",
            }
        )

    if provider == "stripe":
        if stripe_env == "missing":
            missing.append({"code": "stripe_secret_missing", "message": "STRIPE_SECRET_KEY is not configured."})
        elif stripe_env == "unknown":
            missing.append({"code": "stripe_secret_unrecognised", "message": "STRIPE_SECRET_KEY is not a recognised Stripe secret or restricted key."})
        elif billing_mode == "live" and stripe_env != "live":
            missing.append({"code": "stripe_live_key_required", "message": "Live billing requires a live Stripe key."})
        elif billing_mode == "sandbox" and stripe_env == "live":
            missing.append({"code": "stripe_live_key_refused", "message": "A live Stripe key is refused while billing is in sandbox mode."})
        if not webhook_secret:
            missing.append({"code": "stripe_webhook_missing", "message": "STRIPE_WEBHOOK_SECRET is not configured."})
        elif not webhook_secret.startswith("whsec_"):
            missing.append({"code": "stripe_webhook_invalid", "message": "STRIPE_WEBHOOK_SECRET does not look like a Stripe webhook secret."})
    elif provider != "simulator":
        missing.append({"code": "billing_provider_unknown", "message": f"Unknown billing provider '{provider}'."})

    ready = not missing
    return {
        "ready": ready,
        "provider": provider,
        "billing_mode": billing_mode,
        "stripe_environment": stripe_env if provider == "stripe" else None,
        "stripe_test_mode": provider == "stripe" and stripe_env == "test",
        "stripe_live_mode": provider == "stripe" and stripe_env == "live",
        "webhook_configured": bool(webhook_secret) if provider == "stripe" else provider == "simulator",
        "return_url": return_url,
        "success_url": f"{return_url}&checkout=success" if return_url else None,
        "cancel_url": f"{return_url}&checkout=cancel" if return_url else None,
        "available_tiers": [t["id"] for t in available_tiers],
        "available_packs": [p["id"] for p in available_packs],
        "missing": missing,
    }


@dataclass(frozen=True)
class EffectiveMode:
    operating_mode: str
    closed_beta: bool
    commercial_requested: bool
    admission_required: bool
    credits_enforced: bool
    payments_operational: bool
    checkout_enabled: bool
    pause_new_purchases: bool
    initial_grant: int
    workload_limits_active: bool
    commercial_blocked: bool
    payment_readiness: Dict[str, Any]
    infrastructure_restrictions: List[Dict[str, str]]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "operating_mode": self.operating_mode,
            "closed_beta": self.closed_beta,
            "commercial_requested": self.commercial_requested,
            "admission_required": self.admission_required,
            "credits_enforced": self.credits_enforced,
            "payments_operational": self.payments_operational,
            "checkout_enabled": self.checkout_enabled,
            "pause_new_purchases": self.pause_new_purchases,
            "initial_grant": self.initial_grant,
            "workload_limits_active": self.workload_limits_active,
            "commercial_blocked": self.commercial_blocked,
            "payment_readiness": self.payment_readiness,
            "infrastructure_restrictions": self.infrastructure_restrictions,
        }


def effective_from_policy(policy: Any) -> EffectiveMode:
    mode = normalize_mode(getattr(policy, "operating_mode", None), closed_beta_enabled=bool(getattr(policy, "closed_beta_enabled", False)))
    closed = mode == MODE_CLOSED_BETA
    commercial = mode == MODE_COMMERCIAL
    pause_purchases = bool(getattr(policy, "pause_new_purchases", False))
    readiness = payment_readiness()
    restrictions: List[Dict[str, str]] = []

    if config.FREE_BETA:
        restrictions.append(
            {
                "code": "free_beta_env",
                "message": "FREE_BETA is a legacy deployment flag. Persisted operating mode remains authoritative for admission and credit enforcement.",
            }
        )
    if config.CLOSED_BETA_MODE and not closed:
        restrictions.append(
            {
                "code": "closed_beta_env_on",
                "message": "CLOSED_BETA_MODE is set in the environment, but the persisted operating mode is commercial. The persisted administrator decision is authoritative.",
            }
        )
    if closed and not config.CLOSED_BETA_MODE:
        restrictions.append(
            {
                "code": "closed_beta_env_off",
                "message": "CLOSED_BETA_MODE is off in the environment. Closed-beta admission still follows the persisted operating mode.",
            }
        )
    if commercial and not readiness["ready"]:
        restrictions.extend(readiness["missing"])
    if pause_purchases:
        restrictions.append(
            {
                "code": "pause_new_purchases",
                "message": "New purchases are paused by the administrator emergency switch.",
            }
        )

    payments_operational = commercial and readiness["ready"] and not pause_purchases
    # Closed beta and any commercial state that cannot become operational keep research credits enforced.
    credits_enforced = True
    commercial_blocked = commercial and not readiness["ready"]

    return EffectiveMode(
        operating_mode=mode,
        closed_beta=closed,
        commercial_requested=commercial,
        admission_required=closed or commercial_blocked,
        credits_enforced=credits_enforced,
        payments_operational=payments_operational,
        checkout_enabled=payments_operational,
        pause_new_purchases=pause_purchases,
        initial_grant=int(getattr(policy, "initial_beta_credits", 0) or 0),
        workload_limits_active=True,
        commercial_blocked=commercial_blocked,
        payment_readiness=readiness,
        infrastructure_restrictions=restrictions,
    )


def load_effective(db: Session) -> EffectiveMode:
    from app.services.beta_policy import get_policy

    return effective_from_policy(get_policy(db))


def current_effective() -> EffectiveMode:
    from app.db import SessionLocal
    from app.services.beta_policy import get_policy

    db = SessionLocal()
    try:
        return effective_from_policy(get_policy(db))
    finally:
        db.close()


def credits_enforced() -> bool:
    try:
        return current_effective().credits_enforced
    except HTTPException:
        return True


def commercial_billing_active() -> bool:
    try:
        state = current_effective()
        return state.payments_operational
    except HTTPException:
        return config.BILLING_MODE != "off"


def checkout_allowed() -> bool:
    try:
        return current_effective().checkout_enabled
    except HTTPException:
        return False


def active_paid_subscription_count(db: Session) -> int:
    return (
        db.query(UserPlan)
        .filter(
            UserPlan.status.in_(("active", "trialing", "past_due")),
            UserPlan.provider.in_(("stripe", "simulator")),
        )
        .count()
    )


def transition_preview(db: Session, target_mode: str) -> Dict[str, Any]:
    from app.services.beta_policy import get_policy

    raw = str(target_mode or "").strip().lower()
    if raw not in VALID_MODES:
        raise HTTPException(status_code=400, detail={"code": "invalid_operating_mode", "message": "Operating mode must be closed_beta or commercial."})
    target = raw
    policy = get_policy(db)
    current = effective_from_policy(policy)
    paid = active_paid_subscription_count(db)
    consequences: List[str] = []
    if target == MODE_CLOSED_BETA:
        consequences.extend(
            [
                "Closed-beta admission and the participant cap will be enforced.",
                "Newly admitted participants receive the configured one-time beta credit allowance.",
                "Research credits will be enforced. Paid checkout will be disabled.",
                "Existing balances, research records, and subscription records stay intact.",
            ]
        )
        if paid:
            consequences.append(
                f"{paid} paid subscription record(s) remain in place. Disabling checkout does not cancel existing Stripe renewals."
            )
    else:
        consequences.extend(
            [
                "Closed-beta admission and the participant cap will no longer restrict ordinary eligible accounts.",
                "New beta-specific credit grants will stop. Existing beta credits are preserved.",
                "Commercial checkout becomes available only if payment infrastructure is ready.",
                "Existing beta participants are not subscribed automatically and must purchase any paid plan.",
            ]
        )
        if not current.payment_readiness["ready"]:
            consequences.append("Payment infrastructure must be configured before commercial mode can be activated.")
    readiness = payment_readiness()
    return {
        "current_mode": current.operating_mode,
        "target_mode": target,
        "paid_subscriptions": paid,
        "requires_subscription_acknowledgement": target == MODE_CLOSED_BETA and paid > 0,
        "blocked": target == MODE_COMMERCIAL and not readiness["ready"],
        "block_reason": (
            "Payment infrastructure must be configured before commercial mode can be activated."
            if target == MODE_COMMERCIAL and not readiness["ready"]
            else None
        ),
        "payment_readiness": readiness if target == MODE_COMMERCIAL else payment_readiness(),
        "consequences": consequences,
    }


def set_operating_mode(
    db: Session,
    *,
    actor_user_id: str,
    target_mode: str,
    confirm: bool,
    acknowledge_active_subscriptions: bool = False,
) -> Dict[str, Any]:
    from app.services.beta_policy import ensure_policy_row, get_policy

    if not confirm:
        raise HTTPException(
            status_code=400,
            detail={"code": "confirmation_required", "message": "Confirm the operating-mode transition before it is persisted."},
        )
    preview = transition_preview(db, target_mode)
    if preview.get("blocked"):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "commercial_payment_infrastructure_required",
                "message": preview.get("block_reason")
                or "Payment infrastructure must be configured before commercial mode can be activated.",
                "missing": preview["payment_readiness"].get("missing", []),
            },
        )
    if preview["requires_subscription_acknowledgement"] and not acknowledge_active_subscriptions:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "subscription_acknowledgement_required",
                "message": "Active paid subscriptions exist. Confirm that disabling checkout does not cancel existing renewals.",
                "paid_subscriptions": preview["paid_subscriptions"],
            },
        )

    row = ensure_policy_row(db, lock=True)
    previous = normalize_mode(getattr(row, "operating_mode", None), closed_beta_enabled=bool(row.closed_beta_enabled))
    target = preview["target_mode"]
    row.operating_mode = target
    row.closed_beta_enabled = target == MODE_CLOSED_BETA
    row.updated_by = str(actor_user_id)
    row.updated_at = _now()
    db.add(
        AdminAuditLog(
            action="operating_mode_change",
            actor_user_id=str(actor_user_id),
            detail_json=json.dumps(
                {
                    "previous_mode": previous,
                    "new_mode": target,
                    "acknowledge_active_subscriptions": bool(acknowledge_active_subscriptions),
                    "paid_subscriptions": preview["paid_subscriptions"],
                    "transitioned_at": row.updated_at.isoformat(),
                }
            ),
        )
    )
    db.commit()
    snapshot = get_policy(db)
    return {
        "policy": snapshot.to_dict(),
        "effective": effective_from_policy(snapshot).to_dict(),
        "preview": preview,
    }


def set_pause_new_purchases(db: Session, *, actor_user_id: str, paused: bool) -> Dict[str, Any]:
    from app.services.beta_policy import ensure_policy_row, get_policy

    row = ensure_policy_row(db, lock=True)
    previous = bool(getattr(row, "pause_new_purchases", False))
    row.pause_new_purchases = bool(paused)
    row.updated_by = str(actor_user_id)
    row.updated_at = _now()
    db.add(
        AdminAuditLog(
            action="pause_new_purchases",
            actor_user_id=str(actor_user_id),
            detail_json=json.dumps({"from": previous, "to": bool(paused), "changed_at": row.updated_at.isoformat()}),
        )
    )
    db.commit()
    snapshot = get_policy(db)
    return {"policy": snapshot.to_dict(), "effective": effective_from_policy(snapshot).to_dict()}
