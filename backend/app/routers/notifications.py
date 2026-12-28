"""D9 — Authenticated Notification Inventory & Preference REST API.

All routes enforce strict caller ownership via ``bot_scope_owner_id`` / ``bot_scope_clause``.
Read-only endpoints NEVER trigger bot execution, market-data fetches, or wallet mutations.
Preference updates reject arbitrary external recipient addresses or unknown fields.
"""

from __future__ import annotations

from typing import Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Bot
from app.ownership import bot_scope_clause, bot_scope_owner_id
from app.services import notifications as notif_svc

router = APIRouter(prefix="/api/notifications", tags=["notifications"])


class ChannelToggle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    in_app: Optional[bool] = None
    email: Optional[bool] = None
    sms: Optional[bool] = None


class AccountPreferencesUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    external_paused: Optional[bool] = None
    include_monetary_in_external: Optional[bool] = None
    categories: Optional[Dict[str, ChannelToggle]] = None


class BotPreferencesUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    inherit_account_defaults: Optional[bool] = None
    external_paused: Optional[bool] = None
    categories: Optional[Dict[str, ChannelToggle]] = None


def _require_owned_bot(db: Session, bot_id: str, owner_id: str) -> Bot:
    bot = db.query(Bot).filter(Bot.id == bot_id, bot_scope_clause(Bot, owner_id)).first()
    if bot is None:
        raise HTTPException(status_code=404, detail="Bot not found")
    return bot


def _dump_categories(raw: Optional[Dict[str, ChannelToggle]]) -> Optional[Dict[str, Dict[str, bool]]]:
    if raw is None:
        return None
    out: Dict[str, Dict[str, bool]] = {}
    for cat, toggles in raw.items():
        if cat not in notif_svc.ALL_CATEGORIES:
            raise HTTPException(status_code=422, detail=f"Unknown notification category: {cat}")
        d = toggles.model_dump(exclude_none=True)
        out[cat] = {k: bool(v) for k, v in d.items()}
    return out


@router.get("")
def list_notifications(
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    unread_only: bool = Query(default=False),
    bot_id: Optional[str] = Query(default=None),
    category: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    if category is not None and category not in notif_svc.ALL_CATEGORIES:
        raise HTTPException(status_code=422, detail=f"Unknown notification category: {category}")
    return notif_svc.list_notifications(
        db,
        owner_id,
        limit=limit,
        offset=offset,
        unread_only=unread_only,
        bot_id=bot_id,
        category=category,
    )


@router.get("/unread-count")
def get_unread_count(
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    return {"unread_count": notif_svc.get_unread_count(db, owner_id)}


@router.post("/{notification_id}/read")
def mark_notification_read(
    notification_id: str,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    updated = notif_svc.mark_notification_read(db, owner_id, notification_id)
    if updated is None:
        raise HTTPException(status_code=404, detail="Notification not found")
    return {
        "notification": updated,
        "unread_count": notif_svc.get_unread_count(db, owner_id),
    }


@router.post("/read-all")
def mark_all_notifications_read(
    bot_id: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    marked = notif_svc.mark_all_read(db, owner_id, bot_id=bot_id)
    return {
        "marked_count": marked,
        "unread_count": notif_svc.get_unread_count(db, owner_id),
    }


@router.get("/preferences")
def get_account_preferences(
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    return notif_svc.get_account_preferences(db, owner_id)


@router.put("/preferences")
def put_account_preferences(
    body: AccountPreferencesUpdate,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    return notif_svc.update_account_preferences(
        db,
        owner_id,
        external_paused=body.external_paused,
        include_monetary_in_external=body.include_monetary_in_external,
        categories=_dump_categories(body.categories),
    )


@router.get("/bots/{bot_id}/preferences")
def get_bot_preferences(
    bot_id: str,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    _require_owned_bot(db, bot_id, owner_id)
    return notif_svc.get_bot_preferences(db, owner_id, bot_id)


@router.put("/bots/{bot_id}/preferences")
def put_bot_preferences(
    bot_id: str,
    body: BotPreferencesUpdate,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    _require_owned_bot(db, bot_id, owner_id)
    return notif_svc.update_bot_preferences(
        db,
        owner_id,
        bot_id,
        inherit_account_defaults=body.inherit_account_defaults,
        external_paused=body.external_paused,
        categories=_dump_categories(body.categories),
    )
