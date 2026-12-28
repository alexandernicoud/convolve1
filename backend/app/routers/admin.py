"""Administrator console: overview, closed-beta admission, credit grants, policy & operational controls."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth import require_admin
from app.db import get_db
from app.services import admin_overview, beta_policy, operating_mode

router = APIRouter(tags=["admin"])


class BetaPolicyUpdateBody(BaseModel):
    closed_beta_enabled: Optional[bool] = None
    initial_beta_credits: Optional[int] = Field(None, ge=0, le=10000)
    auto_replenish_enabled: Optional[bool] = None
    max_generated_images: Optional[int] = Field(None, ge=10, le=500000)
    max_training_val_images: Optional[int] = Field(None, ge=10, le=500000)
    max_training_epochs: Optional[int] = Field(None, ge=1, le=500)
    max_concurrent_jobs_per_user: Optional[int] = Field(None, ge=1, le=20)
    max_active_bots_per_user: Optional[int] = Field(None, ge=0, le=50)
    max_admitted_participants: Optional[int] = Field(None, ge=0, le=10000)
    low_credit_threshold: Optional[int] = Field(None, ge=0, le=10000)
    pause_new_research: Optional[bool] = None
    pause_new_deployments: Optional[bool] = None
    pause_new_scheduled_entries: Optional[bool] = None
    disabled_tools: Optional[List[str]] = None
    global_max_concurrent_jobs: Optional[int] = Field(None, ge=1, le=100)
    global_max_queued_jobs: Optional[int] = Field(None, ge=0, le=500)
    max_runs_per_day: Optional[int] = Field(None, ge=0, le=500)
    max_charts_per_label: Optional[int] = Field(None, ge=0, le=20000)
    max_symbols: Optional[int] = Field(None, ge=0, le=50)
    max_image_dimension: Optional[int] = Field(None, ge=0, le=1024)
    max_upload_images: Optional[int] = Field(None, ge=0, le=500000)


class BetaUserActionBody(BaseModel):
    note: Optional[str] = Field(None, max_length=500)


class AdminCreditAdjustBody(BaseModel):
    delta: int
    note: str = Field(..., min_length=2, max_length=300)
    idempotency_key: Optional[str] = Field(None, max_length=160)


class OperatingModeBody(BaseModel):
    mode: str = Field(..., min_length=4, max_length=24)
    confirm: bool = False
    acknowledge_active_subscriptions: bool = False


class PurchasePauseBody(BaseModel):
    paused: bool


@router.get("/api/admin/overview")
def get_overview(request: Request) -> Dict[str, Any]:
    require_admin(request)
    return admin_overview.overview()


@router.get("/api/admin/beta")
def get_beta_console(request: Request, db: Session = Depends(get_db)) -> Dict[str, Any]:
    require_admin(request)
    return beta_policy.build_admin_beta_console(db)


@router.get("/api/admin/beta/operating-mode")
def get_operating_mode(request: Request, db: Session = Depends(get_db)) -> Dict[str, Any]:
    require_admin(request)
    policy = beta_policy.get_policy(db)
    return {
        "policy": policy.to_dict(),
        "effective": operating_mode.effective_from_policy(policy).to_dict(),
        "paid_subscriptions": operating_mode.active_paid_subscription_count(db),
    }


@router.post("/api/admin/beta/operating-mode/preview")
def preview_operating_mode(
    body: OperatingModeBody,
    request: Request,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    require_admin(request)
    return operating_mode.transition_preview(db, body.mode)


@router.post("/api/admin/beta/operating-mode")
def post_operating_mode(
    body: OperatingModeBody,
    request: Request,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    actor = require_admin(request)
    return operating_mode.set_operating_mode(
        db,
        actor_user_id=actor,
        target_mode=body.mode,
        confirm=body.confirm,
        acknowledge_active_subscriptions=body.acknowledge_active_subscriptions,
    )


@router.put("/api/admin/beta/purchases")
def put_purchase_pause(
    body: PurchasePauseBody,
    request: Request,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    actor = require_admin(request)
    return operating_mode.set_pause_new_purchases(db, actor_user_id=actor, paused=body.paused)


@router.put("/api/admin/beta/policy")
def put_beta_policy(
    body: BetaPolicyUpdateBody,
    request: Request,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    actor = require_admin(request)
    patch = body.model_dump(exclude_unset=True)
    snap = beta_policy.update_policy(db, actor_user_id=actor, patch=patch)
    return {"policy": snap.to_dict()}


@router.post("/api/admin/beta/users/{user_id}/admit")
def post_admit_user(
    user_id: str,
    body: BetaUserActionBody,
    request: Request,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    actor = require_admin(request)
    return beta_policy.admit_user(db, target_user_id=user_id, actor_user_id=actor, note=body.note)


@router.post("/api/admin/beta/users/{user_id}/suspend")
def post_suspend_user(
    user_id: str,
    body: BetaUserActionBody,
    request: Request,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    actor = require_admin(request)
    return beta_policy.suspend_user(db, target_user_id=user_id, actor_user_id=actor, note=body.note)


@router.post("/api/admin/beta/users/{user_id}/reinstate")
def post_reinstate_user(
    user_id: str,
    body: BetaUserActionBody,
    request: Request,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    actor = require_admin(request)
    return beta_policy.reinstate_user(db, target_user_id=user_id, actor_user_id=actor, note=body.note)


@router.post("/api/admin/beta/users/{user_id}/credits")
def post_adjust_credits(
    user_id: str,
    body: AdminCreditAdjustBody,
    request: Request,
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    actor = require_admin(request)
    return beta_policy.admin_adjust_credits(
        db,
        target_user_id=user_id,
        delta=body.delta,
        actor_user_id=actor,
        note=body.note,
        idempotency_key=body.idempotency_key,
    )
