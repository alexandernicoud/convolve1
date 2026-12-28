"""Persistent experiment folders (research workspaces) in local SQLite.

Membership is a soft association: assigning or removing an asset never copies or deletes
datasets, models, or run artifacts. Identifiers stay immutable.
"""

from __future__ import annotations

import logging
import time
import uuid
from typing import Any, Dict, List, Optional, Sequence, Tuple

import json

from app.db import SessionLocal
from app.models import ExperimentFolder, ExperimentMember, ExperimentSavedComparison
from app.paths import canonical_user_id, is_user_uuid

logger = logging.getLogger(__name__)

MEMBER_KINDS = ("model", "dataset", "run")
LOCAL_OWNER = "local"
MAX_FOLDER_DEPTH = 8
GUIDED_PLAN_VERSION = 1
GUIDED_PLAN_TEMPLATES = ("new_model", "existing_dataset", "existing_model")
GUIDED_STAGES = ("generate", "train", "evaluate", "compare", "improve")
GUIDED_SKIPPABLE_STAGES = ("compare", "improve")


class GuidedPlanError(ValueError):
    """Invalid guided research plan payload."""


def _clean_opt_id(raw: Any, *, max_len: int = 160) -> Optional[str]:
    if raw is None:
        return None
    s = str(raw).strip()
    return s[:max_len] if s else None


