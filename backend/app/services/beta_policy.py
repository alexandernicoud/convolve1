"""BETA-01 — Server-Authoritative Beta Admission, Policy & Computational Resource Protection.

Centralizes:
- Singleton runtime-editable beta policy & global operational switches (``BetaPolicyConfig``).
- Account admission state machine (``administrator`` | ``admitted`` | ``pending`` | ``registered`` | ``suspended``).
- Atomic participant capacity enforcement & exactly-once initial credit grant (idempotency key
  ``beta:initial_grant:{uid}`` — reinstating, re-signing in, or re-admitting NEVER double-grants).
- Unified backend workload, concurrency, and active paper-bot enforcement across every research
  submission boundary and bot deployment endpoint.
- Auditable administrative mutations (``AdminAuditLog``).
"""

from __future__ import annotations

import json
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Tuple

from fastapi import HTTPException
from sqlalchemy import func, or_, text, update
from sqlalchemy.exc import IntegrityError, OperationalError, ProgrammingError
from sqlalchemy.orm import Session

from app import config
from app.models import (
    AdminAuditLog,
    BetaPolicyConfig,
    Bot,
    BotRun,
    CreditAccount,
    CreditLedgerEntry,
    PipelineRun,
    Profile,
)
from app.services.unlimited import is_unlimited

logger = logging.getLogger(__name__)

# Canonical BETA-01 initial defaults (Section 9)
DEFAULT_INITIAL_BETA_CREDITS = 100
DEFAULT_AUTO_REPLENISH_ENABLED = False
DEFAULT_MAX_GENERATED_IMAGES = 3000
DEFAULT_MAX_TRAINING_VAL_IMAGES = 5000
DEFAULT_MAX_TRAINING_EPOCHS = 30
DEFAULT_MAX_CONCURRENT_JOBS_PER_USER = 1
DEFAULT_MAX_ACTIVE_BOTS_PER_USER = 3
DEFAULT_MAX_ADMITTED_PARTICIPANTS = 30
DEFAULT_LOW_CREDIT_THRESHOLD = 15
DEFAULT_GLOBAL_MAX_CONCURRENT_JOBS = 4
DEFAULT_GLOBAL_MAX_QUEUED_JOBS = 20
DEFAULT_MAX_RUNS_PER_DAY = 5
DEFAULT_MAX_CHARTS_PER_LABEL = 500
DEFAULT_MAX_SYMBOLS = 5
DEFAULT_MAX_IMAGE_DIMENSION = 224
DEFAULT_MAX_UPLOAD_IMAGES = 3000

ACTIVE_PIPELINE_STATUSES = ("queued", "running")
INACTIVE_BOT_STATUSES = ("closed", "archived", "expired")
VALID_BETA_STATUSES = ("pending", "admitted", "suspended")
KNOWN_TOOL_SLUGS = (
    "generator",
    "trainer",
    "analysis",
    "backtester",
    "improve",
    "labeling-optimizer",
    "testdata",
)


@dataclass(frozen=True)
class PolicySnapshot:
    closed_beta_enabled: bool
    initial_beta_credits: int
    auto_replenish_enabled: bool
    max_generated_images: int
    max_training_val_images: int
    max_training_epochs: int
    max_concurrent_jobs_per_user: int
    max_active_bots_per_user: int
    max_admitted_participants: int
    low_credit_threshold: int
    pause_new_research: bool
    pause_new_deployments: bool
    pause_new_scheduled_entries: bool
    disabled_tools: Tuple[str, ...]
    global_max_concurrent_jobs: int
    global_max_queued_jobs: int
    operating_mode: str = "commercial"
    pause_new_purchases: bool = False
    max_runs_per_day: int = DEFAULT_MAX_RUNS_PER_DAY
    max_charts_per_label: int = DEFAULT_MAX_CHARTS_PER_LABEL
    max_symbols: int = DEFAULT_MAX_SYMBOLS
    max_image_dimension: int = DEFAULT_MAX_IMAGE_DIMENSION
    max_upload_images: int = DEFAULT_MAX_UPLOAD_IMAGES
    updated_at: Optional[str] = None
    updated_by: Optional[str] = None

    def admission_required(self) -> bool:
        """Closed-beta admission follows the persisted operating mode."""
        mode = str(self.operating_mode or "").strip().lower()
        if mode == "commercial":
            from app.services.operating_mode import payment_readiness

            # A persisted commercial request is not effective while payments cannot operate.
            return not bool(payment_readiness().get("ready"))
        return mode == "closed_beta" or (
            not self.operating_mode and bool(self.closed_beta_enabled)
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "closed_beta_enabled": self.admission_required(),
            "operating_mode": self.operating_mode,
            "pause_new_purchases": self.pause_new_purchases,
            "initial_beta_credits": self.initial_beta_credits,
            "auto_replenish_enabled": self.auto_replenish_enabled,
            "max_generated_images": self.max_generated_images,
            "max_training_val_images": self.max_training_val_images,
            "max_training_epochs": self.max_training_epochs,
            "max_concurrent_jobs_per_user": self.max_concurrent_jobs_per_user,
            "max_active_bots_per_user": self.max_active_bots_per_user,
            "max_admitted_participants": self.max_admitted_participants,
            "low_credit_threshold": self.low_credit_threshold,
            "pause_new_research": self.pause_new_research,
            "pause_new_deployments": self.pause_new_deployments,
            "pause_new_scheduled_entries": self.pause_new_scheduled_entries,
            "disabled_tools": list(self.disabled_tools),
            "global_max_concurrent_jobs": self.global_max_concurrent_jobs,
            "global_max_queued_jobs": self.global_max_queued_jobs,
            "max_runs_per_day": self.max_runs_per_day,
            "max_charts_per_label": self.max_charts_per_label,
            "max_symbols": self.max_symbols,
            "max_image_dimension": self.max_image_dimension,
            "max_upload_images": self.max_upload_images,
            "updated_at": self.updated_at,
            "updated_by": self.updated_by,
        }


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _uuid(user_id: Any) -> uuid.UUID:
    return user_id if isinstance(user_id, uuid.UUID) else uuid.UUID(str(user_id))


def _is_postgres(db: Session) -> bool:
    try:
        bind = db.get_bind()
        return bind is not None and bind.dialect.name == "postgresql"
    except Exception:
        return False


def _parse_disabled_tools(raw: Optional[str]) -> Tuple[str, ...]:
    if not raw:
        return ()
    try:
        parsed = json.loads(raw)
    except Exception:
        return ()
    if not isinstance(parsed, list):
        return ()
    return tuple(sorted({str(x).strip().lower() for x in parsed if str(x).strip()}))


def _default_snapshot() -> PolicySnapshot:
    return PolicySnapshot(
        closed_beta_enabled=False,
        initial_beta_credits=DEFAULT_INITIAL_BETA_CREDITS,
        auto_replenish_enabled=DEFAULT_AUTO_REPLENISH_ENABLED,
        max_generated_images=DEFAULT_MAX_GENERATED_IMAGES,
        max_training_val_images=DEFAULT_MAX_TRAINING_VAL_IMAGES,
        max_training_epochs=DEFAULT_MAX_TRAINING_EPOCHS,
        max_concurrent_jobs_per_user=DEFAULT_MAX_CONCURRENT_JOBS_PER_USER,
        max_active_bots_per_user=DEFAULT_MAX_ACTIVE_BOTS_PER_USER,
        max_admitted_participants=DEFAULT_MAX_ADMITTED_PARTICIPANTS,
        low_credit_threshold=DEFAULT_LOW_CREDIT_THRESHOLD,
        pause_new_research=False,
        pause_new_deployments=False,
        pause_new_scheduled_entries=False,
        disabled_tools=(),
        global_max_concurrent_jobs=DEFAULT_GLOBAL_MAX_CONCURRENT_JOBS,
        global_max_queued_jobs=DEFAULT_GLOBAL_MAX_QUEUED_JOBS,
        operating_mode="commercial",
        pause_new_purchases=False,
        max_runs_per_day=DEFAULT_MAX_RUNS_PER_DAY,
        max_charts_per_label=DEFAULT_MAX_CHARTS_PER_LABEL,
        max_symbols=DEFAULT_MAX_SYMBOLS,
        max_image_dimension=DEFAULT_MAX_IMAGE_DIMENSION,
        max_upload_images=DEFAULT_MAX_UPLOAD_IMAGES,
    )


