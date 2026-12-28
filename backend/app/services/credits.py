"""Server-side credit ledger.

Rules:
- The balance lives in ``credit_accounts``; every change appends one ``credit_ledger`` row
  with a unique idempotency key, in the same transaction as the balance change.
- Charges use a conditional UPDATE (``balance >= cost``) so concurrent launches cannot
  overspend; the table also has a ``balance >= 0`` check.
- Costs come from ``app.pricing`` (computed from the run's configuration on the server);
  clients never send a price. A client may send the price it showed the user; a higher
  server price refuses the run (``PriceChanged``) instead of charging more than shown.
- A client request key (``Idempotency-Key``) makes the charge key per request, so a
  double-submitted form is charged once (``DuplicateSubmission``).
- Refund policy: a charged run that ends ``failed`` or ``interrupted`` is refunded in full;
  ``cancelled`` is refunded only if it was still queued. Refunds are keyed by run, so
  retries and the startup sweep can never refund twice.
- Browser-held balances from the old client-side system are never imported.
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import func, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import config
from app.db import SessionLocal
from app.models import CreditAccount, CreditLedgerEntry, PipelineRun, UserPlan
from app.plans import DEFAULT_PLAN_ID, TOOL_LABELS, get_plan, run_cost

logger = logging.getLogger(__name__)

REFUNDABLE_STATUSES = frozenset({"failed", "interrupted"})


class InsufficientCredits(Exception):
    def __init__(self, balance: int, cost: int):
        super().__init__(f"Insufficient credits: {balance} available, {cost} required")
        self.balance = balance
        self.cost = cost


class PriceChanged(Exception):
    def __init__(self, expected: int, cost: int):
        super().__init__(f"Price changed: {expected} shown, {cost} required")
        self.expected = expected
        self.cost = cost


class DuplicateSubmission(Exception):
    def __init__(self, run_id: Optional[str]):
        super().__init__(f"Duplicate submission of run {run_id}")
        self.run_id = run_id


class OperationPayloadMismatch(Exception):
    """Same Idempotency-Key reused with materially different parameters."""

    def __init__(self, run_id: Optional[str], existing_fingerprint: Optional[str] = None):
        super().__init__(f"Operation payload mismatch for run {run_id}")
        self.run_id = run_id
        self.existing_fingerprint = existing_fingerprint


# How long unresolved operation → run mappings remain discoverable via reconciliation.
# Ledger rows and pipeline_runs.extra_json are durable; this is the advertised client window.
OPERATION_LOOKUP_RETENTION = timedelta(days=30)


def enforced() -> bool:
    """Runs are charged from the persisted operating mode and infrastructure ceilings."""
    from app.services.operating_mode import credits_enforced

    return credits_enforced()


def billing_enabled() -> bool:
    from app.services.operating_mode import commercial_billing_active

    return commercial_billing_active()


def _uuid(user_id: Any) -> uuid.UUID:
    return user_id if isinstance(user_id, uuid.UUID) else uuid.UUID(str(user_id))


def charge_key(run_id: str) -> str:
    return f"charge:{run_id}"


def request_charge_key(uid: uuid.UUID, request_key: str) -> str:
    return f"charge:req:{uid}:{request_key[:120]}"


def refund_key(run_id: str) -> str:
    return f"refund:{run_id}"


def reconcile_key(run_id: str) -> str:
    return f"reconcile:{run_id}"


# --------------------------------------------------------------------------- plan


def plan_state(db: Session, uid: uuid.UUID) -> Dict[str, Any]:
    row = db.get(UserPlan, uid)
    if billing_enabled():
        from app.billing import catalog, entitlements

        st = entitlements.state(db, uid)
        tier = st["tier"]
        return {
            "plan_id": tier["id"] if tier else None,
            "name": tier["name"] if tier else "No subscription",
            "status": st["status"],
            "source": row.source if row else "none",
            "current_period_start": st["period_start"].isoformat() if st["period_start"] else None,
            "current_period_end": st["period_end"].isoformat() if st["period_end"] else None,
            "credits": {"amount": tier["monthly_credits"], "cadence": "monthly"} if tier else None,
            "cancel_at_period_end": st["cancel_at_period_end"],
            "catalog_version": catalog.CATALOG_VERSION,
        }
    plan = get_plan(row.plan_id if row else DEFAULT_PLAN_ID)
    return {
        "plan_id": plan["id"],
        "name": plan["name"],
        "status": row.status if row else "active",
        "source": row.source if row else "default",
        "current_period_start": row.current_period_start.isoformat() if row and row.current_period_start else None,
        "current_period_end": row.current_period_end.isoformat() if row and row.current_period_end else None,
        "credits": plan.get("credits"),
    }


# --------------------------------------------------------------------------- ledger writes


def _account(db: Session, uid: uuid.UUID) -> CreditAccount:
    acct = db.get(CreditAccount, uid)
    if acct is None:
        acct = CreditAccount(user_id=uid, balance=0, version=1)
        db.add(acct)
        db.flush()
    return acct


def _credit(
    db: Session, uid: uuid.UUID, delta: int, reason: str, key: str, *,
    run_id: Optional[str] = None, tool: Optional[str] = None, note: Optional[str] = None,
) -> int:
    """Add ``delta`` (>0) and append the ledger row. Caller commits."""
    _account(db, uid)
    db.execute(
        update(CreditAccount)
        .where(CreditAccount.user_id == uid)
        .values(balance=CreditAccount.balance + delta, version=CreditAccount.version + 1)
    )
    balance = db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar()
    db.add(CreditLedgerEntry(
        user_id=uid, delta=delta, balance_after=balance, reason=reason, idempotency_key=key,
        run_id=run_id, tool=tool, note=note,
    ))
    db.flush()
    return balance


def _apply_once(uid: uuid.UUID, delta: int, reason: str, key: str, note: Optional[str] = None) -> bool:
    db = SessionLocal()
    try:
        if db.query(CreditLedgerEntry.id).filter(CreditLedgerEntry.idempotency_key == key).first():
            return False
        _credit(db, uid, delta, reason, key, note=note)
        db.commit()
        return True
    except IntegrityError:
        db.rollback()
        return False
    finally:
        db.close()


def ensure_allocations(user_id: Any, now: Optional[datetime] = None) -> None:
    """Grant the plan's allocation for the current period, at most once per period.

    With billing on, monthly credits come only from paid subscription periods
    (``app.billing``); the legacy free allocation is never granted.
    """
    uid = _uuid(user_id)
    if billing_enabled():
        from app.billing import service

        service.ensure_current(uid, now)
        return
    db = SessionLocal()
    try:
        from app.services import beta_policy

        policy = beta_policy.get_policy(db)
        if policy.admission_required() and not policy.auto_replenish_enabled:
            # In closed beta, credits are granted atomically once upon admin admission
            # or via explicit auditable admin grants — never via automatic starter replenishment.
            return
        credits = plan_state(db, uid).get("credits") or {}
    finally:
        db.close()
    amount = int(credits.get("amount") or 0)
    if amount <= 0:
        return
    cadence = credits.get("cadence")
    if cadence == "one_time":
        _apply_once(uid, amount, "grant", f"grant:initial:{uid}", note="Starter allocation")
    elif cadence == "monthly":
        month = (now or datetime.now(timezone.utc)).strftime("%Y-%m")
        _apply_once(uid, amount, "allocation", f"allocation:{uid}:{month}", note=f"Allocation {month}")


def charge_for_run(
    db: Session, user_id: Any, run_id: str, tool: str, *,
    cost: Optional[int] = None, expected: Optional[int] = None, request_key: Optional[str] = None,
    note: Optional[str] = None,
) -> int:
    """Debit the run's cost inside the caller's transaction. Returns the cost charged.

    ``cost`` is the server-computed price (``app.pricing``); without it the tool's
    default-configuration price applies.
    """
    if not enforced():
        return 0
    cost = run_cost(tool) if cost is None else int(cost)
    if cost <= 0:
        return 0
    if expected is not None and cost > expected:
        raise PriceChanged(expected, cost)
    uid = _uuid(user_id)
    from app.services.unlimited import is_unlimited

    # Administrators bypass credit charging while remaining subject to global safety limits.
    if is_unlimited(uid):
        return 0
    if request_key:
        key = request_charge_key(uid, request_key)
        prior = db.query(CreditLedgerEntry.run_id).filter(CreditLedgerEntry.idempotency_key == key).first()
        if prior is not None:
            raise DuplicateSubmission(prior[0])
    else:
        key = charge_key(run_id)
    if db.query(CreditLedgerEntry.id).filter(
        CreditLedgerEntry.run_id == run_id, CreditLedgerEntry.reason == "charge"
    ).first():
        return 0
    _account(db, uid)
    result = db.execute(
        update(CreditAccount)
        .where(CreditAccount.user_id == uid, CreditAccount.balance >= cost)
        .values(balance=CreditAccount.balance - cost, version=CreditAccount.version + 1)
    )
    balance = db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar() or 0
    if result.rowcount != 1:
        raise InsufficientCredits(int(balance), cost)
    db.add(CreditLedgerEntry(
        user_id=uid, delta=-cost, balance_after=balance, reason="charge", idempotency_key=key,
        run_id=run_id, tool=tool, note=note,
    ))
    try:
        db.flush()
    except IntegrityError as exc:
        # A concurrent submission with the same request key won the unique index.
        winner = db.query(CreditLedgerEntry.run_id).filter(CreditLedgerEntry.idempotency_key == key).first()
        raise DuplicateSubmission(winner[0] if winner else None) from exc
    from app.billing import lots

    lots.consume(db, uid, cost, key, run_id, int(balance) + cost)
    # D9-R + BETA-01: Emit low-credit / credit-exhausted account notifications inside the
    # transaction using savepoint-isolated notification service (never rolls back a charge).
    try:
        from app.services import beta_policy
        from app.services import notifications as notif_svc

        policy = beta_policy.get_policy(db)
        bal_after = int(balance)
        bal_before = bal_after + int(cost)
        if bal_after == 0 and bal_before > 0:
            notif_svc.emit_account_event_in_tx(
                db,
                user_id=str(uid),
                event_type="account.credits_exhausted",
                dedup_key=f"account:credits_exhausted:{uid}:{run_id}",
                title="Research credits exhausted",
                summary="0 credits remaining. Request a manual credit grant from the administrator to run further jobs.",
                severity="warning",
                action_path="/account/credits",
                source_entity_type="credit_account",
                source_entity_id=str(uid),
                payload={"balance_after": 0, "run_id": run_id, "tool": tool},
            )
        elif (
            policy.low_credit_threshold > 0
            and 0 < bal_after <= policy.low_credit_threshold
            and bal_before > policy.low_credit_threshold
        ):
            notif_svc.emit_account_event_in_tx(
                db,
                user_id=str(uid),
                event_type="account.credits_low",
                dedup_key=f"account:credits_low:{uid}:{run_id}",
                title="Low research credit balance",
                summary=f"{bal_after} credits remaining (threshold {policy.low_credit_threshold}).",
                severity="warning",
                action_path="/account/credits",
                source_entity_type="credit_account",
                source_entity_id=str(uid),
                payload={"balance_after": bal_after, "threshold": policy.low_credit_threshold, "run_id": run_id},
            )
    except Exception:
        logger.exception("Low/exhausted credit notification failed for run %s (non-fatal)", run_id)
    return cost


def find_run_id_for_operation(db: Session, user_id: Any, request_key: str) -> Optional[str]:
    """Account-scoped lookup of a run created under this Idempotency-Key. Read-only."""
    key = (request_key or "").strip()
    if not key:
        return None
    uid = _uuid(user_id)
    ledger_key = request_charge_key(uid, key)
    prior = (
        db.query(CreditLedgerEntry.run_id)
        .filter(
            CreditLedgerEntry.user_id == uid,
            CreditLedgerEntry.idempotency_key == ledger_key,
            CreditLedgerEntry.reason == "charge",
        )
        .first()
    )
    if prior and prior[0]:
        return str(prior[0])
    # Credits-off / pre-charge path: request_key stored on pipeline_runs.extra_json
    needle = f'"request_key": "{key[:120]}"'
    rows = (
        db.query(PipelineRun.id, PipelineRun.extra_json)
        .filter(PipelineRun.user_id == uid)
        .order_by(PipelineRun.created_at.desc())
        .limit(200)
        .all()
    )
    for run_id, extra_json in rows:
        if not extra_json or needle not in extra_json:
            continue
        try:
            import json

            extra = json.loads(extra_json)
        except Exception:
            continue
        if str(extra.get("request_key") or "") == key[:120]:
            return str(run_id)
    return None


def resolve_operation(user_id: Any, request_key: str) -> Dict[str, Any]:
    """Read-only reconciliation of an ambiguous submission. Never charges or dispatches."""
    from app.ownership import TERMINAL_RUN_STATUSES, _load_extra
    from app.services import research_jobs, trainer_jobs

    key = (request_key or "").strip()
    out: Dict[str, Any] = {
        "operation_id": key[:120] if key else None,
        "outcome": "unresolved",
        "run_id": None,
        "tool": None,
        "status": None,
        "charged": False,
        "accounting_state": "unknown",
        "dispatch_state": "unknown",
        "recovery_eligible": False,
        "retention_days": int(OPERATION_LOOKUP_RETENTION.total_seconds() // 86400),
        "message": "No accepted computation was found for this operation.",
    }
    if not key:
        out["outcome"] = "invalid"
        out["message"] = "Operation identifier is missing."
        return out
    db = SessionLocal()
    try:
        uid = _uuid(user_id)
        run_id = find_run_id_for_operation(db, uid, key)
        if not run_id:
            out["message"] = (
                "No run is registered for this operation yet. The outcome remains unresolved; "
                "do not start a new computation with a different operation id while this is open."
            )
            return out
        row = db.get(PipelineRun, run_id)
        if row is None or row.user_id != uid:
            out["message"] = "A ledger reference exists but the run is not visible to this account."
            return out
        charged = (
            db.query(CreditLedgerEntry.id)
            .filter(
                CreditLedgerEntry.user_id == uid,
                CreditLedgerEntry.run_id == run_id,
                CreditLedgerEntry.reason == "charge",
            )
            .first()
            is not None
        )
        refunded = (
            db.query(CreditLedgerEntry.id)
            .filter(
                CreditLedgerEntry.user_id == uid,
                CreditLedgerEntry.idempotency_key == refund_key(run_id),
            )
            .first()
            is not None
        )
        if charged and refunded:
            accounting_state = "refunded"
        elif charged and row.status in REFUNDABLE_STATUSES and not refunded:
            accounting_state = "compensation_pending"
        elif charged:
            accounting_state = "charged"
        else:
            accounting_state = "uncharged"

        extra = _load_extra(row.extra_json)
        view = {"status": row.status, "worker_id": row.worker_id, "extra": extra}
        if row.tool in research_jobs.TOOLS:
            dispatch_state = research_jobs.classify_dispatch_state(view)
        elif row.tool == "trainer":
            dispatch_state = trainer_jobs.classify_dispatch_state(view)
        elif row.status in TERMINAL_RUN_STATUSES:
            dispatch_state = "terminal"
        elif row.status == "running":
            dispatch_state = "running"
        elif row.status == "queued":
            dispatch_state = "registered_undispatched"
        else:
            dispatch_state = "unknown"

        def _payload_ready_for_recovery(tool: str) -> bool:
            if tool in research_jobs.TOOLS:
                job = extra.get(research_jobs.JOB_KEY)
                worker = row.worker_id or ""
                if not isinstance(job, dict):
                    return False
                if worker in ("", research_jobs.WAITING):
                    return True
                return worker == research_jobs.PENDING and not (job.get("execution") or job.get("dispatched_at"))
            if tool == "trainer":
                job = extra.get(trainer_jobs.JOB_KEY)
                worker = row.worker_id or ""
                if not isinstance(job, dict):
                    return False
                if worker in ("", trainer_jobs.WAITING):
                    return True
                return worker == trainer_jobs.PENDING and not (job.get("execution") or job.get("dispatched_at"))
            return False

        recovery_eligible = False
        if row.status == "queued" and not refunded:
            if row.tool in research_jobs.TOOLS and research_jobs.enabled():
                recovery_eligible = _payload_ready_for_recovery(row.tool)
            elif row.tool == "trainer" and trainer_jobs.job_mode_enabled():
                recovery_eligible = _payload_ready_for_recovery(row.tool)

        uncertainty = None
        if dispatch_state == "dispatch_requested":
            uncertainty = (
                "Dispatch was requested; worker acceptance is not confirmed. "
                "This is not proof that execution never began."
            )
        elif dispatch_state == "registered_undispatched":
            uncertainty = "The run is registered but durable worker enqueue is not confirmed."

        message = "This operation already created a computation; reconnect to it instead of submitting again."
        if accounting_state == "compensation_pending":
            message = (
                "This operation charged credits and the run ended without a recorded refund yet. "
                "Do not submit again; reconciliation and the refund sweep remain attributable to this run."
            )
        elif recovery_eligible:
            message = (
                "This operation registered a run that may not have been dispatched. "
                "Safe recovery reuses the original run id and does not charge again."
            )
        elif uncertainty:
            message = f"{message} {uncertainty}"

        out.update(
            {
                "outcome": "accepted",
                "run_id": run_id,
                "tool": row.tool,
                "status": row.status,
                "charged": charged,
                "refunded": refunded,
                "accounting_state": accounting_state,
                "dispatch_state": dispatch_state,
                "recovery_eligible": recovery_eligible,
                "uncertainty": uncertainty,
                "route": row.route,
                "progress": row.progress,
                "stage": row.stage,
                "message": message,
            }
        )
        return out
    finally:
        db.close()


def refund_run(run_id: str, note: str) -> bool:
    """Return a run's charge. Safe to call repeatedly and concurrently."""
    db = SessionLocal()
    try:
        charge = (
            db.query(CreditLedgerEntry)
            .filter(CreditLedgerEntry.run_id == run_id, CreditLedgerEntry.reason == "charge")
            .first()
        )
        if charge is None:
            return False
        key = refund_key(run_id)
        if db.query(CreditLedgerEntry.id).filter(CreditLedgerEntry.idempotency_key == key).first():
            return False
        _credit(db, charge.user_id, -charge.delta, "refund", key, run_id=run_id, tool=charge.tool, note=note)
        from app.billing import lots

        expired_back = lots.restore(db, charge.idempotency_key, key, run_id)
        if expired_back:
            n = lots.debit_balance(db, charge.user_id, expired_back)
            if n:
                lots.write_entry(db, charge.user_id, -n, "expiry", f"expiry:{key}", run_id=run_id,
                                 note="Refunded monthly credits belong to a period that has ended")
        db.commit()
        return True
    except IntegrityError:
        db.rollback()
        return False
    except Exception:
        db.rollback()
        logger.exception("Refund failed for run %s; the startup sweep will retry", run_id)
        return False
    finally:
        db.close()


