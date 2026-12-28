"""Scope pipeline runs, datasets, models, and bots to the authenticated user.

Mismatch → 404, never 403. Canonical owner is JWT ``sub`` when AUTH_REQUIRED.
AUTH_REQUIRED is on unless the environment explicitly sets it false. A missing
value does not disable these checks.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Set

from fastapi import HTTPException, Request
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.auth import get_current_user_id, require_user_id
from app.config import APP_PROFILE, AUTH_REQUIRED, USER_ID
from app.db import SessionLocal
from app.models import Bot, PipelineRun, UserDataset, UserModel

logger = logging.getLogger("app.ownership")

# API clients already treat "succeeded" as completed. Do not rename that value.
TERMINAL_RUN_STATUSES = frozenset({"succeeded", "failed", "cancelled", "interrupted"})
_STATUS_ALIASES = {
    "completed": "succeeded",
    "complete": "succeeded",
    "done": "succeeded",
    "success": "succeeded",
    "error": "failed",
    "canceled": "cancelled",
}


def canonical_run_status(status: Optional[str]) -> Optional[str]:
    if status is None:
        return None
    raw = str(status).strip().lower()
    if not raw:
        return None
    return _STATUS_ALIASES.get(raw, raw)


# In-process tools give up after at most an hour (subprocess timeouts); a row from another host
# quiet for this long has no process behind it.
_FOREIGN_ORPHAN_SECONDS = 3 * 3600


def current_worker_id() -> str:
    """Host and pid of the process that started the run. Not a global lock."""
    return f"{socket.gethostname()}:{os.getpid()}"


def _pid_is_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def _dt_to_epoch(value: Optional[datetime]) -> float:
    if value is None:
        return 0.0
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.timestamp()


def _row_state(row: PipelineRun) -> Dict[str, Any]:
    extra: Dict[str, Any] = {}
    if row.extra_json:
        try:
            parsed = json.loads(row.extra_json)
            if isinstance(parsed, dict):
                extra = parsed
        except (TypeError, ValueError):
            extra = {}
    return {
        "id": row.id,
        "user_id": str(row.user_id),
        "tool": row.tool,
        "status": row.status,
        "progress": float(row.progress or 0.0),
        "stage": row.stage or "",
        "message": row.message or "",
        "error_summary": row.error_summary,
        "artifact_ref": row.artifact_ref,
        "worker_id": row.worker_id,
        "route": row.route,
        "parent_run_id": row.parent_run_id,
        "trainer_run_id": extra.get("trainer_run_id"),
        "analysis_id": extra.get("analysis_id"),
        "created_at": _dt_to_epoch(row.created_at),
        "updated_at": _dt_to_epoch(row.updated_at),
        "finished_at": _dt_to_epoch(row.finished_at) if row.finished_at else None,
    }


def _as_uuid(user_id: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(user_id))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=401, detail="Invalid token subject") from exc


def lookup_run_owner(run_id: str) -> Optional[str]:
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        if row is not None:
            return str(row.user_id)
    finally:
        db.close()
    if APP_PROFILE != "local":
        return None
    from app.paths import iter_backtest_dirs, iter_run_dirs

    from app.paths import canonical_user_id, is_user_uuid

    found: Set[str] = set()
    for rid, _path, owner in list(iter_run_dirs()) + list(iter_backtest_dirs()):
        if rid == run_id and owner and is_user_uuid(owner):
            found.add(canonical_user_id(owner))
    if len(found) == 1:
        return next(iter(found))
    return None


def _is_uuid(value: Any) -> bool:
    try:
        uuid.UUID(str(value))
        return bool(value)
    except (ValueError, TypeError):
        return False


def _same_account(existing_user_id: Any, uid: uuid.UUID) -> bool:
    try:
        return uuid.UUID(str(existing_user_id)) == uid
    except (ValueError, TypeError):
        return False


def _mutation_owner_ok(existing_user_id: Any, owner_id: Optional[str]) -> bool:
    """Trusted workers pass no owner. A supplied owner must be the recorded account."""
    if owner_id is None:
        return True
    try:
        uid = uuid.UUID(str(owner_id))
    except (ValueError, TypeError):
        return False
    return _same_account(existing_user_id, uid)


def record_pipeline_run(
    run_id: str,
    user_id: Optional[str],
    tool: str,
    *,
    status: str = "running",
    route: Optional[str] = None,
    parent_run_id: Optional[str] = None,
    extra: Optional[Dict[str, Any]] = None,
    progress: float = 0.0,
    stage: Optional[str] = None,
    message: Optional[str] = None,
    artifact_ref: Optional[str] = None,
    worker_id: Optional[str] = None,
    charge: bool = False,
    price: Optional[Any] = None,
    expected_cost: Optional[int] = None,
    request_key: Optional[str] = None,
    params: Optional[Dict[str, Any]] = None,
) -> None:
    """Insert ownership row. No-op when user_id is missing or not a UUID (legacy env).

    With ``charge`` the run's credit cost (``price``, an ``app.pricing.Quote``) is debited
    in the same transaction as the insert; a refused charge leaves nothing behind. With
    billing on, the subscription's entitlements and quotas are checked first in that same
    transaction (``params`` is the raw run request, for feature checks).
    """
    from app.billing import BillingError, SubscriptionRequired
    from app.services import credits

    if charge and credits.billing_enabled() and not _is_uuid(user_id):
        raise SubscriptionRequired("Sign in with a subscribed account to run research tools.")
    if not user_id:
        return
    try:
        uid = uuid.UUID(str(user_id))
    except (ValueError, TypeError):
        logger.warning("Skipping pipeline_runs insert for non-UUID user_id=%r run=%s", user_id, run_id)
        return
    status = canonical_run_status(status) or "running"
    if charge and credits.enforced():
        credits.ensure_allocations(uid)
    # Persist durable operation identity on the ownership row (credits on or off).
    merged_extra: Dict[str, Any] = dict(extra or {})
    if request_key:
        rk = str(request_key).strip()[:120]
        if rk:
            merged_extra["request_key"] = rk
            # Material fingerprint so a reused key with different params cannot silently diverge.
            if params:
                import hashlib

                blob = json.dumps(params, sort_keys=True, default=str)
                merged_extra["operation_fingerprint"] = hashlib.sha256(blob.encode("utf-8")).hexdigest()[:32]
    db = SessionLocal()
    try:
        if request_key:
            prior_id = credits.find_run_id_for_operation(db, uid, str(request_key).strip())
            if prior_id and prior_id != run_id:
                prior_row = db.get(PipelineRun, prior_id)
                if prior_row is not None and _same_account(prior_row.user_id, uid):
                    if merged_extra.get("operation_fingerprint") and prior_row.extra_json:
                        try:
                            prior_extra = json.loads(prior_row.extra_json)
                        except Exception:
                            prior_extra = {}
                        prior_fp = prior_extra.get("operation_fingerprint")
                        if prior_fp and prior_fp != merged_extra.get("operation_fingerprint"):
                            raise credits.OperationPayloadMismatch(prior_id, str(prior_fp))
                    raise credits.DuplicateSubmission(prior_id)
        existing = db.get(PipelineRun, run_id)
        extra_json = json.dumps(merged_extra) if merged_extra else None
        if existing is not None and not _same_account(existing.user_id, uid):
            logger.warning("Refusing to update pipeline_run %s owned by another account", run_id)
            raise HTTPException(status_code=404, detail="Run not found")
        if existing is None:
            if status in ("queued", "running"):
                from app.services import beta_policy
                from app.services.research_jobs import AdmissionError, check_daily_limit

                beta_policy._lock_user_row(db, uid)
                try:
                    check_daily_limit(str(uid), tool, db=db)
                except AdmissionError as exc:
                    raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
                norm_tool = "generator" if tool == "training-chart-generator" else tool
                if norm_tool == "trainer" and parent_run_id:
                    norm_tool = "improve"
                beta_policy.enforce_research_submission(db, str(uid), tool=norm_tool)
            if charge and credits.billing_enabled():
                from app.billing import service as billing

                billing.authorize_run(db, uid, tool, price.inputs if price is not None else {}, params or {})
            if charge:
                credits.charge_for_run(
                    db, uid, run_id, tool,
                    cost=price.credits if price is not None else None,
                    expected=expected_cost,
                    request_key=request_key,
                    note=price.note() if price is not None else None,
                )
            db.add(
                PipelineRun(
                    id=run_id,
                    user_id=uid,
                    tool=tool,
                    status=status,
                    progress=progress,
                    stage=stage,
                    message=message,
                    artifact_ref=artifact_ref,
                    worker_id=worker_id,
                    route=route,
                    parent_run_id=parent_run_id,
                    extra_json=extra_json,
                )
            )
        elif existing.status in TERMINAL_RUN_STATUSES and status not in TERMINAL_RUN_STATUSES:
            logger.info("Refusing to reopen terminal pipeline_run %s (%s)", run_id, existing.status)
        else:
            existing.status = status
            existing.progress = progress
            existing.stage = stage or existing.stage
            existing.message = message if message is not None else existing.message
            existing.artifact_ref = artifact_ref or existing.artifact_ref
            existing.worker_id = worker_id or existing.worker_id
            existing.route = route or existing.route
            existing.parent_run_id = parent_run_id if parent_run_id is not None else existing.parent_run_id
            if extra_json:
                existing.extra_json = extra_json
            db.add(existing)
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except (
        credits.InsufficientCredits,
        credits.PriceChanged,
        credits.DuplicateSubmission,
        credits.OperationPayloadMismatch,
        BillingError,
    ):
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        from sqlalchemy.exc import IntegrityError

        if isinstance(exc, IntegrityError):
            winner = db.get(PipelineRun, run_id)
            if winner is not None and not _same_account(winner.user_id, uid):
                raise HTTPException(status_code=404, detail="Run not found") from exc
        logger.exception("Failed to record pipeline_run %s", run_id)
        raise
    finally:
        db.close()


def update_pipeline_run_state(
    run_id: str,
    *,
    status: Optional[str] = None,
    progress: Optional[float] = None,
    stage: Optional[str] = None,
    message: Optional[str] = None,
    error_summary: Optional[str] = None,
    artifact_ref: Optional[str] = None,
    owner_id: Optional[str] = None,
) -> bool:
    """Persist a lifecycle transition. Terminal rows are not moved back to running.

    Returns False when the row is missing, the transition is rejected, or
    ``owner_id`` is set and is not the recorded owner. A false result is not
    success. Trusted workers omit ``owner_id`` and keep updating the row they claimed.
    Missing rows are ignored so legacy disk-only runs keep working.
    """
    status = canonical_run_status(status)
    previous: Optional[str] = None
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        if row is None:
            return False
        if not _mutation_owner_ok(row.user_id, owner_id):
            logger.warning("Refusing pipeline_run %s update from another account", run_id)
            return False
        previous = row.status
        if row.status in TERMINAL_RUN_STATUSES and status is not None and status != row.status:
            logger.info(
                "Ignoring pipeline_run %s transition %s -> %s",
                run_id,
                row.status,
                status,
            )
            return False
        if status is not None:
            row.status = status
        if progress is not None:
            row.progress = max(0.0, min(1.0, float(progress)))
        if stage is not None:
            row.stage = stage
        if message is not None:
            row.message = message[:2000]
        if artifact_ref:
            row.artifact_ref = artifact_ref
        if row.status in TERMINAL_RUN_STATUSES:
            summary = error_summary if error_summary is not None else message
            if summary and row.status != "succeeded":
                row.error_summary = summary[:500]
            if row.finished_at is None:
                row.finished_at = datetime.now(timezone.utc)
        db.add(row)
        # D9-R: Emit deduplicated Research completion/failure notification inside the
        # state-transition transaction using a savepoint so delivery/notification errors
        # can NEVER roll back completed research.
        if (
            row.status in ("succeeded", "failed", "interrupted")
            and previous not in TERMINAL_RUN_STATUSES
            and row.user_id is not None
        ):
            try:
                from app.services import notifications as notif_svc

                extra = _load_extra(row.extra_json)
                tool_name = str(row.tool or "").strip().lower()
                if tool_name == "trainer" and (row.parent_run_id or extra.get("improve") or extra.get("is_improve")):
                    tool_name = "improve"
                subject_label = (
                    extra.get("display_name")
                    or extra.get("model_name")
                    or extra.get("dataset_name")
                    or extra.get("symbol")
                    or (
                        ", ".join(str(s) for s in extra.get("symbols")[:3])
                        if isinstance(extra.get("symbols"), list) and extra.get("symbols")
                        else None
                    )
                    or row.artifact_ref
                )
                detail_parts: List[str] = []
                if isinstance(extra.get("epochs"), int) and extra["epochs"] > 0:
                    detail_parts.append(f"{extra['epochs']} epochs")
                if row.status != "succeeded" and row.error_summary:
                    detail_parts.append(row.error_summary[:120])
                action_map = {
                    "generator": f"/tools/generator?run={row.id}",
                    "trainer": f"/tools/trainer?run={row.id}",
                    "improve": f"/tools/improve?run={row.id}",
                    "analysis": f"/tools/analysis?run={row.id}",
                    "backtester": f"/tools/backtester?run={row.id}",
                    "labeling-optimizer": f"/tools/labeling-optimizer?run={row.id}",
                    "testdata": f"/tools/backtester?run={row.id}",
                }
                notif_svc.emit_research_run_event_in_tx(
                    db,
                    user_id=str(row.user_id),
                    tool=tool_name,
                    run_id=str(row.id),
                    status=row.status,
                    subject_label=str(subject_label) if subject_label else None,
                    detail_summary=" · ".join(detail_parts) if detail_parts else None,
                    action_path=action_map.get(tool_name),
                    metadata={"artifact_ref": row.artifact_ref},
                )
            except Exception:
                logger.exception("D9-R research notification emission failed for run %s (non-fatal)", run_id)
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Failed to update pipeline_run %s", run_id)
        return False
    finally:
        db.close()
    if status in TERMINAL_RUN_STATUSES and previous not in TERMINAL_RUN_STATUSES:
        from app.services.credits import refund_for_transition

        refund_for_transition(run_id, previous, status)
    return True


def _load_extra(raw: Optional[str]) -> Dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def merge_run_extra(run_id: str, patch: Dict[str, Any], owner_id: Optional[str] = None) -> None:
    """Merge keys into pipeline_runs.extra_json. Missing row is a no-op.

    When ``owner_id`` is set, a row owned by someone else is not modified and
    the call raises 404. Trusted workers omit ``owner_id``.
    """
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        if row is None:
            return
        if not _mutation_owner_ok(row.user_id, owner_id):
            logger.warning("Refusing to merge pipeline_run %s extra for another account", run_id)
            raise HTTPException(status_code=404, detail="Run not found")
        extra = _load_extra(row.extra_json)
        extra.update(patch)
        row.extra_json = json.dumps(extra)
        db.add(row)
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        logger.exception("Failed to merge pipeline_run extra %s", run_id)
        raise
    finally:
        db.close()


def merge_dataset_extra(dataset_id: str, patch: Dict[str, Any]) -> None:
    db = SessionLocal()
    try:
        row = db.get(UserDataset, dataset_id)
        if row is None:
            return
        extra = _load_extra(row.extra_json)
        extra.update(patch)
        row.extra_json = json.dumps(extra)
        db.add(row)
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Failed to merge user_dataset extra %s", dataset_id)
        raise
    finally:
        db.close()


def fetch_pipeline_run_state(run_id: str) -> Optional[Dict[str, Any]]:
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        return _row_state(row) if row is not None else None
    finally:
        db.close()


def list_pipeline_run_states(user_id: Optional[str] = None, limit: int = 500) -> List[Dict[str, Any]]:
    db = SessionLocal()
    try:
        q = db.query(PipelineRun)
        if user_id:
            q = q.filter(PipelineRun.user_id == _as_uuid(user_id))
        rows = q.order_by(PipelineRun.updated_at.desc()).limit(limit).all()
        return [_row_state(row) for row in rows]
    finally:
        db.close()


def reconcile_orphaned_pipeline_runs() -> int:
    """Mark this host's dead-pid runs interrupted.

    Rows with no worker_id, or a worker_id of a queue job ("job/..."), are left alone.
    Another host's in-process row may still be running there, unless it has been quiet for
    longer than any in-process tool runs (Cloud Run replaces instances, and with them hosts).
    """
    host = socket.gethostname()
    me = os.getpid()
    db = SessionLocal()
    changed = 0
    try:
        rows = (
            db.query(PipelineRun)
            .filter(PipelineRun.status.in_(("running", "queued")))
            .all()
        )
        now = datetime.now(timezone.utc)
        for row in rows:
            worker = row.worker_id or ""
            worker_host, sep, pid_s = worker.rpartition(":")
            if not sep or worker.startswith("job/"):
                continue
            if worker_host != host:
                updated = row.updated_at
                if updated is not None and updated.tzinfo is None:
                    updated = updated.replace(tzinfo=timezone.utc)
                if updated is None or (now - updated).total_seconds() < _FOREIGN_ORPHAN_SECONDS:
                    continue
                row.status = "interrupted"
                row.stage = "interrupted"
                row.message = "The server instance running this run was replaced before it finished."
                row.error_summary = row.message
                row.finished_at = now
                db.add(row)
                changed += 1
                continue
            try:
                pid = int(pid_s)
            except ValueError:
                continue
            if pid == me or _pid_is_alive(pid):
                continue
            row.status = "interrupted"
            row.stage = "interrupted"
            row.message = "The API process exited before this run finished."
            row.error_summary = row.message
            row.finished_at = now
            db.add(row)
            changed += 1
        if changed:
            db.commit()
    except Exception:
        db.rollback()
        logger.exception("Failed to reconcile orphaned pipeline runs")
        return 0
    finally:
        db.close()
    from app.services.credits import sweep_refunds

    try:
        sweep_refunds()
    except Exception:
        logger.exception("Credit refund sweep failed")
    from app import config

    if config.BILLING_MODE != "off":
        from app.billing import service as billing

        try:
            billing.reconcile()
        except Exception:
            logger.exception("Pending cash-refund reconciliation failed")
    return changed


def _manifest_user_id(path) -> Optional[str]:
    mf = path / "run_manifest.json"
    if not mf.is_file():
        mf = path / "run_info.json"
    if not mf.is_file():
        return None
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    raw = data.get("user_id")
    return str(raw) if raw else None


def _stamp_owner(path) -> Optional[str]:
    """UUID stamped in a manifest, or None when the stamp is missing or not a user id."""
    from app.paths import canonical_user_id, is_user_uuid

    stamped = _manifest_user_id(path)
    if not stamped or not is_user_uuid(stamped):
        return None
    return canonical_user_id(stamped)


def _disk_owned_run_ids(user_id: str) -> Set[str]:
    """Run ids whose on-disk owner is unambiguously this user.

    A directory under ``runs/<user uuid>/`` belongs to that account. A manifest
    inside another account's directory cannot reassign it. A legacy flat directory
    is recovered only when its manifest user id is exactly this user and the same
    run id is not already stored under a different account. A missing or non-UUID
    stamp is not an owner.
    """
    from app.paths import canonical_user_id, is_user_uuid, iter_backtest_dirs, iter_run_dirs

    if not is_user_uuid(user_id):
        return set()
    owner = canonical_user_id(user_id)
    namespaced: Set[str] = set()
    foreign: Set[str] = set()
    legacy: Set[str] = set()
    for rid, path, disk_owner in list(iter_run_dirs()) + list(iter_backtest_dirs()):
        if disk_owner and is_user_uuid(disk_owner):
            dir_owner = canonical_user_id(disk_owner)
            if dir_owner == owner:
                namespaced.add(rid)
            else:
                foreign.add(rid)
            continue
        if _stamp_owner(path) == owner:
            legacy.add(rid)
    return namespaced | (legacy - foreign)


def _manifest_tool_and_status(run_id: str, user_id: str) -> tuple[str, str, Optional[str], Optional[str]]:
    """Best-effort (tool, status, route, parent_run_id) from on-disk artifacts for soft-heal."""
    from app.paths import backtest_run_dir, run_dir_for

    run_path = run_dir_for(run_id, user_id)
    mf = run_path / "run_manifest.json"
    if mf.is_file():
        try:
            data = json.loads(mf.read_text(encoding="utf-8"))
        except (OSError, TypeError, ValueError):
            data = None
        if isinstance(data, dict) and data.get("tool"):
            status = canonical_run_status(str(data.get("status") or "succeeded")) or "succeeded"
            return (
                str(data["tool"]),
                status,
                data.get("route") if isinstance(data.get("route"), str) else None,
                data.get("parent_run_id") if isinstance(data.get("parent_run_id"), str) else None,
            )
    bt = backtest_run_dir(run_id, user_id)
    info = bt / "run_info.json"
    if info.is_file():
        try:
            data = json.loads(info.read_text(encoding="utf-8"))
        except (OSError, TypeError, ValueError):
            data = None
        if isinstance(data, dict):
            status = canonical_run_status(str(data.get("status") or "succeeded")) or "succeeded"
            return "backtester", status, f"/tools/backtester/runs/{run_id}", None
    if run_path.is_dir():
        return "trainer", "succeeded", f"/tools/trainer/runs/{run_id}", None
    return "unknown", "succeeded", None, None


def heal_pipeline_run_from_disk(run_id: str, user_id: str) -> Optional[PipelineRun]:
    """Re-insert a missing local ownership row from disk. Never charges credits.

    A namespaced directory stays with that account even if a manifest names someone
    else. A legacy folder is recovered only when its manifest user id is this user
    and the run is not already stored under another account. An existing row for
    another account is left unchanged.
    """
    if APP_PROFILE != "local" or not _is_uuid(user_id):
        return None
    if run_id not in _disk_owned_run_ids(user_id):
        return None
    uid = uuid.UUID(str(user_id))
    db = SessionLocal()
    try:
        existing = db.get(PipelineRun, run_id)
        if existing is not None and not _same_account(existing.user_id, uid):
            logger.warning("Refusing to heal run %s onto another account", run_id)
            return None
    finally:
        db.close()
    tool, status, route, parent = _manifest_tool_and_status(run_id, user_id)
    try:
        record_pipeline_run(
            run_id,
            user_id,
            tool,
            status=status,
            route=route,
            parent_run_id=parent,
            charge=False,
            message="Restored from local disk after registry gap",
        )
    except Exception:
        logger.exception("Could not heal pipeline_run %s from disk", run_id)
        return None
    db = SessionLocal()
    try:
        row = db.get(PipelineRun, run_id)
        if row is not None:
            db.expunge(row)
        return row
    finally:
        db.close()


def owned_run_ids(user_id: str) -> Set[str]:
    uid = _as_uuid(user_id)
    db = SessionLocal()
    try:
        rows = db.query(PipelineRun.id).filter(PipelineRun.user_id == uid).all()
        ids = {r[0] for r in rows}
    finally:
        db.close()
    if APP_PROFILE == "local":
        ids |= _disk_owned_run_ids(user_id)
    return ids


def assert_run_owner(run_id: str, user_id: str, db: Optional[Session] = None) -> PipelineRun:
    uid = _as_uuid(user_id)
    own_session = db is None
    session = db or SessionLocal()
    try:
        row = session.get(PipelineRun, run_id)
        if row is not None and row.user_id == uid:
            return row
        if APP_PROFILE == "local" and run_id in _disk_owned_run_ids(user_id):
            if own_session:
                session.close()
                own_session = False
            healed = heal_pipeline_run_from_disk(run_id, user_id)
            if healed is not None and healed.user_id == uid:
                return healed
            if db is not None:
                db.expire_all()
                row = db.get(PipelineRun, run_id)
                if row is not None and row.user_id == uid:
                    return row
            else:
                session = SessionLocal()
                own_session = True
                row = session.get(PipelineRun, run_id)
                if row is not None and row.user_id == uid:
                    return row
        raise HTTPException(status_code=404, detail="Run not found")
    finally:
        if own_session:
            session.close()


def require_owned_run(run_id: str, request: Request) -> str:
    """Path-param dependency: 404 if this run is not owned by JWT ``sub``."""
    if not AUTH_REQUIRED:
        return run_id
    user_id = get_current_user_id(request)
    if not user_id:
        raise HTTPException(status_code=401, detail="Not authenticated")
    assert_run_owner(run_id, user_id)
    return run_id


def filter_runs_for_user(run_ids: List[str], user_id: Optional[str]) -> List[str]:
    if not AUTH_REQUIRED or not user_id:
        return run_ids
    owned = owned_run_ids(user_id)
    return [rid for rid in run_ids if rid in owned]


def record_user_dataset(
    dataset_id: str,
    user_id: Optional[str],
    *,
    source: Optional[str] = None,
    kind: Optional[str] = None,
    path: Optional[str] = None,
    extra: Optional[Dict[str, Any]] = None,
) -> None:
    if not user_id:
        return
    try:
        uid = uuid.UUID(str(user_id))
    except (ValueError, TypeError):
        return
    db = SessionLocal()
    try:
        existing = db.get(UserDataset, dataset_id)
        extra_json = json.dumps(extra) if extra else None
        if existing is not None and not _same_account(existing.user_id, uid):
            logger.warning("Refusing to update dataset %s owned by another account", dataset_id)
            raise HTTPException(status_code=404, detail="Dataset not found")
        if existing is None:
            db.add(
                UserDataset(
                    id=dataset_id,
                    user_id=uid,
                    source=source,
                    kind=kind,
                    path=path,
                    extra_json=extra_json,
                )
            )
        else:
            if source:
                existing.source = source
            if kind:
                existing.kind = kind
            if path:
                existing.path = path
            if extra_json:
                existing.extra_json = extra_json
            db.add(existing)
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        logger.exception("Failed to record user_dataset %s", dataset_id)
        raise
    finally:
        db.close()


def _epoch(value: Optional[datetime]) -> Optional[float]:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.timestamp()


def fetch_library_catalog(user_id: Optional[str]) -> Dict[str, List[Dict[str, Any]]]:
    """Dataset, uploaded-model, and succeeded-trainer rows for library lists.

    One query per table. Does not read or download artifact files.
    """
    db = SessionLocal()
    try:
        datasets_q = db.query(UserDataset)
        models_q = db.query(UserModel)
        trainers_q = db.query(PipelineRun).filter(
            PipelineRun.tool == "trainer",
            PipelineRun.status == "succeeded",
        )
        if user_id:
            uid = _as_uuid(user_id)
            datasets_q = datasets_q.filter(UserDataset.user_id == uid)
            models_q = models_q.filter(UserModel.user_id == uid)
            trainers_q = trainers_q.filter(PipelineRun.user_id == uid)
        datasets = [
            {
                "id": row.id,
                "user_id": str(row.user_id),
                "source": row.source,
                "kind": row.kind,
                "created_at": _epoch(row.created_at),
                "extra": _load_extra(row.extra_json),
            }
            for row in datasets_q.all()
        ]
        models = [
            {
                "id": row.id,
                "user_id": str(row.user_id),
                "source": row.source,
                "storage_key": row.storage_key,
                "path": row.path,
                "created_at": _epoch(row.created_at),
                "extra": _load_extra(row.extra_json),
            }
            for row in models_q.all()
        ]
        trainers = [
            {
                "id": row.id,
                "user_id": str(row.user_id),
                "status": row.status,
                "created_at": _epoch(row.created_at),
                "extra": _load_extra(row.extra_json),
            }
            for row in trainers_q.all()
        ]
        return {"datasets": datasets, "models": models, "trainers": trainers}
    finally:
        db.close()


def owned_dataset_ids(user_id: str) -> Set[str]:
    uid = _as_uuid(user_id)
    db = SessionLocal()
    try:
        rows = db.query(UserDataset.id).filter(UserDataset.user_id == uid).all()
        return {r[0] for r in rows}
    finally:
        db.close()


def assert_dataset_owner(dataset_id: str, user_id: str) -> UserDataset:
    uid = _as_uuid(user_id)
    db = SessionLocal()
    try:
        row = db.get(UserDataset, dataset_id)
        if row is None or row.user_id != uid:
            raise HTTPException(status_code=404, detail="Dataset not found")
        return row
    finally:
        db.close()


def require_owned_dataset(dataset_id: str, request: Request) -> str:
    if not AUTH_REQUIRED:
        return dataset_id
    user_id = get_current_user_id(request)
    if not user_id:
        raise HTTPException(status_code=401, detail="Not authenticated")
    assert_dataset_owner(dataset_id, user_id)
    return dataset_id


def record_user_model(
    model_id: str,
    user_id: Optional[str],
    *,
    source: Optional[str] = None,
    storage_key: Optional[str] = None,
    path: Optional[str] = None,
    extra: Optional[Dict[str, Any]] = None,
) -> None:
    if not user_id:
        return
    try:
        uid = uuid.UUID(str(user_id))
    except (ValueError, TypeError):
        return
    db = SessionLocal()
    try:
        existing = db.get(UserModel, model_id)
        extra_json = json.dumps(extra) if extra else None
        if existing is not None and not _same_account(existing.user_id, uid):
            logger.warning("Refusing to update model %s owned by another account", model_id)
            raise HTTPException(status_code=404, detail="Model not found")
        if existing is None:
            db.add(
                UserModel(
                    id=model_id,
                    user_id=uid,
                    source=source,
                    storage_key=storage_key,
                    path=path,
                    extra_json=extra_json,
                )
            )
        else:
            if source:
                existing.source = source
            if storage_key:
                existing.storage_key = storage_key
            if path:
                existing.path = path
            if extra_json:
                existing.extra_json = extra_json
            db.add(existing)
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        logger.exception("Failed to record user_model %s", model_id)
        raise
    finally:
        db.close()


def owned_model_ids(user_id: str) -> Set[str]:
    uid = _as_uuid(user_id)
    db = SessionLocal()
    try:
        rows = db.query(UserModel.id).filter(UserModel.user_id == uid).all()
        return {r[0] for r in rows}
    finally:
        db.close()


def assert_model_owner(model_id: str, user_id: str) -> None:
    """Uploaded model row or a trainer pipeline run owned by the user."""
    uid = _as_uuid(user_id)
    db = SessionLocal()
    try:
        model = db.get(UserModel, model_id)
        if model is not None and model.user_id == uid:
            return
        run = db.get(PipelineRun, model_id)
        if run is not None and run.user_id == uid:
            return
        raise HTTPException(status_code=404, detail="Model not found")
    finally:
        db.close()


def require_owned_model(model_id: str, request: Request) -> str:
    if not AUTH_REQUIRED:
        return model_id
    user_id = get_current_user_id(request)
    if not user_id:
        raise HTTPException(status_code=401, detail="Not authenticated")
    assert_model_owner(model_id, user_id)
    return model_id


def assert_cross_owned(
    user_id: Optional[str],
    *,
    run_id: Optional[str] = None,
    dataset_id: Optional[str] = None,
    model_id: Optional[str] = None,
    trainer_run_id: Optional[str] = None,
) -> None:
    """When AUTH_REQUIRED, every provided resource id must belong to ``user_id``."""
    if not AUTH_REQUIRED or not user_id:
        return
    if run_id:
        assert_run_owner(run_id, user_id)
    if trainer_run_id:
        assert_run_owner(trainer_run_id, user_id)
    if dataset_id:
        assert_dataset_owner(dataset_id, user_id)
    if model_id:
        assert_model_owner(model_id, user_id)


def bot_write_owner_id(request: Request) -> str:
    """Owner stamped on new bots: JWT sub when auth is on, else env USER_ID."""
    if AUTH_REQUIRED:
        return require_user_id(request)
    return USER_ID


def bot_scope_owner_id(request: Request) -> str:
    if AUTH_REQUIRED:
        return require_user_id(request)
    return USER_ID


def bot_scope_clause(owner_id: str):
    """SQLAlchemy filter for bot listings/get. Auth on → exact UUID. Auth off → USER_ID or NULL."""
    if AUTH_REQUIRED:
        return Bot.user_id == owner_id
    return or_(Bot.user_id == USER_ID, Bot.user_id.is_(None))