def _row_to_snapshot(row: BetaPolicyConfig) -> PolicySnapshot:
    return PolicySnapshot(
        closed_beta_enabled=str(getattr(row, "operating_mode", "") or "") == "closed_beta" or bool(row.closed_beta_enabled),
        initial_beta_credits=max(0, int(row.initial_beta_credits)),
        auto_replenish_enabled=bool(row.auto_replenish_enabled),
        max_generated_images=max(1, int(row.max_generated_images)),
        max_training_val_images=max(1, int(row.max_training_val_images)),
        max_training_epochs=max(1, int(row.max_training_epochs)),
        max_concurrent_jobs_per_user=max(1, int(row.max_concurrent_jobs_per_user)),
        max_active_bots_per_user=max(0, int(row.max_active_bots_per_user)),
        max_admitted_participants=max(0, int(row.max_admitted_participants)),
        low_credit_threshold=max(0, int(row.low_credit_threshold)),
        pause_new_research=bool(row.pause_new_research),
        pause_new_deployments=bool(row.pause_new_deployments),
        pause_new_scheduled_entries=bool(row.pause_new_scheduled_entries),
        disabled_tools=_parse_disabled_tools(row.disabled_tools_json),
        global_max_concurrent_jobs=max(1, int(row.global_max_concurrent_jobs)),
        global_max_queued_jobs=max(0, int(row.global_max_queued_jobs)),
        operating_mode=(
            str(getattr(row, "operating_mode", "") or "").strip().lower()
            if str(getattr(row, "operating_mode", "") or "").strip().lower() in ("closed_beta", "commercial")
            else ("closed_beta" if bool(row.closed_beta_enabled) else "commercial")
        ),
        pause_new_purchases=bool(getattr(row, "pause_new_purchases", False)),
        max_runs_per_day=max(0, int(getattr(row, "max_runs_per_day", DEFAULT_MAX_RUNS_PER_DAY) or 0)),
        max_charts_per_label=max(0, int(getattr(row, "max_charts_per_label", DEFAULT_MAX_CHARTS_PER_LABEL) or 0)),
        max_symbols=max(0, int(getattr(row, "max_symbols", DEFAULT_MAX_SYMBOLS) or 0)),
        max_image_dimension=max(0, int(getattr(row, "max_image_dimension", DEFAULT_MAX_IMAGE_DIMENSION) or 0)),
        max_upload_images=max(0, int(getattr(row, "max_upload_images", DEFAULT_MAX_UPLOAD_IMAGES) or 0)),
        updated_at=row.updated_at.isoformat() if row.updated_at else None,
        updated_by=row.updated_by,
    )


def ensure_policy_row(db: Session, *, lock: bool = False) -> BetaPolicyConfig:
    """Return the singleton ``BetaPolicyConfig`` row, seeding defaults if absent."""
    q = db.query(BetaPolicyConfig).filter(BetaPolicyConfig.id == "default")
    if lock and _is_postgres(db):
        q = q.with_for_update()
    row = q.first()
    if row is not None:
        return row
    row = BetaPolicyConfig(
        id="default",
        closed_beta_enabled=False,
        operating_mode="commercial",
        pause_new_purchases=False,
        initial_beta_credits=DEFAULT_INITIAL_BETA_CREDITS,
        auto_replenish_enabled=DEFAULT_AUTO_REPLENISH_ENABLED,
        max_generated_images=DEFAULT_MAX_GENERATED_IMAGES,
        max_training_val_images=DEFAULT_MAX_TRAINING_VAL_IMAGES,
        max_training_epochs=DEFAULT_MAX_TRAINING_EPOCHS,
        max_concurrent_jobs_per_user=DEFAULT_MAX_CONCURRENT_JOBS_PER_USER,
        max_active_bots_per_user=DEFAULT_MAX_ACTIVE_BOTS_PER_USER,
        max_admitted_participants=DEFAULT_MAX_ADMITTED_PARTICIPANTS,
        low_credit_threshold=DEFAULT_LOW_CREDIT_THRESHOLD,
        pause_new_research=False,
        pause_new_deployments=False,
        pause_new_scheduled_entries=False,
        disabled_tools_json="[]",
        global_max_concurrent_jobs=DEFAULT_GLOBAL_MAX_CONCURRENT_JOBS,
        global_max_queued_jobs=DEFAULT_GLOBAL_MAX_QUEUED_JOBS,
        max_runs_per_day=DEFAULT_MAX_RUNS_PER_DAY,
        max_charts_per_label=DEFAULT_MAX_CHARTS_PER_LABEL,
        max_symbols=DEFAULT_MAX_SYMBOLS,
        max_image_dimension=DEFAULT_MAX_IMAGE_DIMENSION,
        max_upload_images=DEFAULT_MAX_UPLOAD_IMAGES,
    )
    try:
        with db.begin_nested():
            db.add(row)
            db.flush()
    except IntegrityError:
        row = q.first()
        if row is None:
            raise
    return row


def get_policy(db: Session) -> PolicySnapshot:
    """Read current server-authoritative beta policy.

    An unmigrated schema is an operational error. Returning defaults would conceal
    missing columns and make an incorrectly migrated environment look healthy.
    """
    try:
        row = db.get(BetaPolicyConfig, "default")
        if row is None:
            return _default_snapshot()
        return _row_to_snapshot(row)
    except (OperationalError, ProgrammingError) as exc:
        try:
            db.rollback()
        except Exception:
            pass
        raise HTTPException(
            status_code=503,
            detail={
                "code": "schema_migration_required",
                "message": (
                    "Beta policy schema is unavailable. Apply Alembic migrations to the "
                    "current head before using admission, credits, or operational controls."
                ),
            },
        ) from exc


def policy_config_conflicts(policy: PolicySnapshot) -> List[Dict[str, str]]:
    """Surface infrastructure restrictions. Persisted operating mode remains authoritative."""
    from app.services.operating_mode import effective_from_policy

    return list(effective_from_policy(policy).infrastructure_restrictions)


def configured_execution_capacity() -> int:
    """Tightest positive configured research-worker cap.

    ``0`` means unlimited in the worker settings and is never treated as an
    execution-capacity guarantee. Cloud/in-process mode with an unset in-process
    cap is treated as one concurrent TensorFlow-class process.
    """
    positives = [
        cap
        for cap in (
            int(config.RESEARCH_MAX_ACTIVE_JOBS),
            int(config.TRAINER_MAX_ACTIVE_JOBS),
            int(config.INPROCESS_MAX_ACTIVE_RUNS),
        )
        if cap > 0
    ]
    if int(config.INPROCESS_MAX_ACTIVE_RUNS) <= 0 and str(config.RESEARCH_EXECUTION) == "inprocess":
        positives.append(1)
    if positives:
        return min(positives)
    return 1


def effective_global_concurrent_jobs(policy: PolicySnapshot) -> int:
    return max(1, min(int(policy.global_max_concurrent_jobs), configured_execution_capacity()))