def reconcile_testdata_charge(run_id: str, actual_images: int) -> Optional[int]:
    """Refund unused testdata credits when fewer charts were generated than estimated.

    Never charges more than the accepted quote. Idempotent on ``reconcile:{run_id}``.
    """
    from app import pricing
    from app.models import PipelineRun
    from app.ownership import _load_extra

    actual = max(0, int(actual_images))
    db = SessionLocal()
    try:
        if db.query(CreditLedgerEntry.id).filter(CreditLedgerEntry.idempotency_key == refund_key(run_id)).first():
            return None
        if db.query(CreditLedgerEntry.id).filter(CreditLedgerEntry.idempotency_key == reconcile_key(run_id)).first():
            return None
        charge = (
            db.query(CreditLedgerEntry)
            .filter(CreditLedgerEntry.run_id == run_id, CreditLedgerEntry.reason == "charge")
            .first()
        )
        if charge is None:
            return None
        charged = -int(charge.delta)
        row = db.get(PipelineRun, run_id)
        extra = _load_extra(row.extra_json) if row is not None else {}
        inputs = dict((extra.get("pricing") or {}).get("inputs") or {})
        inputs["period_length_units"] = max(1, actual)
        inputs["img_dim"] = inputs.get("img_dim") or 224
        # Reprice the realised chart count with the unchanged testdata coefficients.
        due = int(pricing.testdata_credits_for_charts(actual, int(inputs.get("img_dim") or 224)))
        refund = charged - due
        if refund <= 0:
            return 0
        _credit(
            db,
            charge.user_id,
            refund,
            "refund",
            reconcile_key(run_id),
            run_id=run_id,
            tool=charge.tool,
            note=f"Reconciled testdata charge: estimated {charged} credits, realised {actual} charts / {due} credits",
        )
        from app.billing import lots

        expired_back = lots.restore_amount(db, charge.idempotency_key, reconcile_key(run_id), run_id, refund)
        if expired_back:
            n = lots.debit_balance(db, charge.user_id, expired_back)
            if n:
                lots.write_entry(
                    db,
                    charge.user_id,
                    -n,
                    "expiry",
                    f"expiry:{reconcile_key(run_id)}",
                    run_id=run_id,
                    note="Reconciled monthly credits belong to a period that has ended",
                )
        db.commit()
        return refund
    except IntegrityError:
        db.rollback()
        return None
    except Exception:
        db.rollback()
        logger.exception("Testdata credit reconciliation failed for run %s", run_id)
        return None
    finally:
        db.close()