def normalize_guided_plan(
    raw: Optional[Dict[str, Any]],
    *,
    existing: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Validate and normalise a T0-C3B guided research plan payload.

    Structure is intentionally versioned and origin-tagged (``template``) so future
    plan sources can coexist without breaking existing persisted plans.
    """
    if not isinstance(raw, dict):
        raise GuidedPlanError("Guided plan must be an object")

    template_id = str(raw.get("template_id") or (existing or {}).get("template_id") or "").strip()
    if template_id not in GUIDED_PLAN_TEMPLATES:
        raise GuidedPlanError(
            f"template_id must be one of {', '.join(GUIDED_PLAN_TEMPLATES)}"
        )

    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    prev = existing if isinstance(existing, dict) else {}

    objective_raw = raw["objective"] if "objective" in raw else prev.get("objective")
    objective = str(objective_raw).strip()[:600] if objective_raw is not None else None
    if objective == "":
        objective = None

    active_dataset_id = (
        _clean_opt_id(raw["active_dataset_id"])
        if "active_dataset_id" in raw
        else _clean_opt_id(prev.get("active_dataset_id"))
    )
    active_model_id = (
        _clean_opt_id(raw["active_model_id"])
        if "active_model_id" in raw
        else _clean_opt_id(prev.get("active_model_id"))
    )
    active_test_dataset_id = (
        _clean_opt_id(raw["active_test_dataset_id"])
        if "active_test_dataset_id" in raw
        else _clean_opt_id(prev.get("active_test_dataset_id"))
    )

    skipped_in = raw["skipped_stages"] if "skipped_stages" in raw else prev.get("skipped_stages", [])
    skipped_stages: List[str] = []
    if isinstance(skipped_in, list):
        for st in skipped_in:
            s = str(st or "").strip().lower()
            if s in GUIDED_SKIPPABLE_STAGES and s not in skipped_stages:
                skipped_stages.append(s)

    adopted_in = raw["adopted_evidence"] if "adopted_evidence" in raw else prev.get("adopted_evidence", {})
    adopted_evidence: Dict[str, Dict[str, Any]] = {}
    if isinstance(adopted_in, dict):
        for k, v in adopted_in.items():
            key_s = str(k or "").strip()[:48]
            if not key_s or not isinstance(v, dict):
                continue
            cleaned_entry: Dict[str, Any] = {}
            for fk in ("dataset_id", "model_id", "run_id", "comparison_id", "note", "adopted_at"):
                fv = _clean_opt_id(v.get(fk), max_len=240)
                if fv:
                    cleaned_entry[fk] = fv
            if cleaned_entry:
                cleaned_entry.setdefault("adopted_at", now_iso)
                adopted_evidence[key_s] = cleaned_entry

    accepted_in = raw["accepted_runs"] if "accepted_runs" in raw else prev.get("accepted_runs", [])
    accepted_runs: List[Dict[str, Any]] = []
    seen_runs = set()
    if isinstance(accepted_in, list):
        for item in accepted_in[:64]:
            if not isinstance(item, dict):
                continue
            stage = str(item.get("stage") or "").strip().lower()
            rid = _clean_opt_id(item.get("run_id"))
            if stage in GUIDED_STAGES and rid and (stage, rid) not in seen_runs:
                seen_runs.add((stage, rid))
                accepted_runs.append(
                    {
                        "stage": stage,
                        "run_id": rid,
                        "recorded_at": _clean_opt_id(item.get("recorded_at")) or now_iso,
                    }
                )

    return {
        "version": GUIDED_PLAN_VERSION,
        "origin": "template",
        "template_id": template_id,
        "objective": objective,
        "active_dataset_id": active_dataset_id,
        "active_model_id": active_model_id,
        "active_test_dataset_id": active_test_dataset_id,
        "skipped_stages": skipped_stages,
        "adopted_evidence": adopted_evidence,
        "accepted_runs": accepted_runs,
        "created_at": _clean_opt_id(prev.get("created_at")) or now_iso,
        "updated_at": now_iso,
    }


def _parse_guided_plan(raw: Optional[str]) -> Optional[Dict[str, Any]]:
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
        if not isinstance(parsed, dict) or not parsed.get("template_id"):
            return None
        return parsed
    except Exception:  # noqa: BLE001
        return None


class HierarchyError(ValueError):
    """Invalid parent / move that would break ownership or create a cycle."""


def owner_key(user_id: Optional[str]) -> str:
    if user_id and is_user_uuid(user_id):
        return canonical_user_id(user_id)
    return LOCAL_OWNER


def _ts(dt) -> Optional[float]:
    if dt is None:
        return None
    try:
        return float(dt.timestamp())
    except Exception:  # noqa: BLE001
        return None


def _folder_dict(
    row: ExperimentFolder,
    *,
    members: Optional[Sequence[ExperimentMember]] = None,
    path: Optional[List[Dict[str, str]]] = None,
    child_ids: Optional[List[str]] = None,
    depth: Optional[int] = None,
    saved_comparisons_count: int = 0,
) -> Dict[str, Any]:
    mems = list(members) if members is not None else list(row.members or [])
    by_kind: Dict[str, List[str]] = {"model": [], "dataset": [], "run": []}
    for m in mems:
        if m.kind in by_kind:
            by_kind[m.kind].append(m.asset_id)
    return {
        "id": row.id,
        "parent_id": row.parent_id,
        "name": row.name,
        "description": row.description,
        "notes": row.notes,
        "guided_plan": _parse_guided_plan(row.guided_plan_json),
        "saved_comparisons_count": int(saved_comparisons_count),
        "archived": bool(row.archived),
        "created_at": _ts(row.created_at),
        "updated_at": _ts(row.updated_at),
        "member_ids": by_kind,
        "path": path,
        "child_ids": child_ids if child_ids is not None else [],
        "depth": depth if depth is not None else 0,
        "counts": {
            "models": len(by_kind["model"]),
            "datasets": len(by_kind["dataset"]),
            "runs": len(by_kind["run"]),
            "total": len(mems),
            "children": len(child_ids or []),
        },
        "counts_direct": {
            "models": len(by_kind["model"]),
            "datasets": len(by_kind["dataset"]),
            "runs": len(by_kind["run"]),
            "total": len(mems),
            "children": len(child_ids or []),
        },
    }


def _owned_rows(db, key: str) -> List[ExperimentFolder]:
    return (
        db.query(ExperimentFolder)
        .filter(ExperimentFolder.owner_key == key)
        .order_by(ExperimentFolder.updated_at.desc())
        .all()
    )


def _children_map(rows: Sequence[ExperimentFolder]) -> Dict[Optional[str], List[ExperimentFolder]]:
    out: Dict[Optional[str], List[ExperimentFolder]] = {}
    for r in rows:
        out.setdefault(r.parent_id, []).append(r)
    return out


def _depth_of(row: ExperimentFolder, by_id: Dict[str, ExperimentFolder]) -> int:
    depth = 0
    seen = set()
    cur = row
    while cur.parent_id:
        if cur.parent_id in seen or cur.parent_id not in by_id:
            break
        seen.add(cur.id)
        cur = by_id[cur.parent_id]
        depth += 1
        if depth > MAX_FOLDER_DEPTH + 2:
            break
    return depth


def _path_for(row: ExperimentFolder, by_id: Dict[str, ExperimentFolder]) -> List[Dict[str, str]]:
    chain: List[ExperimentFolder] = []
    seen = set()
    cur: Optional[ExperimentFolder] = row
    while cur is not None and cur.id not in seen:
        seen.add(cur.id)
        chain.append(cur)
        cur = by_id.get(cur.parent_id) if cur.parent_id else None
    chain.reverse()
    return [{"id": r.id, "name": r.name} for r in chain]


def _descendant_ids(folder_id: str, children: Dict[Optional[str], List[ExperimentFolder]]) -> List[str]:
    out: List[str] = []
    stack = [folder_id]
    guarded = 0
    while stack and guarded < 10_000:
        guarded += 1
        cur = stack.pop()
        for child in children.get(cur, []):
            out.append(child.id)
            stack.append(child.id)
    return out


def _assert_valid_parent(
    db,
    key: str,
    *,
    folder_id: Optional[str],
    parent_id: Optional[str],
) -> Optional[ExperimentFolder]:
    """Validate parent ownership, existence, depth and non-cycle. Returns parent row or None."""
    if not parent_id:
        return None
    parent = (
        db.query(ExperimentFolder)
        .filter(ExperimentFolder.id == parent_id, ExperimentFolder.owner_key == key)
        .first()
    )
    if parent is None:
        raise HierarchyError("Parent folder not found for this account")
    if folder_id and parent_id == folder_id:
        raise HierarchyError("A folder cannot be its own parent")
    rows = _owned_rows(db, key)
    by_id = {r.id: r for r in rows}
    if folder_id:
        descendants = set(_descendant_ids(folder_id, _children_map(rows)))
        if parent_id in descendants:
            raise HierarchyError("Cannot move a folder into its own descendant")
    parent_depth = _depth_of(parent, by_id)
    if parent_depth + 1 >= MAX_FOLDER_DEPTH:
        raise HierarchyError(f"Maximum folder depth is {MAX_FOLDER_DEPTH}")
    return parent


def folder_scope_ids(user_id: Optional[str], experiment_id: str, *, recursive: bool = True) -> List[str]:
    """Folder id plus optional descendants for E0/E1 research scopes."""
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        rows = _owned_rows(db, key)
        by_id = {r.id: r for r in rows}
        if experiment_id not in by_id:
            return []
        if not recursive:
            return [experiment_id]
        return [experiment_id] + _descendant_ids(experiment_id, _children_map(rows))
    except Exception:
        logger.exception("folder_scope_ids failed for %s", experiment_id)
        return [experiment_id]
    finally:
        db.close()


def _comparison_counts(db, key: str) -> Dict[str, int]:
    counts: Dict[str, int] = {}
    try:
        rows = (
            db.query(ExperimentSavedComparison.experiment_id)
            .filter(ExperimentSavedComparison.owner_key == key)
            .all()
        )
        for (eid,) in rows:
            counts[eid] = counts.get(eid, 0) + 1
    except Exception:  # noqa: BLE001
        pass
    return counts


def list_folders(user_id: Optional[str], *, include_archived: bool = True) -> List[Dict[str, Any]]:
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        rows = _owned_rows(db, key)
        if not include_archived:
            rows = [r for r in rows if not r.archived]
        by_id = {r.id: r for r in rows}
        children = _children_map(rows)
        comp_counts = _comparison_counts(db, key)
        out: List[Dict[str, Any]] = []
        for r in rows:
            child_ids = [c.id for c in children.get(r.id, [])]
            out.append(
                _folder_dict(
                    r,
                    path=_path_for(r, by_id),
                    child_ids=child_ids,
                    depth=_depth_of(r, by_id),
                    saved_comparisons_count=comp_counts.get(r.id, 0),
                )
            )
        return out
    except Exception:  # noqa: BLE001 — overview must still load
        logger.exception("Could not list experiment folders for %s", key)
        return []
    finally:
        db.close()


def get_folder(user_id: Optional[str], experiment_id: str) -> Optional[Dict[str, Any]]:
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        rows = _owned_rows(db, key)
        by_id = {r.id: r for r in rows}
        row = by_id.get(experiment_id)
        if row is None:
            return None
        children = _children_map(rows)
        comp_counts = _comparison_counts(db, key)
        return _folder_dict(
            row,
            path=_path_for(row, by_id),
            child_ids=[c.id for c in children.get(row.id, [])],
            depth=_depth_of(row, by_id),
            saved_comparisons_count=comp_counts.get(row.id, 0),
        )
    except Exception:
        logger.exception("Could not load experiment %s", experiment_id)
        return None
    finally:
        db.close()


def create_folder(
    user_id: Optional[str],
    *,
    name: str,
    description: Optional[str] = None,
    notes: Optional[str] = None,
    parent_id: Optional[str] = None,
    guided_plan: Optional[Dict[str, Any]] = None,
    initial_members: Optional[Sequence[Tuple[str, str]]] = None,
) -> Dict[str, Any]:
    key = owner_key(user_id)
    clean = (name or "").strip() or "Untitled experiment"
    plan_json: Optional[str] = None
    if guided_plan is not None:
        normalized = normalize_guided_plan(guided_plan)
        plan_json = json.dumps(normalized, separators=(",", ":"))
    db = SessionLocal()
    try:
        parent = _assert_valid_parent(db, key, folder_id=None, parent_id=(parent_id or "").strip() or None)
        exp_id = str(uuid.uuid4())
        row = ExperimentFolder(
            id=exp_id,
            owner_key=key,
            parent_id=parent.id if parent else None,
            name=clean[:200],
            description=(description or "").strip() or None,
            notes=(notes or "").strip() or None,
            guided_plan_json=plan_json,
            archived=False,
        )
        db.add(row)
        seen_members = set()
        for kind, asset_id in initial_members or []:
            if kind in MEMBER_KINDS and asset_id and (kind, asset_id) not in seen_members:
                seen_members.add((kind, asset_id))
                db.add(
                    ExperimentMember(
                        id=str(uuid.uuid4()),
                        experiment_id=exp_id,
                        kind=kind,
                        asset_id=asset_id,
                    )
                )
        db.commit()
        db.refresh(row)
        return get_folder(user_id, row.id) or _folder_dict(row, members=[])
    except (HierarchyError, GuidedPlanError):
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def set_guided_plan(
    user_id: Optional[str],
    experiment_id: str,
    plan: Optional[Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    """Attach, update, or remove (``plan=None``) a guided plan without touching research artifacts."""
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        row = (
            db.query(ExperimentFolder)
            .filter(ExperimentFolder.id == experiment_id, ExperimentFolder.owner_key == key)
            .first()
        )
        if row is None:
            return None
        if plan is None:
            row.guided_plan_json = None
        else:
            existing = _parse_guided_plan(row.guided_plan_json)
            normalized = normalize_guided_plan(plan, existing=existing)
            row.guided_plan_json = json.dumps(normalized, separators=(",", ":"))
        db.add(row)
        db.commit()
        db.refresh(row)
        return get_folder(user_id, experiment_id)
    except GuidedPlanError:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def update_folder(
    user_id: Optional[str],
    experiment_id: str,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    notes: Optional[str] = None,
    archived: Optional[bool] = None,
    parent_id: Optional[str] = None,
    clear_parent: bool = False,
) -> Optional[Dict[str, Any]]:
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        row = (
            db.query(ExperimentFolder)
            .filter(ExperimentFolder.id == experiment_id, ExperimentFolder.owner_key == key)
            .first()
        )
        if row is None:
            return None
        if name is not None:
            row.name = (name.strip() or row.name)[:200]
        if description is not None:
            row.description = description.strip() or None
        if notes is not None:
            row.notes = notes.strip() or None
        if archived is not None:
            row.archived = bool(archived)
            # Archiving a folder does not cascade archive to descendants or delete artifacts.
        if clear_parent:
            row.parent_id = None
        elif parent_id is not None:
            parent = _assert_valid_parent(
                db, key, folder_id=experiment_id, parent_id=(parent_id or "").strip() or None
            )
            row.parent_id = parent.id if parent else None
        db.add(row)
        db.commit()
        db.refresh(row)
        return get_folder(user_id, experiment_id)
    except HierarchyError:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def delete_folder(
    user_id: Optional[str],
    experiment_id: str,
    *,
    children_mode: Optional[str] = None,
) -> bool:
    """Delete the folder and membership rows only — never datasets/models/run files.

    If the folder has child folders:
    - ``children_mode='reparent'``: move children to this folder's parent (or root).
    - ``children_mode='cascade'``: delete descendant folders (memberships only).
    - otherwise: refuse (caller must choose explicitly).
    """
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        rows = _owned_rows(db, key)
        by_id = {r.id: r for r in rows}
        row = by_id.get(experiment_id)
        if row is None:
            return False
        children = _children_map(rows)
        direct_children = list(children.get(experiment_id, []))
        if direct_children:
            mode = (children_mode or "").strip().lower()
            if mode == "reparent":
                new_parent = row.parent_id
                for child in direct_children:
                    child.parent_id = new_parent
                    db.add(child)
            elif mode == "cascade":
                for did in reversed(_descendant_ids(experiment_id, children)):
                    drow = by_id.get(did)
                    if drow is not None:
                        db.delete(drow)
            else:
                raise HierarchyError(
                    "Folder has subfolders. Pass children_mode=reparent or children_mode=cascade "
                    "(never deletes underlying research)."
                )
        db.delete(row)
        db.commit()
        return True
    except HierarchyError:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def _touch(db, row: ExperimentFolder) -> None:
    # Force updated_at even when only membership changes (SQLite onupdate may skip).
    from datetime import datetime, timezone

    row.updated_at = datetime.now(timezone.utc)


def add_member(
    user_id: Optional[str],
    experiment_id: str,
    kind: str,
    asset_id: str,
) -> Optional[Dict[str, Any]]:
    if kind not in MEMBER_KINDS:
        raise ValueError(f"kind must be one of {MEMBER_KINDS}")
    aid = str(asset_id or "").strip()
    if not aid:
        raise ValueError("asset_id required")
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        row = (
            db.query(ExperimentFolder)
            .filter(ExperimentFolder.id == experiment_id, ExperimentFolder.owner_key == key)
            .first()
        )
        if row is None:
            return None
        existing = (
            db.query(ExperimentMember)
            .filter(
                ExperimentMember.experiment_id == experiment_id,
                ExperimentMember.kind == kind,
                ExperimentMember.asset_id == aid,
            )
            .first()
        )
        if existing is None:
            db.add(
                ExperimentMember(
                    id=str(uuid.uuid4()),
                    experiment_id=experiment_id,
                    kind=kind,
                    asset_id=aid,
                )
            )
        _touch(db, row)
        db.commit()
        db.refresh(row)
        return _folder_dict(row)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def remove_member(
    user_id: Optional[str],
    experiment_id: str,
    kind: str,
    asset_id: str,
) -> Optional[Dict[str, Any]]:
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        row = (
            db.query(ExperimentFolder)
            .filter(ExperimentFolder.id == experiment_id, ExperimentFolder.owner_key == key)
            .first()
        )
        if row is None:
            return None
        mem = (
            db.query(ExperimentMember)
            .filter(
                ExperimentMember.experiment_id == experiment_id,
                ExperimentMember.kind == kind,
                ExperimentMember.asset_id == str(asset_id),
            )
            .first()
        )
        if mem is not None:
            db.delete(mem)
        _touch(db, row)
        db.commit()
        db.refresh(row)
        return _folder_dict(row)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def move_member(
    user_id: Optional[str],
    *,
    kind: str,
    asset_id: str,
    from_experiment_id: Optional[str],
    to_experiment_id: str,
) -> Optional[Dict[str, Any]]:
    """Move asset into ``to_experiment_id``, optionally removing from ``from_experiment_id``."""
    if from_experiment_id and from_experiment_id != to_experiment_id:
        remove_member(user_id, from_experiment_id, kind, asset_id)
    return add_member(user_id, to_experiment_id, kind, asset_id)


def membership_index(user_id: Optional[str]) -> Dict[str, List[str]]:
    """``{"model:<id>": [exp_id, ...], ...}`` for the owner's folders."""
    key = owner_key(user_id)
    out: Dict[str, List[str]] = {}
    db = SessionLocal()
    try:
        rows = (
            db.query(ExperimentMember, ExperimentFolder)
            .join(ExperimentFolder, ExperimentFolder.id == ExperimentMember.experiment_id)
            .filter(ExperimentFolder.owner_key == key)
            .all()
        )
        for mem, folder in rows:
            k = f"{mem.kind}:{mem.asset_id}"
            out.setdefault(k, []).append(folder.id)
        return out
    except Exception:
        logger.exception("Could not build experiment membership index")
        return {}
    finally:
        db.close()


def experiments_for_assets(
    user_id: Optional[str], refs: Sequence[Tuple[str, str]]
) -> List[Dict[str, Any]]:
    """Distinct folders that contain any of the given (kind, asset_id) refs."""
    if not refs:
        return []
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        exp_ids = set()
        for kind, asset_id in refs:
            if kind not in MEMBER_KINDS or not asset_id:
                continue
            for (eid,) in (
                db.query(ExperimentMember.experiment_id)
                .join(ExperimentFolder, ExperimentFolder.id == ExperimentMember.experiment_id)
                .filter(
                    ExperimentFolder.owner_key == key,
                    ExperimentMember.kind == kind,
                    ExperimentMember.asset_id == str(asset_id),
                )
                .all()
            ):
                exp_ids.add(eid)
        if not exp_ids:
            return []
        rows = db.query(ExperimentFolder).filter(ExperimentFolder.id.in_(exp_ids)).all()
        return [_folder_dict(r) for r in rows]
    except Exception:
        logger.exception("experiments_for_assets failed")
        return []
    finally:
        db.close()


def unambiguous_experiment_id(
    user_id: Optional[str], refs: Sequence[Tuple[str, str]]
) -> Optional[str]:
    """Return the single shared experiment id when all matching folders collapse to one."""
    folders = experiments_for_assets(user_id, refs)
    if len(folders) == 1:
        return folders[0]["id"]
    return None


def assign_new_run(
    user_id: Optional[str],
    *,
    run_id: str,
    experiment_folder_id: Optional[str] = None,
    inherit_from: Optional[Sequence[Tuple[str, str]]] = None,
) -> Optional[str]:
    """Attach a newly created run to an experiment.

    Uses the explicit folder id when provided. Otherwise inherits only when the source
    assets unambiguously belong to exactly one experiment. Returns the assigned id or None.
    """
    eid = (experiment_folder_id or "").strip() or None
    if not eid and inherit_from:
        eid = unambiguous_experiment_id(user_id, inherit_from)
    if not eid:
        return None
    try:
        folder = get_folder(user_id, eid)
        if folder is None:
            logger.warning("Experiment destination %s missing; run %s left unassigned", eid, run_id)
            return None
        if folder.get("archived"):
            logger.warning("Experiment destination %s archived; run %s left unassigned", eid, run_id)
            return None
        if add_member(user_id, eid, "run", run_id) is None:
            return None
        return eid
    except Exception:
        logger.exception("Could not assign run %s to experiment %s", run_id, eid)
        return None


def overview_payload(
    user_id: Optional[str],
    *,
    runs: Sequence[Dict[str, Any]],
    models: Sequence[Dict[str, Any]],
    datasets: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """Folders plus per-asset experiment_ids and unassigned tallies for the Overview."""
    folders = list_folders(user_id, include_archived=True)
    index = membership_index(user_id)

    def ids_for(kind: str, asset_id: str) -> List[str]:
        return list(index.get(f"{kind}:{asset_id}") or [])

    for r in runs:
        r["experiment_ids"] = ids_for("run", str(r.get("id")))
    for m in models:
        mid = str(m.get("id"))
        eids = ids_for("model", mid)
        # Trained models also inherit listing from their training run membership.
        tr = m.get("training_run_id")
        if tr:
            for eid in ids_for("run", str(tr)):
                if eid not in eids:
                    eids.append(eid)
        m["experiment_ids"] = eids
    def _is_test_dataset(d: Dict[str, Any]) -> bool:
        return d.get("kind") == "test" or bool(str(d.get("testdata_run_id") or "").strip())

    def _logical_dataset_key(d: Dict[str, Any]) -> str:
        did = str(d.get("dataset_id") or "").strip()
        tid = str(d.get("testdata_run_id") or "").strip()
        gid = str(d.get("generator_run_id") or "").strip()
        raw_id = str(d.get("id") or "").strip()
        if _is_test_dataset(d):
            if did:
                return f"test:{did}"
            if tid:
                return f"testrun:{tid}"
            return f"test:{raw_id}"
        if not gid and raw_id.startswith("generated:"):
            gid = raw_id.split(":", 1)[1].strip()
        if gid:
            return f"gen:{gid}"
        if did:
            return f"ds:{did}"
        return f"raw:{raw_id}"

    for d in datasets:
        did = str(d.get("dataset_id") or "").strip()
        raw_id = str(d.get("id") or "")
        tid = str(d.get("testdata_run_id") or "").strip()
        is_test = _is_test_dataset(d)
        gid = "" if is_test else str(d.get("generator_run_id") or "").strip()
        if not is_test and not gid and raw_id.startswith("generated:"):
            gid = raw_id.split(":", 1)[1].strip()
        # Organisation key: extracted dataset id, else producing run id.
        org = did or (tid if is_test else gid) or raw_id
        eids: List[str] = []
        lookup_keys = {org, did} if is_test else {org, did, gid}
        for key in lookup_keys:
            if not key:
                continue
            for eid in ids_for("dataset", key):
                if eid not in eids:
                    eids.append(eid)
        # Produced datasets inherit membership from their producing run only:
        # test datasets inherit from testdata_run_id; training datasets from generator_run_id.
        producing_run = tid if is_test else gid
        if producing_run:
            for eid in ids_for("run", producing_run):
                if eid not in eids:
                    eids.append(eid)
        d["experiment_ids"] = eids
        d["organization_id"] = org or None

    # Enrich folder activity / typed run counts from overview rows.
    run_by_id = {str(r["id"]): r for r in runs}

    enriched = []
    for f in folders:
        mids = set(f["member_ids"]["model"])
        direct_dids = set(f["member_ids"]["dataset"])
        dids = set(direct_dids)
        rids = set(f["member_ids"]["run"])
        # Expand: trained model rows whose training run is a member.
        for m in models:
            if m.get("training_run_id") and str(m["training_run_id"]) in rids:
                mids.add(str(m["id"]))
        logical_ds_keys: set = set()
        matched_direct_dids: set = set()
        for d in datasets:
            is_test = _is_test_dataset(d)
            tid = str(d.get("testdata_run_id") or "").strip()
            gid = "" if is_test else str(d.get("generator_run_id") or "").strip()
            did = str(d.get("dataset_id") or "").strip()
            org = str(d.get("organization_id") or did or (tid if is_test else gid) or "").strip()
            overview_id = str(d.get("id") or "")
            producing_run = tid if is_test else gid
            direct_match = (
                (did and did in direct_dids)
                or (overview_id and overview_id in direct_dids)
                or (org and org in direct_dids)
                or (not is_test and gid and gid in direct_dids)
            )
            run_match = bool(producing_run and producing_run in rids)
            if direct_match or run_match:
                logical_ds_keys.add(_logical_dataset_key(d))
                for k in (did, overview_id, org, gid if not is_test else ""):
                    if k and k in direct_dids:
                        matched_direct_dids.add(k)
                if overview_id:
                    dids.add(overview_id)
                if org:
                    dids.add(org)
                if did:
                    dids.add(did)
        # Preserve any unresolved direct dataset ids so missing artifacts stay visible.
        for stray in direct_dids - matched_direct_dids:
            logical_ds_keys.add(f"unresolved:{stray}")

        member_runs = [run_by_id[rid] for rid in rids if rid in run_by_id]
        training = [r for r in member_runs if r.get("tool") == "trainer"]
        backtests = [r for r in member_runs if r.get("tool") == "backtester"]
        analyses = [r for r in member_runs if r.get("tool") == "analysis"]
        other = [
            r
            for r in member_runs
            if r.get("tool") not in ("trainer", "backtester", "analysis")
        ]
        active = sum(1 for r in member_runs if r.get("status") in ("running", "queued"))
        interrupted = sum(1 for r in member_runs if r.get("status") == "interrupted")
        last_activity = f.get("updated_at") or f.get("created_at") or 0
        for r in member_runs:
            last_activity = max(last_activity or 0, r.get("updated_at") or r.get("created_at") or 0)

        logical_ds_count = len(logical_ds_keys)
        direct_total = len(mids) + logical_ds_count + len(rids)
        enriched.append(
            {
                **f,
                "counts": {
                    "models": len(mids),
                    "datasets": logical_ds_count,
                    "runs": len(rids),
                    "training_runs": len(training),
                    "backtests": len(backtests),
                    "analyses": len(analyses),
                    "other_runs": len(other),
                    "active": active,
                    "interrupted": interrupted,
                    "total": direct_total,
                    "children": len(f.get("child_ids") or []),
                },
                "counts_direct": {
                    "models": len(mids),
                    "datasets": logical_ds_count,
                    "runs": len(rids),
                    "total": direct_total,
                    "children": len(f.get("child_ids") or []),
                },
                "last_activity_at": last_activity,
                "expanded_member_ids": {
                    "model": sorted(mids),
                    "dataset": sorted(dids),
                    "run": sorted(rids),
                },
                "_logical_dataset_keys": logical_ds_keys,
            }
        )

    # Recursive inventory counts (logical membership union across descendants).
    by_eid = {f["id"]: f for f in enriched}
    children_ids: Dict[Optional[str], List[str]] = {}
    for f in enriched:
        children_ids.setdefault(f.get("parent_id"), []).append(f["id"])

    def _recursive_union(fid: str) -> Dict[str, set]:
        stack = [fid]
        models_u: set = set()
        datasets_u: set = set()
        runs_u: set = set()
        guarded = 0
        while stack and guarded < 10_000:
            guarded += 1
            cur = stack.pop()
            node = by_eid.get(cur)
            if not node:
                continue
            exp = node.get("expanded_member_ids") or {}
            models_u.update(exp.get("model") or [])
            datasets_u.update(node.get("_logical_dataset_keys") or [])
            runs_u.update(exp.get("run") or [])
            stack.extend(children_ids.get(cur) or [])
        return {"model": models_u, "dataset": datasets_u, "run": runs_u}

    id_children: Dict[Optional[str], List[str]] = {k: list(v) for k, v in children_ids.items()}

    def _desc_ids(fid: str) -> List[str]:
        out: List[str] = []
        stack = [fid]
        guarded = 0
        while stack and guarded < 10_000:
            guarded += 1
            cur = stack.pop()
            for cid in id_children.get(cur) or []:
                out.append(cid)
                stack.append(cid)
        return out

    for f in enriched:
        uni = _recursive_union(f["id"])
        f["counts_recursive"] = {
            "models": len(uni["model"]),
            "datasets": len(uni["dataset"]),
            "runs": len(uni["run"]),
            "total": len(uni["model"]) + len(uni["dataset"]) + len(uni["run"]),
            "children": len(f.get("child_ids") or []),
        }
        f["scope_folder_ids"] = [f["id"]] + _desc_ids(f["id"])
        f.pop("_logical_dataset_keys", None)

    assigned_runs = {rid for f in enriched for rid in f["expanded_member_ids"]["run"]}
    assigned_models = {mid for f in enriched for mid in f["expanded_member_ids"]["model"]}
    assigned_datasets = {did for f in enriched for did in f["expanded_member_ids"]["dataset"]}

    def _is_dataset_assigned(d: Dict[str, Any]) -> bool:
        keys = [
            str(d.get("organization_id") or ""),
            str(d.get("dataset_id") or ""),
            str(d.get("id") or ""),
        ]
        if not _is_test_dataset(d):
            keys.append(str(d.get("generator_run_id") or ""))
        return any(k and k in assigned_datasets for k in keys)

    unassigned = {
        "runs": [r for r in runs if str(r.get("id")) not in assigned_runs],
        "models": [m for m in models if str(m.get("id")) not in assigned_models],
        "datasets": [d for d in datasets if not _is_dataset_assigned(d)],
    }

    def _dataset_assign_id(d: Dict[str, Any]) -> str:
        did = str(d.get("dataset_id") or "").strip()
        if did:
            return did
        gid = str(d.get("generator_run_id") or "").strip()
        if gid:
            return f"generated:{gid}"
        return str(d.get("id") or "")

    return {
        "experiments": enriched,
        "unassigned": {
            "runs": len(unassigned["runs"]),
            "models": len(unassigned["models"]),
            "datasets": len(unassigned["datasets"]),
            "total": len(unassigned["runs"]) + len(unassigned["models"]) + len(unassigned["datasets"]),
        },
        "unassigned_ids": {
            "runs": [str(r["id"]) for r in unassigned["runs"]],
            "models": [str(m["id"]) for m in unassigned["models"]],
            "datasets": [_dataset_assign_id(d) for d in unassigned["datasets"]],
        },
        "membership": index,
        "generated_at": time.time(),
    }


# ---------------------------------------------------------------------------
# Saved comparisons (E3) — references only; never copy research artifacts
# ---------------------------------------------------------------------------


def _comparison_dict(row: ExperimentSavedComparison) -> Dict[str, Any]:
    try:
        payload = json.loads(row.payload_json or "{}")
    except Exception:  # noqa: BLE001
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    return {
        "id": row.id,
        "experiment_id": row.experiment_id,
        "name": row.name,
        "description": row.description,
        "payload": payload,
        "created_at": _ts(row.created_at),
        "updated_at": _ts(row.updated_at),
    }


def _owned_folder(db, key: str, experiment_id: str) -> Optional[ExperimentFolder]:
    return (
        db.query(ExperimentFolder)
        .filter(ExperimentFolder.id == experiment_id, ExperimentFolder.owner_key == key)
        .first()
    )


def list_saved_comparisons(user_id: Optional[str], experiment_id: str) -> List[Dict[str, Any]]:
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        if not _owned_folder(db, key, experiment_id):
            return []
        rows = (
            db.query(ExperimentSavedComparison)
            .filter(
                ExperimentSavedComparison.owner_key == key,
                ExperimentSavedComparison.experiment_id == experiment_id,
            )
            .order_by(ExperimentSavedComparison.updated_at.desc())
            .all()
        )
        return [_comparison_dict(r) for r in rows]
    finally:
        db.close()


def create_saved_comparison(
    user_id: Optional[str],
    experiment_id: str,
    *,
    name: str,
    description: Optional[str] = None,
    payload: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    key = owner_key(user_id)
    title = (name or "").strip()
    if not title:
        raise ValueError("Comparison name is required")
    db = SessionLocal()
    try:
        if not _owned_folder(db, key, experiment_id):
            return None
        row = ExperimentSavedComparison(
            id=str(uuid.uuid4()),
            owner_key=key,
            experiment_id=experiment_id,
            name=title[:200],
            description=(description or "").strip() or None,
            payload_json=json.dumps(payload or {}, separators=(",", ":")),
        )
        db.add(row)
        db.commit()
        db.refresh(row)
        return _comparison_dict(row)
    finally:
        db.close()


def update_saved_comparison(
    user_id: Optional[str],
    experiment_id: str,
    comparison_id: str,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    payload: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        if not _owned_folder(db, key, experiment_id):
            return None
        row = (
            db.query(ExperimentSavedComparison)
            .filter(
                ExperimentSavedComparison.id == comparison_id,
                ExperimentSavedComparison.owner_key == key,
                ExperimentSavedComparison.experiment_id == experiment_id,
            )
            .first()
        )
        if not row:
            return None
        if name is not None:
            title = name.strip()
            if not title:
                raise ValueError("Comparison name is required")
            row.name = title[:200]
        if description is not None:
            row.description = description.strip() or None
        if payload is not None:
            row.payload_json = json.dumps(payload, separators=(",", ":"))
        db.commit()
        db.refresh(row)
        return _comparison_dict(row)
    finally:
        db.close()


def delete_saved_comparison(user_id: Optional[str], experiment_id: str, comparison_id: str) -> bool:
    key = owner_key(user_id)
    db = SessionLocal()
    try:
        if not _owned_folder(db, key, experiment_id):
            return False
        row = (
            db.query(ExperimentSavedComparison)
            .filter(
                ExperimentSavedComparison.id == comparison_id,
                ExperimentSavedComparison.owner_key == key,
                ExperimentSavedComparison.experiment_id == experiment_id,
            )
            .first()
        )
        if not row:
            return False
        db.delete(row)
        db.commit()
        return True
    finally:
        db.close()