TENSORFLOW_JOB_TOOLS = ("training-chart-generator", "labeling-optimizer", "testdata", "trainer", "improve")


def count_active_tensorflow_jobs(db: Session) -> int:
    """Dispatched research or training workers that currently occupy a compute slot."""
    return (
        db.query(func.count(PipelineRun.id))
        .filter(
            PipelineRun.tool.in_(TENSORFLOW_JOB_TOOLS),
            PipelineRun.status.in_(("queued", "running")),
            or_(
                PipelineRun.worker_id.like("job/%"),
                PipelineRun.worker_id.like("local/%"),
            ),
            PipelineRun.worker_id != "job/waiting",
        )
        .scalar()
        or 0
    )


def tensorflow_execution_blocked(db: Session) -> bool:
    """True when another TensorFlow-class worker would exceed the conservative execution cap."""
    return count_active_tensorflow_jobs(db) >= configured_execution_capacity()


def record_audit_log(
    db: Session,
    *,
    action: str,
    actor_user_id: str,
    target_user_id: Optional[str] = None,
    detail: Optional[Dict[str, Any]] = None,
) -> None:
    """Append an immutable AdminAuditLog row inside the caller's transaction."""
    db.add(
        AdminAuditLog(
            id=str(uuid.uuid4()),
            action=str(action)[:64],
            actor_user_id=str(actor_user_id)[:64],
            target_user_id=str(target_user_id)[:64] if target_user_id else None,
            detail_json=json.dumps(detail or {}, sort_keys=True, default=str),
        )
    )


# --------------------------------------------------------------------------- Account State & Admission

def resolve_beta_account_state(db: Session, user_id: Any) -> Dict[str, Any]:
    """Classify an account into one of the five canonical beta access states.

    States:
      - ``administrator``: authoritative admin (ADMIN_USER_IDS / ADMIN_EMAILS)
      - ``admitted``: explicitly admitted closed-beta participant
      - ``suspended``: suspended by administrator
      - ``pending``: registered account awaiting beta admission
      - ``registered``: pre-migration account with NULL beta_status (treated as non-admitted
        when closed_beta_enabled is active; never silently auto-granted credits)
    """
    uid = _uuid(user_id)
    is_admin = is_unlimited(uid)
    profile = db.get(Profile, uid)
    raw_status = getattr(profile, "beta_status", None) if profile is not None else None
    if is_admin:
        state = "administrator"
    elif raw_status in ("admitted", "suspended", "pending"):
        state = str(raw_status)
    else:
        state = "registered"

    policy = get_policy(db)
    admission_required = policy.admission_required()
    can_execute_research = (
        state in ("administrator", "admitted")
        if admission_required
        else state != "suspended"
    )
    return {
        "user_id": str(uid),
        "state": state,
        "raw_beta_status": raw_status,
        "is_admin": is_admin,
        "closed_beta_enabled": admission_required,
        "persisted_closed_beta_enabled": policy.closed_beta_enabled,
        "can_execute_research": can_execute_research,
        "admitted_at": profile.beta_admitted_at.isoformat() if (profile and profile.beta_admitted_at) else None,
        "suspended_at": profile.beta_suspended_at.isoformat() if (profile and profile.beta_suspended_at) else None,
        "note": getattr(profile, "beta_note", None) if profile else None,
    }


def count_admitted_participants(db: Session) -> int:
    """Count non-admin admitted beta participants."""
    rows = db.query(Profile.id).filter(Profile.beta_status == "admitted").all()
    return sum(1 for (pid,) in rows if not is_unlimited(pid))


def initial_grant_key(uid: uuid.UUID) -> str:
    return f"beta:initial_grant:{uid}"


def _grant_initial_beta_credits_once_in_tx(
    db: Session,
    uid: uuid.UUID,
    amount: int,
    *,
    actor_user_id: str,
) -> Tuple[bool, int]:
    """Grant initial closed-beta credits at most once in the account's lifetime.

    Enforced by the unique index on ``credit_ledger_entries.idempotency_key``.
    Returns ``(granted_now, balance_after)``.
    """
    key = initial_grant_key(uid)
    acct = db.get(CreditAccount, uid)
    if acct is None:
        acct = CreditAccount(user_id=uid, balance=0, version=1)
        db.add(acct)
        db.flush()

    existing = (
        db.query(CreditLedgerEntry.id)
        .filter(CreditLedgerEntry.idempotency_key == key)
        .first()
    )
    if existing is not None or amount <= 0:
        bal = int(db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar() or 0)
        return False, bal

    try:
        with db.begin_nested():
            db.execute(
                update(CreditAccount)
                .where(CreditAccount.user_id == uid)
                .values(balance=CreditAccount.balance + amount, version=CreditAccount.version + 1)
            )
            balance_after = int(
                db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar() or 0
            )
            db.add(
                CreditLedgerEntry(
                    user_id=uid,
                    delta=amount,
                    balance_after=balance_after,
                    reason="beta_initial_grant",
                    idempotency_key=key,
                    note=f"Closed beta initial grant (admitted by {actor_user_id[:8]})",
                )
            )
            db.flush()
            return True, balance_after
    except IntegrityError:
        bal = int(db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar() or 0)
        return False, bal


def admit_user(
    db: Session,
    *,
    target_user_id: str,
    actor_user_id: str,
    note: Optional[str] = None,
) -> Dict[str, Any]:
    """Atomically admit a user into the closed beta and award the initial credit grant once.

    Capacity enforcement serializes on the singleton ``BetaPolicyConfig`` row on PostgreSQL
    (``SELECT ... FOR UPDATE``) and inside an atomic transaction on SQLite so concurrent admin
    admissions cannot exceed ``max_admitted_participants``.
    """
    uid = _uuid(target_user_id)
    policy_row = ensure_policy_row(db, lock=True)
    profile = db.get(Profile, uid)
    if profile is None:
        raise HTTPException(status_code=404, detail={"code": "profile_not_found", "message": "Account not found."})

    already_admitted = profile.beta_status == "admitted"
    closed_beta = _row_to_snapshot(policy_row).admission_required()
    if closed_beta and not already_admitted and not is_unlimited(uid):
        admitted_count = count_admitted_participants(db)
        cap = max(0, int(policy_row.max_admitted_participants))
        if admitted_count >= cap:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "beta_capacity_reached",
                    "message": f"Closed beta capacity reached ({admitted_count}/{cap} admitted participants).",
                    "admitted_count": admitted_count,
                    "capacity": cap,
                },
            )

    now = _now_utc()
    previous_status = profile.beta_status
    profile.beta_status = "admitted"
    if profile.beta_admitted_at is None:
        profile.beta_admitted_at = now
    profile.beta_admitted_by = str(actor_user_id)
    profile.beta_suspended_at = None
    if note is not None:
        profile.beta_note = note[:500]
    db.add(profile)
    db.flush()

    initial_amount = max(0, int(policy_row.initial_beta_credits))
    if closed_beta:
        granted_now, balance_after = _grant_initial_beta_credits_once_in_tx(
            db, uid, initial_amount, actor_user_id=str(actor_user_id)
        )
    else:
        granted_now = False
        balance_after = int(db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar() or 0)

    record_audit_log(
        db,
        action="beta_admit",
        actor_user_id=str(actor_user_id),
        target_user_id=str(uid),
        detail={
            "previous_status": previous_status,
            "new_status": "admitted",
            "initial_credits_granted": initial_amount if granted_now else 0,
            "already_granted": not granted_now,
            "balance_after": balance_after,
            "note": (note or "")[:200],
        },
    )

    # D9-R: Emit deduplicated in-tx Account notifications (isolated via savepoint inside notifications)
    try:
        from app.services import notifications as notif_svc

        notif_svc.emit_account_event_in_tx(
            db,
            user_id=str(uid),
            event_type="account.beta_admitted",
            dedup_key=f"account:beta_admitted:{uid}",
            title="Closed beta access granted",
            summary=(
                f"Your account has been admitted to the Convolve closed beta"
                + (f" with {initial_amount} research credits." if granted_now else ".")
            ),
            severity="info",
            action_path="/overview",
            payload={"initial_credits_granted": initial_amount if granted_now else 0},
        )
        if granted_now:
            notif_svc.emit_account_event_in_tx(
                db,
                user_id=str(uid),
                event_type="account.credits_granted",
                dedup_key=f"account:credits_granted:beta_initial:{uid}",
                title="Research credits granted",
                summary=f"+{initial_amount} credits · {balance_after} credits remaining",
                severity="info",
                action_path="/account/credits",
                payload={"delta": initial_amount, "balance_after": balance_after, "reason": "beta_initial_grant"},
            )
    except Exception:
        logger.exception("Beta admission notification failed for %s (non-fatal)", uid)

    db.commit()
    return {
        "user_id": str(uid),
        "beta_status": "admitted",
        "initial_credits_granted": initial_amount if granted_now else 0,
        "balance": balance_after,
        "admitted_count": count_admitted_participants(db),
        "capacity": int(policy_row.max_admitted_participants),
    }


