"""Homepage first-model catalog and beginner launch endpoints."""

from __future__ import annotations

import logging
import threading
import time
from collections import defaultdict, deque
from typing import Any, Deque, Dict, Optional

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel, Field

from app.auth import get_current_user_id
from app.services import first_model_library as fml

logger = logging.getLogger("app.first_model")

router = APIRouter(prefix="/api/first-model", tags=["first-model"])

# Idempotent launch keys → run_id (process-local; Cloud Run may use multiple instances —
# the Trainer register_run Idempotency-Key header remains the durable charge guard).
_LAUNCH_KEYS: Dict[str, Optional[str]] = {}
_LAUNCH_LOCK = threading.Lock()


def _release_launch_reservation(key: str) -> None:
    """Drop an in-progress reservation so a failed launch can be retried. Do not drop a finished run."""
    with _LAUNCH_LOCK:
        if _LAUNCH_KEYS.get(key) is None:
            _LAUNCH_KEYS.pop(key, None)

# Public chart endpoint rate limit (process-local sliding window).
_CHART_HITS: Dict[str, Deque[float]] = defaultdict(deque)
_CHART_LIMIT = 90  # requests
_CHART_WINDOW_S = 60.0


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for") or ""
    if forwarded:
        return forwarded.split(",")[0].strip() or "unknown"
    if request.client:
        return request.client.host or "unknown"
    return "unknown"


def _chart_rate_ok(ip: str) -> bool:
    now = time.monotonic()
    q = _CHART_HITS[ip]
    while q and now - q[0] > _CHART_WINDOW_S:
        q.popleft()
    if len(q) >= _CHART_LIMIT:
        return False
    q.append(now)
    return True


class LaunchBody(BaseModel):
    symbol: str = Field(..., min_length=1, max_length=16)
    years: int = Field(..., ge=1, le=40)
    launch_key: str = Field(..., min_length=8, max_length=80)


@router.get("/catalog")
async def first_model_catalog() -> Dict[str, Any]:
    return fml.catalog_payload()


@router.get("/chart")
async def first_model_chart(
    request: Request,
    symbol: str,
    years: int = 40,
    aggregate: int = 0,
) -> Dict[str, Any]:
    """Return cached OHLC for the homepage chart. Never fabricates prices.

    Reads ``backend/shared/first_model/ohlcv/<SYMBOL>.csv`` when present.
    If a featured instrument cache file is missing, downloads genuine Yahoo history once
    into that cache. Slider changes reuse the cached series. Never fabricates prices.

    Default ``aggregate=0`` returns the daily window so the client can filter
    the history slider locally without re-fetching. Set ``aggregate=1`` for
    server-side weekly/monthly candles.
    """
    if not _chart_rate_ok(_client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many chart requests. Please wait a moment.")

    years = max(1, min(40, int(years)))
    do_agg = bool(int(aggregate))
    payload = fml.chart_bars(symbol, years, aggregate=do_agg)
    if payload is None:
        raise HTTPException(
            status_code=404,
            detail=f"No cached OHLC for {symbol.upper()}. Provision shared/first_model/ohlcv/{symbol.upper()}.csv.",
        )
    return payload


@router.post("/launch")
async def first_model_launch(
    body: LaunchBody,
    background_tasks: BackgroundTasks,
    http_request: Request,
) -> Dict[str, Any]:
    """Resolve beginner preset + shared dataset and start a real Trainer run.

    Does not return the technical Trainer form — clients navigate to the run session.
    """
    uid = get_current_user_id(http_request)
    if not uid:
        raise HTTPException(status_code=401, detail="Authentication required")

    key = f"{uid}:{body.launch_key.strip()}"
    with _LAUNCH_LOCK:
        if key in _LAUNCH_KEYS:
            existing_id = _LAUNCH_KEYS[key]
            if not existing_id:
                raise HTTPException(status_code=409, detail="This launch is already in progress")
            from app.ownership import lookup_run_owner
            from app.paths import canonical_user_id, is_user_uuid

            owner = lookup_run_owner(existing_id)
            if owner and is_user_uuid(owner) and canonical_user_id(owner) == canonical_user_id(uid):
                return {
                    "run_id": existing_id,
                    "route": f"/tools/trainer/runs/{existing_id}",
                    "status": "existing",
                    "symbol": body.symbol.upper(),
                    "years": body.years,
                    "dataset_id": "",
                    "preset_id": (fml.beginner_preset() or {}).get("id") or "beginner-v1",
                }
            # An unscoped or other-account key is not given to this account.
            _LAUNCH_KEYS.pop(key, None)
        _LAUNCH_KEYS[key] = None

    try:
        fields, meta = fml.build_trainer_config(body.symbol, body.years)
    except ValueError as e:
        _release_launch_reservation(key)
        raise HTTPException(status_code=409, detail=str(e)) from e

    # Year-subset view (symlinks into the master dataset). build_trainer_config materialises it.
    images_dir = str(fields.get("folder_name") or "")
    if not images_dir or not fml.is_shared_first_model_images_path(images_dir):
        _release_launch_reservation(key)
        raise HTTPException(status_code=409, detail="Prepared year-subset view is not available.")

    # Import lazily — start_trainer lives on the FastAPI app module.
    from app.main import TrainerRequest, start_trainer

    # Shared library views are platform assets; pass absolute images folder via folder_name
    # so ownership checks on dataset_id are not required for this vetted path.
    req = TrainerRequest(
        use_standard_config=bool(fields.get("use_standard_config", False)),
        folder_name=images_dir,
        dataset_id=None,
        model_name=str(fields["model_name"]),
        architecture=fields.get("architecture"),
        epochs=fields.get("epochs"),
        batch_size=fields.get("batch_size"),
        image_height=fields.get("image_height"),
        image_width=fields.get("image_width"),
        val_split=fields.get("val_split"),
        validation_method=fields.get("validation_method"),
        purge_chart_windows=fields.get("purge_chart_windows"),
        random_seed=fields.get("random_seed"),
        selection_metric=fields.get("selection_metric"),
        early_stopping=fields.get("early_stopping"),
        accelerator=fields.get("accelerator") or "cpu",
    )

    try:
        result = await start_trainer(req, background_tasks, http_request)
    except HTTPException:
        _release_launch_reservation(key)
        raise
    except Exception as e:
        _release_launch_reservation(key)
        logger.exception("first-model launch failed")
        raise HTTPException(status_code=500, detail=f"Could not start training: {e}") from e

    run_id = getattr(result, "run_id", None) or (result.get("run_id") if isinstance(result, dict) else None)
    if not run_id:
        _release_launch_reservation(key)
        raise HTTPException(status_code=500, detail="Trainer did not return a run id")

    with _LAUNCH_LOCK:
        if _LAUNCH_KEYS.get(key) is None:
            _LAUNCH_KEYS[key] = str(run_id)
    # Persist beginner meta beside the run when possible
    try:
        from app.paths import get_run_dir
        import json
        from pathlib import Path

        meta_path = Path(get_run_dir(str(run_id))) / "first_model.json"
        meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    except Exception:
        logger.debug("Could not write first_model.json for %s", run_id, exc_info=True)

    return {
        "run_id": str(run_id),
        "route": f"/tools/trainer/runs/{run_id}",
        "status": "started",
        "symbol": meta["symbol"],
        "years": meta["years"],
        "dataset_id": meta.get("shared_dataset_id") or "",
        "preset_id": meta.get("preset_id") or "beginner-v1",
    }
