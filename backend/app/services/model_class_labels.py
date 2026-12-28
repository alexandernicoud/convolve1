"""Account-scoped user-defined model classification labels (T0-C2B).

Reusable labels with colours, assigned to logical model ids. Distinct from
``asset_labels`` (display name / favorite / freeform tags).

Assignments never delete models. Max five labels per model.
"""

from __future__ import annotations

import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple

from sqlalchemy import and_

from app.db import SessionLocal
from app.models import ModelClassAssignment, ModelClassLabel

logger = logging.getLogger(__name__)

MAX_LABELS_PER_MODEL = 5
MAX_NAME_LEN = 40
MIN_NAME_LEN = 1

# Restrained palette for dark UI. Soft distinct families — not chart encodings.
LABEL_COLORS: Tuple[str, ...] = (
    "#6EE7B7",  # green
    "#C4B5FD",  # purple
    "#67E8F9",  # cyan
    "#FCD34D",  # amber
    "#FDA4AF",  # rose
    "#A6ECC8",  # brand mint
    "#E7E5E4",  # neutral
    "#FDBA74",  # soft orange
)

_COLOR_SET = {c.lower() for c in LABEL_COLORS}


def _uuid_or_none(user_id: Optional[str]) -> Optional[uuid.UUID]:
    if not user_id:
        return None
    try:
        return uuid.UUID(str(user_id))
    except (ValueError, TypeError):
        return None


def supports_db(user_id: Optional[str]) -> bool:
    return _uuid_or_none(user_id) is not None


def normalize_name(name: str) -> str:
    cleaned = re.sub(r"\s+", " ", (name or "").strip())
    return cleaned[:MAX_NAME_LEN]


def name_key(name: str) -> str:
    return normalize_name(name).casefold()


def validate_color(color: str) -> str:
    c = (color or "").strip()
    if not c.startswith("#"):
        c = f"#{c}"
    c = c.upper() if len(c) == 7 else c
    # Accept canonical palette (case-insensitive) and normalise to known casing.
    for known in LABEL_COLORS:
        if known.lower() == c.lower():
            return known
    raise ValueError(f"Colour must be one of the allowed palette ({len(LABEL_COLORS)} options).")


def _label_dict(row: ModelClassLabel) -> Dict[str, Any]:
    return {
        "id": row.id,
        "name": row.name,
        "color": row.color,
        "created_at": row.created_at.timestamp() if row.created_at else None,
        "updated_at": row.updated_at.timestamp() if row.updated_at else None,
    }


def list_catalog(user_id: Optional[str]) -> List[Dict[str, Any]]:
    uid = _uuid_or_none(user_id)
    if uid is None:
        return []
    db = SessionLocal()
    try:
        rows = (
            db.query(ModelClassLabel)
            .filter(ModelClassLabel.user_id == uid)
            .order_by(ModelClassLabel.name.asc())
            .all()
        )
        return [_label_dict(r) for r in rows]
    except Exception:  # noqa: BLE001 — overlay; listings must still load
        logger.exception("Could not load model class labels for %s", user_id)
        return []
    finally:
        db.close()


def list_assignments(user_id: Optional[str]) -> Dict[str, List[str]]:
    """``{ model_id: [label_id, ...] }`` for one account."""
    uid = _uuid_or_none(user_id)
    if uid is None:
        return {}
    db = SessionLocal()
    try:
        rows = db.query(ModelClassAssignment).filter(ModelClassAssignment.user_id == uid).all()
        out: Dict[str, List[str]] = {}
        for r in rows:
            out.setdefault(r.model_id, []).append(r.label_id)
        return out
    except Exception:  # noqa: BLE001
        logger.exception("Could not load model class assignments for %s", user_id)
        return {}
    finally:
        db.close()


def attach_to_models(models: Sequence[Dict[str, Any]], user_id: Optional[str]) -> Dict[str, Any]:
    """Mutate model dicts with ``class_labels`` and return summary stats."""
    catalog = {row["id"]: row for row in list_catalog(user_id)}
    by_model = list_assignments(user_id)
    labelled = 0
    for m in models:
        mid = str(m.get("id") or "")
        ids = by_model.get(mid) or []
        labels = [catalog[i] for i in ids if i in catalog][:MAX_LABELS_PER_MODEL]
        m["class_labels"] = labels
        if labels:
            labelled += 1
    total = len(models)
    return {
        "labelledModels": labelled,
        "unlabelledModels": max(0, total - labelled),
        "labelCatalogSize": len(catalog),
        "labelDistribution": _distribution(by_model, catalog),
    }