def refund_for_transition(run_id: str, previous: Optional[str], status: Optional[str]) -> bool:
    if status in REFUNDABLE_STATUSES:
        return refund_run(run_id, f"Run {status}")
    if status == "cancelled" and previous == "queued":
        return refund_run(run_id, "Cancelled before it started")
    return False


def sweep_refunds() -> int:
    """Refund charged runs that ended failed/interrupted but were never refunded."""
    db = SessionLocal()
    try:
        refunded = {
            k for (k,) in db.query(CreditLedgerEntry.idempotency_key).filter(CreditLedgerEntry.reason == "refund")
        }
        pending = [
            run_id
            for run_id, status in (
                db.query(CreditLedgerEntry.run_id, PipelineRun.status)
                .join(PipelineRun, PipelineRun.id == CreditLedgerEntry.run_id)
                .filter(CreditLedgerEntry.reason == "charge")
            )
            if status in REFUNDABLE_STATUSES and refund_key(run_id) not in refunded
        ]
    finally:
        db.close()
    return sum(1 for run_id in pending if refund_run(run_id, "Run did not complete"))


def adjust(user_id: Any, delta: int, note: str, key: str) -> Dict[str, Any]:
    """Operator adjustment (support credit or correction). Never exposed over HTTP."""
    if not note.strip():
        raise ValueError("An adjustment needs a note")
    uid = _uuid(user_id)
    db = SessionLocal()
    try:
        if db.query(CreditLedgerEntry.id).filter(CreditLedgerEntry.idempotency_key == key).first():
            return {"applied": False}
        if delta >= 0:
            balance = _credit(db, uid, delta, "adjustment", key, note=note)
        else:
            _account(db, uid)
            result = db.execute(
                update(CreditAccount)
                .where(CreditAccount.user_id == uid, CreditAccount.balance >= -delta)
                .values(balance=CreditAccount.balance + delta, version=CreditAccount.version + 1)
            )
            if result.rowcount != 1:
                raise ValueError("Adjustment would make the balance negative")
            balance = db.query(CreditAccount.balance).filter(CreditAccount.user_id == uid).scalar()
            db.add(CreditLedgerEntry(
                user_id=uid, delta=delta, balance_after=balance, reason="adjustment", idempotency_key=key, note=note,
            ))
        db.commit()
        return {"applied": True, "balance": balance}
    except IntegrityError:
        db.rollback()
        return {"applied": False}
    finally:
        db.close()