def suspend_user(
    db: Session,
    *,
    target_user_id: str,
    actor_user_id: str,
    note: Optional[str] = None,
) -> Dict[str, Any]:
    """Suspend a non-admin participant without altering their credit ledger."""
    uid = _uuid(target_user_id)
    if is_unlimited(uid):
        raise HTTPException(
            status_code=400,
            detail={"code": "cannot_suspend_admin", "message": "Administrator accounts cannot be suspended."},
        )
    profile = db.get(Profile, uid)
    if profile is None:
        raise HTTPException(status_code=404, detail={"code": "profile_not_found", "message": "Account not found."})

    prev = profile.beta_status
    profile.beta_status = "suspended"
    profile.beta_suspended_at = _now_utc()
    if note is not None:
        profile.beta_note = note[:500]
    db.add(profile)
    record_audit_log(
        db,
        action="beta_suspend",
        actor_user_id=str(actor_user_id),
        target_user_id=str(uid),
        detail={"previous_status": prev, "new_status": "suspended", "note": (note or "")[:200]},
    )
    db.commit()
    return {"user_id": str(uid), "beta_status": "suspended"}


def reinstate_user(
    db: Session,
    *,
    target_user_id: str,
    actor_user_id: str,
    note: Optional[str] = None,
) -> Dict[str, Any]:
    """Reinstate a suspended participant to admitted status.

    NEVER grants another initial beta credit allocation (enforced both here and by the unique
    ``beta:initial_grant:{uid}`` ledger key). Still checks participant capacity atomically.
    """
    uid = _uuid(target_user_id)
    policy_row = ensure_policy_row(db, lock=True)
    profile = db.get(Profile, uid)
    if profile is None:
        raise HTTPException(status_code=404, detail={"code": "profile_not_found", "message": "Account not found."})

    if profile.beta_status != "admitted" and not is_unlimited(uid):
        admitted_count = count_admitted_participants(db)
        cap = max(0, int(policy_row.max_admitted_participants))
        if admitted_count >= cap:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "beta_capacity_reached",
                    "message": f"Cannot reinstate: closed beta capacity reached ({admitted_count}/{cap}).",
                },
            )

    prev = profile.beta_status
    profile.beta_status = "admitted"
    profile.beta_suspended_at = None
    if profile.beta_admitted_at is None:
        profile.beta_admitted_at = _now_utc()
    if note is not None:
        profile.beta_note = note[:500]
    db.add(profile)
    record_audit_log(
        db,
        action="beta_reinstate",
        actor_user_id=str(actor_user_id),
        target_user_id=str(uid),
        detail={"previous_status": prev, "new_status": "admitted", "credits_granted": 0, "note": (note or "")[:200]},
    )
    db.commit()
    bal = int(db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar() or 0)
    return {"user_id": str(uid), "beta_status": "admitted", "credits_granted": 0, "balance": bal}