def _distribution(by_model: Dict[str, List[str]], catalog: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    counts: Dict[str, int] = {}
    for ids in by_model.values():
        seen = set()
        for lid in ids:
            if lid in catalog and lid not in seen:
                counts[lid] = counts.get(lid, 0) + 1
                seen.add(lid)
    out = []
    for lid, n in sorted(counts.items(), key=lambda kv: (-kv[1], catalog[kv[0]]["name"].casefold())):
        row = catalog[lid]
        out.append({"id": lid, "name": row["name"], "color": row["color"], "models": n})
    return out


def create_label(user_id: str, name: str, color: str) -> Dict[str, Any]:
    uid = _uuid_or_none(user_id)
    if uid is None:
        raise ValueError("Model classification labels require a signed-in account.")
    cleaned = normalize_name(name)
    if len(cleaned) < MIN_NAME_LEN:
        raise ValueError("Label name is required.")
    color_n = validate_color(color)
    db = SessionLocal()
    try:
        existing = db.query(ModelClassLabel).filter(ModelClassLabel.user_id == uid).all()
        key = name_key(cleaned)
        for row in existing:
            if name_key(row.name) == key:
                raise ValueError("A label with this name already exists.")
        row = ModelClassLabel(
            id=str(uuid.uuid4()),
            user_id=uid,
            name=cleaned,
            name_key=key,
            color=color_n,
        )
        db.add(row)
        db.commit()
        db.refresh(row)
        return _label_dict(row)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def update_label(user_id: str, label_id: str, *, name: Optional[str] = None, color: Optional[str] = None) -> Dict[str, Any]:
    uid = _uuid_or_none(user_id)
    if uid is None:
        raise ValueError("Model classification labels require a signed-in account.")
    db = SessionLocal()
    try:
        row = (
            db.query(ModelClassLabel)
            .filter(ModelClassLabel.user_id == uid, ModelClassLabel.id == label_id)
            .first()
        )
        if row is None:
            raise LookupError("Label not found.")
        if name is not None:
            cleaned = normalize_name(name)
            if len(cleaned) < MIN_NAME_LEN:
                raise ValueError("Label name is required.")
            key = name_key(cleaned)
            clash = (
                db.query(ModelClassLabel)
                .filter(
                    ModelClassLabel.user_id == uid,
                    ModelClassLabel.id != label_id,
                )
                .all()
            )
            for other in clash:
                if name_key(other.name) == key:
                    raise ValueError("A label with this name already exists.")
            row.name = cleaned
            row.name_key = key
        if color is not None:
            row.color = validate_color(color)
        row.updated_at = datetime.now(timezone.utc)
        db.add(row)
        db.commit()
        db.refresh(row)
        return _label_dict(row)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def delete_label(user_id: str, label_id: str) -> bool:
    """Delete a label and its assignments. Never deletes models."""
    uid = _uuid_or_none(user_id)
    if uid is None:
        raise ValueError("Model classification labels require a signed-in account.")
    db = SessionLocal()
    try:
        row = (
            db.query(ModelClassLabel)
            .filter(ModelClassLabel.user_id == uid, ModelClassLabel.id == label_id)
            .first()
        )
        if row is None:
            return False
        db.query(ModelClassAssignment).filter(
            ModelClassAssignment.user_id == uid,
            ModelClassAssignment.label_id == label_id,
        ).delete(synchronize_session=False)
        db.delete(row)
        db.commit()
        return True
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def assign(user_id: str, model_id: str, label_id: str) -> List[Dict[str, Any]]:
    uid = _uuid_or_none(user_id)
    if uid is None:
        raise ValueError("Model classification labels require a signed-in account.")
    mid = (model_id or "").strip()
    if not mid:
        raise ValueError("model_id is required.")
    db = SessionLocal()
    try:
        label = (
            db.query(ModelClassLabel)
            .filter(ModelClassLabel.user_id == uid, ModelClassLabel.id == label_id)
            .first()
        )
        if label is None:
            raise LookupError("Label not found.")
        existing = (
            db.query(ModelClassAssignment)
            .filter(
                ModelClassAssignment.user_id == uid,
                ModelClassAssignment.model_id == mid,
            )
            .all()
        )
        if any(a.label_id == label_id for a in existing):
            db.rollback()
            return model_labels(user_id, mid)
        if len(existing) >= MAX_LABELS_PER_MODEL:
            raise ValueError(f"A model may have at most {MAX_LABELS_PER_MODEL} labels.")
        db.add(
            ModelClassAssignment(
                id=str(uuid.uuid4()),
                user_id=uid,
                model_id=mid,
                label_id=label_id,
            )
        )
        db.commit()
        return model_labels(user_id, mid)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def unassign(user_id: str, model_id: str, label_id: str) -> List[Dict[str, Any]]:
    uid = _uuid_or_none(user_id)
    if uid is None:
        raise ValueError("Model classification labels require a signed-in account.")
    mid = (model_id or "").strip()
    db = SessionLocal()
    try:
        deleted = (
            db.query(ModelClassAssignment)
            .filter(
                ModelClassAssignment.user_id == uid,
                ModelClassAssignment.model_id == mid,
                ModelClassAssignment.label_id == label_id,
            )
            .delete(synchronize_session=False)
        )
        db.commit()
        if deleted == 0:
            # Still return current set.
            pass
        return model_labels(user_id, mid)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def model_labels(user_id: Optional[str], model_id: str) -> List[Dict[str, Any]]:
    uid = _uuid_or_none(user_id)
    if uid is None:
        return []
    db = SessionLocal()
    try:
        rows = (
            db.query(ModelClassLabel)
            .join(
                ModelClassAssignment,
                and_(
                    ModelClassAssignment.label_id == ModelClassLabel.id,
                    ModelClassAssignment.user_id == uid,
                    ModelClassAssignment.model_id == model_id,
                ),
            )
            .order_by(ModelClassLabel.name.asc())
            .all()
        )
        return [_label_dict(r) for r in rows]
    except Exception:  # noqa: BLE001
        logger.exception("Could not load labels for model %s", model_id)
        return []
    finally:
        db.close()


def catalog_payload(user_id: Optional[str]) -> Dict[str, Any]:
    catalog = list_catalog(user_id)
    by_model = list_assignments(user_id)
    return {
        "labels": catalog,
        "assignments": by_model,
        "max_per_model": MAX_LABELS_PER_MODEL,
        "colors": list(LABEL_COLORS),
        "note": "User-defined classifications — not independently verified scientific results.",
    }