# --------------------------------------------------------------------------- reads


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value else None


def _day(value: datetime) -> str:
    return value.date().isoformat()


def summary(user_id: str, days: int = 30) -> Dict[str, Any]:
    """Balance, plan and ledger history for the caller only."""
    uid = _uuid(user_id)
    if enforced():
        ensure_allocations(uid)
    db = SessionLocal()
    try:
        acct = db.get(CreditAccount, uid)
        q = db.query(CreditLedgerEntry).filter(CreditLedgerEntry.user_id == uid)
        recent = q.order_by(CreditLedgerEntry.created_at.desc(), CreditLedgerEntry.id).limit(50).all()

        def total(*reasons: str) -> int:
            return int(
                db.query(func.coalesce(func.sum(CreditLedgerEntry.delta), 0))
                .filter(CreditLedgerEntry.user_id == uid, CreditLedgerEntry.reason.in_(reasons))
                .scalar()
                or 0
            )

        allocated = total(
            "grant",
            "allocation",
            "adjustment",
            "subscription",
            "purchase",
            "beta_initial_grant",
            "admin_grant",
            "admin_correction",
        )
        charged = -total("charge")
        refunded = total("refund")
        from app.billing import lots
        from app.services import beta_policy

        buckets = lots.breakdown(db, uid)
        beta_state = beta_policy.resolve_beta_account_state(db, uid)
        policy_snap = beta_policy.get_policy(db)

        by_tool: Dict[str, Dict[str, Any]] = {}
        for tool, reason, delta in (
            db.query(CreditLedgerEntry.tool, CreditLedgerEntry.reason, CreditLedgerEntry.delta)
            .filter(CreditLedgerEntry.user_id == uid, CreditLedgerEntry.reason.in_(("charge", "refund")))
        ):
            key = tool or "other"
            item = by_tool.setdefault(key, {"tool": key, "label": TOOL_LABELS.get(key, key), "credits": 0, "runs": 0})
            item["credits"] += -delta
            if reason == "charge":
                item["runs"] += 1

        since = datetime.now(timezone.utc) - timedelta(days=days - 1)
        start = since.date()
        daily = {(start + timedelta(days=i)).isoformat(): 0 for i in range(days)}
        for created, delta in (
            db.query(CreditLedgerEntry.created_at, CreditLedgerEntry.delta)
            .filter(
                CreditLedgerEntry.user_id == uid,
                CreditLedgerEntry.reason.in_(("charge", "refund")),
                CreditLedgerEntry.created_at >= datetime.combine(start, datetime.min.time(), tzinfo=timezone.utc),
            )
        ):
            d = _day(created)
            if d in daily:
                daily[d] += -delta

        from app.services.unlimited import is_unlimited

        unlimited = is_unlimited(uid)
        balance = int(acct.balance) if acct else 0
        beta_status = str((beta_state or {}).get("state") or "")
        zero_reason = None
        if not unlimited and balance <= 0:
            if beta_status in ("pending", "registered"):
                zero_reason = "awaiting_admission"
            elif beta_status == "suspended":
                zero_reason = "suspended"
            elif policy_snap.admission_required() and beta_status != "admitted" and beta_status != "administrator":
                zero_reason = "awaiting_admission"
            else:
                zero_reason = "exhausted"

        return {
            "mode": "enforce" if enforced() else "off",
            "billing_mode": config.BILLING_MODE,
            "balance": balance,
            "unlimited": unlimited,
            "zero_credit_reason": zero_reason,
            "buckets": buckets,
            "plan": plan_state(db, uid),
            "beta_access": beta_state,
            "beta_policy": {
                "closed_beta_enabled": policy_snap.admission_required(),
                "initial_beta_credits": policy_snap.initial_beta_credits,
                "auto_replenish_enabled": policy_snap.auto_replenish_enabled,
                "max_generated_images": policy_snap.max_generated_images,
                "max_training_val_images": policy_snap.max_training_val_images,
                "max_training_epochs": policy_snap.max_training_epochs,
                "max_concurrent_jobs_per_user": policy_snap.max_concurrent_jobs_per_user,
                "max_active_bots_per_user": policy_snap.max_active_bots_per_user,
                "pause_new_research": policy_snap.pause_new_research,
                "pause_new_deployments": policy_snap.pause_new_deployments,
                "disabled_tools": list(policy_snap.disabled_tools),
            },
            "totals": {
                "allocated": allocated, "consumed": charged - refunded, "charged": charged, "refunded": refunded,
                "expired": -total("expiry"), "cashed_out": -total("credit_refund") - total("credit_refund_reversal"),
            },
            "by_tool": sorted(by_tool.values(), key=lambda x: -x["credits"]),
            "daily": [{"date": d, "credits": v} for d, v in daily.items()],
            "transactions": [
                {
                    "id": str(e.id),
                    "created_at": _iso(e.created_at),
                    "reason": e.reason,
                    "delta": e.delta,
                    "balance_after": e.balance_after,
                    "tool": e.tool,
                    "tool_label": TOOL_LABELS.get(e.tool or "", e.tool),
                    "run_id": e.run_id,
                    "note": e.note,
                }
                for e in recent
            ],
        }
    finally:
        db.close()