def admin_adjust_credits(
    db: Session,
    *,
    target_user_id: str,
    delta: int,
    actor_user_id: str,
    note: str,
    idempotency_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Auditable manual credit grant (delta > 0) or balance correction (delta < 0)."""
    uid = _uuid(target_user_id)
    delta = int(delta)
    if delta == 0:
        raise HTTPException(status_code=400, detail={"code": "zero_delta", "message": "Credit delta must be non-zero."})
    if abs(delta) > 100_000:
        raise HTTPException(status_code=400, detail={"code": "delta_out_of_range", "message": "Credit adjustment exceeds safety bound."})
    clean_note = (note or "").strip()[:300]
    if not clean_note:
        raise HTTPException(status_code=400, detail={"code": "note_required", "message": "An audit note is required for manual credit adjustments."})

    profile = db.get(Profile, uid)
    if profile is None:
        raise HTTPException(status_code=404, detail={"code": "profile_not_found", "message": "Account not found."})

    key = (idempotency_key or f"admin:credit:{uid}:{uuid.uuid4()}").strip()[:160]
    existing = db.query(CreditLedgerEntry).filter(CreditLedgerEntry.idempotency_key == key).first()
    if existing is not None:
        return {
            "user_id": str(uid),
            "delta": int(existing.delta),
            "balance": int(existing.balance_after),
            "deduplicated": True,
        }

    acct = db.get(CreditAccount, uid)
    if acct is None:
        acct = CreditAccount(user_id=uid, balance=0, version=1)
        db.add(acct)
        db.flush()

    if delta < 0:
        res = db.execute(
            update(CreditAccount)
            .where(CreditAccount.user_id == uid, CreditAccount.balance >= abs(delta))
            .values(balance=CreditAccount.balance + delta, version=CreditAccount.version + 1)
        )
        if res.rowcount != 1:
            current = int(db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar() or 0)
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "insufficient_balance_for_correction",
                    "message": f"Cannot deduct {abs(delta)} credits; account only has {current}.",
                },
            )
    else:
        db.execute(
            update(CreditAccount)
            .where(CreditAccount.user_id == uid)
            .values(balance=CreditAccount.balance + delta, version=CreditAccount.version + 1)
        )

    balance_after = int(db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar() or 0)
    reason = "admin_grant" if delta > 0 else "admin_correction"
    db.add(
        CreditLedgerEntry(
            user_id=uid,
            delta=delta,
            balance_after=balance_after,
            reason=reason,
            idempotency_key=key,
            note=clean_note,
        )
    )
    record_audit_log(
        db,
        action=reason,
        actor_user_id=str(actor_user_id),
        target_user_id=str(uid),
        detail={"delta": delta, "balance_after": balance_after, "note": clean_note, "idempotency_key": key},
    )

    if delta > 0:
        try:
            from app.services import notifications as notif_svc

            notif_svc.emit_account_event_in_tx(
                db,
                user_id=str(uid),
                event_type="account.credits_granted",
                dedup_key=f"account:credits_granted:{key}",
                title="Research credits granted",
                summary=f"+{delta} credits · {balance_after} credits remaining",
                severity="info",
                action_path="/account/credits",
                payload={"delta": delta, "balance_after": balance_after, "reason": reason},
            )
        except Exception:
            logger.exception("Credit grant notification failed for %s (non-fatal)", uid)

    db.commit()
    return {
        "user_id": str(uid),
        "delta": delta,
        "balance": balance_after,
        "deduplicated": False,
    }


def update_policy(
    db: Session,
    *,
    actor_user_id: str,
    patch: Dict[str, Any],
) -> PolicySnapshot:
    """Apply validated updates to ``BetaPolicyConfig`` and write an ``AdminAuditLog`` entry."""
    row = ensure_policy_row(db, lock=True)
    before = _row_to_snapshot(row).to_dict()
    changes: Dict[str, Any] = {}

    int_bounds = {
        "initial_beta_credits": (0, 10_000),
        "max_generated_images": (10, 500_000),
        "max_training_val_images": (10, 500_000),
        "max_training_epochs": (1, 500),
        "max_concurrent_jobs_per_user": (1, 20),
        "max_active_bots_per_user": (0, 50),
        "max_admitted_participants": (0, 10_000),
        "low_credit_threshold": (0, 10_000),
        "global_max_concurrent_jobs": (1, 100),
        "global_max_queued_jobs": (0, 500),
        "max_runs_per_day": (0, 500),
        "max_charts_per_label": (0, 20_000),
        "max_symbols": (0, 50),
        "max_image_dimension": (0, 1024),
        "max_upload_images": (0, 500_000),
    }
    bool_fields = (
        "auto_replenish_enabled",
        "pause_new_research",
        "pause_new_deployments",
        "pause_new_scheduled_entries",
        "pause_new_purchases",
    )

    for field, (lo, hi) in int_bounds.items():
        if field in patch and patch[field] is not None:
            val = int(patch[field])
            if val < lo or val > hi:
                raise HTTPException(
                    status_code=400,
                    detail={"code": "policy_out_of_range", "message": f"{field} must be between {lo} and {hi}."},
                )
            if getattr(row, field) != val:
                changes[field] = {"from": getattr(row, field), "to": val}
                setattr(row, field, val)

    for field in bool_fields:
        if field in patch and patch[field] is not None:
            val = bool(patch[field])
            if getattr(row, field) != val:
                changes[field] = {"from": getattr(row, field), "to": val}
                setattr(row, field, val)

    if "disabled_tools" in patch and patch["disabled_tools"] is not None:
        raw_list = patch["disabled_tools"]
        if not isinstance(raw_list, list):
            raise HTTPException(status_code=400, detail={"code": "invalid_disabled_tools", "message": "disabled_tools must be a list."})
        cleaned = sorted({str(t).strip().lower() for t in raw_list if str(t).strip().lower() in KNOWN_TOOL_SLUGS})
        prev = list(_parse_disabled_tools(row.disabled_tools_json))
        if prev != cleaned:
            changes["disabled_tools"] = {"from": prev, "to": cleaned}
            row.disabled_tools_json = json.dumps(cleaned)

    row.updated_by = str(actor_user_id)
    row.updated_at = _now_utc()
    db.add(row)
    record_audit_log(
        db,
        action="beta_policy_update",
        actor_user_id=str(actor_user_id),
        detail={"changes": changes, "before_updated_at": before.get("updated_at")},
    )
    db.commit()
    db.refresh(row)
    return _row_to_snapshot(row)


# --------------------------------------------------------------------------- Server-Side Enforcement

def _lock_user_row(db: Session, uid: uuid.UUID) -> None:
    """Serialize concurrent submissions for the same user.

    PostgreSQL: ``SELECT ... FOR UPDATE`` on the profile row.
    SQLite: a no-op UPDATE takes the database write lock so two local tabs cannot
    both observe the same active-bot count and both insert.
    """
    if _is_postgres(db):
        db.query(Profile.id).filter(Profile.id == uid).with_for_update().first()
        return
    db.query(Profile).filter(Profile.id == uid).update(
        {Profile.updated_at: Profile.updated_at},
        synchronize_session=False,
    )


def _lock_user_row_if_postgres(db: Session, uid: uuid.UUID) -> None:
    """Backward-compatible alias used by research submission."""
    _lock_user_row(db, uid)


def count_user_active_research_jobs(db: Session, user_id: Any) -> int:
    uid = _uuid(user_id)
    return int(
        db.query(func.count(PipelineRun.id))
        .filter(
            PipelineRun.user_id == uid,
            PipelineRun.status.in_(ACTIVE_PIPELINE_STATUSES),
        )
        .scalar()
        or 0
    )


def count_global_research_jobs(db: Session) -> Tuple[int, int]:
    """Return ``(running_count, queued_count)`` across all users."""
    running = int(
        db.query(func.count(PipelineRun.id))
        .filter(PipelineRun.status == "running")
        .scalar()
        or 0
    )
    queued = int(
        db.query(func.count(PipelineRun.id))
        .filter(PipelineRun.status == "queued")
        .scalar()
        or 0
    )
    return running, queued


def count_user_active_bots(db: Session, user_id: Any) -> int:
    return int(
        db.query(func.count(Bot.id))
        .filter(
            Bot.user_id == str(user_id),
            ~Bot.lifecycle_state.in_(INACTIVE_BOT_STATUSES),
        )
        .scalar()
        or 0
    )


def enforce_research_submission(
    db: Session,
    user_id: Optional[str],
    *,
    tool: str,
    generated_images: Optional[int] = None,
    training_val_images: Optional[int] = None,
    epochs: Optional[int] = None,
    symbols_count: Optional[int] = None,
    image_dimension: Optional[int] = None,
    optimizer_years: Optional[float] = None,
    charts_per_label: Optional[int] = None,
) -> PolicySnapshot:
    """Authoritative pre-execution guard for every research submission endpoint.

    Must be called BEFORE allocating files, subprocesses, GPU workers, external market-data
    downloads, or credit charges.

    Enforcement order:
      1. Global emergency switches & hard capacity bounds (apply to ALL users including admins).
      2. Admin exemption for per-user beta admission & per-user workload/concurrency caps.
      3. Closed-beta admission check (admitted vs pending/registered/suspended).
      4. DB-backed per-user concurrent research job cap across all tools.
      5. Actual server-calculated workload bounds (images, combined train+val images, epochs, etc.).
    """
    policy = get_policy(db)
    norm_tool = str(tool or "").strip().lower()

    # 1. Global emergency kill-switches & infrastructure safety limits (never bypassed!)
    if policy.pause_new_research:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "global_research_paused",
                "message": "New research submissions are temporarily paused by the administrator.",
            },
        )
    if norm_tool in policy.disabled_tools:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "tool_disabled",
                "tool": norm_tool,
                "message": f"The {norm_tool} tool is temporarily disabled by the administrator.",
            },
        )
    running_all, queued_all = count_global_research_jobs(db)
    concurrent_cap = effective_global_concurrent_jobs(policy)
    if running_all >= concurrent_cap and queued_all >= policy.global_max_queued_jobs:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "global_queue_full",
                "message": "Research compute queue is currently at global capacity. Try again shortly.",
                "running": running_all,
                "queued": queued_all,
                "limit": concurrent_cap + policy.global_max_queued_jobs,
                "execution_capacity": concurrent_cap,
            },
        )
    total_capacity = concurrent_cap + policy.global_max_queued_jobs
    if (running_all + queued_all) >= total_capacity:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "global_queue_full",
                "message": "Research compute queue is currently at global capacity. Try again shortly.",
                "running": running_all,
                "queued": queued_all,
                "limit": total_capacity,
                "execution_capacity": concurrent_cap,
            },
        )

    if not user_id:
        return policy

    uid = _uuid(user_id)
    # 2. Preserve administrator research flexibility after global infrastructure safety checks.
    if is_unlimited(uid):
        return policy

    # Serialize per-user checks on PostgreSQL so multi-tab / concurrent HTTP calls cannot race.
    _lock_user_row_if_postgres(db, uid)

    # 3. Closed-beta admission enforcement
    acct_state = resolve_beta_account_state(db, uid)
    if acct_state["state"] == "suspended":
        raise HTTPException(
            status_code=403,
            detail={
                "code": "beta_suspended",
                "message": "Your beta access is currently suspended. Contact the Convolve administrator.",
            },
        )
    if policy.admission_required() and acct_state["state"] != "admitted":
        raise HTTPException(
            status_code=403,
            detail={
                "code": "beta_pending",
                "message": "Your account is awaiting closed beta admission before running research workloads.",
            },
        )

    # Daily submission cap, serialized with the same user lock as concurrency.
    if policy.max_runs_per_day > 0:
        from datetime import timedelta
        from app.services.research_jobs import DAILY_LIMITED_TOOLS

        since = _now_utc() - timedelta(hours=24)
        started = int(
            db.query(func.count(PipelineRun.id))
            .filter(
                PipelineRun.user_id == uid,
                PipelineRun.tool.in_(tuple(DAILY_LIMITED_TOOLS)),
                PipelineRun.created_at >= since,
            )
            .scalar()
            or 0
        )
        if started >= policy.max_runs_per_day:
            raise HTTPException(
                status_code=429,
                detail={
                    "code": "daily_limit",
                    "message": (
                        f"You have started {started} runs in the last 24 hours, the beta limit. Try again later."
                    ),
                    "limit": policy.max_runs_per_day,
                },
            )

    # 4. DB-backed per-user concurrent research job cap across ALL tools
    active_user_jobs = count_user_active_research_jobs(db, uid)
    if active_user_jobs >= policy.max_concurrent_jobs_per_user:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "user_concurrency_limit",
                "message": (
                    f"Beta limit: at most {policy.max_concurrent_jobs_per_user} concurrent research "
                    f"job{'s' if policy.max_concurrent_jobs_per_user != 1 else ''} per account. "
                    "Wait for your active run to finish or cancel it before starting another."
                ),
                "active": active_user_jobs,
                "limit": policy.max_concurrent_jobs_per_user,
            },
        )

    # 5. Actual server-computed workload size limits.
    # Closed beta always applies the configured beta ceilings. Commercial mode
    # replaces those beta-specific ceilings with plan entitlements once billing
    # entitlements are active; configured limits remain as safety ceilings while
    # commercial payments are not yet operational.
    from app.billing import entitlements as billing_entitlements

    commercial_entitlements = (not policy.admission_required()) and billing_entitlements.enabled()
    limit_label = "beta" if policy.admission_required() else "configured"
    if not commercial_entitlements and generated_images is not None and generated_images > policy.max_generated_images:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "beta_generated_images_limit",
                "message": (
                    f"Dataset exceeds the {limit_label} limit of {policy.max_generated_images:,} generated images "
                    f"(requested ~{generated_images:,}). Reduce tickers, date range, or charts per label."
                ),
                "requested": int(generated_images),
                "limit": policy.max_generated_images,
            },
        )
    if not commercial_entitlements and training_val_images is not None and training_val_images > policy.max_training_val_images:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "beta_training_images_limit",
                "message": (
                    f"Combined training and validation datasets ({training_val_images:,} images) "
                    f"exceed the {limit_label} limit of {policy.max_training_val_images:,} images."
                ),
                "requested": int(training_val_images),
                "limit": policy.max_training_val_images,
            },
        )
    if not commercial_entitlements and epochs is not None and epochs > policy.max_training_epochs:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "beta_epochs_limit",
                "message": f"Training epochs ({epochs}) exceed the {limit_label} limit of {policy.max_training_epochs}.",
                "requested": int(epochs),
                "limit": policy.max_training_epochs,
            },
        )
    symbol_cap = policy.max_symbols if policy.max_symbols > 0 else config.BETA_MAX_SYMBOLS
    dim_cap = policy.max_image_dimension if policy.max_image_dimension > 0 else config.BETA_MAX_IMAGE_DIMENSION
    chart_cap = policy.max_charts_per_label if policy.max_charts_per_label > 0 else config.BETA_MAX_CHARTS_PER_LABEL
    if not commercial_entitlements and symbols_count is not None and symbol_cap > 0 and symbols_count > symbol_cap:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "beta_symbols_limit",
                "message": f"Too many tickers ({symbols_count}); {limit_label} limit is {symbol_cap} per run.",
                "requested": int(symbols_count),
                "limit": symbol_cap,
            },
        )
    if not commercial_entitlements and image_dimension is not None and dim_cap > 0 and image_dimension > dim_cap:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "beta_image_dimension_limit",
                "message": f"Image resolution ({image_dimension}px) exceeds the {limit_label} limit of {dim_cap}px.",
                "requested": int(image_dimension),
                "limit": dim_cap,
            },
        )
    if (
        not commercial_entitlements
        and charts_per_label is not None
        and chart_cap > 0
        and charts_per_label > chart_cap
    ):
        raise HTTPException(
            status_code=400,
            detail={
                "code": "beta_charts_per_label_limit",
                "message": (
                    f"Charts per label ({charts_per_label}) exceed the {limit_label} limit of "
                    f"{chart_cap}."
                ),
                "requested": int(charts_per_label),
                "limit": chart_cap,
            },
        )
    if not commercial_entitlements and optimizer_years is not None and config.BETA_MAX_OPTIMIZER_YEARS > 0 and optimizer_years > config.BETA_MAX_OPTIMIZER_YEARS:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "beta_optimizer_years_limit",
                "message": f"Optimizer period ({optimizer_years:.1f} years) exceeds the {limit_label} limit of {config.BETA_MAX_OPTIMIZER_YEARS} years.",
                "requested": float(optimizer_years),
                "limit": config.BETA_MAX_OPTIMIZER_YEARS,
            },
        )

    return policy


def enforce_bot_deployment(db: Session, user_id: Optional[str], *, lock: bool = False) -> PolicySnapshot:
    """Authoritative deployment guard for ``POST /api/bots``.

    Global ``pause_new_deployments`` stops NEW bot deployments while NEVER interfering with
    scheduled settlement, closing, or reconciliation of existing paper positions.

    ``lock=False`` is a cheap preflight before model-file I/O. ``lock=True`` must be called
    again inside the write transaction so concurrent tabs/workers cannot exceed the cap.
    """
    policy = get_policy(db)
    if policy.pause_new_deployments:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "deployments_paused",
                "message": "New paper bot deployments are temporarily paused by the administrator.",
            },
        )
    if not user_id:
        return policy

    uid = _uuid(user_id)
    if lock:
        _lock_user_row(db, uid)

    if is_unlimited(uid):
        return policy

    acct_state = resolve_beta_account_state(db, uid)
    if acct_state["state"] == "suspended":
        raise HTTPException(
            status_code=403,
            detail={
                "code": "beta_suspended",
                "message": "Your beta access is currently suspended.",
            },
        )
    if policy.admission_required() and acct_state["state"] != "admitted":
        raise HTTPException(
            status_code=403,
            detail={
                "code": "beta_pending",
                "message": "Your account is awaiting closed beta admission before deploying paper bots.",
            },
        )

    active_bots = count_user_active_bots(db, uid)
    if active_bots >= policy.max_active_bots_per_user:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "beta_active_bots_limit",
                "message": (
                    f"Beta limit: at most {policy.max_active_bots_per_user} active paper "
                    f"bot{'s' if policy.max_active_bots_per_user != 1 else ''} per account "
                    f"(currently {active_bots}). Close an existing bot before deploying a new one."
                ),
                "active": active_bots,
                "limit": policy.max_active_bots_per_user,
            },
        )
    return policy


def enforce_upload_access(db: Session, user_id: Optional[str]) -> PolicySnapshot:
    """Admission and pause checks for uploads. Does not consume daily compute slots."""
    policy = get_policy(db)
    if policy.pause_new_research:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "global_research_paused",
                "message": "New research submissions are temporarily paused by the administrator.",
            },
        )
    if not user_id:
        return policy
    uid = _uuid(user_id)
    if is_unlimited(uid):
        return policy
    acct_state = resolve_beta_account_state(db, uid)
    if acct_state["state"] == "suspended":
        raise HTTPException(
            status_code=403,
            detail={"code": "beta_suspended", "message": "Your beta access is currently suspended."},
        )
    if policy.admission_required() and acct_state["state"] != "admitted":
        raise HTTPException(
            status_code=403,
            detail={
                "code": "beta_pending",
                "message": "Your account is awaiting closed beta admission before uploading research datasets or models.",
            },
        )
    return policy


def scheduled_new_risk_block_reason(db: Session, user_id: Optional[str]) -> Optional[str]:
    """Return a reason when new scheduled inference/entries must stop.

    Existing settlement, closure, and capital reconciliation remain permitted.
    Administrative suspension is never treated as forced liquidation.
    """
    policy = get_policy(db)
    if policy.pause_new_scheduled_entries:
        return "scheduled_entries_paused"
    if not user_id:
        return None
    try:
        acct_state = resolve_beta_account_state(db, user_id)
    except Exception:
        # Fail closed for new risk: an unresolved account state must not admit
        # scheduled inference or entries. Settlement remains a separate path.
        return "account_state_unavailable"
    if acct_state["state"] == "suspended":
        return "account_suspended"
    if policy.admission_required() and acct_state["state"] not in ("administrator", "admitted"):
        return "account_not_admitted"
    return None


# --------------------------------------------------------------------------- Admin Console Snapshot

def build_admin_beta_console(db: Session) -> Dict[str, Any]:
    """Read-only BETA-01 + D9-R operational snapshot for the existing Admin Console (Section 16).

    Reports measurable compute duration (seconds) and job counts rather than fabricated dollar
    costs. Never exposes provider secrets, private AI conversations, or unnecessary research files.
    """
    from app.services.notification_dispatcher import get_delivery_health_summary

    policy = get_policy(db)
    profiles = db.query(Profile).order_by(Profile.created_at.desc()).limit(250).all()

    # Balances by user_id
    balances: Dict[str, int] = {
        str(uid): int(bal or 0)
        for uid, bal in db.query(CreditAccount.user_id, CreditAccount.balance).all()
    }

    # Net consumed credits by user_id
    consumed_map: Dict[str, int] = {}
    for uid, delta in (
        db.query(CreditLedgerEntry.user_id, func.coalesce(func.sum(CreditLedgerEntry.delta), 0))
        .filter(CreditLedgerEntry.reason.in_(("charge", "refund")))
        .group_by(CreditLedgerEntry.user_id)
        .all()
    ):
        consumed_map[str(uid)] = max(0, -int(delta or 0))

    outstanding_credits = int(sum(balances.values()))
    consumed_credits = int(sum(consumed_map.values()))
    credits_by_tool: Dict[str, int] = {}
    for tool, delta in (
        db.query(CreditLedgerEntry.tool, func.coalesce(func.sum(CreditLedgerEntry.delta), 0))
        .filter(CreditLedgerEntry.reason.in_(("charge", "refund")))
        .group_by(CreditLedgerEntry.tool)
        .all()
    ):
        credits_by_tool[str(tool or "other")] = max(0, -int(delta or 0))

    # Per-user active bots
    active_bots_map: Dict[str, int] = {
        str(uid): int(cnt or 0)
        for uid, cnt in (
            db.query(Bot.user_id, func.count(Bot.id))
            .filter(~Bot.lifecycle_state.in_(INACTIVE_BOT_STATUSES))
            .group_by(Bot.user_id)
            .all()
        )
        if uid
    }

    # Per-user active jobs, total runs, and measurable compute duration (seconds)
    active_jobs_map: Dict[str, int] = {}
    total_runs_map: Dict[str, int] = {}
    compute_seconds_map: Dict[str, float] = {}
    all_runs = (
        db.query(
            PipelineRun.id,
            PipelineRun.user_id,
            PipelineRun.tool,
            PipelineRun.status,
            PipelineRun.created_at,
            PipelineRun.finished_at,
            PipelineRun.extra_json,
        )
        .order_by(PipelineRun.created_at.desc())
        .limit(1000)
        .all()
    )
    queue_items: List[Dict[str, Any]] = []
    total_compute_seconds = 0.0
    usage_by_tool: Dict[str, Dict[str, Any]] = {}
    for rid, ruid, rtool, rstatus, rcreated, rfinished, rextra in all_runs:
        tool_key = str(rtool or "other")
        bucket = usage_by_tool.setdefault(
            tool_key,
            {
                "tool": tool_key,
                "runs": 0,
                "compute_duration_seconds": 0.0,
                "generated_images": 0,
                "training_image_epochs": 0,
                "credits_consumed": 0,
            },
        )
        bucket["runs"] += 1
        extra = {}
        if rextra:
            try:
                extra = json.loads(rextra)
            except Exception:
                extra = {}
        inputs = ((extra.get("pricing") or {}).get("inputs") or {}) if isinstance(extra, dict) else {}
        images = inputs.get("actual_images") or inputs.get("charts") or inputs.get("dataset_images") or inputs.get("estimated_images")
        if images is not None:
            try:
                bucket["generated_images"] += max(0, int(images))
            except (TypeError, ValueError):
                pass
        if tool_key == "trainer":
            try:
                train_images = int(inputs.get("dataset_images") or 0)
                epochs = int(inputs.get("epochs") or 0)
                val_split = float(inputs.get("val_split") or 0.2)
                bucket["training_image_epochs"] += max(0, round(train_images * (1 - val_split))) * max(0, epochs)
            except (TypeError, ValueError):
                pass
        key = str(ruid) if ruid else ""
        if key:
            total_runs_map[key] = total_runs_map.get(key, 0) + 1
        if rstatus in ACTIVE_PIPELINE_STATUSES:
            if key:
                active_jobs_map[key] = active_jobs_map.get(key, 0) + 1
            queue_items.append(
                {
                    "run_id": rid,
                    "user_id": key,
                    "tool": rtool,
                    "status": rstatus,
                    "created_at": rcreated.isoformat() if rcreated else None,
                }
            )
        if rcreated and rfinished:
            c0 = rcreated if rcreated.tzinfo else rcreated.replace(tzinfo=timezone.utc)
            c1 = rfinished if rfinished.tzinfo else rfinished.replace(tzinfo=timezone.utc)
            dur = max(0.0, (c1 - c0).total_seconds())
            total_compute_seconds += dur
            bucket["compute_duration_seconds"] += dur
            if key:
                compute_seconds_map[key] = compute_seconds_map.get(key, 0.0) + dur

    participants: List[Dict[str, Any]] = []
    admitted_count = 0
    pending_count = 0
    suspended_count = 0
    admin_count = 0

    for p in profiles:
        uid_str = str(p.id)
        is_adm = is_unlimited(p.id)
        raw_status = getattr(p, "beta_status", None)
        if is_adm:
            state = "administrator"
            admin_count += 1
        elif raw_status == "admitted":
            state = "admitted"
            admitted_count += 1
        elif raw_status == "suspended":
            state = "suspended"
            suspended_count += 1
        else:
            state = "pending" if raw_status == "pending" else "registered"
            pending_count += 1

        participants.append(
            {
                "user_id": uid_str,
                "email": p.email,
                "display_name": p.display_name,
                "state": state,
                "is_admin": is_adm,
                "balance": balances.get(uid_str, 0),
                "credits_consumed": consumed_map.get(uid_str, 0),
                "active_jobs": active_jobs_map.get(uid_str, 0),
                "active_bots": active_bots_map.get(uid_str, 0),
                "total_runs": total_runs_map.get(uid_str, 0),
                "compute_duration_seconds": round(compute_seconds_map.get(uid_str, 0.0), 1),
                "admitted_at": p.beta_admitted_at.isoformat() if getattr(p, "beta_admitted_at", None) else None,
                "suspended_at": p.beta_suspended_at.isoformat() if getattr(p, "beta_suspended_at", None) else None,
                "note": getattr(p, "beta_note", None),
                "created_at": p.created_at.isoformat() if p.created_at else None,
            }
        )

    # Recent credit ledger entries
    recent_ledger_rows = (
        db.query(CreditLedgerEntry)
        .order_by(CreditLedgerEntry.created_at.desc(), CreditLedgerEntry.id)
        .limit(30)
        .all()
    )
    email_by_uid = {str(p.id): p.email for p in profiles}
    recent_ledger = [
        {
            "id": str(e.id),
            "user_id": str(e.user_id),
            "email": email_by_uid.get(str(e.user_id)),
            "delta": int(e.delta),
            "balance_after": int(e.balance_after),
            "reason": e.reason,
            "tool": e.tool,
            "run_id": e.run_id,
            "note": e.note,
            "created_at": e.created_at.isoformat() if e.created_at else None,
        }
        for e in recent_ledger_rows
    ]

    # Recent audit log entries (degrade cleanly if table unmigrated)
    audit_entries: List[Dict[str, Any]] = []
    try:
        audit_rows = (
            db.query(AdminAuditLog)
            .order_by(AdminAuditLog.created_at.desc())
            .limit(30)
            .all()
        )
        for a in audit_rows:
            try:
                det = json.loads(a.detail_json or "{}")
            except Exception:
                det = {}
            audit_entries.append(
                {
                    "id": a.id,
                    "action": a.action,
                    "actor_user_id": a.actor_user_id,
                    "target_user_id": a.target_user_id,
                    "detail": det,
                    "created_at": a.created_at.isoformat() if a.created_at else None,
                }
            )
    except (OperationalError, ProgrammingError):
        try:
            db.rollback()
        except Exception:
            pass

    running_all, queued_all = count_global_research_jobs(db)
    notif_health: Dict[str, Any]
    try:
        notif_health = get_delivery_health_summary(db)
    except (OperationalError, ProgrammingError):
        try:
            db.rollback()
        except Exception:
            pass
        notif_health = {"email_provider": config.NOTIFICATIONS_EMAIL_PROVIDER, "deliveries_by_state": {}, "recent_failures": []}

    ops = _operational_snapshot(db)
    conflicts = policy_config_conflicts(policy)
    concurrent_cap = effective_global_concurrent_jobs(policy)
    from app.services.operating_mode import effective_from_policy

    effective = effective_from_policy(policy)

    return {
        "policy": policy.to_dict(),
        "effective_closed_beta": policy.admission_required(),
        "closed_beta_mode_env": bool(config.CLOSED_BETA_MODE),
        "free_beta_env": bool(config.FREE_BETA),
        "config_conflicts": conflicts,
        "credits_mode": "enforce" if effective.credits_enforced else "off",
        "billing_mode": config.BILLING_MODE,
        "operating_mode": effective.to_dict(),
        "assistant_enabled": bool(config.ASSISTANT_ENABLED),
        "capacity": {
            "admitted": admitted_count,
            "capacity": policy.max_admitted_participants,
            "pending": pending_count,
            "suspended": suspended_count,
            "admins": admin_count,
            "total_accounts": len(profiles),
        },
        "participants": participants,
        "research_queue": {
            "running": running_all,
            "queued": queued_all,
            "global_max_concurrent_jobs": policy.global_max_concurrent_jobs,
            "effective_execution_capacity": concurrent_cap,
            "configured_worker_capacity": configured_execution_capacity(),
            "global_max_queued_jobs": policy.global_max_queued_jobs,
            "active_items": queue_items[:50],
            "measured_compute_seconds_recent": round(total_compute_seconds, 1),
            "cost_reporting_note": "Reports measured compute duration and research credits; external Cloud Run billing data is not attached.",
        },
        "credit_stats": {
            "outstanding": outstanding_credits,
            "consumed": consumed_credits,
            "admitted_users": admitted_count,
        },
        "usage_by_tool": [
            {
                **item,
                "compute_duration_seconds": round(float(item["compute_duration_seconds"]), 1),
                "credits_consumed": credits_by_tool.get(item["tool"], 0),
            }
            for item in sorted(usage_by_tool.values(), key=lambda row: row["tool"])
        ],
        "scheduled_bots": ops,
        "notification_delivery": notif_health,
        "recent_credit_ledger": recent_ledger,
        "audit_log": audit_entries,
    }


def _operational_snapshot(db: Session) -> Dict[str, Any]:
    """Read-only scheduled-bot and reconciliation diagnostics for Admin Console."""
    now = _now_utc()
    snapshot: Dict[str, Any] = {
        "active": 0,
        "paused": 0,
        "closing": 0,
        "expired": 0,
        "stuck_running_attempts": 0,
        "repeated_failures": 0,
        "market_data_problems": 0,
        "reconciliation_failures": 0,
        "live_deploy_enabled": bool(config.LIVE_DEPLOY_ENABLED),
        "scheduled_bots_enabled": bool(config.SCHEDULED_BOTS_ENABLED),
        "inprocess_scheduler": bool(config.BOT_INPROCESS_SCHEDULER),
    }
    try:
        rows = (
            db.query(Bot.lifecycle_state, func.count(Bot.id))
            .filter(Bot.lifecycle_state.in_(("active", "paused", "closing", "expired")))
            .group_by(Bot.lifecycle_state)
            .all()
        )
        for state, cnt in rows:
            snapshot[str(state)] = int(cnt or 0)
        snapshot["stuck_running_attempts"] = int(
            db.query(func.count(BotRun.id))
            .filter(
                BotRun.status == "running",
                BotRun.lease_expires_at.isnot(None),
                BotRun.lease_expires_at < now,
            )
            .scalar()
            or 0
        )
        snapshot["repeated_failures"] = int(
            db.query(func.count(Bot.id))
            .filter(
                Bot.lifecycle_state == "active",
                Bot.last_execution_state.in_(
                    (
                        "provider_unavailable",
                        "unsupported_instrument",
                        "unsupported_calendar",
                        "invalid_market_data",
                        "incompatible_chart_specification",
                    )
                ),
            )
            .scalar()
            or 0
        )
        snapshot["market_data_problems"] = int(
            db.query(func.count(Bot.id))
            .filter(
                Bot.lifecycle_state.in_(("active", "paused", "expired", "closing")),
                Bot.last_execution_state.in_(
                    (
                        "provider_unavailable",
                        "missing_market_data",
                        "stale_market_data",
                        "insufficient_history",
                        "awaiting_provider_publication",
                    )
                ),
            )
            .scalar()
            or 0
        )
    except (OperationalError, ProgrammingError):
        try:
            db.rollback()
        except Exception:
            pass
        return snapshot

    try:
        from app.services import paper_wallet

        owners = [
            uid
            for (uid,) in db.query(Bot.user_id).filter(Bot.user_id.isnot(None)).distinct().limit(50).all()
        ]
        failures = 0
        for uid in owners:
            summary = paper_wallet.get_account_summary(db, str(uid))
            recon = summary.get("reconciliation") or {}
            if recon.get("reconciled") is False:
                failures += 1
        snapshot["reconciliation_failures"] = failures
    except Exception:
        logger.exception("Admin reconciliation snapshot failed (non-fatal)")
    return snapshot