def quote(user_id: Optional[str], tool: str, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    from app import pricing

    priced = pricing.quote(tool, params)
    cost = priced.credits
    out: Dict[str, Any] = {
        "tool": tool, "cost": cost, "mode": "enforce" if enforced() else "off", "balance": None,
        "pricing": priced.as_dict(),
    }
    if user_id and enforced():
        from app.services.unlimited import is_unlimited

        unlimited = is_unlimited(user_id)
        out["unlimited"] = unlimited
        ensure_allocations(user_id)
        db = SessionLocal()
        try:
            acct = db.get(CreditAccount, _uuid(user_id))
            out["balance"] = int(acct.balance) if acct else 0
        finally:
            db.close()
        out["sufficient"] = True if unlimited else out["balance"] >= cost
        if not unlimited:
            from app.services import beta_policy

            db = SessionLocal()
            try:
                access = beta_policy.resolve_beta_account_state(db, user_id)
            finally:
                db.close()
            out["beta_access"] = access
            if access.get("closed_beta_enabled") and not access.get("can_execute_research"):
                out["sufficient"] = False
                state = str(access.get("state") or "")
                out["blocked_reason"] = "suspended" if state == "suspended" else "awaiting_admission"
            elif not out["sufficient"]:
                out["blocked_reason"] = "insufficient_credits"
    else:
        out["sufficient"] = True
        out["unlimited"] = False
    if user_id and billing_enabled():
        from app.billing import BillingError, entitlements

        db = SessionLocal()
        try:
            uid = _uuid(user_id)
            st = entitlements.state(db, uid)
            entitlements.check_run(st, tool, priced.inputs, params or {})
            if tool == "backtester":
                entitlements.check_backtest_quota(db, uid, st)
            out["blocked"] = None
        except BillingError as exc:
            out["blocked"] = exc.detail()
        finally:
            db.close()
    # Ask for confirmation on large runs, or on runs that would use most of the balance.
    if out.get("unlimited"):
        out["confirm"] = cost >= pricing.CONFIRM_ABOVE
    else:
        out["confirm"] = cost >= pricing.CONFIRM_ABOVE or (
            out["balance"] is not None and cost > 0 and cost * 2 > out["balance"]
        )
    return out


def ledger_rows_for_export(db: Session, uid: uuid.UUID) -> List[Dict[str, Any]]:
    return [
        {
            "created_at": _iso(e.created_at),
            "reason": e.reason,
            "delta": e.delta,
            "balance_after": e.balance_after,
            "tool": e.tool,
            "run_id": e.run_id,
            "note": e.note,
        }
        for e in db.query(CreditLedgerEntry).filter(CreditLedgerEntry.user_id == uid).order_by(CreditLedgerEntry.created_at)
    ]
