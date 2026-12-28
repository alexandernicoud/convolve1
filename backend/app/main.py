from fastapi import FastAPI, HTTPException, BackgroundTasks, UploadFile, File, Form, Request, Depends, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse, JSONResponse
from pydantic import BaseModel, model_validator
from typing import Optional, Dict, Any, List, Tuple, Union, Callable
import subprocess
import os
import json
import re
import time
import uuid
import zipfile
import io
from datetime import date, datetime
import math
import sys
import shutil
import tempfile
from pathlib import Path

import logging

from starlette.concurrency import run_in_threadpool
import threading
from threading import Thread

from app import pricing
from app.process_registry import kill_managed, popen_managed, running_processes, wait_managed
from app.bots_api import router as bots_router, run_active_bots_once
from app.wallet_api import router as wallet_router
from app.dashboard_api import router as dashboard_router
from app.config import (
    APP_MODE,
    APP_PROFILE,
    AUTH_REQUIRED,
    CORS_ORIGINS,
    LIVE_DEPLOY_ENABLED,
    MAX_DATASET_EXTRACTED_BYTES,
    MAX_DATASET_UPLOAD_BYTES,
    MODEL_STORAGE_ROOT,
    RESEARCH_EXECUTION,
    RUN_BOTS_ON_API_STARTUP,
    SCHEDULED_BOTS_ENABLED,
    configure_logging,
)
from app.auth import PUBLIC_PATHS, PUBLIC_PREFIXES, authenticate_request, get_current_user_id
from app.ownership import (
    record_pipeline_run,
    require_owned_run,
    owned_run_ids,
    lookup_run_owner,
    record_user_dataset,
    record_user_model,
    assert_cross_owned,
    owned_dataset_ids,
    owned_model_ids,
    fetch_library_catalog,
    update_pipeline_run_state,
    fetch_pipeline_run_state,
    list_pipeline_run_states,
    reconcile_orphaned_pipeline_runs,
    current_worker_id,
    canonical_run_status,
    TERMINAL_RUN_STATUSES,
)
from app.paths import (
    safe_resolve_under,
    run_dir_for,
    iter_run_dirs,
    iter_backtest_dirs,
    iter_dataset_dirs,
    dataset_dir_for,
    resolve_existing_dataset_dir,
    find_backtest_dir,
    is_user_uuid,
    validate_id,
    runs_root,
    datasets_root,
)
from app.services.bot_scheduler import start_bot_scheduler
from app.services import beta_limits, research_jobs, trainer_jobs
from app.db import init_db
from app.routers.models_upload import router as models_upload_router
from app.routers.uploads import router as uploads_router
from app.routers.cnn_lab import router as cnn_lab_router
from app.routers.account import router as account_router
from app.routers.credits import router as credits_router
from app.routers.billing import router as billing_router
from app.routers.feedback import router as feedback_router
from app.routers.rewards import router as rewards_router
from app.routers.admin import router as admin_router
from app.services.model_paths import require_existing_model_file
from app.services import asset_labels
from app.services import library_models
from app.services import review_meta
from app.services.backtest_api import (
    ARTIFACT_FILES,
    label_definition_mismatch,
    query_rows,
    read_artifact,
    strip_paths,
    v1_public,
    v2_public,
)

_API_STARTED_AT = time.time()

app = FastAPI(title="Labeling Optimizer API", version="1.0.0")

app.include_router(bots_router)
app.include_router(wallet_router)
app.include_router(dashboard_router)
app.include_router(models_upload_router)
app.include_router(uploads_router)
app.include_router(cnn_lab_router)
app.include_router(account_router)
app.include_router(credits_router)
app.include_router(billing_router)
app.include_router(feedback_router)
app.include_router(rewards_router)
app.include_router(admin_router)
from app.routers.first_model import router as first_model_router
from app.routers.notifications import router as notifications_router
from app.routers.assistant import router as assistant_router

app.include_router(first_model_router)
app.include_router(notifications_router)
app.include_router(assistant_router)

logger = logging.getLogger("app.main")


@app.middleware("http")
async def supabase_auth_middleware(request: Request, call_next):
    """Require a valid Supabase JWT on every non-public path when AUTH_REQUIRED is on.

    JWT verification and profile ensure are synchronous (JWKS urllib + SQLAlchemy).
    They must not run on the event loop: a hung JWKS DNS/fetch otherwise accepts TCP
    but never answers HTTP, which blanks every instrument page behind the Vite proxy.
    """
    if not AUTH_REQUIRED:
        return await call_next(request)
    if request.method == "OPTIONS" or request.url.path in PUBLIC_PATHS or request.url.path.startswith(PUBLIC_PREFIXES):
        return await call_next(request)
    try:
        request.state.user_id = await run_in_threadpool(authenticate_request, request)
    except HTTPException as exc:
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)
    from app.auth import is_admin
    from app.services.unlimited import clear_request_admin, remember_request_admin

    remember_request_admin(request.state.user_id, is_admin(request, request.state.user_id))
    try:
        return await call_next(request)
    finally:
        clear_request_admin()


# Added after the auth middleware so it wraps it: auth 401s must carry CORS headers,
# otherwise the browser reports "Failed to fetch" instead of a readable 401.
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_BACKEND_ROOT = Path(__file__).resolve().parent.parent
_SCRIPTS_DIR = _BACKEND_ROOT / "scripts"


def _resolve_pipeline_script(filename: str) -> Path:
    path = _SCRIPTS_DIR / filename
    if not path.is_file():
        raise FileNotFoundError(f"Pipeline script not found (expected in backend/scripts): {path}")
    return path


@app.on_event("startup")
def startup() -> None:
    configure_logging()
    from app.config import assert_http_auth_enabled

    assert_http_auth_enabled()
    if APP_MODE == "job":
        logger.warning(
            "APP_MODE=job but this process is the FastAPI app; "
            "scheduled batches should use: python -m app.jobs.run_due_bots"
        )
    init_db()
    interrupted = reconcile_orphaned_pipeline_runs()
    if interrupted:
        logger.info(
            "Marked %s pipeline run(s) interrupted because their worker process is gone",
            interrupted,
        )
    if research_jobs.enabled():
        try:
            healed = research_jobs.heal_undelivered()
            failed = research_jobs.reconcile_all()
            started = research_jobs.pump_queue()
            logger.info(
                "Research queue (%s): healed %s, %s stale failed, %s waiting started",
                RESEARCH_EXECUTION,
                healed,
                failed,
                len(started),
            )
        except Exception:
            logger.exception("Research queue recovery at startup failed")
    if trainer_jobs.job_mode_enabled():
        try:
            # Do not mark healthy local_process workers interrupted: their worker_id is job/…
            # and reconcile_orphaned_pipeline_runs already skips those. Heal undelivered, then pump.
            healed_train = trainer_jobs.heal_undelivered()
            started_train = trainer_jobs.pump_queue()
            logger.info(
                "Trainer queue (%s): healed %s, started %s waiting run(s)",
                trainer_jobs.TRAINER_EXECUTION,
                healed_train,
                len(started_train),
            )
        except Exception:
            logger.exception("Trainer queue recovery at startup failed")
    logger.info(
        "Startup complete: database initialized (APP_PROFILE=%s, TRAINER_EXECUTION=%s, RESEARCH_EXECUTION=%s).",
        APP_PROFILE,
        trainer_jobs.TRAINER_EXECUTION,
        RESEARCH_EXECUTION,
    )
    started = start_bot_scheduler()
    if started:
        logger.info(
            "Paper bots execute in this API process (LIVE_DEPLOY_ENABLED=%s, SCHEDULED_BOTS_ENABLED=%s).",
            LIVE_DEPLOY_ENABLED,
            SCHEDULED_BOTS_ENABLED,
        )
    elif RUN_BOTS_ON_API_STARTUP and SCHEDULED_BOTS_ENABLED and LIVE_DEPLOY_ENABLED:
        logger.info(
            "Starting due-bot batch in background (RUN_BOTS_ON_API_STARTUP, "
            "SCHEDULED_BOTS_ENABLED, LIVE_DEPLOY_ENABLED are all true)"
        )
        Thread(target=run_active_bots_once, daemon=True).start()
    else:
        logger.info(
            "Scheduled/live bot execution disabled "
            "(LIVE_DEPLOY_ENABLED=%s, SCHEDULED_BOTS_ENABLED=%s).",
            LIVE_DEPLOY_ENABLED,
            SCHEDULED_BOTS_ENABLED,
        )

# Pydantic models
class RunRequest(BaseModel):
    symbol: str
    start: str
    end: str
    # Applied by the daily engine (2026-12-11.1). Weekly and monthly are rejected.
    timeframe: Optional[str] = None
    tp_min_pct: Optional[float] = None
    tp_max_pct: Optional[float] = None
    sl_min_pct: Optional[float] = None
    sl_max_pct: Optional[float] = None
    horizon_min: Optional[int] = None
    horizon_max: Optional[int] = None
    min_trades: Optional[int] = None
    grid_tp_steps: Optional[int] = None
    grid_sl_steps: Optional[int] = None
    fee_rate_pct: Optional[float] = None
    objective: Optional[str] = None
    # Last day of the research period; later bars form an evaluation period that never ranks.
    selection_end: Optional[str] = None
    # Phase 4 research workspace folder (experiment_folders).
    experiment_folder_id: Optional[str] = None

    @model_validator(mode="after")
    def _check_selection_end(self):
        if not self.selection_end:
            self.selection_end = None
            return self
        try:
            start, end, sel = (date.fromisoformat(str(v)[:10]) for v in (self.start, self.end, self.selection_end))
        except ValueError:
            raise ValueError("selection_end, start and end must be YYYY-MM-DD dates")
        if not start < sel < end:
            raise ValueError("selection_end must fall strictly between start and end")
        if (sel - start).days < LO_MIN_RESEARCH_DAYS:
            raise ValueError(f"the research period must span at least {LO_MIN_RESEARCH_DAYS} days")
        if (end - sel).days < LO_MIN_EVALUATION_DAYS:
            raise ValueError(f"the evaluation period must span at least {LO_MIN_EVALUATION_DAYS} days")
        self.selection_end = sel.isoformat()
        return self


LO_MIN_RESEARCH_DAYS = 365
LO_MIN_EVALUATION_DAYS = 60
_OPTIMIZER_MODES = {"profitability", "suitability", "robustness"}
_RUN_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_SYMBOL_RE = re.compile(r"^[A-Za-z0-9.^=_-]{1,20}$")


def sanitize_optimizer_source(raw: Any) -> Optional[Dict[str, Any]]:
    """Whitelisted provenance of a Generator config transferred from a Labeling Optimizer cell."""
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("sourceOptimizer must be an object")
    out: Dict[str, Any] = {}
    run_id = raw.get("run_id")
    if run_id is not None:
        if not isinstance(run_id, str) or not _RUN_ID_RE.match(run_id):
            raise ValueError("sourceOptimizer.run_id is invalid")
        out["run_id"] = run_id
    mode = raw.get("mode")
    if mode is not None:
        if mode not in _OPTIMIZER_MODES:
            raise ValueError("sourceOptimizer.mode is invalid")
        out["mode"] = mode
    symbol = raw.get("symbol")
    if symbol is not None:
        if not isinstance(symbol, str) or not _SYMBOL_RE.match(symbol):
            raise ValueError("sourceOptimizer.symbol is invalid")
        out["symbol"] = symbol.upper()
    for key, lo, hi in (("tp", 0.0, 1.0), ("sl", 0.0, 1.0)):
        if raw.get(key) is not None:
            v = raw[key]
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo < v < hi:
                raise ValueError(f"sourceOptimizer.{key} is out of range")
            out[key] = float(v)
    for key, lo, hi in (("h", 1, 1000), ("methodology_version", 1, 99)):
        if raw.get(key) is not None:
            v = raw[key]
            if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
                raise ValueError(f"sourceOptimizer.{key} is out of range")
            out[key] = int(v)
    for key in ("research_start", "research_end"):
        if raw.get(key) is not None:
            try:
                out[key] = date.fromisoformat(str(raw[key])[:10]).isoformat()
            except ValueError:
                raise ValueError(f"sourceOptimizer.{key} must be a YYYY-MM-DD date")
    return out or None


class TrainingChartGeneratorRequest(BaseModel):
    symbols: str
    chartsPerLabel: int
    useCandles: bool
    timeframe: str  # '1d', '1wk', '1mo'
    timespanUnit: str
    timespanCount: int
    horizonBars: int
    takeProfitFraction: float
    stopLossFraction: float
    imageDimension: int
    endOffset: int
    # How to handle the natural label imbalance (label 1 is usually rarer):
    #   "match_minority" -> trim the majority class down to the minority count (balanced 50/50)
    #   "keep_all"       -> keep every generated chart (more images, imbalanced)
    balanceMode: Optional[str] = "match_minority"
    # Optional UI context (stored in generator_config.json for the results page)
    volumeMode: Optional[str] = None
    referenceEndIso: Optional[str] = None
    trainingStartIso: Optional[str] = None
    # Provenance when the settings came from a Labeling Optimizer cell (see sanitize_optimizer_source)
    sourceOptimizer: Optional[Dict[str, Any]] = None
    # Shown in the library. Older clients omit it; an explicitly blank name is rejected.
    datasetName: Optional[str] = None
    # Fixed training period only: walk past the training start until the target is met
    # (never past the optimizer research start).
    extendHistory: bool = False
    experiment_folder_id: Optional[str] = None
    # Optional GEN-01 preflight snapshot recorded at submission time (planning provenance only).
    preflightSummary: Optional[Dict[str, Any]] = None

    @model_validator(mode="after")
    def _clean_source(self):
        self.sourceOptimizer = sanitize_optimizer_source(self.sourceOptimizer)
        return self

    @model_validator(mode="after")
    def _validate_fields(self):
        errors = generator_request_errors(self)
        if errors:
            raise ValueError("; ".join(f"{k}: {v}" for k, v in errors.items()))
        if self.datasetName is not None:
            self.datasetName = self.datasetName.strip()
        syms = [s.strip().upper() for s in self.symbols.split(",") if s.strip()]
        self.symbols = ",".join(dict.fromkeys(syms))
        return self


def generator_plan_params(config: Dict[str, Any]):
    """Planner boundaries for a Generator config (run and estimate use the same mapping)."""
    from dateutil.relativedelta import relativedelta as _rd
    from app.services import generator_plan as gplan

    tf = config.get("timeframe") or "1d"
    end = gplan.parse_day(config.get("referenceEndIso"))
    if end is None:
        step = {"1d": "days", "1wk": "weeks", "1mo": "months"}.get(tf, "days")
        end = date.today() - _rd(**{step: int(config.get("endOffset") or 0)})
    period = config.get("volumeMode") == "by_period"
    start = gplan.parse_day(config.get("trainingStartIso")) if period else None
    src = config.get("sourceOptimizer") or {}
    floor = gplan.parse_day(src.get("research_start")) if isinstance(src, dict) else None
    return gplan.PlanParams(
        timeframe=tf,
        lookback_unit=str(config.get("timespanUnit") or "months").lower(),
        lookback_count=int(config.get("timespanCount") or 1),
        horizon=int(config.get("horizonBars") or 1),
        tp=float(config.get("takeProfitFraction") or 0.0),
        sl=float(config.get("stopLossFraction") or 0.0),
        per_class=int(config.get("chartsPerLabel") or 0),
        end_date=end,
        start_date=start,
        floor_date=floor,
        extend=bool(config.get("extendHistory")) and period,
    )


_GEN_SYMBOL_RE = re.compile(r"^[A-Za-z0-9.^=_-]{1,20}$")
GEN_MAX_CHARTS_PER_LABEL = 20000
GEN_MAX_SYMBOLS = 50
GEN_MAX_NAME_LEN = 120


def generator_request_errors(req: "TrainingChartGeneratorRequest") -> Dict[str, str]:
    """Field → message for an invalid Generator request (same rules as the form)."""
    from app.services import generator_plan as gplan

    errors: Dict[str, str] = {}
    syms = [s.strip() for s in (req.symbols or "").split(",") if s.strip()]
    if not syms:
        errors["symbols"] = "Add at least one stock symbol."
    elif len(syms) > GEN_MAX_SYMBOLS:
        errors["symbols"] = f"Use at most {GEN_MAX_SYMBOLS} stock symbols."
    elif any(not _GEN_SYMBOL_RE.match(s) for s in syms):
        errors["symbols"] = "Stock symbols may only contain letters, digits and . ^ = _ -"
    if not (1 <= int(req.chartsPerLabel) <= GEN_MAX_CHARTS_PER_LABEL):
        errors["chartsPerLabel"] = f"Charts per class must be between 1 and {GEN_MAX_CHARTS_PER_LABEL:,}."
    if req.timeframe not in gplan.TIMEFRAMES:
        errors["timeframe"] = "Timeframe must be daily, weekly or monthly."
    if str(req.timespanUnit).lower() not in gplan.LOOKBACK_UNITS or int(req.timespanCount) < 1:
        errors["timespan"] = "Choose a chart history window."
    if not (1 <= int(req.horizonBars) <= 500):
        errors["horizonBars"] = "Horizon must be between 1 and 500 bars."
    if not (0 < float(req.takeProfitFraction) <= 1) or not math.isfinite(float(req.takeProfitFraction)):
        errors["takeProfit"] = "Take profit must be above 0 % and at most 100 %."
    if not (0 < float(req.stopLossFraction) < 1) or not math.isfinite(float(req.stopLossFraction)):
        errors["stopLoss"] = "Stop loss must be above 0 % and below 100 %."
    if not (64 <= int(req.imageDimension) <= 1024):
        errors["imageDimension"] = "Image size must be between 64 and 1024 pixels."
    if int(req.endOffset) < 0:
        errors["endOffset"] = "End offset cannot be negative."
    if req.balanceMode is not None and req.balanceMode not in gplan.BALANCE_MODES:
        errors["balanceMode"] = "Choose balanced or keep all."
    if req.volumeMode not in (None, "by_charts", "by_period"):
        errors["volumeMode"] = "Unknown dataset size mode."
    end = start = None
    try:
        end = gplan.parse_day(req.referenceEndIso)
    except ValueError:
        errors["referenceEnd"] = "Dataset end must be a valid date."
    try:
        start = gplan.parse_day(req.trainingStartIso)
    except ValueError:
        errors["trainingStart"] = "Training start must be a valid date."
    if end is not None and end > date.today():
        errors["referenceEnd"] = "Dataset end cannot be in the future."
    if req.volumeMode == "by_period":
        if start is None and "trainingStart" not in errors:
            errors["trainingStart"] = "Training start is required for a fixed training period."
        elif start is not None and end is not None and start >= end:
            errors["trainingStart"] = "Training start must be before the dataset end."
    if req.datasetName is not None:
        name = req.datasetName.strip()
        if not name:
            errors["datasetName"] = "Dataset name is required."
        elif len(name) > GEN_MAX_NAME_LEN:
            errors["datasetName"] = f"Dataset name must be at most {GEN_MAX_NAME_LEN} characters."
    return errors

class ChartPreviewRequest(BaseModel):
    """Config for a single live-preview chart (Step 3 of the generator)."""

    symbols: str
    useCandles: bool = True
    timeframe: str = "1d"  # '1d', '1wk', '1mo'
    timespanUnit: str = "months"
    timespanCount: int = 6
    horizonBars: int = 7
    takeProfitFraction: float = 0.02
    stopLossFraction: float = 0.01
    imageDimension: int = 224  # square PNG size — must match generation
    # Anchor: where the previewed example sits on the calendar.
    volumeMode: Optional[str] = None  # "by_period" | "by_charts"
    trainingStartIso: Optional[str] = None
    referenceEndIso: Optional[str] = None


class RunResponse(BaseModel):
    run_id: str
    """Optional organisation outcome; computation success does not depend on this."""
    experiment_assignment: Optional[Dict[str, Any]] = None

class BacktestRunRequest(BaseModel):
    """Model reference: trainer_run_id (internal trained model), model_id (upload registry id),
    or model_path (resolved by server). Optional research_epoch materialises a research checkpoint."""

    model_path: Optional[str] = None
    model_id: Optional[str] = None
    trainer_run_id: Optional[str] = None
    research_epoch: Optional[int] = None
    research_criterion: Optional[str] = None
    dataset_path: str
    sample_size: Union[str, int] = "all"
    confidence_threshold: float = 0.5
    tp_pct: float = 2.0
    sl_pct: float = 2.0
    img_size: int = 224
    starting_capital: float = 10000.0
    position_size_pct: float = 10.0
    commission_pct: float = 0.1
    slippage_pct: float = 0.05
    max_drawdown_pct: float = 20.0
    max_trades_per_day: int = 10
    # v2 (price-based simulation) only
    engine: str = "auto"  # "auto" | "v1" | "v2"
    threshold_mode: str = "fixed"  # "fixed" | "validation"
    max_exposure_pct: float = 100.0
    max_concurrent_positions: int = 10
    position_policy: str = "single_position_per_symbol"  # "single_position_per_symbol" | "multiple_positions_per_symbol"
    max_positions_per_symbol: Optional[int] = None
    embargo_bars: int = 0
    allow_reuse_override: bool = False
    experiment_folder_id: Optional[str] = None

    @model_validator(mode="after")
    def _require_model_ref(self) -> "BacktestRunRequest":
        if not self.model_path and not self.model_id and not self.trainer_run_id:
            raise ValueError("Either trainer_run_id, model_id or model_path is required")
        if self.research_epoch is not None and not self.trainer_run_id:
            raise ValueError("research_epoch requires trainer_run_id")
        if self.engine not in ("auto", "v1", "v2"):
            raise ValueError("engine must be auto, v1 or v2")
        if self.threshold_mode not in ("fixed", "validation"):
            raise ValueError("threshold_mode must be fixed or validation")
        if self.position_policy not in ("single_position_per_symbol", "multiple_positions_per_symbol"):
            raise ValueError("position_policy must be single_position_per_symbol or multiple_positions_per_symbol")
        if self.max_positions_per_symbol is not None and self.max_positions_per_symbol < 1:
            raise ValueError("max_positions_per_symbol must be >= 1 when set")
        return self

class BacktestStatusResponse(BaseModel):
    status: str  # "queued", "running", "succeeded", "failed", "cancelled", "interrupted"
    progress: float  # 0.0 to 1.0
    message: str
    log_tail: str
    result_ready: bool
    api_version: int = 2
    engine: Optional[str] = None
    methodology: Optional[Dict[str, Any]] = None
    terminal: bool = False
    started_at: Optional[float] = None
    updated_at: Optional[float] = None
    stage: Optional[str] = None
    units_done: Optional[int] = None
    units_total: Optional[int] = None
    experiment_folder_id: Optional[str] = None
    config: Optional[Dict[str, Any]] = None
    dataset_meta: Optional[Dict[str, Any]] = None

class BacktestResultResponse(BaseModel):
    kpis: Dict[str, Any]
    charts: Dict[str, str]
    trades: List[Dict[str, Any]]
    summary: Dict[str, Any]
    config: Optional[Dict[str, Any]] = None
    timestamp: Optional[str] = None
    chart_events: Optional[List[Dict[str, Any]]] = None
    series: Optional[Dict[str, Any]] = None
    benchmark: Optional[Dict[str, Any]] = None
    classification_metrics: Optional[Dict[str, Any]] = None

class ProgressResponse(BaseModel):
    phase: str
    percent: float
    elapsed_s: float
    step: Optional[int] = None
    total_steps: Optional[int] = None
    error_message: Optional[str] = None

class DatasetStats(BaseModel):
    total_charts: Optional[int] = None
    symbols_count: Optional[int] = None
    timeframe: Optional[str] = None
    chart_type: Optional[str] = None
    # Per-class counts in the final dataset ({"0": n0, "1": n1}).
    label_counts: Optional[Dict[str, int]] = None
    # Requested charts per label (before balancing / history limits).
    charts_per_label_requested: Optional[int] = None
    # "match_minority" or "keep_all".
    balance_mode: Optional[str] = None
    # True when both classes ended up equal in the final dataset.
    balanced: Optional[bool] = None
    # How many majority-class charts were dropped to balance the dataset.
    removed_for_balance: Optional[int] = None

# Trainer models
class TrainerRequest(BaseModel):
    use_standard_config: bool = True
    folder_name: Optional[str] = None  # Legacy support
    dataset_id: Optional[str] = None   # New preferred way
    model_name: str
    image_height: Optional[int] = None
    image_width: Optional[int] = None
    batch_size: Optional[int] = None
    epochs: Optional[int] = None
    val_split: Optional[float] = None
    random_seed: Optional[int] = None
    # Chart-generator run the training dataset came from (enables model→dataset metadata linkage)
    generator_run_id: Optional[str] = None
    # Opt-in research options (runners/trainer_runner.py). None keeps the original behaviour:
    # convolve-cnn-v1, random split, PNG-folder input.
    architecture: Optional[str] = None
    validation_method: Optional[str] = None
    embargo_days: Optional[int] = None
    input_pipeline: Optional[str] = None
    # "gpu" only when a GPU pool is configured (TRAINER_GPU_EXECUTION). Training stays float32.
    accelerator: Optional[str] = None
    # Trainer 2.0 options (runners/trainer_options.py validates them; absent keys mean defaults).
    test_fraction: Optional[float] = None
    evaluate_test: Optional[bool] = None
    purge_chart_windows: Optional[bool] = None
    embargo_bars: Optional[int] = None
    label_horizon_bars: Optional[int] = None
    label_timeframe: Optional[str] = None
    # internal = chronological/random split of the training set; external_dataset = separate val stream.
    validation_source: Optional[str] = None
    validation_dataset_id: Optional[str] = None
    optimizer: Optional[Dict[str, Any]] = None
    lr_schedule: Optional[Dict[str, Any]] = None
    regularization: Optional[Dict[str, Any]] = None
    early_stopping: Optional[Dict[str, Any]] = None
    training_methodology: Optional[str] = None  # ml | economic (Phase 5)
    research_retention: Optional[str] = None  # standard | research_efficient | research_full (Phase 6)
    research_criteria: Optional[List[str]] = None
    selection_metric: Optional[str] = None
    prediction_threshold: Optional[float] = None
    economic_costs: Optional[Dict[str, Any]] = None
    execution: Optional[Dict[str, Any]] = None  # VTR SimConfig fields
    class_weighting: Optional[str] = None
    augmentation: Optional[List[str]] = None
    transfer: Optional[Dict[str, Any]] = None
    # Improve-model experiment (app/services/experiments.py); the server replaces it with the stored record.
    experiment: Optional[Dict[str, Any]] = None
    # Phase 4 research workspace folder (experiment_folders); distinct from Improve ``experiment``.
    experiment_folder_id: Optional[str] = None


class SplitPreviewRequest(BaseModel):
    dataset_id: str
    generator_run_id: Optional[str] = None
    validation_method: Optional[str] = None
    validation_source: Optional[str] = None
    validation_dataset_id: Optional[str] = None
    val_split: Optional[float] = None
    test_fraction: Optional[float] = None
    random_seed: Optional[int] = None
    purge_chart_windows: Optional[bool] = None
    embargo_bars: Optional[int] = None
    label_horizon_bars: Optional[int] = None
    label_timeframe: Optional[str] = None

class TrainerProgressResponse(BaseModel):
    status: str  # ready, running, done, failed
    progress: Dict[str, Any]
    last_metrics: Optional[Dict[str, Any]] = None
    history_preview: Optional[List[Dict[str, Any]]] = None
    artifact_paths: Optional[List[str]] = None
    # Full session view (identity, dataset, config, timing, full history). See services/trainer_session.py.
    session: Optional[Dict[str, Any]] = None

class TrainerSummary(BaseModel):
    model_name: str
    config: Dict[str, Any]
    train_samples: int
    val_samples: int
    image_size: List[int]
    batch_size: int
    epochs_trained: int
    best_epoch: Optional[int] = None
    final_metrics: Optional[Dict[str, Any]] = None
    completed_at: float

# Analysis models
class AnalysisRequest(BaseModel):
    img_path: Optional[str] = None
    white_mask_thresh: Optional[float] = 0.96

class AnalysisResponse(BaseModel):
    analysis_id: str


class AnalysisStandaloneRequest(BaseModel):
    """Model reference: model_id (uploaded .keras) or trainer_run_id (internal trained model)."""

    model_id: Optional[str] = None
    trainer_run_id: Optional[str] = None
    dataset_id: str
    experiment_folder_id: Optional[str] = None


class AnalysisStandaloneResponse(BaseModel):
    run_id: str
    analysis_id: str


class AnalysisStatusResponse(BaseModel):
    status: str  # ready, running, done, failed
    progress: Dict[str, Any]
    generated_files: Optional[List[str]] = None
    generated_json_files: Optional[List[str]] = None
    manifest_file: Optional[str] = None
    artifact_metadata: Optional[List[Dict[str, Any]]] = None
    error_message: Optional[str] = None

# Dataset upload models
class DatasetUploadResponse(BaseModel):
    dataset_id: str
    extracted_path: str
    summary: Dict[str, Any]

class DatasetSummary(BaseModel):
    dataset_id: str
    extracted_path: str
    total_images: int
    label_distribution: Dict[str, int]
    example_filenames: List[str]
    created_at: float

# Global run management
class GlobalRun(BaseModel):
    id: str
    tool: str  # "labeling-optimizer", "training-chart-generator", "trainer", "analysis", "backtester", "testdata"
    status: str  # queued | running | succeeded | failed | cancelled | interrupted
    progress: float = 0.0  # 0.0 to 1.0
    stage: str = ""
    message: str = ""
    created_at: float
    updated_at: float
    route: Optional[str] = None  # Frontend route to view this run
    parent_run_id: Optional[str] = None  # For trainer-linked analysis; null for standalone analysis
    # CNN analysis: trainer folder id + analysis sub-id (for recovery / API paths)
    trainer_run_id: Optional[str] = None
    analysis_id: Optional[str] = None
    download_zip_url: Optional[str] = None  # optional hint for list UI
    user_id: Optional[str] = None
    # Mutable overlay; immutable id stays ``id``. Also mirrored into run_manifest.json locally.
    display_name: Optional[str] = None


def _suggest_download_zip_url(
    tool: str,
    run_id: str,
    trainer_run_id: Optional[str],
    analysis_id: Optional[str],
) -> Optional[str]:
    if tool == "training-chart-generator":
        return f"/api/training-chart-generator/download/{run_id}"
    if tool == "backtester":
        return f"/runs/backtester/{run_id}/download.zip"
    if tool == "testdata":
        return f"/runs/testdata/{run_id}/download.zip"
    if tool == "analysis" and trainer_run_id and analysis_id:
        return f"/trainer/runs/{trainer_run_id}/analysis/{analysis_id}/download"
    return None


def _persist_run_manifest_disk(run: GlobalRun) -> None:
    """Write run_manifest.json under backend/runs/<registry_id>/. Does not modify generated artifacts."""
    manifest_dir = get_run_dir(run.id)
    os.makedirs(manifest_dir, exist_ok=True)
    payload: Dict[str, Any] = {
        "id": run.id,
        "tool": run.tool,
        "status": run.status,
        "progress": run.progress,
        "stage": run.stage,
        "message": run.message,
        "created_at": run.created_at,
        "updated_at": run.updated_at,
        "route": run.route,
        "parent_run_id": run.parent_run_id,
        "trainer_run_id": run.trainer_run_id,
        "analysis_id": run.analysis_id,
        "download_zip_url": run.download_zip_url,
        "user_id": run.user_id,
        "display_name": run.display_name,
    }
    try:
        with open(os.path.join(manifest_dir, "run_manifest.json"), "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
    except (OSError, TypeError):
        pass


def _progress_phase_to_run_fields(phase: Optional[str], err: Optional[str]) -> tuple[str, str, str]:
    """Map progress.json-style phase to (status, stage, message)."""
    p = (phase or "").lower()
    if p in ("done", "completed", "succeeded", "success"):
        return "succeeded", phase or "done", "Completed"
    if p in ("error", "failed"):
        return "failed", phase or "error", (err or "Failed")[:500]
    if p in ("cancelled", "canceled"):
        return "cancelled", phase or "cancelled", err or "Cancelled"
    if p in ("queued",):
        return "queued", phase or "queued", err or "Queued"
    return "running", phase or "running", err or (phase or "Running")


def _infer_tool_from_run_dir(dirname: str, run_path: str) -> Optional[str]:
    """Best-effort tool guess for legacy folders without run_manifest.json."""
    if os.path.isfile(os.path.join(run_path, "optimizer_config.json")):
        return "labeling-optimizer"
    zip_name = f"training-dataset-{dirname}.zip"
    if os.path.isfile(os.path.join(run_path, zip_name)):
        return "training-chart-generator"
    try:
        for fn in os.listdir(run_path):
            if fn.endswith((".keras", ".h5", ".pkl", ".joblib")):
                return "trainer"
    except OSError:
        pass
    if os.path.isdir(os.path.join(run_path, "analysis")):
        return "trainer"
    return None


def _global_run_from_manifest_dict(m: Dict[str, Any]) -> GlobalRun:
    dn = m.get("display_name")
    return GlobalRun(
        id=str(m["id"]),
        tool=str(m["tool"]),
        status=str(m.get("status", "running")),
        progress=float(m.get("progress", 0.0) or 0.0),
        stage=str(m.get("stage", "") or ""),
        message=str(m.get("message", "") or ""),
        created_at=float(m.get("created_at", 0) or 0),
        updated_at=float(m.get("updated_at", 0) or 0),
        route=m.get("route"),
        parent_run_id=m.get("parent_run_id"),
        trainer_run_id=m.get("trainer_run_id"),
        analysis_id=m.get("analysis_id"),
        download_zip_url=m.get("download_zip_url")
        or _suggest_download_zip_url(
            str(m["tool"]),
            str(m["id"]),
            m.get("trainer_run_id"),
            m.get("analysis_id"),
        ),
        user_id=str(m["user_id"]) if m.get("user_id") else None,
        display_name=(str(dn).strip() or None) if dn is not None else None,
    )


def _merge_manifest_with_progress_json(run_path: str, base: GlobalRun) -> GlobalRun:
    pf = os.path.join(run_path, "progress.json")
    if not os.path.isfile(pf):
        return base
    try:
        with open(pf, "r", encoding="utf-8") as f:
            pr = json.load(f)
    except (json.JSONDecodeError, OSError):
        return base
    phase = pr.get("phase")
    err = pr.get("error_message")
    st, stage, msg = _progress_phase_to_run_fields(phase, err)
    pct = float(pr.get("percent") or 0.0)
    prog = pct / 100.0 if pct > 1.0 else pct
    try:
        mt = os.path.getmtime(pf)
    except OSError:
        mt = base.updated_at
    upd = max(base.updated_at, float(mt))
    return GlobalRun(
        id=base.id,
        tool=base.tool,
        status=st,
        progress=max(base.progress, prog),
        stage=stage,
        message=msg,
        created_at=base.created_at,
        updated_at=upd,
        route=base.route,
        parent_run_id=base.parent_run_id,
        trainer_run_id=base.trainer_run_id,
        analysis_id=base.analysis_id,
        download_zip_url=_suggest_download_zip_url(
            base.tool, base.id, base.trainer_run_id, base.analysis_id
        ),
        user_id=base.user_id,
    )


# A run whose manifest/progress says "running" but which has had no updates for this long,
# and which is not present in the in-memory registry, is treated as no-longer-active.
STALE_RUN_SECONDS = 30 * 60


def _trainer_completion_mtime(run_path: str) -> Optional[float]:
    """Newest artifact mtime when a trainer run dir shows completion (model + summary/history), else None."""
    try:
        entries = os.listdir(run_path)
    except OSError:
        return None
    has_model = any(
        fn.endswith((".keras", ".h5", ".pkl", ".joblib"))
        for fn in entries
        if os.path.isfile(os.path.join(run_path, fn))
    )
    if not has_model:
        return None
    summ = os.path.join(run_path, "summary.json")
    hist = os.path.join(run_path, "history.json")
    if not (os.path.isfile(summ) or os.path.isfile(hist)):
        return None
    mts: List[float] = []
    for f in (summ, hist, run_path):
        try:
            mts.append(os.path.getmtime(f))
        except OSError:
            pass
    return max(mts) if mts else None


def _reconcile_stale_running(run: GlobalRun, run_path: str) -> GlobalRun:
    """Recover a terminal status for a disk run that claims to be running but isn't.

    Safe because ``discover_runs_merged_from_disk_and_memory`` lets the in-memory registry
    win on conflicts — genuinely-active runs override whatever we infer here.
    """
    if run.status not in ("running", "queued"):
        return run
    if run.tool == "trainer":
        mt = _trainer_completion_mtime(run_path)
        if mt is not None:
            return run.model_copy(
                update={
                    "status": "succeeded",
                    "progress": 1.0,
                    "stage": "completed",
                    "message": "Training completed (recovered from disk)",
                    "updated_at": max(run.updated_at, mt),
                }
            )
    # No completion evidence and no recent activity ⇒ the process is gone (e.g. server restart).
    if (time.time() - (run.updated_at or 0)) > STALE_RUN_SECONDS:
        return run.model_copy(
            update={
                "status": "failed",
                "stage": "stale",
                "message": run.message or "Run is no longer active (interrupted).",
            }
        )
    return run


def _global_run_from_analysis_disk(
    registry_id: str,
    manifest: Dict[str, Any],
    run_path: str,
) -> GlobalRun:
    base = _global_run_from_manifest_dict(manifest)
    tr = manifest.get("trainer_run_id")
    aid = manifest.get("analysis_id")
    if not tr or not aid:
        return _merge_manifest_with_progress_json(run_path, base)
    tdir = get_run_dir(str(tr))
    if not os.path.isdir(tdir):
        return _merge_manifest_with_progress_json(run_path, base)
    delivery = os.path.join(tdir, "analysis", str(aid), "delivery_summary.json")
    upd = base.updated_at
    try:
        if os.path.isfile(delivery):
            upd = max(upd, os.path.getmtime(delivery))
            return GlobalRun(
                id=base.id,
                tool=base.tool,
                status="succeeded",
                progress=1.0,
                stage="done",
                message="Analysis completed",
                created_at=base.created_at,
                updated_at=upd,
                route=base.route,
                parent_run_id=base.parent_run_id,
                trainer_run_id=str(tr),
                analysis_id=str(aid),
                download_zip_url=_suggest_download_zip_url("analysis", base.id, str(tr), str(aid)),
                user_id=base.user_id,
            )
    except OSError:
        pass
    # running / partial
    analysis_dir = os.path.join(tdir, "analysis", str(aid))
    try:
        if os.path.isdir(analysis_dir):
            upd = max(upd, os.path.getmtime(analysis_dir))
    except OSError:
        pass
    return GlobalRun(
        id=base.id,
        tool=base.tool,
        status="running",
        progress=base.progress if base.progress > 0 else 0.1,
        stage=base.stage or "running",
        message=base.message or "Analysis in progress",
        created_at=base.created_at,
        updated_at=max(base.updated_at, upd),
        route=base.route,
        parent_run_id=base.parent_run_id,
        trainer_run_id=str(tr),
        analysis_id=str(aid),
        download_zip_url=_suggest_download_zip_url("analysis", base.id, str(tr), str(aid)),
        user_id=base.user_id,
    )


def _discover_run_from_main_folder(dirname: str, run_path: str) -> Optional[GlobalRun]:
    mf = os.path.join(run_path, "run_manifest.json")
    if os.path.isfile(mf):
        try:
            with open(mf, "r", encoding="utf-8") as f:
                manifest = json.load(f)
        except (json.JSONDecodeError, OSError):
            manifest = None
        if manifest and isinstance(manifest, dict):
            if manifest.get("tool") == "analysis" and manifest.get("trainer_run_id") and manifest.get("analysis_id"):
                return _reconcile_stale_running(
                    _global_run_from_analysis_disk(dirname, manifest, run_path), run_path
                )
            base = _global_run_from_manifest_dict(manifest)
            merged = _merge_manifest_with_progress_json(run_path, base)
            return _reconcile_stale_running(merged, run_path)
    # Legacy: no manifest
    if not os.path.isfile(os.path.join(run_path, "progress.json")):
        tool_guess = _infer_tool_from_run_dir(dirname, run_path)
        if tool_guess == "trainer":
            # Trainer often has no progress.json; infer from artifacts
            has_model = any(
                fn.endswith((".keras", ".h5", ".pkl", ".joblib"))
                for fn in os.listdir(run_path)
                if os.path.isfile(os.path.join(run_path, fn))
            )
            hist = os.path.join(run_path, "history.json")
            if has_model and os.path.isfile(hist):
                try:
                    mt = max(os.path.getmtime(hist), os.path.getmtime(run_path))
                except OSError:
                    mt = time.time()
                return GlobalRun(
                    id=dirname,
                    tool="trainer",
                    status="succeeded",
                    progress=1.0,
                    stage="completed",
                    message="Training completed (recovered from disk)",
                    created_at=float(mt),
                    updated_at=float(mt),
                    route=f"/tools/trainer/runs/{dirname}",
                    download_zip_url=None,
                )
        return None
    tool_guess = _infer_tool_from_run_dir(dirname, run_path) or "training-chart-generator"
    # Legacy runs (no manifest): use real file mtimes, NOT time.time() — otherwise old
    # runs permanently sort as "just updated" and win every latest-run selection.
    try:
        ts = os.path.getmtime(os.path.join(run_path, "progress.json"))
    except OSError:
        try:
            ts = os.path.getmtime(run_path)
        except OSError:
            ts = time.time()
    base = GlobalRun(
        id=dirname,
        tool=tool_guess,
        status="running",
        progress=0.0,
        stage="",
        message="",
        created_at=ts,
        updated_at=ts,
        route=None,
        download_zip_url=_suggest_download_zip_url(tool_guess, dirname, None, None),
    )
    merged = _merge_manifest_with_progress_json(run_path, base)
    if tool_guess == "labeling-optimizer":
        # Frontend routes are /run/:id (live) and /results/:id (done) — never /runs/
        lo_route = (
            f"/products/labeling-optimizer/results/{dirname}"
            if merged.status in ("succeeded", "failed")
            else f"/products/labeling-optimizer/run/{dirname}"
        )
        # Rewrite legacy plural /runs/ paths stored on disk / older clients
        legacy = (merged.route or "").startswith("/products/labeling-optimizer/runs/")
        merged = merged.model_copy(
            update={"route": lo_route if (not merged.route or legacy) else merged.route}
        )
    elif tool_guess == "training-chart-generator":
        merged = merged.model_copy(
            update={"route": merged.route or f"/tools/generator/runs/{dirname}"}
        )
    elif tool_guess == "trainer":
        merged = merged.model_copy(update={"route": merged.route or f"/tools/trainer/runs/{dirname}"})
    return _reconcile_stale_running(merged, run_path)


def _discover_backtest_runs_from_disk() -> Dict[str, GlobalRun]:
    out: Dict[str, GlobalRun] = {}
    for rid, child, owner in iter_backtest_dirs():
        info_file = child / "run_info.json"
        if not info_file.is_file():
            continue
        try:
            with open(info_file, "r", encoding="utf-8") as f:
                info = json.load(f)
        except (json.JSONDecodeError, OSError):
            continue
        st = str(info.get("status", "running"))
        if st == "succeeded":
            api_status = "succeeded"
        elif st == "failed":
            api_status = "failed"
        elif st in ("cancelled", "canceled"):
            api_status = "cancelled"
        elif st == "interrupted":
            api_status = "interrupted"
        elif st in ("queued",):
            api_status = "queued"
        else:
            # Completed results on disk win over a stale in-progress marker after API restart.
            if (child / "output" / "backtest_results.json").is_file() or (
                child / "backtest_output" / "backtest_results.json"
            ).is_file():
                api_status = "succeeded"
                st = "succeeded"
            else:
                api_status = "running"
        prog = float(info.get("progress", 0.0) or 0.0)
        msg = str(info.get("message", "") or "")
        started = float(info.get("started_at", 0) or 0)
        updated = float(info.get("updated_at", started) or started)
        uid = str(info["user_id"]) if info.get("user_id") else owner
        dn = info.get("display_name")
        out[rid] = GlobalRun(
            id=rid,
            tool="backtester",
            status=api_status,
            progress=1.0 if api_status == "succeeded" else prog,
            stage=st,
            message=msg,
            created_at=started or updated,
            updated_at=updated or started,
            route=f"/tools/backtester/runs/{rid}",
            download_zip_url=None,
            user_id=uid,
            display_name=(str(dn).strip() or None) if dn is not None else None,
        )
    return out


def _global_run_from_persisted(state: Dict[str, Any]) -> GlobalRun:
    return GlobalRun(
        id=state["id"],
        tool=state["tool"] or "unknown",
        status=state["status"] or "running",
        progress=float(state.get("progress") or 0.0),
        stage=state.get("stage") or "",
        message=state.get("message") or "",
        created_at=float(state.get("created_at") or state.get("updated_at") or 0.0),
        updated_at=float(state.get("updated_at") or state.get("created_at") or 0.0),
        route=state.get("route"),
        parent_run_id=state.get("parent_run_id"),
        trainer_run_id=state.get("trainer_run_id"),
        analysis_id=state.get("analysis_id"),
        download_zip_url=state.get("artifact_ref"),
        user_id=state.get("user_id"),
    )


def discover_runs_merged_from_disk_and_memory(limit: int, user_id: Optional[str] = None) -> List[GlobalRun]:
    """Merge disk, memory, and pipeline_runs. Live memory wins. Otherwise the DB status wins when it is terminal."""
    merged: Dict[str, GlobalRun] = {}
    try:
        for rid, path, owner in iter_run_dirs():
            gr = _discover_run_from_main_folder(rid, str(path))
            if gr:
                if owner and not gr.user_id:
                    gr = gr.model_copy(update={"user_id": owner})
                merged[gr.id] = gr
    except OSError:
        pass
    merged.update(_discover_backtest_runs_from_disk())
    scope = user_id if AUTH_REQUIRED and user_id else None
    for state in list_pipeline_run_states(scope, limit=max(limit, 500)):
        mem_run = all_runs.get(state["id"])
        db_terminal = state["status"] in TERMINAL_RUN_STATUSES
        if mem_run is not None:
            # Never let a stale in-memory "running"/"queued" entry hide a terminal DB state
            # (e.g. realtime backtester or out-of-process worker runs).
            if db_terminal and mem_run.status not in TERMINAL_RUN_STATUSES:
                persisted = _global_run_from_persisted(state)
                if mem_run.display_name and not persisted.display_name:
                    persisted = persisted.model_copy(update={"display_name": mem_run.display_name})
                all_runs[state["id"]] = persisted
                merged[state["id"]] = persisted
            continue
        persisted = _global_run_from_persisted(state)
        existing = merged.get(state["id"])
        if existing is None:
            merged[state["id"]] = persisted
            continue
        # Local disk evidence of success outranks a stale interrupted DB row (common after
        # API restart when older runners did not terminalize pipeline_runs).
        if (
            APP_PROFILE == "local"
            and existing.status == "succeeded"
            and state["status"] == "interrupted"
        ):
            if not existing.display_name and persisted.display_name:
                merged[state["id"]] = existing.model_copy(update={"display_name": persisted.display_name})
            continue
        disk_terminal = existing.status in TERMINAL_RUN_STATUSES
        if db_terminal or not disk_terminal or _state_is_remote_job(state):
            # Preserve a disk display_name when the DB row has none.
            if existing.display_name and not persisted.display_name:
                persisted = persisted.model_copy(update={"display_name": existing.display_name})
            merged[state["id"]] = persisted
    for rid, run in list(all_runs.items()):
        existing = merged.get(rid)
        if existing is not None and existing.status in TERMINAL_RUN_STATUSES and run.status not in TERMINAL_RUN_STATUSES:
            # Terminal disk/DB evidence always wins over a stale in-memory non-terminal entry.
            if run.display_name and not existing.display_name:
                existing = existing.model_copy(update={"display_name": run.display_name})
            all_runs[rid] = existing
            merged[rid] = existing
        else:
            merged[rid] = run
    rows = sorted(merged.values(), key=lambda r: r.updated_at, reverse=True)
    if AUTH_REQUIRED and user_id:
        from app.paths import canonical_user_id, is_user_uuid

        if is_user_uuid(user_id):
            want = canonical_user_id(user_id)
            rows = [
                r
                for r in rows
                if r.user_id and is_user_uuid(r.user_id) and canonical_user_id(r.user_id) == want
            ]
        else:
            rows = [r for r in rows if r.user_id == user_id]
    return rows[:limit]


def try_resolve_run_from_disk(run_id: str) -> Optional[GlobalRun]:
    """Single-run resolution: never let a stale in-memory running entry shadow terminal DB/disk state."""
    mem = all_runs.get(run_id)
    if mem is not None and mem.status in TERMINAL_RUN_STATUSES:
        return mem
    disk_run: Optional[GlobalRun] = None
    p = get_run_dir(run_id)
    if os.path.isdir(p):
        disk_run = _discover_run_from_main_folder(run_id, p)
    if disk_run is None:
        disk_run = _discover_backtest_runs_from_disk().get(run_id)
    state = fetch_pipeline_run_state(run_id)
    resolved: Optional[GlobalRun] = None
    if state is None:
        resolved = disk_run
    else:
        persisted = _global_run_from_persisted(state)
        if disk_run is None:
            resolved = persisted
        elif (
            state["status"] in TERMINAL_RUN_STATUSES
            or disk_run.status not in TERMINAL_RUN_STATUSES
            or _state_is_remote_job(state)
        ):
            resolved = persisted
        else:
            resolved = disk_run
    if mem is not None:
        if resolved is not None and (
            resolved.status in TERMINAL_RUN_STATUSES
            or (resolved.tool == "backtester" and resolved.progress > mem.progress)
        ):
            if mem.display_name and not resolved.display_name:
                resolved = resolved.model_copy(update={"display_name": mem.display_name})
            all_runs[run_id] = resolved
            return resolved
        return mem
    return resolved


def _state_is_remote_job(state: Dict[str, Any]) -> bool:
    """A training job writes only to the database; this API's disk cannot tell if it is alive."""
    return str(state.get("worker_id") or "").startswith("job/")


# Backtester models
class BacktesterStartRequest(BaseModel):
    model_path: Optional[str] = None
    model_id: Optional[str] = None
    dataset_id: Optional[str] = None
    chart_folder: Optional[str] = None
    sample_size: Union[str, int] = "all"
    confidence_threshold: float = 0.5
    tp_pct: float = 2.0
    sl_pct: float = 2.0
    img_size: int = 224
    # Trading parameters
    starting_capital: float = 10000.0
    position_size_pct: float = 10.0  # Percentage of capital per trade
    commission_pct: float = 0.1  # Commission per trade as percentage
    slippage_pct: float = 0.05  # Slippage as percentage
    # Risk management
    max_drawdown_pct: float = 20.0  # Max drawdown before stopping
    max_trades_per_day: int = 10  # Maximum trades per simulated day
    experiment_folder_id: Optional[str] = None

class BacktesterStatusResponse(BaseModel):
    status: str
    progress: float
    stage: str
    message: str
    live_metrics: Optional[Dict[str, Any]] = None

class BacktesterResultResponse(BaseModel):
    kpis: Dict[str, Any]
    charts: Dict[str, str]  # chart_name -> url
    download_zip_url: str
    csv_urls: Optional[Dict[str, str]] = None
    summary_url: Optional[str] = None

# Test Data Generator models
class TestDataGeneratorRequest(BaseModel):
    symbols: str
    dataset_name: str
    use_candles: bool = True
    timeframe: str = "1d"
    span_unit: str = "months"
    span_units_count: int = 6
    future_horizon_bars: int = 7
    tp_frac: float = 0.02
    sl_frac: float = 0.01
    img_dim: int = 224
    period_length_units: int = 30
    end_offset_units: int = 0
    use_sma: bool = False
    sma_length: int = 20
    training_period_start: Optional[str] = None
    training_period_end: Optional[str] = None
    test_period_start: Optional[str] = None
    test_period_end: Optional[str] = None
    # Optional linkage when generated as a "fitting" test set for a model / training run
    model_id: Optional[str] = None
    training_run_id: Optional[str] = None
    generator_run_id: Optional[str] = None
    experiment_folder_id: Optional[str] = None

class TestDataGeneratorStatusResponse(BaseModel):
    status: str
    progress: float
    stage: str
    message: str
    live_metrics: Optional[Dict[str, Any]] = None

class TestDataGeneratorResultResponse(BaseModel):
    dataset_id: str
    download_zip_url: str
    dataset_name: Optional[str] = None
    summary: Dict[str, Any]
    experiment_assignment: Optional[Dict[str, Any]] = None

def _count_dataset_images(images_dir: Union[str, Path, None]) -> Optional[int]:
    """Number of chart images under ``images_dir`` (pricing input); None when unreadable."""
    if not images_dir or not os.path.isdir(images_dir):
        return None
    exts = (".png", ".jpg", ".jpeg", ".webp")
    try:
        return sum(1 for _root, _dirs, files in os.walk(images_dir) for f in files if f.lower().endswith(exts))
    except OSError:
        return None


def register_run(
    run_id: str,
    tool: str,
    route: Optional[str] = None,
    parent_run_id: Optional[str] = None,
    *,
    trainer_run_id: Optional[str] = None,
    analysis_id: Optional[str] = None,
    user_id: Optional[str] = None,
    status: str = "running",
    charge: bool = True,
    price: Optional[Any] = None,
    http_request: Optional[Request] = None,
    params: Optional[Dict[str, Any]] = None,
) -> None:
    """Register a new run in the global registry and persist a lightweight manifest on disk.

    The ownership row (and, when credits are enforced, the run's charge) is written first,
    so a refused run leaves no registry entry or manifest behind. ``price`` is the
    server-computed ``app.pricing.Quote`` for this configuration; ``http_request`` supplies
    the optional ``X-Expected-Credits`` and ``Idempotency-Key`` headers.
    """
    from app.billing import BillingError
    from app.services.credits import (
        DuplicateSubmission,
        InsufficientCredits,
        OperationPayloadMismatch,
        PriceChanged,
        billing_enabled,
    )

    extra = {}
    if trainer_run_id:
        extra["trainer_run_id"] = trainer_run_id
    if analysis_id:
        extra["analysis_id"] = analysis_id
    if price is not None and charge:
        extra["pricing"] = price.record()
    expected_cost: Optional[int] = None
    request_key: Optional[str] = None
    if http_request is not None:
        raw_expected = http_request.headers.get("x-expected-credits")
        if raw_expected and raw_expected.strip().lstrip("-").isdigit():
            expected_cost = int(raw_expected)
        request_key = (http_request.headers.get("idempotency-key") or "").strip() or None
    download_zip_url = _suggest_download_zip_url(tool, run_id, trainer_run_id, analysis_id)
    from app.services import feedback as feedback_service
    from app.services import market_data_access

    market_data_access.check(user_id, tool)
    feedback_service.check_gate(user_id, tool)
    try:
        research_jobs.check_daily_limit(user_id, tool)
        if status == "running":
            research_jobs.check_inprocess_capacity(user_id, tool)
    except research_jobs.AdmissionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    try:
        record_pipeline_run(
            run_id,
            user_id,
            tool,
            status=status,
            route=route,
            parent_run_id=parent_run_id,
            extra=extra or None,
            progress=0.0,
            stage="starting",
            message="Initializing...",
            artifact_ref=download_zip_url,
            # Queued job-mode runs must not look like in-process workers; durable enqueue sets job/waiting.
            worker_id=(None if status == "queued" else (current_worker_id() if user_id else None)),
            charge=charge,
            price=price,
            expected_cost=expected_cost,
            request_key=request_key,
            params=params,
        )
    except BillingError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail()) from exc
    except PriceChanged as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "price_changed",
                "message": f"This configuration costs {exc.cost} credits, not the {exc.expected} shown. Review and confirm again.",
                "cost": exc.cost,
                "expected": exc.expected,
            },
        ) from exc
    except OperationPayloadMismatch as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "operation_payload_mismatch",
                "message": (
                    "Your browser sent a previous submission request with different settings. "
                    "Inspect the existing run first, or start this configuration intentionally as a new run. "
                    "The earlier run was left unchanged."
                ),
                "run_id": exc.run_id,
            },
        ) from exc
    except DuplicateSubmission as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "duplicate_submission",
                "message": (
                    "This run was already submitted and is being processed. "
                    "Inspect the existing run instead of submitting again."
                ),
                "run_id": exc.run_id,
            },
        ) from exc
    except InsufficientCredits as exc:
        detail: Dict[str, Any] = {
            "code": "insufficient_credits",
            "message": (
                f"This run needs {exc.cost} credits and your balance is {exc.balance}. "
                "See plans and usage for options."
            ),
            "cost": exc.cost,
            "balance": exc.balance,
            "plans_url": "/pricing",
            "usage_url": "/account?tab=usage",
        }
        if billing_enabled():
            from app.billing import catalog as billing_catalog

            detail["message"] = (
                f"This run needs {exc.cost} credits and your balance is {exc.balance}. "
                "Buy extra credits or wait for your next monthly allocation."
            )
            detail["packs"] = billing_catalog.load()["packs"]
            detail["buy_url"] = "/account?tab=plan#credits"
        raise HTTPException(status_code=402, detail=detail) from exc
    now = time.time()
    all_runs[run_id] = GlobalRun(
        id=run_id,
        tool=tool,
        status=status,
        progress=0.0,
        stage="starting",
        message="Initializing...",
        created_at=now,
        updated_at=now,
        route=route,
        parent_run_id=parent_run_id,
        trainer_run_id=trainer_run_id,
        analysis_id=analysis_id,
        download_zip_url=download_zip_url,
        user_id=user_id,
    )
    _persist_run_manifest_disk(all_runs[run_id])


def _assign_run_to_experiment_folder(
    user_id: Optional[str],
    run_id: str,
    *,
    experiment_folder_id: Optional[str] = None,
    inherit_from: Optional[List[tuple]] = None,
) -> Optional[Dict[str, Any]]:
    """Soft-link a new run into an experiment workspace when requested or unambiguous.

    Returns a small status dict for the client. Never raises into the run path —
    scientific completion must not depend on optional organisation.
    """
    intended = (experiment_folder_id or "").strip() or None
    try:
        from app.services import experiment_workspaces as exp_ws

        assigned = exp_ws.assign_new_run(
            user_id,
            run_id=run_id,
            experiment_folder_id=experiment_folder_id,
            inherit_from=inherit_from,
        )
        if assigned:
            return {"status": "ok", "experiment_folder_id": assigned, "intended_folder_id": intended or assigned}
        if intended:
            return {
                "status": "failed",
                "experiment_folder_id": None,
                "intended_folder_id": intended,
                "message": (
                    "Computation completed, but the research destination could not be organised. "
                    "The run remains accessible; retry membership without re-running."
                ),
            }
        return {"status": "skipped", "experiment_folder_id": None, "intended_folder_id": None}
    except Exception:  # noqa: BLE001 — membership must not fail the run
        logger.exception("experiment folder assignment failed for run %s", run_id)
        if intended:
            return {
                "status": "failed",
                "experiment_folder_id": None,
                "intended_folder_id": intended,
                "message": (
                    "Computation completed, but the research destination could not be organised. "
                    "The run remains accessible; retry membership without re-running."
                ),
            }
        return {"status": "failed", "experiment_folder_id": None, "intended_folder_id": None}


def update_run_progress(run_id: str, progress: float, stage: str, message: str = "", status: Optional[str] = None) -> None:
    """Update run progress.

    When an explicit ``status`` is not supplied, a terminal ``stage`` (e.g. "done",
    "completed", "error") is mapped to the matching run status so the on-disk manifest
    is always finalized. Historically some flows (trainer/analysis) only ever reported
    progress with a terminal *phase* but no status, leaving manifests stuck on "running".

    Succeeded is stored only after final artifacts are in the durable store.
    """
    from app.ownership import canonical_run_status
    from app.services.durable_outputs import publish_completed_run

    if not status:
        mapped, _, _ = _progress_phase_to_run_fields(stage, message)
        if mapped in ("succeeded", "failed", "cancelled"):
            status = mapped
    else:
        status = canonical_run_status(status) or status
    if status == "succeeded":
        stored, err = publish_completed_run(run_id)
        if not stored:
            status = "failed"
            stage = "error"
            message = (err or "Completed outputs could not be stored")[:500]
    if run_id in all_runs:
        run = all_runs[run_id]
        if not status:
            mapped, _, _ = _progress_phase_to_run_fields(stage, message)
            if mapped in ("succeeded", "failed", "cancelled"):
                status = mapped
        next_status = status or run.status
        download_zip_url = _suggest_download_zip_url(
            run.tool, run.id, run.trainer_run_id, run.analysis_id
        )
        if not run.user_id:
            existing = fetch_pipeline_run_state(run_id)
            if existing and existing.get("user_id"):
                logger.warning("Progress for %s was not applied; the in-memory run has no recorded owner", run_id)
                return
        accepted = update_pipeline_run_state(
            run_id,
            status=next_status,
            progress=progress,
            stage=stage,
            message=message,
            error_summary=message if next_status in TERMINAL_RUN_STATUSES else None,
            artifact_ref=download_zip_url,
            owner_id=run.user_id,
        )
        if not accepted:
            locked = fetch_pipeline_run_state(run_id)
            recorded = str((locked or {}).get("user_id") or "")
            same_owner = False
            if locked and run.user_id and recorded:
                try:
                    same_owner = uuid.UUID(recorded) == uuid.UUID(str(run.user_id))
                except (ValueError, TypeError):
                    same_owner = recorded == str(run.user_id)
            if locked and run.user_id and not same_owner:
                logger.warning("Progress for %s was not applied; the run belongs to another account", run_id)
                return
            if locked and locked["status"] in TERMINAL_RUN_STATUSES:
                all_runs[run_id] = _global_run_from_persisted(locked)
                return
        run.progress = progress
        run.stage = stage
        run.message = message
        run.updated_at = time.time()
        if status:
            run.status = status
        run.download_zip_url = download_zip_url
        _persist_run_manifest_disk(run)
    else:
        update_pipeline_run_state(
            run_id,
            status=status,
            progress=progress,
            stage=stage,
            message=message,
            error_summary=message if status in TERMINAL_RUN_STATUSES else None,
        )

def get_active_runs() -> List[GlobalRun]:
    """Get all active (running/queued) runs"""
    return [run for run in all_runs.values() if run.status in ["running", "queued"]]

def get_run(run_id: str) -> Optional[GlobalRun]:
    """Get a specific run by ID"""
    return all_runs.get(run_id)

# Global runs storage (in production, use a database)
runs_dir = str(runs_root())
os.makedirs(runs_dir, exist_ok=True)

# Global run registry - unified across all tools
all_runs = {}  # run_id -> run metadata
# running_processes lives in app.process_registry (imported above)

def _progress_phase_is_cancelled(run_id: str) -> bool:
    phase = str(read_progress_file(run_id).get("phase") or "").lower()
    return phase in ("cancelled", "canceled")


def _write_cancelled_progress(run_id: str, message: str = "Cancelled by user") -> None:
    run_dir = get_run_dir(run_id)
    os.makedirs(run_dir, exist_ok=True)
    cancel_progress = {
        "phase": "cancelled",
        "percent": 0,
        "elapsed_s": 0,
        "step": 0,
        "total_steps": None,
        "error_message": message,
        "message": message,
    }
    with open(os.path.join(run_dir, "progress.json"), "w") as f:
        json.dump(cancel_progress, f)


def cancel_run_process(run_id: str, message: str = "Cancelled by user") -> Dict[str, Any]:
    """Kill subprocess / signal in-process cancel for any tool. Idempotent."""
    killed = kill_managed(run_id)

    # In-process trainer cancel (dict may be empty if never started)
    trainer_map = globals().get("trainer_runs") or {}
    trainer_run = trainer_map.get(run_id)
    if trainer_run is not None:
        cancel_event = trainer_run.get("cancel_event")
        if cancel_event is not None:
            cancel_event.set()
        trainer_run["status"] = "cancelled"
        trainer_run["progress"] = {
            "phase": "cancelled",
            "percent": 0,
            "message": message,
        }

    testdata_map = globals().get("testdata_runs") or {}
    if run_id in testdata_map:
        testdata_map[run_id]["status"] = "cancelled"
        testdata_map[run_id]["progress"] = {
            "phase": "cancelled",
            "percent": 0,
            "message": message,
        }

    backtester_map = globals().get("backtester_runs") or {}
    if run_id in backtester_map:
        backtester_map[run_id]["status"] = "cancelled"
        backtester_map[run_id]["progress"] = {
            "phase": "cancelled",
            "percent": 0,
            "message": message,
        }

    _write_cancelled_progress(run_id, message)
    update_run_progress(run_id, 0.0, "cancelled", message, "cancelled")
    if trainer_jobs.is_job_run(run_id):
        trainer_jobs.cancel_execution(run_id)
    if research_jobs.is_research_run(run_id):
        research_jobs.cancel(run_id)
    return {"status": "cancelled", "run_id": run_id, "killed": killed}


def _queue_research_run(run_id: str, tool: str, payload: Dict[str, Any], user_id: str, register: Callable[[], None]) -> None:
    """Register (status queued) and enqueue a research run for a worker; see app.services.research_jobs.

    Charge+ownership commit in ``register()``. Payload + WAITING are written immediately after.
    If enqueue fails after registration, the run is failed so the existing refund path can run.
    """
    fp = research_jobs.fingerprint(tool, payload)
    registered = False
    try:
        research_jobs.check_admission(user_id, tool, fp)
        register()
        registered = True
        # The worker reports only to the row; a stale copy here would shadow it in run lists.
        all_runs.pop(run_id, None)
        research_jobs.save_payload(run_id, tool, payload, fp)
        ok, detail = research_jobs.submit(run_id)
    except research_jobs.AdmissionError as exc:
        if registered and exc.status_code != 409:
            update_pipeline_run_state(
                run_id,
                status="failed",
                progress=0.0,
                stage="error",
                message=str(exc.detail.get("message") or "Could not enqueue research run")[:500],
            )
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    except Exception as exc:
        if registered:
            update_pipeline_run_state(
                run_id,
                status="failed",
                progress=0.0,
                stage="error",
                message=f"Could not enqueue research run: {exc}"[:500],
            )
        raise
    if not ok:
        raise HTTPException(status_code=503, detail={"code": "worker_unavailable", "message": detail, "run_id": run_id})


def _research_run_exists(run_id: str, run_dir: str) -> bool:
    """A queued run, or one executed by a worker elsewhere, has no directory on this instance."""
    return os.path.exists(run_dir) or research_jobs.is_research_run(run_id)


def generate_run_id() -> str:
    """Generate a unique run ID based on timestamp"""
    return datetime.now().strftime("%Y%m%d_%H%M%S") + "_" + str(uuid.uuid4())[:6]

def get_run_dir(run_id: str) -> str:
    """Get the run directory path (namespaced by user UUID when available)."""
    uid = None
    if run_id in all_runs:
        uid = all_runs[run_id].user_id
    if not uid:
        uid = lookup_run_owner(run_id)
    path = run_dir_for(run_id, uid)
    try:
        from app.services.durable_outputs import maybe_restore_run

        maybe_restore_run(run_id, path)
    except Exception:
        logger.exception("Could not restore completed run %s", run_id)
    return str(path)

def get_artifacts_dir(run_id: str) -> str:
    """Get the artifacts directory path"""
    return os.path.join(get_run_dir(run_id), "artifacts")

def read_progress_file(run_id: str) -> Dict[str, Any]:
    """Safely read progress.json file (from the run's row when a worker elsewhere executes it)."""
    remote = research_jobs.progress_snapshot(run_id)
    if remote is not None:
        return remote
    progress_file = os.path.join(get_run_dir(run_id), "progress.json")
    try:
        if os.path.exists(progress_file):
            with open(progress_file, 'r') as f:
                return json.load(f)
    except (json.JSONDecodeError, IOError):
        pass

    # Return default progress if file doesn't exist or can't be read
    return {
        "phase": "starting",
        "percent": 0,
        "elapsed_s": 0,
        "step": 0,
        "total_steps": None
    }

def run_labeling_optimizer(request: RunRequest, run_id: str):
    """Run the labeling optimizer script"""
    symbol = request.symbol
    start = request.start
    end = request.end
    run_dir = get_run_dir(run_id)
    artifacts_dir = get_artifacts_dir(run_id)

    # Create directories
    os.makedirs(run_dir, exist_ok=True)
    os.makedirs(artifacts_dir, exist_ok=True)

    try:
        with open(os.path.join(run_dir, "optimizer_config.json"), "w") as f:
            json.dump(request.dict(), f, indent=2)
    except (OSError, TypeError):
        pass

    # Write initial progress
    initial_progress = {
        "phase": "starting",
        "percent": 0,
        "elapsed_s": 0,
        "step": 0,
        "total_steps": None
    }
    with open(os.path.join(run_dir, "progress.json"), 'w') as f:
        json.dump(initial_progress, f)

    # Update global run registry
    update_run_progress(run_id, 0.0, "starting", "Initializing labeling optimizer...")

    try:
        script_path = _resolve_pipeline_script("7.2.py")

        # Run the script
        cmd = [
            sys.executable,  # Use the same Python that's running this FastAPI app
            str(script_path),
            "--symbol", symbol,
            "--start", start,
            "--end", end,
            "--run_id", run_id,
            "--out_dir", str(Path(run_dir).parent)
        ]

        print(f"Starting labeling optimizer: {' '.join(cmd)}")
        proc = popen_managed(
            run_id,
            cmd,
            cwd=str(_SCRIPTS_DIR),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        returncode = wait_managed(run_id, proc, timeout_s=3600)
        stdout = ""
        stderr = ""
        try:
            out, err = proc.communicate(timeout=2)
            stdout = out or ""
            stderr = err or ""
        except Exception:
            pass

        if _progress_phase_is_cancelled(run_id):
            update_run_progress(run_id, 0.0, "cancelled", "Cancelled by user", "cancelled")
            return

        if returncode == 0:
            # Copy important chart files and metrics to artifacts directory for frontend access
            import shutil
            chart_files = [
                f"{symbol}_risk_return_cagr_vs_maxdd.png",
                f"{symbol}_cagr_vs_horizon_spread_groups.png",
                f"{symbol}_benchmarks_vs_best_cagr.png",
                f"{symbol}_correlation_matrix.png",
                f"{symbol}_hist_annual_pnl_per_year.png",
                f"{symbol}_cagr_vs_winrate.png",
                "metrics.json"  # Include the metrics JSON file
            ]

            for chart_file in chart_files:
                src_path = os.path.join(str(Path(run_dir).parent), chart_file)
                if not os.path.exists(src_path):
                    src_path = os.path.join(run_dir, chart_file)
                if os.path.exists(src_path):
                    dst_path = os.path.join(artifacts_dir, chart_file)
                    shutil.copy2(src_path, dst_path)

            # Update global run registry for success
            update_run_progress(run_id, 1.0, "completed", "Labeling optimization completed successfully", "succeeded")

        if returncode != 0:
            # Update progress with error
            error_progress = {
                "phase": "error",
                "percent": 0,
                "elapsed_s": 0,
                "step": 0,
                "total_steps": None,
                "error_message": f"Script execution failed: {(stderr or '')[:500]}"
            }
            with open(os.path.join(run_dir, "progress.json"), 'w') as f:
                json.dump(error_progress, f)

            # Update global run registry
            update_run_progress(run_id, 0.0, "error", f"Script execution failed: {(stderr or '')[:100]}", "failed")

    except Exception as e:
        if _progress_phase_is_cancelled(run_id):
            update_run_progress(run_id, 0.0, "cancelled", "Cancelled by user", "cancelled")
            return
        error_progress = {
            "phase": "error",
            "percent": 0,
            "elapsed_s": 0,
            "step": 0,
            "total_steps": None,
            "error_message": f"Unexpected error: {str(e)[:500]}"
        }
        with open(os.path.join(run_dir, "progress.json"), 'w') as f:
            json.dump(error_progress, f)

        # Update global run registry
        update_run_progress(run_id, 0.0, "error", f"Unexpected error: {str(e)[:100]}", "failed")

def _training_sample_times(out_dir: Path, kept: set) -> Dict[str, str]:
    """provenance/ members for the dataset ZIP: the generator's per-chart event times for the
    charts that survived class balancing. Empty when the generator did not record them."""
    staged = out_dir / "_provenance"
    samples_path = staged / "samples.jsonl"
    if not samples_path.is_file():
        return {}
    lines = []
    with open(samples_path, "r", encoding="utf-8") as f:
        for line in f:
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if isinstance(record, dict) and record.get("image_id") in kept:
                lines.append(json.dumps(record))
    out = {"provenance/samples.jsonl": "\n".join(lines) + ("\n" if lines else "")}
    meta_path = staged / "provenance.json"
    if meta_path.is_file():
        out["provenance/provenance.json"] = meta_path.read_text(encoding="utf-8")
    return out


def _generation_breakdown(run_dir: str, per_class: int, balance_mode: str, final_total: int) -> Optional[Dict[str, Any]]:
    """Counts from the script's generation_report.json (absent for runs before it existed)."""
    from app.services import generator_plan as gplan

    path = os.path.join(run_dir, "generation_report.json")
    try:
        with open(path) as fh:
            report = json.load(fh)
    except (OSError, ValueError):
        return None
    rows = report.get("symbols") or []
    plans = []
    for r in rows:
        sp = gplan.SymbolPlan(symbol=str(r.get("symbol", "")))
        for k in sp.summary():
            if k in r and k != "symbol":
                setattr(sp, k, r[k])
        sp.kept_label0 = int(r.get("rendered_label0", sp.kept_label0))
        sp.kept_label1 = int(r.get("rendered_label1", sp.kept_label1))
        plans.append(sp)
    out = gplan.finalize(plans, per_class, balance_mode)
    out["render_failed"] = sum(int(r.get("render_failed") or 0) for r in rows)
    out["final_total"] = int(final_total)
    out["period"] = report.get("params")
    out["per_symbol"] = [
        {k: r.get(k) for k in ("symbol", "raw_bars", "first_bar", "last_bar", "stop_reason", "rendered_label0", "rendered_label1", "earliest_observation")}
        for r in rows
    ]
    return out


def run_training_chart_generator(config: Dict[str, Any], run_id: str):
    """Run the training chart generator script"""
    run_dir = get_run_dir(run_id)
    artifacts_dir = get_artifacts_dir(run_id)

    # Create directories
    os.makedirs(run_dir, exist_ok=True)
    os.makedirs(artifacts_dir, exist_ok=True)

    # Write initial progress
    initial_progress = {
        "phase": "starting",
        "percent": 0,
        "elapsed_s": 0,
        "step": 0,
        "total_steps": None
    }
    with open(os.path.join(run_dir, "progress.json"), 'w') as f:
        json.dump(initial_progress, f)

    try:
        script_path = _resolve_pipeline_script("1.3_Adj_TrL.py")

        # Prepare script arguments from config
        symbols = config['symbols']
        x = config['chartsPerLabel']  # charts per symbol per label
        use_candles = "yes" if config['useCandles'] else "no"
        t = config['timeframe']  # '1d', '1wk', '1mo'
        u = config['timespanUnit']  # e.g. 'months'
        o = config['timespanCount']  # how many units
        w = config['horizonBars']  # future horizon in bars
        f = config['takeProfitFraction']  # take profit fraction
        s = config['stopLossFraction']  # stop loss fraction
        img_dim = config['imageDimension']  # image dimension
        i1 = config['endOffset']  # end offset
        plan_params = generator_plan_params(config)

        # Create a temporary output directory for this run
        temp_out_dir = os.path.join(run_dir, "temp_output")
        os.makedirs(temp_out_dir, exist_ok=True)

        # Simulate progress updates during execution
        def update_progress(phase: str, percent: float, error_message: str = None):
            progress_data = {
                "phase": phase,
                "percent": percent,
                "elapsed_s": time.time() - start_time,
                "step": int(percent / 10),
                "total_steps": 10
            }
            if error_message:
                progress_data["error_message"] = error_message
            with open(os.path.join(run_dir, "progress.json"), 'w') as f:
                json.dump(progress_data, f)

            # Update global run registry
            update_run_progress(run_id, percent / 100.0, phase, f"{phase} ({percent:.1f}%)")

        start_time = time.time()

        # Update progress: starting
        update_progress("Initializing", 5)

        # Create a simple wrapper script that provides inputs


        # Run the script with command line arguments (like labeling optimizer)
        cmd = [
            sys.executable,
            str(script_path),
            "--symbols", symbols,
            "--x", str(x),
            "--out_dir", temp_out_dir,
            "--use_candles", use_candles,
            "--t", t,
            "--u", u,
            "--o", str(o),
            "--w", str(w),
            "--f", str(f),
            "--s", str(s),
            "--img_dim", str(img_dim),
            "--i1", str(i1),
            "--run_id", run_id,
            "--progress_dir", run_dir,
            "--end_date", plan_params.end_date.isoformat(),
            "--extend", "yes" if plan_params.extend else "no",
        ]
        if plan_params.start_date is not None:
            cmd += ["--start_date", plan_params.start_date.isoformat()]
        if plan_params.floor_date is not None:
            cmd += ["--floor_date", plan_params.floor_date.isoformat()]
        print(f"About to execute: {' '.join(cmd)}")
        print(f"Working directory: {_SCRIPTS_DIR}")
        print(f"Script exists: {script_path.is_file()}")
        print(f"Starting training chart generator: {' '.join(cmd)}")

        # Run the script directly (progress is updated by the script itself)
        try:
            proc = popen_managed(
                run_id,
                cmd,
                cwd=str(_SCRIPTS_DIR),
            )
            returncode = wait_managed(run_id, proc, timeout_s=3600)
            stdout = ""
            stderr = ""

            if returncode == -1 and not _progress_phase_is_cancelled(run_id):
                print("Script timed out after 3600 seconds")
                stderr = "Process timed out"
                update_progress("error", 0, "Script execution timed out after 1 hour")
                update_run_progress(run_id, 0.0, "timeout", "Script execution timed out", "failed")

        except Exception as e:
            print(f"Unexpected error during script execution: {e}")
            returncode = -1
            stdout = ""
            stderr = str(e)
            update_progress("error", 0, f"Unexpected error: {str(e)}")
            update_run_progress(run_id, 0.0, "error", f"Unexpected error: {str(e)[:100]}", "failed")

        if _progress_phase_is_cancelled(run_id):
            update_run_progress(run_id, 0.0, "cancelled", "Cancelled by user", "cancelled")
            return

        # Log output
        if stdout:
            print(f"Script stdout (last 1000 chars): {stdout[-1000:]}")
        if stderr:
            print(f"Script stderr (last 1000 chars): {stderr[-1000:]}")

        # Update final progress based on return code
        if returncode == 0:
            print("Script completed successfully")
            # Generation finished, but post-processing (balancing + zip) still runs below.
            # Don't mark the run "done" yet or the UI will stop polling and fetch stats
            # before they exist. Keep it "running" in the 95-100% band.
            update_progress("Finalizing dataset", 95)
        else:
            error_msg = stderr[-200:] if stderr else "Unknown error"
            print(f"Script failed with return code {returncode}: {error_msg}")
            update_progress("error", 0, error_msg)
            # Update global run registry
            update_run_progress(run_id, 0.0, "error", f"Chart generation failed: {error_msg[:100]}", "failed")

        if returncode and returncode != 0:
            error_progress = {
                "phase": "error",
                "percent": 0,
                "elapsed_s": time.time() - start_time,
                "step": 0,
                "total_steps": None,
                "error_message": f"Script execution failed: {(stderr or error_msg or 'Unknown error')[:500]}"
            }
            with open(os.path.join(run_dir, "progress.json"), 'w') as f:
                json.dump(error_progress, f)
            return

        update_progress("Processing generated charts", 96)

        # Count generated files and split by label class
        png_files = [f for f in os.listdir(temp_out_dir) if f.endswith('.png')]
        label0_files = sorted(f for f in png_files if f.endswith('_label0.png'))
        label1_files = sorted(f for f in png_files if f.endswith('_label1.png'))

        balance_mode = str(config.get('balanceMode') or 'match_minority').strip().lower()
        removed_for_balance = 0

        # Label 1 (TP-first) is naturally rarer, so a fixed window often yields fewer
        # label-1 charts than requested. When the user asked for a balanced dataset we
        # trim the majority class down to the minority count (evenly spaced to preserve
        # temporal/symbol coverage). Otherwise we keep every chart (imbalanced).
        if balance_mode == 'match_minority' and label0_files and label1_files:
            target = min(len(label0_files), len(label1_files))

            def _evenly_spaced(items: list, k: int) -> list:
                if k >= len(items):
                    return list(items)
                if k <= 1:
                    return items[:max(k, 0)]
                idxs = sorted({round(j * (len(items) - 1) / (k - 1)) for j in range(k)})
                # round() can collide near the ends; backfill to guarantee exactly k.
                if len(idxs) < k:
                    for extra in range(len(items)):
                        if extra not in idxs:
                            idxs.append(extra)
                            if len(idxs) == k:
                                break
                    idxs = sorted(idxs)
                return [items[i] for i in idxs[:k]]

            keep0 = set(_evenly_spaced(label0_files, target))
            keep1 = set(_evenly_spaced(label1_files, target))
            for file_name in png_files:
                is_label1 = file_name.endswith('_label1.png')
                keep_set = keep1 if is_label1 else keep0
                if file_name not in keep_set:
                    try:
                        os.remove(os.path.join(temp_out_dir, file_name))
                        removed_for_balance += 1
                    except OSError:
                        pass

        # Recompute after any trimming
        png_files = [f for f in os.listdir(temp_out_dir) if f.endswith('.png')]
        final_label0 = sum(1 for f in png_files if f.endswith('_label0.png'))
        final_label1 = sum(1 for f in png_files if f.endswith('_label1.png'))
        total_charts = len(png_files)

        # Create ZIP file
        update_progress("Creating ZIP archive", 98)

        zip_path = os.path.join(run_dir, f"training-dataset-{run_id}.zip")
        # PNGs are already compressed: deflate costs ~6x the time for ~1% smaller files.
        with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_STORED) as zip_file:
            for file_name in png_files:
                file_path = os.path.join(temp_out_dir, file_name)
                zip_file.write(file_path, file_name)
            for member, payload in _training_sample_times(Path(temp_out_dir), set(png_files)).items():
                zip_file.writestr(member, payload)

        # Create dataset stats
        dataset_stats = {
            "total_charts": total_charts,
            "symbols_count": len(symbols.split(',')),
            "timeframe": t,
            "chart_type": "candlestick" if config['useCandles'] else "line",
            "label_counts": {"0": final_label0, "1": final_label1},
            "charts_per_label_requested": x,
            "balance_mode": balance_mode,
            "balanced": final_label0 == final_label1,
            "removed_for_balance": removed_for_balance,
            "requested_total": int(x) * 2 * len([s for s in symbols.split(',') if s.strip()]),
        }
        breakdown = _generation_breakdown(run_dir, int(x), balance_mode, total_charts)
        if breakdown:
            dataset_stats["breakdown"] = breakdown
        preflight = config.get("preflightSummary")
        if isinstance(preflight, dict) and preflight:
            dataset_stats["preflight_preview"] = preflight

        with open(os.path.join(artifacts_dir, "dataset_stats.json"), 'w') as f:
            json.dump(dataset_stats, f)

        # Final progress update
        final_progress = {
            "phase": "done",
            "percent": 100,
            "elapsed_s": time.time() - start_time,
            "step": 10,
            "total_steps": 10
        }
        with open(os.path.join(run_dir, "progress.json"), 'w') as f:
            json.dump(final_progress, f)

        # Mark the global run registry succeeded only now that the dataset + zip exist.
        update_run_progress(run_id, 1.0, "completed", "Chart generation completed successfully", "succeeded")

    except subprocess.TimeoutExpired:
        error_progress = {
            "phase": "error",
            "percent": 0,
            "elapsed_s": 1800,
            "step": 0,
            "total_steps": None,
            "error_message": "Script execution timed out after 30 minutes"
        }
        with open(os.path.join(run_dir, "progress.json"), 'w') as f:
            json.dump(error_progress, f)

    except Exception as e:
        error_progress = {
            "phase": "error",
            "percent": 0,
            "elapsed_s": time.time() - start_time if 'start_time' in locals() else 0,
            "step": 0,
            "total_steps": None,
            "error_message": f"Unexpected error: {str(e)[:500]}"
        }
        with open(os.path.join(run_dir, "progress.json"), 'w') as f:
            json.dump(error_progress, f)

@app.get("/api/me")
async def get_me(http_request: Request):
    """Authenticated identity (JWT sub). 401 when AUTH_REQUIRED and token is missing."""
    user_id = get_current_user_id(http_request)
    if AUTH_REQUIRED and not user_id:
        raise HTTPException(status_code=401, detail="Not authenticated")
    from app.auth import is_admin
    from app.services import market_data_access

    return {"user_id": user_id, "market_data_access": market_data_access.allowed(user_id),
            "is_admin": is_admin(http_request, user_id)}


@app.post("/api/labeling-optimizer/run", response_model=RunResponse)
async def start_run(
    request: RunRequest,
    background_tasks: BackgroundTasks,
    http_request: Request,
):
    """Start a labeling optimizer run"""
    from app.services.label_optimizer_spec import LabelOptimizerConfigError, validate_request

    try:
        validate_request(request.dict())
    except LabelOptimizerConfigError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    run_id = generate_run_id()
    uid = get_current_user_id(http_request)
    beta_limits.check_optimizer(request.start, request.end, uid)
    assignment: Optional[Dict[str, Any]] = None

    def register(status: str = "running") -> None:
        nonlocal assignment
        register_run(
            run_id,
            "labeling-optimizer",
            f"/products/labeling-optimizer/run/{run_id}",
            user_id=uid,
            status=status,
            price=pricing.quote("labeling-optimizer", {"start": request.start, "end": request.end}),
            http_request=http_request,
            params={"start": request.start, "end": request.end},
        )
        assignment = _assign_run_to_experiment_folder(
            uid, run_id, experiment_folder_id=request.experiment_folder_id, inherit_from=None
        )

    if research_jobs.enabled() and uid:
        _queue_research_run(run_id, "labeling-optimizer", request.dict(), uid, lambda: register("queued"))
        return RunResponse(run_id=run_id, experiment_assignment=assignment)

    register()

    # Start the script in background
    background_tasks.add_task(run_labeling_optimizer, request, run_id)

    return RunResponse(run_id=run_id, experiment_assignment=assignment)


@app.get("/api/research/operations/{operation_id}")
async def reconcile_research_operation(operation_id: str, http_request: Request) -> Dict[str, Any]:
    """Read-only reconciliation of an ambiguous credit-consuming submission.

    Never charges, never dispatches a worker. Account-scoped via the caller's JWT.
    """
    from app.auth import require_user_id
    from app.services import credits as credits_svc

    uid = require_user_id(http_request)
    return credits_svc.resolve_operation(uid, operation_id)


@app.post("/api/research/operations/{operation_id}/recover-dispatch")
async def recover_research_operation_dispatch(operation_id: str, http_request: Request) -> Dict[str, Any]:
    """Explicit safe redispatch of a confirmed undispatched original run.

    Never charges. Never mints a new run id. Refuses when prior dispatch outcome is ambiguous.
    """
    from app.auth import require_user_id
    from app.services import credits as credits_svc

    uid = require_user_id(http_request)
    resolved = credits_svc.resolve_operation(uid, operation_id)
    if resolved.get("outcome") != "accepted" or not resolved.get("run_id"):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "recovery_unavailable",
                "message": resolved.get("message") or "No recoverable run for this operation.",
                "operation": resolved,
            },
        )
    if not resolved.get("recovery_eligible"):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "recovery_unavailable",
                "message": (
                    resolved.get("uncertainty")
                    or resolved.get("message")
                    or "Safe redispatch is not available for this operation state."
                ),
                "operation": resolved,
            },
        )
    run_id = str(resolved["run_id"])
    tool = resolved.get("tool")
    if tool in research_jobs.TOOLS:
        result = research_jobs.attempt_safe_redispatch(run_id, uid)
    elif tool == "trainer":
        result = trainer_jobs.attempt_safe_redispatch(run_id, uid)
    else:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "recovery_unavailable",
                "message": "Safe redispatch is only available for queued research and trainer job-mode runs.",
                "operation": resolved,
            },
        )
    if not result.get("ok"):
        raise HTTPException(
            status_code=503,
            detail={
                "code": "recovery_failed",
                "message": result.get("message") or "Redispatch failed.",
                "run_id": run_id,
                "dispatch_state": result.get("dispatch_state"),
            },
        )
    refreshed = credits_svc.resolve_operation(uid, operation_id)
    return {"recovery": result, "operation": refreshed}


@app.get("/api/labeling-optimizer/progress/{run_id}")
async def get_progress(run_id: str = Depends(require_owned_run)) -> ProgressResponse:
    """Get progress for a run"""
    progress_data = read_progress_file(run_id)
    return ProgressResponse(**progress_data)

@app.get("/api/labeling-optimizer/runs/{run_id}")
async def list_run_artifacts(run_id: str = Depends(require_owned_run)) -> Dict[str, List[str]]:
    """List available artifact files for a run"""
    artifacts_dir = get_artifacts_dir(run_id)

    if not os.path.exists(artifacts_dir):
        return {"artifacts": []}

    artifacts = []
    for file in os.listdir(artifacts_dir):
        if file.endswith('.json'):
            # Remove .json extension for the API
            artifacts.append(file[:-5])

    return {"artifacts": artifacts}

@app.get("/api/labeling-optimizer/artifacts/{run_id}/{name}")
async def get_artifact(name: str, run_id: str = Depends(require_owned_run)):
    """Get a specific artifact file"""
    # Sanitize the name (only allow safe characters)
    if not all(c.isalnum() or c in '._-' for c in name):
        raise HTTPException(status_code=400, detail="Invalid artifact name")

    artifacts_dir = get_artifacts_dir(run_id)
    file_path = os.path.join(artifacts_dir, f"{name}.json")

    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="Artifact not found")

    return FileResponse(
        file_path,
        media_type="application/json",
        headers={"Cache-Control": "private, no-store"},
    )

@app.get("/api/labeling-optimizer/download-visuals/{run_id}")
async def download_visuals(run_id: str = Depends(require_owned_run)):
    """Download all visual artifacts as a ZIP file"""
    artifacts_dir = get_artifacts_dir(run_id)

    if not os.path.exists(artifacts_dir):
        raise HTTPException(status_code=404, detail="Run not found or no artifacts available")

    # Create ZIP file in memory
    zip_buffer = io.BytesIO()

    with zipfile.ZipFile(zip_buffer, 'w', zipfile.ZIP_DEFLATED) as zip_file:
        for file_name in os.listdir(artifacts_dir):
            if file_name.endswith('.json'):
                file_path = os.path.join(artifacts_dir, file_name)
                # Add file to ZIP (keeping the .json extension)
                zip_file.write(file_path, file_name)

    zip_buffer.seek(0)

    return StreamingResponse(
        io.BytesIO(zip_buffer.getvalue()),
        media_type='application/zip',
        headers={"Content-Disposition": f"attachment; filename=labeling_optimizer_visuals_{run_id}.zip"}
    )


@app.get("/api/yfinance/search")
async def yfinance_symbol_search(http_request: Request, q: str = "", max_results: int = 12):
    """Lightweight symbol lookup for the chart generator UI (Yahoo Finance via yfinance)."""
    from app.services import market_data_access

    market_data_access.check(get_current_user_id(http_request))
    query = (q or "").strip()
    if len(query) < 1:
        return {"results": []}
    max_results = max(1, min(int(max_results or 12), 25))
    try:
        import yfinance as yf  # noqa: WPS433 — optional heavy import isolated to this route

        search = yf.Search(query, max_results=max_results)
        quotes = getattr(search, "quotes", None) or []
        results: List[Dict[str, Any]] = []
        for row in quotes:
            if not isinstance(row, dict):
                continue
            sym = row.get("symbol")
            if not sym:
                continue
            results.append(
                {
                    "symbol": str(sym),
                    "name": str(row.get("longname") or row.get("shortname") or sym),
                    "exchange": row.get("exchDisp") or row.get("exchange"),
                    "type": row.get("typeDisp") or row.get("quoteType"),
                }
            )
        return {"results": results}
    except Exception as exc:
        logger.warning("yfinance search failed for %r: %s", query, exc)
        raise HTTPException(
            status_code=503,
            detail="Symbol search is temporarily unavailable. Try entering a ticker symbol directly.",
        ) from exc


# Training Chart Generator endpoints
@app.post("/api/training-chart-generator/run", response_model=RunResponse)
async def start_training_chart_generator(
    request: TrainingChartGeneratorRequest,
    background_tasks: BackgroundTasks,
    http_request: Request,
):
    """Start a training chart generator run"""
    run_id = generate_run_id()
    uid = get_current_user_id(http_request)
    beta_limits.check_generator(
        request.symbols,
        request.chartsPerLabel,
        request.imageDimension,
        uid,
        start_date=getattr(request, "startDate", None),
        end_date=getattr(request, "endDate", None),
        timeframe=getattr(request, "timeframe", "1d") or "1d",
    )

    assignment: Optional[Dict[str, Any]] = None

    def register(status: str = "running") -> None:
        nonlocal assignment
        register_run(
            run_id,
            "training-chart-generator",
            f"/tools/generator/runs/{run_id}",
            user_id=uid,
            status=status,
            price=pricing.quote(
                "training-chart-generator",
                {
                    "symbols": request.symbols,
                    "charts_per_label": request.chartsPerLabel,
                    "image_dimension": request.imageDimension,
                },
            ),
            http_request=http_request,
            params={
                "symbols": request.symbols,
                "charts_per_label": request.chartsPerLabel,
                "image_dimension": request.imageDimension,
            },
        )
        assignment = _assign_run_to_experiment_folder(
            uid, run_id, experiment_folder_id=request.experiment_folder_id, inherit_from=None
        )

    if research_jobs.enabled() and uid:
        _queue_research_run(run_id, "training-chart-generator", request.dict(), uid, lambda: register("queued"))
        return RunResponse(run_id=run_id, experiment_assignment=assignment)

    register()

    # Create run directory and initial progress file immediately
    run_dir = get_run_dir(run_id)
    os.makedirs(run_dir, exist_ok=True)

    initial_progress = {
        "phase": "starting",
        "percent": 1,  # Start at 1% to show it's working
        "elapsed_s": 0,
        "step": 1,
        "total_steps": 10
    }
    progress_file = os.path.join(run_dir, "progress.json")
    with open(progress_file, 'w') as f:
        json.dump(initial_progress, f)

    print(f"Created initial progress file for run {run_id}")

    # Persist request for results / run history UI (core generator ignores extra keys)
    try:
        with open(os.path.join(run_dir, "generator_config.json"), "w") as f:
            json.dump(request.dict(), f, indent=2)
    except OSError as exc:
        logger.warning("Could not write generator_config.json for %s: %s", run_id, exc)

    # Start the script in background
    background_tasks.add_task(run_training_chart_generator, request.dict(), run_id)

    return RunResponse(run_id=run_id, experiment_assignment=assignment)


# --- Live single-chart preview (Step 3 of the generator) ------------------------------------
# Short-lived in-memory cache of full price history per (symbol, timeframe) so tweaking
# TP/SL/horizon/window doesn't hit the network on every keystroke.
_PREVIEW_HISTORY_CACHE: Dict[tuple, tuple] = {}
_PREVIEW_HISTORY_TTL_S = 300.0


def _step_unit_for_timeframe(timeframe: str) -> str:
    return {"1d": "days", "1wk": "weeks", "1mo": "months"}.get(timeframe, "days")


def _preview_fetch_history(symbol: str, timeframe: str):
    """Full available history for symbol/timeframe (cached briefly). Returns a DataFrame."""
    import time as _time
    import yfinance as yf

    key = (symbol.upper(), timeframe)
    now = _time.time()
    cached = _PREVIEW_HISTORY_CACHE.get(key)
    if cached and (now - cached[0]) < _PREVIEW_HISTORY_TTL_S:
        return cached[1]
    ticker = yf.Ticker(symbol)
    df = ticker.history(period="max", interval=timeframe)
    _PREVIEW_HISTORY_CACHE[key] = (now, df)
    return df


def _preview_label(chart_df, future_df, f: float, s: float):
    """Same labeling rule as generation: enter at next open, SL-before-TP conservative walk.

    Returns (label, entry_price, tp_level, sl_level, which, hit_price, hit_offset).
    hit_offset is the positional index within future_df where the hit occurred (or None).
    """
    if chart_df is None or chart_df.empty or future_df is None or future_df.empty:
        return None, None, None, None, None, None, None
    first = future_df.iloc[0]
    entry = float(first["Open"]) if "Open" in future_df.columns else float(first["Close"])
    tp_level = entry * (1.0 + float(f))
    sl_level = entry * (1.0 - float(s))
    for offset in range(len(future_df)):
        row = future_df.iloc[offset]
        hi = float(row["High"]) if "High" in future_df.columns else float(row["Close"])
        lo = float(row["Low"]) if "Low" in future_df.columns else float(row["Close"])
        if lo <= sl_level:
            return 0, entry, tp_level, sl_level, "SL", sl_level, offset
        if hi >= tp_level:
            return 1, entry, tp_level, sl_level, "TP", tp_level, offset
    return 0, entry, tp_level, sl_level, None, None, None


def _render_preview_png(use_candles: bool, chart_df, img_dim: int) -> str:
    """Render a training-identical chart PNG (square, transparent, no chrome) → data URL.

    Matches ``1.3_Adj_TrL.py``: only the historical window the model sees — no title,
    axes, horizon shade, or TP/SL overlays. Label metadata is returned separately.
    """
    import base64
    import numpy as np
    from matplotlib.figure import Figure
    from matplotlib.backends.backend_agg import FigureCanvasAgg
    from matplotlib.patches import Rectangle
    from matplotlib.lines import Line2D
    import matplotlib.pyplot as plt

    # Same palette / DPI as the training generator script.
    dpi = 100.0
    line_color = "#1a1a1a"
    wick_color = "#1a1a1a"
    bull_body = "#0d8f4a"
    bear_body = "#c41e1e"

    dim = max(64, min(int(img_dim or 224), 1024))
    fig = Figure(figsize=(dim / dpi, dim / dpi), dpi=dpi, facecolor="none")
    fig.patch.set_alpha(0.0)
    FigureCanvasAgg(fig)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_facecolor("none")
    ax.patch.set_alpha(0.0)
    ax.axis("off")
    for spine in ax.spines.values():
        spine.set_visible(False)

    if use_candles and all(c in chart_df.columns for c in ("Open", "High", "Low", "Close")):
        o = chart_df["Open"].to_numpy(dtype=np.float64, copy=False)
        h = chart_df["High"].to_numpy(dtype=np.float64, copy=False)
        l = chart_df["Low"].to_numpy(dtype=np.float64, copy=False)
        c = chart_df["Close"].to_numpy(dtype=np.float64, copy=False)
        n = len(c)
        if n < 2:
            raise ValueError("candlestick needs at least 2 bars")
        ymin = float(np.min(l))
        ymax = float(np.max(h))
        span = ymax - ymin
        pad = max(span * 0.02, 1e-9) if span > 0 else 1.0
        ax.set_xlim(-0.5, n - 0.5)
        ax.set_ylim(ymin - pad, ymax + pad)
        half_w = 0.35
        min_body = max((ymax - ymin) * 0.0015, 1e-9)
        for i in range(n):
            oi, hi, li, ci = o[i], h[i], l[i], c[i]
            ax.add_line(
                Line2D([i, i], [li, hi], color=wick_color, linewidth=1.0, zorder=1, antialiased=False)
            )
            top = max(oi, ci)
            bot = min(oi, ci)
            body_h = abs(ci - oi)
            if body_h < min_body:
                mid = 0.5 * (oi + ci)
                bot = mid - min_body * 0.5
                top = mid + min_body * 0.5
            color = bull_body if ci >= oi else bear_body
            ax.add_patch(
                Rectangle(
                    (i - half_w, bot),
                    2 * half_w,
                    top - bot,
                    facecolor=color,
                    edgecolor=color,
                    linewidth=0.5,
                    zorder=2,
                    antialiased=False,
                )
            )
    else:
        y = chart_df["Close"].to_numpy(dtype=np.float64, copy=False)
        n = len(y)
        if n < 2:
            raise ValueError("line chart needs at least 2 points")
        x = np.arange(n, dtype=np.float64)
        ymin = float(np.min(y))
        ymax = float(np.max(y))
        span = ymax - ymin
        pad = max(span * 0.02, 1e-9) if span > 0 else 1.0
        ax.set_xlim(-0.5, n - 0.5)
        ax.set_ylim(ymin - pad, ymax + pad)
        ax.plot(
            x,
            y,
            color=line_color,
            linewidth=1.0,
            solid_capstyle="butt",
            solid_joinstyle="miter",
            antialiased=False,
        )

    ax.set_aspect("auto")
    buf = io.BytesIO()
    fig.savefig(
        buf,
        format="png",
        dpi=dpi,
        facecolor="none",
        edgecolor="none",
        transparent=True,
        bbox_inches=None,
        pad_inches=0,
    )
    buf.seek(0)
    plt.close(fig)
    return "data:image/png;base64," + base64.b64encode(buf.read()).decode("ascii")



class ChartEstimateRequest(BaseModel):
    """Generator settings that change how many charts a run yields."""

    symbols: str
    chartsPerLabel: int = 1000
    useCandles: bool = True
    timeframe: str = "1d"
    timespanUnit: str = "months"
    timespanCount: int = 6
    horizonBars: int = 7
    takeProfitFraction: float = 0.02
    stopLossFraction: float = 0.01
    balanceMode: Optional[str] = "match_minority"
    volumeMode: Optional[str] = None
    referenceEndIso: Optional[str] = None
    trainingStartIso: Optional[str] = None
    endOffset: int = 0
    extendHistory: bool = False
    sourceOptimizer: Optional[Dict[str, Any]] = None


_ESTIMATE_HISTORY_CACHE: Dict[tuple, tuple] = {}
_ESTIMATE_HISTORY_TTL_S = 600.0
_ESTIMATE_CACHE_MAX = 64
_NATURAL_PLAN_CACHE: Dict[tuple, tuple] = {}
_NATURAL_PLAN_TTL_S = 600.0
_NATURAL_PLAN_CACHE_MAX = 64


def _estimate_history(symbol: str, timeframe: str, end_date, start_date):
    """Bars up to the dataset end only, cached briefly per (symbol, timeframe, period)."""
    import time as _time
    from app.services import generator_plan as gplan

    key = (symbol, timeframe, end_date, start_date)
    now = _time.time()
    hit = _ESTIMATE_HISTORY_CACHE.get(key)
    if hit and now - hit[0] < _ESTIMATE_HISTORY_TTL_S:
        return hit[1]
    df = gplan.fetch_history(symbol, timeframe, end_date, start_date)
    if len(_ESTIMATE_HISTORY_CACHE) >= _ESTIMATE_CACHE_MAX:
        _ESTIMATE_HISTORY_CACHE.pop(next(iter(_ESTIMATE_HISTORY_CACHE)))
    _ESTIMATE_HISTORY_CACHE[key] = (now, df)
    return df


def estimate_generator_counts(config: Dict[str, Any], load_history) -> Dict[str, Any]:
    """Pre-run chart counts and natural candidate distribution from real bars.

    Uses the generator's own sample walk (``generator_plan``) twice on the same loaded bars:
    - Capped walk (``per_class``): planned output after balancing and per-symbol target stop.
    - Uncapped walk (``per_class=0``): exact natural candidate population across the permitted period.

    ``load_history(symbol, timeframe, end_date, start_date)`` returns the bars to plan on.
    """
    import time as _time
    from dataclasses import replace
    from app.services import generator_plan as gplan

    params = generator_plan_params(config)
    symbols = [s for s in str(config.get("symbols") or "").upper().replace(" ", "").split(",") if s][:GEN_MAX_SYMBOLS]
    balance = config.get("balanceMode") or "match_minority"
    candles = bool(config.get("useCandles", True))
    loaded_cache: Dict[tuple, Any] = {}

    def get_hist(sym: str, p) -> tuple[Any, bool]:
        start = gplan.history_fetch_start(p)
        key = (sym, p.timeframe, p.end_date, start)
        if key in loaded_cache:
            return loaded_cache[key]
        try:
            hist = load_history(sym, p.timeframe, p.end_date, start)
            ok = True
        except Exception as exc:  # noqa: BLE001 — a failed download is reported per symbol
            logger.warning("Estimate fetch failed for %s/%s: %s", sym, p.timeframe, exc)
            hist = None
            ok = False
        loaded_cache[key] = (hist, ok)
        return hist, ok

    def run(p):
        plans, failed = [], []
        for sym in symbols:
            hist, ok = get_hist(sym, p)
            if not ok:
                failed.append(sym)
            plans.append(gplan.plan_symbol(sym, hist, p, use_candles=candles))
        return plans, failed

    plans, failed = run(params)

    # Uncapped natural population over the exact permitted period.
    # Cache only when using the standard market-data loader so test loaders always run fresh.
    natural_params = replace(params, per_class=0)
    natural_key = (
        tuple(symbols),
        natural_params.timeframe,
        natural_params.lookback_unit,
        natural_params.lookback_count,
        natural_params.horizon,
        natural_params.tp,
        natural_params.sl,
        candles,
        natural_params.end_date,
        natural_params.start_date,
        natural_params.floor_date,
        natural_params.extend,
    )
    use_natural_cache = load_history is _estimate_history
    natural_info: Optional[Dict[str, Any]] = None
    now = _time.time()
    if use_natural_cache:
        hit = _NATURAL_PLAN_CACHE.get(natural_key)
        if hit and now - hit[0] < _NATURAL_PLAN_TTL_S:
            natural_info = hit[1]

    natural_plans: Optional[List[Any]] = None
    if natural_info is None:
        natural_plans, _ = run(natural_params)
        natural_info = gplan.natural_summary(natural_plans)
        if use_natural_cache and not failed:
            if len(_NATURAL_PLAN_CACHE) >= _NATURAL_PLAN_CACHE_MAX:
                _NATURAL_PLAN_CACHE.pop(next(iter(_NATURAL_PLAN_CACHE)))
            _NATURAL_PLAN_CACHE[natural_key] = (now, natural_info)

    natural_by_sym = {row["symbol"]: row for row in natural_info.get("per_symbol", [])}
    out = gplan.finalize(plans, params.per_class, balance)
    enriched_per_symbol = []
    for p in plans:
        row = p.summary()
        nat = natural_by_sym.get(p.symbol)
        if nat:
            row["natural_eligible"] = nat["eligible_observations"]
            row["natural_label1"] = nat["label1_count"]
            row["natural_label0"] = nat["label0_count"]
            row["natural_label1_pct"] = nat["label1_pct"]
            row["natural_label0_pct"] = nat["label0_pct"]
            row["natural_incomplete_horizon"] = nat["incomplete_horizon"]
            row["natural_invalid_windows"] = nat["invalid_windows"]
        row["failed"] = p.symbol in failed
        enriched_per_symbol.append(row)

    out.update({
        "ok": True,
        "source": "market_data",
        "end_date": params.end_date.isoformat(),
        "start_date": params.start_date.isoformat() if params.start_date else None,
        "floor_date": params.floor_date.isoformat() if params.floor_date else None,
        "extend": params.extend,
        "failed_symbols": failed,
        "per_symbol": enriched_per_symbol,
        "natural": natural_info,
        "sampling": {
            "balance_mode": out["balance_mode"],
            "sampling_with_replacement": False,
            "allows_repeated_observations": False,
            "augmentation": False,
            "balancing_strategy": "under_sample_majority" if out["balance_mode"] == "match_minority" else "none",
            "unique_observations_per_image": 1,
            "methodology": "LABEL_METHOD_V2",
            "tie_break": "stop_loss_before_take_profit",
            "entry_price": "next_bar_open",
        },
    })
    if params.start_date is not None:
        if not params.extend and natural_plans is not None:
            cap = natural_plans
        else:
            cap, _ = run(replace(params, per_class=0, extend=False))
        per_class = [
            (min(p.kept_label0, p.kept_label1) if balance != "keep_all" else max(p.kept_label0, p.kept_label1))
            for p in cap
        ]
        out["window_per_class"] = max(per_class) if per_class else 0
        if not params.extend and not out["fulfilled"]:
            ext_plans, _ = run(replace(params, extend=True))
            ext = gplan.finalize(ext_plans, params.per_class, balance)
            out["with_extension"] = {
                k: ext[k] for k in ("final_total", "fulfilled", "earliest_observation", "limit")
            }
    return out


@app.post("/api/training-chart-generator/estimate")
def estimate_training_charts(request: ChartEstimateRequest, http_request: Request) -> Dict[str, Any]:
    """How many charts the current settings would produce, from actual trading bars.

    Uses the same sample walk as generation (``generator_plan``), so balancing, incomplete
    horizons and the permitted period are applied exactly as in a run. Sync endpoint (threadpool).
    """
    from app.services import generator_plan as gplan
    from app.services import market_data_access

    market_data_access.check(get_current_user_id(http_request))
    if not any(s.strip() for s in (request.symbols or "").split(",")):
        return {"ok": False, "message": "Add a stock to estimate from market data."}
    if request.timeframe not in gplan.TIMEFRAMES:
        return {"ok": False, "message": "Unsupported timeframe."}
    if not (0 < request.stopLossFraction < 1) or request.takeProfitFraction <= 0 or request.horizonBars < 1:
        return {"ok": False, "message": "Fix take profit, stop loss and horizon to see an estimate."}
    try:
        config = request.dict()
        config["sourceOptimizer"] = sanitize_optimizer_source(request.sourceOptimizer)
        config["chartsPerLabel"] = max(1, min(int(request.chartsPerLabel), GEN_MAX_CHARTS_PER_LABEL))
        return estimate_generator_counts(config, _estimate_history)
    except ValueError as exc:
        return {"ok": False, "message": str(exc)}


@app.post("/api/training-chart-generator/preview")
def preview_training_chart(request: ChartPreviewRequest, http_request: Request) -> Dict[str, Any]:
    """Render a single example chart with the current Step-3 settings.

    Image matches generation exactly (square, transparent, no chrome). Label /
    TP-SL metadata is returned alongside for the UI caption. Sync endpoint
    (threadpool) so yfinance/matplotlib never blocks the event loop.
    """
    import pandas as pd
    from dateutil.relativedelta import relativedelta

    from app.services import market_data_access

    market_data_access.check(get_current_user_id(http_request))

    symbol = (request.symbols or "").upper().replace(" ", "").split(",")[0].strip()
    if not symbol:
        return {"ok": False, "message": "Add a stock symbol to see a live preview."}

    tf = request.timeframe if request.timeframe in ("1d", "1wk", "1mo") else "1d"
    unit = (request.timespanUnit or "months").lower()
    count = max(int(request.timespanCount or 1), 1)
    horizon = max(int(request.horizonBars or 1), 1)
    f = max(float(request.takeProfitFraction or 0.0), 1e-6)
    s = max(float(request.stopLossFraction or 0.0), 1e-6)
    img_dim = max(64, min(int(request.imageDimension or 224), 1024))

    try:
        history = _preview_fetch_history(symbol, tf)
    except Exception as exc:  # noqa: BLE001 — network/lib errors degrade to a message
        logger.warning("Preview fetch failed for %s/%s: %s", symbol, tf, exc)
        return {"ok": False, "message": f"Could not load market data for {symbol}."}

    if history is None or history.empty or "Close" not in history:
        return {"ok": False, "message": f"No market data available for {symbol}."}

    history = history.dropna(subset=["Close"])
    idx = history.index
    n = len(history)
    if n < 3:
        return {"ok": False, "message": f"Not enough history for {symbol}."}

    def _to_naive(ts):
        ts = pd.Timestamp(ts)
        return ts.tz_localize(None) if ts.tzinfo is not None else ts

    naive_idx = [_to_naive(t) for t in idx]

    # Pick the window-end bar position.
    end_pos: Optional[int] = None
    if (request.volumeMode == "by_period") and request.trainingStartIso:
        # Anchor the previewed example at the (inputted) training start date.
        try:
            start_dt = _to_naive(pd.Timestamp(request.trainingStartIso))
            start_pos = next((i for i, t in enumerate(naive_idx) if t >= start_dt), 0)
            end_dt = _to_naive(pd.Timestamp(request.trainingStartIso)) + relativedelta(**{unit: count})
            end_pos = next((i for i, t in enumerate(naive_idx) if t >= end_dt), None)
            if end_pos is None:
                end_pos = min(start_pos + 30, n - 1)
        except (ValueError, TypeError):
            end_pos = None
    if end_pos is None:
        # Fixed-size mode (or bad dates): anchor at the dataset end date, else newest bars.
        ref = request.referenceEndIso
        if ref:
            try:
                ref_dt = _to_naive(pd.Timestamp(ref))
                cand = [i for i, t in enumerate(naive_idx) if t <= ref_dt]
                end_pos = cand[-1] if cand else n - 1
            except (ValueError, TypeError):
                end_pos = n - 1
        else:
            end_pos = n - 1

    # Ensure at least a few future bars exist to resolve the label; keep the window length.
    max_end = n - 1 - horizon
    if max_end < 2:
        max_end = n - 2
    if end_pos > max_end:
        end_pos = max_end
    if end_pos < 2:
        end_pos = min(2, n - 2)

    end_date = naive_idx[end_pos]
    start_date = end_date - relativedelta(**{unit: count})
    start_pos = next((i for i, t in enumerate(naive_idx) if t >= start_date), 0)
    if start_pos >= end_pos:
        start_pos = max(0, end_pos - 2)

    chart_df = history.iloc[start_pos:end_pos + 1]
    future_df = history.iloc[end_pos + 1:end_pos + 1 + horizon]
    if len(chart_df) < 2 or future_df.empty:
        return {"ok": False, "message": f"Not enough data around this date for {symbol}."}

    label_info = _preview_label(chart_df, future_df, f, s)
    label, entry, tp_level, sl_level, which, hit_price, hit_offset = label_info

    try:
        image = _render_preview_png(bool(request.useCandles), chart_df, img_dim)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Preview render failed for %s/%s: %s", symbol, tf, exc)
        return {"ok": False, "message": "Could not render the preview chart."}

    def _iso(ts) -> str:
        return _to_naive(ts).strftime("%Y-%m-%d")

    hit_date = _iso(future_df.index[hit_offset]) if hit_offset is not None else None
    return {
        "ok": True,
        "symbol": symbol,
        "timeframe": tf,
        "image": image,
        "window_start": _iso(chart_df.index[0]),
        "window_end": _iso(chart_df.index[-1]),
        "horizon_bars": horizon,
        "horizon_end": _iso(future_df.index[-1]),
        "entry_price": round(entry, 4) if entry is not None else None,
        "tp_price": round(tp_level, 4) if tp_level is not None else None,
        "sl_price": round(sl_level, 4) if sl_level is not None else None,
        "take_profit_pct": round(f * 100, 3),
        "stop_loss_pct": round(s * 100, 3),
        "label": label,
        "hit": which,
        "hit_date": hit_date,
    }


def _resolve_generator_run_config(run_id: str) -> Optional[Dict[str, Any]]:
    """Resolve Generator run settings from trustworthy persisted sources only.

    Source hierarchy (never invents current defaults):
    1. Recorded ``generator_config.json`` in the run directory.
    2. Recorded ``pipeline_runs.extra_json["research_job"]["payload"]`` snapshot.
    3. Partial characteristics derived strictly from persisted ``artifacts/dataset_stats.json``,
       ``generation_report.json``, or an extracted dataset ``summary.json`` whose
       ``generator_run_id`` matches ``run_id``.
    """
    run_dir = get_run_dir(run_id)
    path = os.path.join(run_dir, "generator_config.json")
    if os.path.isfile(path):
        try:
            with open(path, "r") as f:
                cfg = json.load(f)
            if isinstance(cfg, dict):
                return {**cfg, "_metadata_source": "recorded_config"}
        except (json.JSONDecodeError, OSError) as exc:
            raise HTTPException(status_code=500, detail=f"Could not read configuration: {exc}") from exc

    # Fallback 1: persisted job request payload in pipeline_runs.extra_json
    try:
        from app.db import SessionLocal
        from app.models import PipelineRun

        db = SessionLocal()
        try:
            row = db.get(PipelineRun, run_id)
            if row and row.extra_json:
                extra = json.loads(row.extra_json)
                payload = (extra.get("research_job") or {}).get("payload") if isinstance(extra, dict) else None
                if isinstance(payload, dict) and payload:
                    return {**payload, "_metadata_source": "recorded_run_payload"}
        finally:
            db.close()
    except Exception:  # noqa: BLE001 — fall through to stats/report recovery
        pass

    # Fallback 2: partial characteristics from persisted stats/report/dataset summary
    stats = _read_json_dict(os.path.join(run_dir, "artifacts", "dataset_stats.json")) or {}
    report = _read_json_dict(os.path.join(run_dir, "generation_report.json")) or {}
    derived: Dict[str, Any] = {}
    derived_fields: List[str] = []

    breakdown = stats.get("breakdown") if isinstance(stats.get("breakdown"), dict) else {}
    per_symbol = breakdown.get("per_symbol") if isinstance(breakdown.get("per_symbol"), list) else []
    syms = [str(item.get("symbol")).strip() for item in per_symbol if isinstance(item, dict) and item.get("symbol")]
    if syms:
        derived["symbols"] = ", ".join(syms)
        derived_fields.append("symbols")

    tf = stats.get("timeframe") or (breakdown.get("period") or {}).get("timeframe")
    if isinstance(tf, str) and tf.strip():
        derived["timeframe"] = tf.strip()
        derived_fields.append("timeframe")

    period = breakdown.get("period") if isinstance(breakdown.get("period"), dict) else {}
    if period.get("end_date"):
        derived["referenceEndIso"] = str(period["end_date"])
        derived_fields.append("referenceEndIso")
    if period.get("start_date"):
        derived["trainingStartIso"] = str(period["start_date"])
        derived_fields.append("trainingStartIso")
    elif breakdown.get("earliest_observation"):
        derived["trainingStartIso"] = str(breakdown["earliest_observation"])
        derived_fields.append("trainingStartIso")

    if isinstance(stats.get("charts_per_label_requested"), int):
        derived["chartsPerLabel"] = stats["charts_per_label_requested"]
        derived_fields.append("chartsPerLabel")
    if isinstance(stats.get("balance_mode"), str) and stats["balance_mode"].strip():
        derived["balanceMode"] = stats["balance_mode"].strip()
        derived_fields.append("balanceMode")
    chart_type = stats.get("chart_type")
    if isinstance(chart_type, str) and chart_type.strip():
        derived["useCandles"] = chart_type.strip().lower() in ("candle", "candlestick", "candles")
        derived_fields.append("useCandles")

    if isinstance(report.get("dataset_name"), str) and report["dataset_name"].strip():
        derived["datasetName"] = report["dataset_name"].strip()
        derived_fields.append("datasetName")

    # Check extracted dataset summary matching this generator_run_id (recorded provenance only)
    if not derived.get("symbols") or not derived.get("datasetName"):
        try:
            for _name, ddir_p, _owner in iter_dataset_dirs():
                summary = _read_json_dict(os.path.join(str(ddir_p), "summary.json")) or {}
                if str(summary.get("generator_run_id") or "") != run_id or summary.get("kind") == "test":
                    continue
                if not derived.get("datasetName") and summary.get("dataset_name"):
                    derived["datasetName"] = str(summary["dataset_name"])
                    derived_fields.append("datasetName")
                if not derived.get("symbols"):
                    fb = _parse_meta_from_chart_filenames(summary.get("example_filenames") or [])
                    if fb.get("symbols"):
                        derived["symbols"] = fb["symbols"]
                        derived_fields.append("symbols")
                    if not derived.get("trainingStartIso") and fb.get("period_start"):
                        derived["trainingStartIso"] = fb["period_start"]
                        derived_fields.append("trainingStartIso")
                    if not derived.get("referenceEndIso") and fb.get("period_end"):
                        derived["referenceEndIso"] = fb["period_end"]
                        derived_fields.append("referenceEndIso")
                break
        except OSError:
            pass

    if not derived:
        return None

    expected_keys = (
        "symbols",
        "timeframe",
        "referenceEndIso",
        "trainingStartIso",
        "timespanCount",
        "timespanUnit",
        "horizonBars",
        "takeProfitFraction",
        "stopLossFraction",
        "imageDimension",
        "chartsPerLabel",
        "balanceMode",
    )
    missing_fields = [k for k in expected_keys if derived.get(k) is None]
    derived["_metadata_source"] = "derived_partial"
    derived["_derived_fields"] = sorted(set(derived_fields))
    derived["_missing_fields"] = missing_fields
    return derived


@app.get("/api/training-chart-generator/config/{run_id}")
async def get_training_chart_generator_config(run_id: str = Depends(require_owned_run)) -> Dict[str, Any]:
    """Return the saved generator request (or trustworthy recovered metadata) for this run."""
    resolved = _resolve_generator_run_config(run_id)
    if resolved is None:
        raise HTTPException(status_code=404, detail="No saved configuration for this run")
    return resolved


@app.get("/api/training-chart-generator/progress/{run_id}")
async def get_training_chart_generator_progress(run_id: str = Depends(require_owned_run)) -> ProgressResponse:
    """Get progress for a training chart generator run"""
    progress_data = read_progress_file(run_id)
    print(f"Progress request for run {run_id}: {progress_data}")
    return ProgressResponse(**progress_data)

@app.get("/api/training-chart-generator/artifacts/{run_id}")
async def get_training_chart_generator_artifacts(run_id: str = Depends(require_owned_run)) -> DatasetStats:
    """Get dataset statistics for a training chart generator run"""
    artifacts_dir = get_artifacts_dir(run_id)
    stats_file = os.path.join(artifacts_dir, "dataset_stats.json")

    try:
        if os.path.exists(stats_file):
            with open(stats_file, 'r') as f:
                return DatasetStats(**json.load(f))
    except (json.JSONDecodeError, IOError):
        pass

    # Return default stats if file doesn't exist or can't be read
    return DatasetStats()

@app.post("/api/training-chart-generator/cancel/{run_id}")
async def cancel_training_chart_generator(run_id: str = Depends(require_owned_run)):
    """Cancel a training chart generator run"""
    run_dir = get_run_dir(run_id)

    if not _research_run_exists(run_id, run_dir):
        raise HTTPException(status_code=404, detail="Run not found")

    return cancel_run_process(run_id, "Generation cancelled by user")


@app.post("/api/labeling-optimizer/cancel/{run_id}")
async def cancel_labeling_optimizer(run_id: str = Depends(require_owned_run)):
    """Cancel a labeling optimizer run"""
    run_dir = get_run_dir(run_id)
    if not _research_run_exists(run_id, run_dir):
        raise HTTPException(status_code=404, detail="Run not found")
    return cancel_run_process(run_id, "Optimization cancelled by user")


@app.post("/api/runs/{run_id}/cancel")
async def cancel_any_run(run_id: str = Depends(require_owned_run)):
    """Cancel any active tool run by id (subprocess kill + status update)."""
    return cancel_run_process(run_id, "Cancelled by user")

@app.get("/api/training-chart-generator/download/{run_id}")
async def download_training_chart_generator_dataset(run_id: str = Depends(require_owned_run)):
    """Download the generated training dataset ZIP file"""
    run_dir = get_run_dir(run_id)
    zip_path = os.path.join(run_dir, f"training-dataset-{run_id}.zip")

    if not os.path.exists(zip_path):
        raise HTTPException(status_code=404, detail="Dataset not found or still generating")

    return stream_file_response(zip_path, f"training-dataset-{run_id}.zip", "application/zip")


@app.get("/api/training-chart-generator/runs/{run_id}/images")
async def list_training_chart_images(
    run_id: str = Depends(require_owned_run),
    offset: int = Query(0, ge=0, le=1_000_000),
    limit: int = Query(24, ge=1, le=48),
    label: Optional[str] = Query(None, max_length=8),
    symbol: Optional[str] = Query(None, max_length=64),
):
    """Page the chart names stored in this run's dataset ZIP. Does not return image bytes."""
    from app.services.generator_images import list_images

    return await run_in_threadpool(
        list_images,
        run_id,
        offset,
        limit,
        label.strip() if label else None,
        symbol.strip() if symbol else None,
    )


@app.get("/api/training-chart-generator/runs/{run_id}/images/{filename}")
async def get_training_chart_image(filename: str, run_id: str = Depends(require_owned_run)):
    """One original chart from the dataset ZIP. Authenticated; not a public object URL."""
    from app.services.generator_images import read_image

    payload, media = await run_in_threadpool(read_image, run_id, filename)
    return Response(
        content=payload,
        media_type=media,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


# Dataset storage
datasets_dir = str(datasets_root())
os.makedirs(datasets_dir, exist_ok=True)


def _locate_dataset_dir(
    dataset_id: str,
    user_id: Optional[str] = None,
    *,
    restore: bool = True,
) -> Optional[str]:
    found = resolve_existing_dataset_dir(dataset_id, user_id, restore=restore)
    if found is not None:
        return str(found)
    # Authenticated lookups must not walk another user's namespaced folder.
    if AUTH_REQUIRED:
        return None
    for did, path, _owner in iter_dataset_dirs():
        if did == str(dataset_id):
            return str(path)
    return None

# Dataset upload endpoints
@app.post("/datasets/upload", response_model=DatasetUploadResponse)
async def upload_dataset(
    file: UploadFile = File(...),
    source: Optional[str] = Form(None),
    generator_run_id: Optional[str] = Form(None),
    http_request: Request = None,
):
    """Upload and extract a dataset ZIP file.

    Optional `source` / `generator_run_id` form fields record provenance
    (e.g. the Trainer page re-uploading a chart-generator ZIP) for lineage.
    """
    uid = get_current_user_id(http_request) if http_request is not None else None
    from app.billing.gates import require_feature

    require_feature(uid, "uploads")
    beta_limits.check_upload_access(uid)
    if generator_run_id:
        assert_cross_owned(uid, run_id=generator_run_id)

    if not file.filename.endswith('.zip'):
        raise HTTPException(status_code=400, detail="Only ZIP files are supported")

    with tempfile.TemporaryDirectory() as tmp:
        staged = Path(tmp) / "upload.zip"
        total = 0
        with open(staged, "wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_DATASET_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File size exceeds {MAX_DATASET_UPLOAD_BYTES // (1024 * 1024)}MB limit",
                    )
                out.write(chunk)
        return await run_in_threadpool(_ingest_dataset_zip, staged, uid, source, generator_run_id)


class DatasetFinalizeRequest(BaseModel):
    source: Optional[str] = None
    generator_run_id: Optional[str] = None


@app.post("/api/uploads/{upload_id}/dataset", response_model=DatasetUploadResponse)
def finalize_dataset_upload(upload_id: str, http_request: Request, body: Optional[DatasetFinalizeRequest] = None):
    """Ingest a finished direct upload exactly like POST /datasets/upload."""
    from app.services import direct_uploads

    from app.billing.gates import require_feature

    body = body or DatasetFinalizeRequest()
    uid = get_current_user_id(http_request)
    require_feature(uid, "uploads")
    beta_limits.check_upload_access(uid)
    if body.generator_run_id:
        assert_cross_owned(uid, run_id=body.generator_run_id)
    with direct_uploads.adopt_upload(uid, upload_id, "dataset") as (_, local):
        return _ingest_dataset_zip(local, uid, body.source, body.generator_run_id)


def _png_dimensions(payload: bytes) -> Optional[tuple]:
    if len(payload) >= 24 and payload[:8] == b"\x89PNG\r\n\x1a\n":
        width = int.from_bytes(payload[16:20], "big")
        height = int.from_bytes(payload[20:24], "big")
        return width, height
    return None


def _webp_dimensions(payload: bytes) -> Optional[tuple]:
    if len(payload) < 16 or payload[:4] != b"RIFF" or payload[8:12] != b"WEBP":
        return None
    offset = 12
    while offset + 8 <= len(payload):
        chunk = payload[offset : offset + 4]
        size = int.from_bytes(payload[offset + 4 : offset + 8], "little")
        data = payload[offset + 8 : offset + 8 + size]
        if chunk == b"VP8X" and len(data) >= 10:
            width = 1 + int.from_bytes(data[4:7], "little")
            height = 1 + int.from_bytes(data[7:10], "little")
            return width, height
        if chunk == b"VP8L" and len(data) >= 5 and data[0] == 0x2F:
            bits = int.from_bytes(data[1:5], "little")
            width = (bits & 0x3FFF) + 1
            height = ((bits >> 14) & 0x3FFF) + 1
            return width, height
        if chunk == b"VP8 " and len(data) >= 10 and data[3:6] == b"\x9d\x01\x2a":
            width = int.from_bytes(data[6:8], "little") & 0x3FFF
            height = int.from_bytes(data[8:10], "little") & 0x3FFF
            return width, height
        offset += 8 + size + (size & 1)
    return None


def _jpeg_dimensions(payload: bytes) -> Optional[tuple]:
    if len(payload) < 4 or payload[:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 9 < len(payload):
        if payload[i] != 0xFF:
            i += 1
            continue
        marker = payload[i + 1]
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            height = int.from_bytes(payload[i + 5 : i + 7], "big")
            width = int.from_bytes(payload[i + 7 : i + 9], "big")
            return width, height
        if marker in (0xD8, 0xD9) or marker == 0x01 or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        if i + 3 >= len(payload):
            break
        seglen = int.from_bytes(payload[i + 2 : i + 4], "big")
        if seglen < 2:
            break
        i += 2 + seglen
    return None


def _check_zip_members(zip_ref: zipfile.ZipFile, uid: Optional[str] = None) -> None:
    extracted = sum(info.file_size for info in zip_ref.infolist())
    if extracted > MAX_DATASET_EXTRACTED_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Dataset expands to more than {MAX_DATASET_EXTRACTED_BYTES // (1024 * 1024)}MB",
        )
    image_exts = (".png", ".jpg", ".jpeg", ".webp")
    unsupported_image_exts = (".gif", ".bmp", ".tif", ".tiff", ".heic", ".heif", ".avif", ".svg")
    image_members = [
        info for info in zip_ref.infolist()
        if not info.is_dir() and info.filename.lower().endswith(image_exts)
    ]
    unsupported_members = [
        info.filename for info in zip_ref.infolist()
        if not info.is_dir() and info.filename.lower().endswith(unsupported_image_exts)
    ]
    if unsupported_members:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "unsupported_image_format",
                "message": "Dataset uploads may contain PNG, JPEG or WebP images only.",
            },
        )
    from app.services.beta_policy import get_policy
    from app.services.unlimited import is_unlimited
    from app.db import SessionLocal

    db = SessionLocal()
    try:
        policy = get_policy(db)
    finally:
        db.close()
    cap = int(policy.max_upload_images or policy.max_generated_images or 0)
    if uid and is_unlimited(uid):
        cap = 0
    if cap > 0 and len(image_members) > cap:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "beta_upload_images_limit",
                "message": f"Uploaded dataset contains {len(image_members):,} images; the limit is {cap:,}.",
                "requested": len(image_members),
                "limit": cap,
            },
        )
    dim_cap = int(policy.max_image_dimension or 0)
    if dim_cap > 0 and image_members and not (uid and is_unlimited(uid)):
        for member in image_members:
            name = member.filename.lower()
            with zip_ref.open(member.filename) as handle:
                header = handle.read(65536)
            if name.endswith(".png"):
                dims = _png_dimensions(header)
            elif name.endswith((".jpg", ".jpeg")):
                dims = _jpeg_dimensions(header)
            elif name.endswith(".webp"):
                dims = _webp_dimensions(header)
            else:
                dims = None
            if dims is None:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "code": "image_dimension_unreadable",
                        "message": "Uploaded image dimensions could not be validated before processing.",
                    },
                )
            if max(dims) > dim_cap:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "code": "beta_image_dimension_limit",
                        "message": f"Uploaded images are {dims[0]}x{dims[1]} px; the limit is {dim_cap} px.",
                        "limit": dim_cap,
                    },
                )


def _ingest_dataset_zip(
    staged_zip: Path,
    uid: Optional[str],
    source: Optional[str],
    generator_run_id: Optional[str],
) -> DatasetUploadResponse:
    try:
        with zipfile.ZipFile(staged_zip, 'r') as zip_ref:
            _check_zip_members(zip_ref, uid)
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="File is not a valid ZIP archive")

    dataset_id = str(uuid.uuid4())[:8]
    dataset_dir = str(dataset_dir_for(dataset_id, uid))
    images_dir = os.path.join(dataset_dir, "images")

    try:
        os.makedirs(images_dir, exist_ok=True)
        zip_path = os.path.join(dataset_dir, f"{dataset_id}.zip")
        shutil.move(str(staged_zip), zip_path)

        with zipfile.ZipFile(zip_path, 'r') as zip_ref:
            zip_ref.extractall(images_dir)
        # Generator ZIPs carry per-chart event times; they belong next to images/.
        extracted_provenance = os.path.join(images_dir, "provenance")
        if os.path.isdir(extracted_provenance):
            shutil.move(extracted_provenance, os.path.join(dataset_dir, "provenance"))

        # Validate and analyze extracted files
        summary = analyze_dataset(images_dir)
        from app.services.unlimited import is_unlimited as _upload_unlimited
        from app.services.beta_policy import get_policy as _upload_policy
        from app.db import SessionLocal as _upload_db

        _db = _upload_db()
        try:
            _policy = _upload_policy(_db)
        finally:
            _db.close()
        _cap = int(_policy.max_upload_images or _policy.max_generated_images or 0)
        if uid and _upload_unlimited(uid):
            _cap = 0
        if _cap > 0 and int(summary.get("total_images") or 0) > _cap:
            if os.path.exists(dataset_dir):
                shutil.rmtree(dataset_dir)
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "beta_upload_images_limit",
                    "message": f"Uploaded dataset contains {int(summary['total_images']):,} images; the limit is {_cap:,}.",
                    "requested": int(summary["total_images"]),
                    "limit": _cap,
                },
            )

        # Save summary
        summary_data = {
            "dataset_id": dataset_id,
            "extracted_path": images_dir,
            "total_images": summary["total_images"],
            "label_distribution": summary["label_distribution"],
            "example_filenames": summary["example_filenames"],
            "created_at": time.time()
        }
        if source:
            summary_data["source"] = source
        if generator_run_id:
            summary_data["generator_run_id"] = generator_run_id

        summary_file = os.path.join(dataset_dir, "summary.json")
        with open(summary_file, 'w') as f:
            json.dump(summary_data, f, indent=2)

        record_user_dataset(
            dataset_id,
            uid,
            source=source or "uploaded",
            kind="training" if source == "generator" else "uploaded",
            path=dataset_dir,
            extra={"generator_run_id": generator_run_id} if generator_run_id else None,
        )
        if uid:
            from app.services.durable_outputs import publish_dataset_dir

            stored, err = publish_dataset_dir(dataset_id, uid, Path(dataset_dir))
            if not stored:
                raise HTTPException(
                    status_code=500,
                    detail=err or "Dataset could not be stored",
                )

        return DatasetUploadResponse(
            dataset_id=dataset_id,
            extracted_path=images_dir,
            summary=summary
        )

    except HTTPException:
        raise
    except Exception as e:
        # Cleanup on failure
        if os.path.exists(dataset_dir):
            shutil.rmtree(dataset_dir)
        raise HTTPException(status_code=500, detail=f"Dataset processing failed: {str(e)}")

@app.get("/datasets/{dataset_id}", response_model=DatasetSummary)
async def get_dataset_info(dataset_id: str, http_request: Request):
    """Get dataset information and summary"""
    uid = get_current_user_id(http_request)
    assert_cross_owned(uid, dataset_id=dataset_id)
    dataset_path = resolve_existing_dataset_dir(dataset_id, uid)
    if dataset_path is None:
        raise HTTPException(status_code=404, detail="Dataset not found")
    summary_file = os.path.join(str(dataset_path), "summary.json")

    if not os.path.exists(summary_file):
        raise HTTPException(status_code=404, detail="Dataset not found")

    with open(summary_file, 'r') as f:
        return DatasetSummary(**json.load(f))

def analyze_dataset(images_dir: str) -> Dict[str, Any]:
    """Analyze extracted dataset and build summary"""
    total_images = 0
    label_distribution = {}
    example_filenames = []

    # Supported image extensions
    image_extensions = {'.png', '.jpg', '.jpeg', '.webp'}

    # Walk through all files in the extracted directory
    for root, dirs, files in os.walk(images_dir):
        for file in files:
            if any(file.lower().endswith(ext) for ext in image_extensions):
                total_images += 1

                # Extract label from filename (look for _label{N} pattern)
                if '_label' in file:
                    try:
                        label_part = file.split('_label')[1]
                        label = label_part[0]  # First character after _label
                        if label.isdigit():
                            label_distribution[label] = label_distribution.get(label, 0) + 1
                    except (IndexError, ValueError):
                        pass

                # Collect example filenames (first 5)
                if len(example_filenames) < 5:
                    example_filenames.append(file)

    if total_images == 0:
        raise ValueError("No image files found in the uploaded ZIP")

    return {
        "total_images": total_images,
        "label_distribution": label_distribution,
        "example_filenames": example_filenames
    }

def _load_generator_config_from_disk(generator_run_id: str) -> Optional[Dict[str, Any]]:
    """Saved generator config for a chart-generator run, or None.

    Prefers the full ``generator_config.json``. For older runs that predate it,
    falls back to whatever was recorded in ``artifacts/dataset_stats.json``
    (typically just timeframe + chart type) so partial params can still surface.
    """
    run_dir = get_run_dir(generator_run_id)
    path = os.path.join(run_dir, "generator_config.json")
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                return data
        except (json.JSONDecodeError, OSError):
            pass
    stats = _read_json_dict(os.path.join(run_dir, "artifacts", "dataset_stats.json"))
    if stats:
        recovered: Dict[str, Any] = {}
        if stats.get("timeframe"):
            recovered["timeframe"] = stats["timeframe"]
        if stats.get("chart_type"):
            recovered["useCandles"] = stats["chart_type"] == "candlestick"
        if recovered:
            return recovered
    return None


# Generated chart filenames look like: SYMBOL_YYYY-MM-DD_to_YYYY-MM-DD_label{0|1}.png
_CHART_FILENAME_RE = re.compile(
    r"^(?P<symbol>[A-Za-z0-9.\-]+)_(?P<start>\d{4}-\d{2}-\d{2})_to_(?P<end>\d{4}-\d{2}-\d{2})_label(?P<label>\d)",
)


def _parse_meta_from_chart_filenames(filenames: List[str]) -> Dict[str, Any]:
    """Recover symbols + covered date range from generated chart filenames.

    This reads information already encoded in the artifact names (not fabricated). Used
    as a fallback for older datasets/models whose summary.json predates generator linkage.
    """
    symbols: List[str] = []
    starts: List[str] = []
    ends: List[str] = []
    for fn in filenames:
        m = _CHART_FILENAME_RE.match(os.path.basename(str(fn)))
        if not m:
            continue
        sym = m.group("symbol").upper()
        if sym not in symbols:
            symbols.append(sym)
        starts.append(m.group("start"))
        ends.append(m.group("end"))
    out: Dict[str, Any] = {}
    if symbols:
        out["symbols"] = ",".join(sorted(symbols))
    if starts:
        out["period_start"] = min(starts)
    if ends:
        out["period_end"] = max(ends)
    return out


def _dataset_meta_from_disk(dataset_id: str, *, restore: bool = True) -> Dict[str, Any]:
    """Best-effort {symbols, period_start, period_end} for a dataset from its files on disk.

    Prefers the full image listing (accurate range); falls back to the summary's
    example_filenames. Returns {} when nothing can be recovered.
    """
    ddir_found = _locate_dataset_dir(str(dataset_id), restore=restore)
    ddir = ddir_found or os.path.join(datasets_dir, str(dataset_id))
    images_dir = os.path.join(ddir, "images")
    names: List[str] = []
    try:
        if os.path.isdir(images_dir):
            names = [f for f in os.listdir(images_dir) if f.lower().endswith((".png", ".jpg", ".jpeg", ".webp"))]
    except OSError:
        names = []
    if not names:
        summary = _read_json_dict(os.path.join(ddir, "summary.json")) or {}
        ex = summary.get("example_filenames")
        if isinstance(ex, list):
            names = [str(x) for x in ex]
    return _parse_meta_from_chart_filenames(names)


def _resolve_generator_run_id_for_dataset(
    dataset_id: str,
    user_id: Optional[str] = None,
    *,
    restore: bool = True,
) -> Optional[str]:
    """Generator run recorded in the dataset's summary.json at upload time, or None."""
    located = _locate_dataset_dir(str(dataset_id), user_id, restore=restore)
    path = os.path.join(located or os.path.join(datasets_dir, str(dataset_id)), "summary.json")
    try:
        with open(path, "r", encoding="utf-8") as f:
            summary = json.load(f)
        gid = summary.get("generator_run_id") if isinstance(summary, dict) else None
        return str(gid) if gid else None
    except (json.JSONDecodeError, OSError):
        return None


def _generator_output_names(generator_run_id: str) -> set:
    """Basenames of the chart PNGs a generator run produced.

    Reads the ``temp_output`` directory when present, otherwise the delivered
    ``training-dataset-<id>.zip`` name list (no decompression). Returns an empty
    set when neither is available.
    """
    run_path = get_run_dir(generator_run_id)
    temp_output = os.path.join(run_path, "temp_output")
    try:
        if os.path.isdir(temp_output):
            names = {f for f in os.listdir(temp_output) if f.lower().endswith(".png")}
            if names:
                return names
    except OSError:
        pass
    zip_path = os.path.join(run_path, f"training-dataset-{generator_run_id}.zip")
    if os.path.isfile(zip_path):
        try:
            with zipfile.ZipFile(zip_path) as zf:
                return {os.path.basename(n) for n in zf.namelist() if n.lower().endswith(".png")}
        except (zipfile.BadZipFile, OSError):
            pass
    return set()


def _build_generator_output_index(user_id: Optional[str] = None) -> Dict[str, set]:
    """Map each generator run id -> set of chart filenames it produced.

    Used to backtrace a dataset (and the models trained on it) to the generator
    run that created it, by matching identical chart filenames. Cheap: only reads
    directory listings / zip name tables.
    """
    index: Dict[str, set] = {}
    owned = owned_run_ids(user_id) if AUTH_REQUIRED and user_id else None
    for name, run_path_p, owner in iter_run_dirs():
        if AUTH_REQUIRED and user_id:
            if name not in (owned or set()) and owner != user_id:
                continue
        run_path = str(run_path_p)
        # A generator run is identifiable by its config, delivered zip, or output dir.
        has_marker = (
            os.path.isfile(os.path.join(run_path, "generator_config.json"))
            or os.path.isfile(os.path.join(run_path, f"training-dataset-{name}.zip"))
            or os.path.isdir(os.path.join(run_path, "temp_output"))
        )
        if not has_marker:
            continue
        names = _generator_output_names(name)
        if names:
            index[name] = names
    return index


def _match_generator_run_for_dataset(
    dataset_id: str, index: Dict[str, set], user_id: Optional[str] = None
) -> Optional[str]:
    """Find the generator run whose output contains this dataset's charts.

    Datasets can be a balanced subset of the generator's output, so we require
    the dataset's filenames to be (almost entirely) a subset of a generator run's
    output rather than an exact match.
    """
    located = _locate_dataset_dir(str(dataset_id), user_id)
    if not located:
        return None
    ddir = os.path.join(located, "images")
    try:
        dataset_names = {f for f in os.listdir(ddir) if f.lower().endswith(".png")} if os.path.isdir(ddir) else set()
    except OSError:
        dataset_names = set()
    if not dataset_names:
        summary = _read_json_dict(os.path.join(located, "summary.json")) or {}
        ex = summary.get("example_filenames")
        if isinstance(ex, list):
            dataset_names = {os.path.basename(str(x)) for x in ex if str(x).lower().endswith(".png")}
    if not dataset_names:
        return None
    for gid, gen_names in index.items():
        overlap = len(dataset_names & gen_names)
        if overlap and overlap >= 0.9 * len(dataset_names):
            return gid
    return None


def _persist_dataset_generator_link(
    dataset_id: str, generator_run_id: str, user_id: Optional[str] = None
) -> None:
    """Record a recovered generator link into the dataset's summary.json.

    Makes the backtrace permanent so subsequent reads hit the fast path and the
    trainer-time metadata resolver picks it up too. Never overwrites an existing link.
    """
    located = _locate_dataset_dir(str(dataset_id), user_id)
    if not located:
        return
    path = os.path.join(located, "summary.json")
    summary = _read_json_dict(path)
    if summary is None or summary.get("generator_run_id"):
        return
    summary["generator_run_id"] = generator_run_id
    summary.setdefault("source", "generator")
    summary["generator_link_recovered_by"] = "filename_match"
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=2)
    except OSError:
        pass


_GENERATOR_MIRROR_KEYS = (
    "symbols",
    "useCandles",
    "timeframe",
    "timespanUnit",
    "timespanCount",
    "chartsPerLabel",
    "horizonBars",
    "takeProfitFraction",
    "stopLossFraction",
    "imageDimension",
    "useSma",
    "smaLength",
)


def _derive_model_fields_from_generator_config(generator_config: Dict[str, Any]) -> Dict[str, Any]:
    """Top-level model metadata fields mirrored from a generator config (only what's recorded)."""
    out: Dict[str, Any] = {}
    for key in _GENERATOR_MIRROR_KEYS:
        if generator_config.get(key) is not None:
            out[key] = generator_config[key]
    if generator_config.get("volumeMode") == "by_period" and generator_config.get("trainingStartIso"):
        out["training_period_start"] = generator_config["trainingStartIso"]
    if generator_config.get("referenceEndIso"):
        out["training_period_end"] = generator_config["referenceEndIso"]
    return out


def _write_trainer_model_metadata(
    run_id: str, request: "TrainerRequest", trainer_config: Dict[str, Any]
) -> Dict[str, Any]:
    """Write model_metadata.json into the trainer run dir and return it.

    Links the trained model to its source dataset and (when known) the
    chart-generator run + config it was built from. Unknown fields are
    omitted rather than guessed.
    """
    metadata: Dict[str, Any] = {
        "schema_version": 1,
        "source": "trained",
        "training_run_id": run_id,
        "model_name": request.model_name,
        "created_at": time.time(),
        "training_config": trainer_config,
    }
    if request.dataset_id:
        metadata["dataset_id"] = request.dataset_id
    if request.validation_source:
        metadata["validation_source"] = request.validation_source
    if request.validation_dataset_id:
        metadata["validation_dataset_id"] = request.validation_dataset_id
    # Prefer the explicit link from the client; otherwise fall back to the provenance
    # recorded in the dataset's summary.json at upload time.
    generator_run_id = request.generator_run_id
    if not generator_run_id and request.dataset_id:
        generator_run_id = _resolve_generator_run_id_for_dataset(
            request.dataset_id, lookup_run_owner(run_id)
        )
    if generator_run_id:
        metadata["generator_run_id"] = generator_run_id
        generator_config = _load_generator_config_from_disk(generator_run_id)
        if generator_config:
            metadata["generator_config"] = generator_config
            metadata.update(_derive_model_fields_from_generator_config(generator_config))
    try:
        with open(os.path.join(get_run_dir(run_id), "model_metadata.json"), "w", encoding="utf-8") as f:
            json.dump(metadata, f, indent=2)
    except (OSError, TypeError) as exc:
        logger.warning("Could not write model_metadata.json for %s: %s", run_id, exc)
    return metadata


@app.get("/trainer/runs/{run_id}/model-metadata")
async def get_trainer_model_metadata(run_id: str = Depends(require_owned_run)) -> Dict[str, Any]:
    """Model/training metadata for a trainer run (404 when the run predates metadata support).

    Read-time enrichment: when the stored file lacks generator settings but the linked
    generator config exists on disk (directly or via the dataset's recorded provenance),
    the recorded values are merged into the response. Nothing is guessed.
    """
    path = os.path.join(get_run_dir(run_id), "model_metadata.json")
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="No model metadata for this run")
    try:
        with open(path, "r", encoding="utf-8") as f:
            metadata = json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise HTTPException(status_code=500, detail=f"Could not read model metadata: {exc}") from exc
    if isinstance(metadata, dict) and metadata.get("symbols") is None:
        generator_run_id = metadata.get("generator_run_id")
        if not generator_run_id and metadata.get("dataset_id"):
            generator_run_id = _resolve_generator_run_id_for_dataset(
                str(metadata["dataset_id"]), lookup_run_owner(run_id)
            )
        if generator_run_id:
            generator_config = _load_generator_config_from_disk(str(generator_run_id))
            if generator_config:
                metadata.setdefault("generator_run_id", generator_run_id)
                metadata.setdefault("generator_config", generator_config)
                for key, value in _derive_model_fields_from_generator_config(generator_config).items():
                    metadata.setdefault(key, value)
    # Phase 7: enrich with recorded methodology / selection / economic execution (no fabrication).
    if isinstance(metadata, dict):
        from app.services import model_identity

        summary = _read_json_dict(os.path.join(get_run_dir(run_id), "summary.json")) or {}
        identity = model_identity.identity_block(summary, metadata)
        metadata.setdefault("identity", identity)
        for key in (
            "training_methodology",
            "selection_metric",
            "selection_metric_label",
            "selected_epoch",
            "selected_metric_value",
            "prediction_threshold",
            "validation_source",
            "validation_dataset_id",
            "research_retention",
            "economic_costs",
            "execution",
            "architecture",
        ):
            if key in identity:
                metadata.setdefault(key, identity[key])
        # Prefer live summary values for threshold / costs when present.
        opts = summary.get("options") if isinstance(summary.get("options"), dict) else {}
        if opts.get("prediction_threshold") is not None:
            metadata["prediction_threshold"] = opts["prediction_threshold"]
        if isinstance(opts.get("economic_costs"), dict):
            metadata["economic_costs"] = opts["economic_costs"]
        if isinstance(opts.get("execution"), dict):
            metadata["execution"] = opts["execution"]
        metadata["methodology_card"] = model_identity.card_label(identity)
        research = summary.get("research") if isinstance(summary.get("research"), dict) else None
        if research:
            metadata.setdefault("research", {
                k: research.get(k)
                for k in ("enabled", "retention", "primary_metric", "criteria", "selections")
                if research.get(k) is not None
            })
        # Mirror recorded input preprocessing / image dimensions from training_config or summary (never fabricated).
        tcfg = metadata.get("training_config") if isinstance(metadata.get("training_config"), dict) else {}
        if metadata.get("imageDimension") is None:
            ih = tcfg.get("image_height") or (summary.get("image_size") or [None])[0]
            if isinstance(ih, (int, float)) and ih > 0:
                metadata["imageDimension"] = int(ih)
        if tcfg.get("input_pipeline") is not None:
            metadata.setdefault("input_pipeline", tcfg.get("input_pipeline"))
        if metadata.get("price_adjustment") is None and metadata.get("dataset_id"):
            try:
                from app.services import dataset_provenance as dprov

                loc = _locate_dataset_dir(str(metadata["dataset_id"]), lookup_run_owner(run_id), restore=False)
                if loc:
                    prov = dprov.load_provenance(Path(loc))
                    if prov and prov.get("price_adjustment"):
                        metadata["price_adjustment"] = prov.get("price_adjustment")
            except Exception:
                pass
        try:
            uid = lookup_run_owner(run_id)
            ctx = _v2_backtest_context({"trainer_run_id": run_id}, Path("."), uid)
            from app.services.backtest_engine.pipeline import assess_validation_threshold_prerequisites

            metadata["validation_threshold_prerequisites"] = assess_validation_threshold_prerequisites(ctx)
        except Exception:
            metadata["validation_threshold_prerequisites"] = {
                "ready": False,
                "reason": "validation threshold prerequisites could not be verified",
            }
    return metadata


@app.get("/models/{model_id}/metadata")
async def get_uploaded_model_metadata(model_id: str, http_request: Request) -> Dict[str, Any]:
    """Metadata sidecar for an uploaded .keras model (404 when none exists — never fabricated)."""
    uid = get_current_user_id(http_request)
    assert_cross_owned(uid, model_id=model_id)
    path = library_models.uploaded_model_sidecar(model_id, uid)
    if path is None or not path.is_file():
        raise HTTPException(status_code=404, detail="No metadata for this model")
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise HTTPException(status_code=500, detail=f"Could not read model metadata: {exc}") from exc


# Trainer endpoints
trainer_runs = {}  # In-memory storage (use database in production)

# Backtester endpoints
from runners.backtester_runner import run_backtester
from runners.new_backtester_runner import run_backtester_realtime

def _parse_testdata_png_name(filename: str) -> Dict[str, Any]:
    """Parse `{SYMBOL}_{start}_to_{end}_label{N}.png` into label/start/end (best effort)."""
    out: Dict[str, Any] = {"label": None, "start": None, "end": None}
    stem = filename[:-4] if filename.lower().endswith(".png") else filename
    m = re.search(r"_label(\d)$", stem)
    if m:
        out["label"] = m.group(1)
        stem = stem[: m.start()]
    dates = re.findall(r"\d{4}-\d{2}-\d{2}", stem)
    if dates:
        out["start"] = dates[0]
        out["end"] = dates[-1]
    return out


def _finalize_testdata_from_output(config: Dict[str, Any], run_dir: Path, progress_cb: Optional[Callable] = None) -> Optional[Dict[str, Any]]:
    """Copy PNGs from run output/ into datasets/, write results + ZIP. Idempotent when results already exist."""
    results_file = run_dir / "testdata_results.json"
    if results_file.is_file():
        try:
            with open(results_file, "r") as f:
                existing = json.load(f)
            if isinstance(existing, dict) and existing.get("dataset_id"):
                actual = int(existing.get("actual_images") or (existing.get("summary") or {}).get("total_images") or 0)
                if actual > 0:
                    try:
                        from app.services.credits import reconcile_testdata_charge

                        reconcile_testdata_charge(str(run_dir.name), actual)
                    except Exception:
                        logger.exception("Testdata credit reconciliation failed for %s", run_dir.name)
                return existing
        except (json.JSONDecodeError, OSError):
            pass

    output_dir = run_dir / "output"
    png_files = sorted(output_dir.glob("*.png")) if output_dir.is_dir() else []
    if not png_files:
        return None

    if progress_cb:
        progress_cb("processing", 0.85, {"message": f"Registering {len(png_files)} charts as a test dataset…"})

    total_images = len(png_files)
    label_distribution: Dict[str, int] = {}
    chart_dates: List[str] = []
    for png_file in png_files:
        parsed = _parse_testdata_png_name(png_file.name)
        if parsed["label"] is not None:
            label_distribution[parsed["label"]] = label_distribution.get(parsed["label"], 0) + 1
        for key in ("start", "end"):
            if parsed[key]:
                chart_dates.append(parsed[key])

    dataset_id = f"dataset_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:8]}"
    uid = lookup_run_owner(run_dir.name) or config.get("user_id")
    dataset_path = dataset_dir_for(dataset_id, uid if isinstance(uid, str) else None)
    dataset_images_path = dataset_path / "images"
    dataset_images_path.mkdir(parents=True, exist_ok=True)
    for png_file in png_files:
        shutil.copy2(png_file, dataset_images_path / png_file.name)

    provenance_manifest = None
    try:
        from app.services.dataset_provenance import STAGING_DIR, finalize_into_dataset

        provenance_manifest = finalize_into_dataset(output_dir / STAGING_DIR, dataset_path, dataset_id)
    except Exception as exc:  # legacy behaviour (images only) when provenance is missing or unreadable
        logger.warning("Could not store provenance for %s: %s", dataset_id, exc)

    summary = {
        "total_images": total_images,
        "label_distribution": label_distribution,
        "start_date": min(chart_dates) if chart_dates else None,
        "end_date": max(chart_dates) if chart_dates else None,
    }

    try:
        with open(dataset_path / "summary.json", "w") as f:
            json.dump(
                {
                    "dataset_id": dataset_id,
                    "extracted_path": str(dataset_images_path),
                    "total_images": total_images,
                    "label_distribution": label_distribution,
                    "example_filenames": [p.name for p in png_files[:5]],
                    "created_at": time.time(),
                    "source": "testdata",
                    "kind": "test",
                    "dataset_name": (config.get("dataset_name") or "").strip() or None,
                    "symbols": config.get("symbols"),
                    "timeframe": config.get("timeframe"),
                    "period_start": config.get("test_period_start") or summary["start_date"],
                    "period_end": config.get("test_period_end") or summary["end_date"],
                    "test_period_start": config.get("test_period_start"),
                    "test_period_end": config.get("test_period_end"),
                    "training_period_start": config.get("training_period_start"),
                    "training_period_end": config.get("training_period_end"),
                    "model_id": config.get("model_id"),
                    "training_run_id": config.get("training_run_id"),
                    "generator_run_id": config.get("generator_run_id"),
                    "experiment_folder_id": config.get("experiment_folder_id"),
                    "source_run_id": run_dir.name if hasattr(run_dir, "name") else None,
                    "use_candles": config.get("use_candles"),
                    "span_unit": config.get("span_unit"),
                    "span_units_count": config.get("span_units_count"),
                    "img_dim": config.get("img_dim"),
                    "use_sma": config.get("use_sma"),
                    "sma_length": config.get("sma_length"),
                    "label_definition": {
                        "horizon_bars": config.get("future_horizon_bars"),
                        "tp_frac": config.get("tp_frac"),
                        "sl_frac": config.get("sl_frac"),
                        "timeframe": config.get("timeframe"),
                    },
                    "provenance": (
                        {"schema_version": 1, "has_market_data": True, "fingerprint": provenance_manifest.get("fingerprint")}
                        if provenance_manifest
                        else None
                    ),
                },
                f,
                indent=2,
            )
    except OSError as exc:
        logger.warning("Could not write dataset summary for %s: %s", dataset_id, exc)

    record_user_dataset(
        dataset_id,
        uid if isinstance(uid, str) else None,
        source="testdata",
        kind="test",
        path=str(dataset_path),
        extra={"source_run_id": run_dir.name},
    )

    # Associate the newly generated test dataset with the intended (or unambiguously inherited) experiment.
    dataset_assignment: Optional[Dict[str, Any]] = None
    intended_exp = (str(config.get("experiment_folder_id") or "").strip()) or None
    try:
        from app.services import experiment_workspaces as exp_ws

        inherit_refs: List[tuple] = []
        if hasattr(run_dir, "name") and run_dir.name:
            inherit_refs.append(("run", str(run_dir.name)))
        if config.get("training_run_id"):
            inherit_refs.append(("run", str(config["training_run_id"])))
            inherit_refs.append(("model", str(config["training_run_id"])))
        if config.get("model_id"):
            inherit_refs.append(("model", str(config["model_id"])))
        target_exp = intended_exp or exp_ws.unambiguous_experiment_id(
            uid if isinstance(uid, str) else None, inherit_refs
        )
        if target_exp:
            folder = exp_ws.get_folder(uid if isinstance(uid, str) else None, target_exp)
            if folder and not folder.get("archived") and exp_ws.add_member(
                uid if isinstance(uid, str) else None, target_exp, "dataset", dataset_id
            ) is not None:
                dataset_assignment = {
                    "status": "ok",
                    "experiment_folder_id": target_exp,
                    "intended_folder_id": intended_exp or target_exp,
                }
            elif intended_exp:
                dataset_assignment = {
                    "status": "failed",
                    "experiment_folder_id": None,
                    "intended_folder_id": intended_exp,
                    "message": (
                        "Test dataset was generated, but could not be linked to the experiment folder. "
                        "You can associate it from the experiment panel without regenerating."
                    ),
                }
        else:
            dataset_assignment = {"status": "skipped", "experiment_folder_id": None, "intended_folder_id": None}
    except Exception:
        logger.exception("Could not associate generated test dataset %s with experiment", dataset_id)
        if intended_exp:
            dataset_assignment = {
                "status": "failed",
                "experiment_folder_id": None,
                "intended_folder_id": intended_exp,
                "message": (
                    "Test dataset was generated, but could not be linked to the experiment folder. "
                    "You can associate it from the experiment panel without regenerating."
                ),
            }

    results = {
        "dataset_id": dataset_id,
        "dataset_path": str(dataset_images_path),
        "summary": summary,
        "model_id": config.get("model_id"),
        "training_run_id": config.get("training_run_id"),
        "generator_run_id": config.get("generator_run_id"),
        "dataset_name": config.get("dataset_name"),
        "symbols": config.get("symbols"),
        "training_period_start": config.get("training_period_start"),
        "training_period_end": config.get("training_period_end"),
        "test_period_start": config.get("test_period_start"),
        "test_period_end": config.get("test_period_end"),
        "experiment_assignment": dataset_assignment,
    }
    with open(results_file, "w") as f:
        json.dump(results, f, indent=2)

    # Eager ZIP so Download works immediately (same idea as the training generator).
    try:
        zip_path = run_dir / "testdata.zip"
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for png_file in png_files:
                zf.write(png_file, png_file.name)
    except OSError as exc:
        logger.warning("Could not prebuild testdata.zip for %s: %s", run_dir.name, exc)

    if progress_cb:
        progress_cb("done", 1.0, {
            "message": f"Generated {total_images} labeled images successfully!",
            "dataset_id": dataset_id,
            "estimated_images": (config.get("estimated_images") if isinstance(config, dict) else None),
            "actual_images": total_images,
        })
    try:
        from app.services.credits import reconcile_testdata_charge

        reconcile_testdata_charge(str(run_dir.name), total_images)
    except Exception:
        logger.exception("Testdata credit reconciliation failed for %s", run_dir.name)
    return results


def _load_testdata_config(run_dir: Path) -> Dict[str, Any]:
    cfg = _read_json_dict(str(run_dir / "testdata_config.json"))
    return cfg if isinstance(cfg, dict) else {}


def run_testdata_generator(config: Dict[str, Any], run_dir: Path, progress_cb: Callable, run_id: str):
    """Run the test data generator script (`backend/scripts/1.4_Adj_testL.py`).

    Uses the same fast path as training charts: one yfinance download per symbol +
    matplotlib Agg. Progress comes from the script's progress.json and the growing
    ``output/`` folder.
    """
    try:
        output_dir = run_dir / "output"
        output_dir.mkdir(parents=True, exist_ok=True)

        script_path = _resolve_pipeline_script("1.4_Adj_testL.py")
        cmd = [
            sys.executable,
            str(script_path),
            "--symbols", str(config["symbols"]),
            "--x", str(config["period_length_units"]),
            "--out_dir", str(output_dir),
            "--use_candles", "yes" if config.get("use_candles") else "no",
            "--t", str(config["timeframe"]),
            "--u", str(config["span_unit"]),
            "--o", str(config["span_units_count"]),
            "--w", str(config["future_horizon_bars"]),
            "--f", str(config["tp_frac"]),
            "--s", str(config["sl_frac"]),
            "--img_dim", str(config["img_dim"]),
            "--i1", str(config["end_offset_units"]),
            "--use_sma", "yes" if config.get("use_sma") else "no",
            "--sma_length", str(config.get("sma_length") or 20),
            "--run_id", run_id,
            "--progress_dir", str(run_dir),
        ]

        expected = max(1, int(config.get("period_length_units") or 1))
        n_symbols = max(1, len([s for s in str(config.get("symbols") or "").split(",") if s.strip()]))
        expected_total = max(1, expected * n_symbols)

        progress_cb("generating", 0.05, {"message": "Starting test data generator…"})
        print(f"Starting testdata generator: {' '.join(cmd)}")

        # Output goes to a file: unread pipes fill up (~64 KB) and block the script mid-run.
        log_path = run_dir / "generator.log"
        log_file = open(log_path, "w", encoding="utf-8", errors="replace")
        proc = popen_managed(
            run_id,
            cmd,
            cwd=str(_SCRIPTS_DIR),
            stdout=log_file,
            stderr=subprocess.STDOUT,
            text=True,
        )

        start_t = time.time()
        timeout_s = 1800
        last_count = 0

        while True:
            if _progress_phase_is_cancelled(run_id):
                kill_managed(run_id)
                log_file.close()
                progress_cb("cancelled", 0.0, {"message": "Cancelled by user"})
                return

            ret = proc.poll()
            try:
                png_count = sum(1 for _ in output_dir.glob("*.png"))
            except OSError:
                png_count = 0
            if png_count != last_count or ret is not None:
                last_count = png_count
                frac = min(0.8, 0.05 + 0.75 * (png_count / expected_total))
                progress_cb(
                    "generating",
                    frac,
                    {"message": f"Rendering charts… {png_count} saved"},
                )
            if ret is not None:
                break
            if time.time() - start_t > timeout_s:
                kill_managed(run_id)
                log_file.close()
                if last_count > 0:
                    progress_cb("processing", 0.82, {
                        "message": f"Timed out — saving {last_count} charts already generated…"
                    })
                    _finalize_testdata_from_output(config, run_dir, progress_cb)
                    return
                progress_cb("error", 0.0, {"message": "Test data generation timed out after 30 minutes"})
                return
            time.sleep(0.5)

        log_file.close()
        running_processes.pop(run_id, None)

        if _progress_phase_is_cancelled(run_id):
            progress_cb("cancelled", 0.0, {"message": "Cancelled by user"})
            return

        png_files = sorted(output_dir.glob("*.png"))
        if proc.returncode not in (0, None) and not png_files:
            try:
                error_msg = log_path.read_text(encoding="utf-8", errors="replace")[-500:] or "Unknown error"
            except OSError:
                error_msg = "Unknown error"
            progress_cb("error", 0.0, {"message": f"Test data generation failed: {error_msg}"})
            return

        if not png_files:
            progress_cb("error", 0.0, {"message": "Test data generation produced no chart images (check symbols and test period)"})
            return

        _finalize_testdata_from_output(config, run_dir, progress_cb)

    except Exception as e:
        if _progress_phase_is_cancelled(run_id):
            progress_cb("cancelled", 0.0, {"message": "Cancelled by user"})
            return
        progress_cb("error", 0.0, {"message": f"Test data generation failed: {str(e)[:200]}"})
        raise

@app.post("/trainer/runs", response_model=RunResponse)
async def start_trainer(request: TrainerRequest, background_tasks: BackgroundTasks, http_request: Request):
    """Start a CNN trainer run"""
    uid = get_current_user_id(http_request)
    if request.dataset_id:
        assert_cross_owned(uid, dataset_id=request.dataset_id)
    _validate_training_options(request)
    if request.experiment is not None:
        request.experiment = _experiment_record(request.experiment, uid)
    if trainer_jobs.job_mode_enabled():
        return await _start_trainer_job(request, uid, http_request)
    try:
        from runners.trainer_runner import run_trainer, CancelledError
    except Exception as import_error:
        raise HTTPException(
            status_code=500,
            detail=f"Trainer dependencies not available: {import_error}",
        ) from import_error
    run_id = generate_run_id()

    # Resolve training folder from dataset_id or folder_name
    if request.dataset_id:
        located = _locate_dataset_dir(request.dataset_id, uid)
        dataset_images_dir = os.path.join(located, "images") if located else ""
        if not located or not os.path.exists(dataset_images_dir):
            raise HTTPException(status_code=400, detail=f"Dataset {request.dataset_id} not found")
        from app.services.dataset_provenance import is_test_dataset
        if is_test_dataset(located):
            raise HTTPException(
                status_code=422,
                detail="This dataset is designated as an independent test set and cannot be used for model training. Choose a training dataset and reserve test sets for Backtester.",
            )
        training_folder = dataset_images_dir
    elif request.folder_name:
        from app.services.first_model_library import is_shared_first_model_images_path

        # Homepage beginner launch may point at a platform shared dataset under
        # backend/shared/first_model/datasets/<id>/images. All other folder_name
        # paths stay blocked when auth is required.
        if AUTH_REQUIRED and not is_shared_first_model_images_path(request.folder_name):
            raise HTTPException(status_code=404, detail="Dataset not found")
        training_folder = request.folder_name
    else:
        raise HTTPException(status_code=400, detail="Either dataset_id or folder_name must be provided")

    val_images = _resolve_validation_images(request, uid)
    eff_epochs = 30 if request.use_standard_config else int(request.epochs or 30)
    eff_img_dim = max(int(request.image_height or 224), int(request.image_width or 224))
    beta_limits.check_trainer(
        uid,
        training_images=_count_dataset_images(training_folder),
        validation_images=_count_dataset_images(val_images) if val_images else 0,
        epochs=eff_epochs,
        image_dimension=eff_img_dim,
        tool="improve" if getattr(request, "parent_run_id", None) else "trainer",
    )

    # Register only once the request is valid: registration may charge credits.
    register_run(
        run_id, "trainer", f"/tools/trainer/runs/{run_id}", user_id=uid,
        price=_trainer_price(request, training_folder), http_request=http_request,
        params=_request_params(request),
    )
    _inherit: List[tuple] = []
    if request.dataset_id:
        _inherit.append(("dataset", request.dataset_id))
    if request.validation_dataset_id:
        _inherit.append(("dataset", request.validation_dataset_id))
    if request.generator_run_id:
        _inherit.append(("run", request.generator_run_id))
    trainer_assignment = _assign_run_to_experiment_folder(
        uid, run_id, experiment_folder_id=request.experiment_folder_id, inherit_from=_inherit
    )

    run_dir = Path(get_run_dir(run_id))
    run_dir.mkdir(parents=True, exist_ok=True)

    # Create config with resolved folder
    trainer_config = {**_trainer_config(request), **_label_window_settings(request, uid)}
    trainer_config["folder_name"] = training_folder
    if val_images:
        trainer_config["validation_dataset_path"] = val_images
        trainer_config["validation_source"] = "external_dataset"
        trainer_config["validation_dataset_id"] = request.validation_dataset_id

    # Persist model/training metadata next to the artifacts (no fabricated values:
    # generator-derived fields are only included when the generator config is found on disk).
    _write_trainer_model_metadata(run_id, request, trainer_config)

    # Initialize run status
    cancel_event = threading.Event()
    trainer_runs[run_id] = {
        "status": "running",
        "progress": {"phase": "starting", "percent": 0, "message": "Initializing..."},
        "last_metrics": None,
        "history_preview": [],
        "artifact_paths": [],
        "config": trainer_config,
        "run_dir": run_dir,
        "cancel_event": cancel_event,
        "history": [],
        "training_state": {},
        "worker_active": True,
    }

    def progress_callback(phase: str, percent: int, data: Dict[str, Any]):
        trainer_runs[run_id]["progress"] = {
            "phase": phase,
            "percent": percent,
            **data
        }
        # Only the data-ready event carries train_samples; epoch events also carry "epochs".
        if data.get("train_samples") is not None:
            split = {k: data[k] for k in trainer_jobs._SPLIT_KEYS if data.get(k) is not None}
            trainer_runs[run_id]["training_state"] = {**split, "data_ready_at": time.time()}
        if "epoch" in data:
            trainer_runs[run_id]["last_metrics"] = {
                "epoch": data.get("epoch"),
                "epochs": data.get("epochs"),
                "loss": data.get("loss"),
                "accuracy": data.get("accuracy"),
                "val_loss": data.get("val_loss"),
                "val_accuracy": data.get("val_accuracy")
            }
            # Short preview kept for older clients; the session carries the full history.
            history = trainer_runs[run_id]["history_preview"]
            history.append(trainer_runs[run_id]["last_metrics"])
            if len(history) > 20:
                history.pop(0)
            trainer_runs[run_id]["history"].append(
                {
                    **trainer_runs[run_id]["last_metrics"],
                    **{k: data.get(k) for k in trainer_jobs._EXTRA_EPOCH_KEYS if k in data},
                }
            )

        # Update global run registry
        message = data.get("message", f"{phase}")
        if "epoch" in data:
            epoch = data.get("epoch", 0)
            epochs = data.get("epochs", 0)
            acc = data.get("val_accuracy")
            message = f"Epoch {epoch}/{epochs}" + (f" • Val acc {acc:.3f}" if isinstance(acc, (int, float)) else "")

        update_run_progress(run_id, percent / 100.0, phase, message)

    def run_trainer_safe():
        from app.config import TRAINER_CHECKPOINTS

        trainer_kwargs: Dict[str, Any] = {"cancel_event": cancel_event}
        # In-process local recovery checkpoints (same format as job workers). API kill still
        # loses the live process; checkpoints enable an explicit resume after switching to
        # local_process, or a clearly labelled retry when job mode is unavailable.
        if TRAINER_CHECKPOINTS:
            ckpt_dir = run_dir / "checkpoint"

            def _on_saved(_directory, state):
                try:
                    trainer_jobs.store_checkpoint(run_id, uid, ckpt_dir, state)
                except Exception:
                    logger.exception("Could not record local checkpoint for %s", run_id)

            trainer_kwargs["checkpoint"] = {
                "dir": ckpt_dir,
                "run_id": run_id,
                "user_id": uid,
                "on_saved": _on_saved,
            }
        try:
            run_trainer(trainer_config, run_dir, progress_callback, **trainer_kwargs)
            trainer_runs[run_id]["status"] = "done"
            # Finalize the global registry + on-disk manifest (progress callbacks never
            # carry a terminal status, so without this the manifest stays "running").
            update_run_progress(run_id, 1.0, "completed", "Training completed", "succeeded")
        except CancelledError:
            trainer_runs[run_id]["status"] = "cancelled"
            trainer_runs[run_id]["progress"] = {
                "phase": "cancelled",
                "percent": 0,
                "message": "Training cancelled",
            }
            update_run_progress(run_id, 0.0, "cancelled", "Training cancelled", "cancelled")
        except Exception as exc:
            message = trainer_jobs.public_failure_message(exc)
            trainer_runs[run_id]["status"] = "failed"
            trainer_runs[run_id]["progress"] = {
                "phase": "error",
                "percent": 0,
                "message": message,
            }
            update_run_progress(run_id, 0.0, "error", message, "failed")
            raise
        finally:
            trainer_runs[run_id]["worker_active"] = False

    # Start training in background
    background_tasks.add_task(run_trainer_safe)

    return RunResponse(run_id=run_id, experiment_assignment=trainer_assignment)


def _experiment_record(raw: Any, uid: Optional[str]) -> Dict[str, Any]:
    """Validate an Improve request against runs the user owns and build the stored record."""
    from app.services import experiments

    try:
        req = experiments.sanitize(raw)
        origin = experiments.parse_origin(req.get("origin"))
    except experiments.ExperimentError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    assert_cross_owned(uid, trainer_run_id=req["parent_run_id"])
    parent_meta = _read_json_dict(os.path.join(get_run_dir(req["parent_run_id"]), "model_metadata.json"))
    if parent_meta is None:
        raise HTTPException(status_code=404, detail="The model to improve was not found")

    def load_backtest(bid: str) -> Optional[Dict[str, Any]]:
        assert_cross_owned(uid, run_id=bid)
        d = find_backtest_dir(bid, uid if is_user_uuid(uid) else None)
        return _read_json_dict(str(d / "output" / "backtest_results.json")) if d else None

    if origin["kind"] == "backtest" and not origin["id"]:
        raise HTTPException(status_code=400, detail="A backtest origin needs its run id")
    views = _improve_views(uid)
    anchor, chain = _improve_resolve(req["parent_run_id"], views)
    requested = req.get("anchor_run_id")
    if requested and requested != anchor:
        # A deliberate new session may only start from the parent itself or one of its recorded ancestors.
        if requested != req["parent_run_id"] and requested not in chain:
            raise HTTPException(status_code=400, detail="experiment.anchor_run_id is not an ancestor of the parent model")
        assert_cross_owned(uid, trainer_run_id=requested)
        anchor = requested
    members = [v for rid, v in views.items() if _improve_resolve(rid, views)[0] == anchor]
    histories = [experiments.history_of(v.metadata) for v in members]
    if anchor in views:
        histories.append(experiments.history_of(views[anchor].metadata))
    return experiments.build_record(req, parent_meta, load_backtest, anchor_run_id=anchor, session_histories=histories)


# ---------------------------------------------------------------------------
# Improve: improvement sessions around one fixed original model
# ---------------------------------------------------------------------------


def _improve_views(uid: Optional[str]):
    from app.services import improve_store

    return improve_store.run_views(uid, AUTH_REQUIRED)


def _improve_experiment(view) -> Optional[Dict[str, Any]]:
    from app.services import improve_sessions

    if view is None:
        return None
    return improve_sessions.experiment_of_summary(view.summary, view.metadata)


def _improve_resolve(run_id: str, views: Dict[str, Any]) -> Tuple[str, List[str]]:
    """Anchor of a run using only runs visible to the caller (unknown parents end the walk)."""
    from app.services import improve_sessions

    def exp_of(rid: str) -> Optional[Dict[str, Any]]:
        return _improve_experiment(views.get(rid))

    anchor, chain = improve_sessions.resolve_anchor(run_id, exp_of)
    if anchor != run_id and anchor not in views:
        # The recorded ancestor is not visible (another account, or never registered): stop at the last visible run.
        visible = [r for r in [run_id, *chain] if r in views]
        last = chain[-1] if chain else run_id
        anchor = last if last in views else (visible[-1] if visible else run_id)
        chain = [r for r in chain if r != anchor]
    return anchor, chain


def _improve_session_payload(run_id: str, uid: Optional[str], as_anchor: bool = False) -> Dict[str, Any]:
    from app.services import experiments, improve_sessions

    views = _improve_views(uid)
    if run_id not in views:
        raise HTTPException(status_code=404, detail="Trainer run not found")
    if as_anchor:
        # A deliberate new session: only an ordinary model or one the user explicitly kept can be a new original.
        lifecycle = improve_sessions.lifecycle_of(_improve_experiment(views[run_id]), views[run_id].decision)
        if lifecycle not in (improve_sessions.LIFECYCLE_MODEL, improve_sessions.LIFECYCLE_KEPT):
            raise HTTPException(status_code=409, detail="Keep this candidate before starting a new improvement session from it")
        anchor_id, chain = run_id, []
    else:
        anchor_id, chain = _improve_resolve(run_id, views)
    anchor_view = views.get(anchor_id)
    if anchor_view is None:
        raise HTTPException(status_code=404, detail="The original model was not found")
    member_views = []
    for rid, v in views.items():
        if rid == anchor_id:
            continue
        a, ch = _improve_resolve(rid, views)
        if a == anchor_id:
            member_views.append((v, ch))
    members = [
        {
            "id": v.id,
            "status": canonical_run_status(v.status) or v.status,
            "created_at": v.created_at,
            "summary": v.summary,
            "experiment": _improve_experiment(v),
            "decision": v.decision,
            "name": v.name,
            "chain": [c for c in ch if c != v.id],
        }
        for v, ch in member_views
    ]
    anchor = {
        "id": anchor_id,
        "status": canonical_run_status(anchor_view.status) or anchor_view.status,
        "created_at": anchor_view.created_at,
        "summary": anchor_view.summary,
        "experiment": _improve_experiment(anchor_view),
        "name": anchor_view.name,
    }
    out = improve_sessions.build_session(anchor, members)
    histories = [experiments.history_of(anchor_view.metadata)] + [experiments.history_of(v.metadata) for v, _ in member_views]
    merged = improve_sessions.merge_histories(histories)
    out["selection"] = {
        "history": merged,
        "status": "test_results" if any(h.get("kind") == "backtest" for h in merged) else ("validation_only" if member_views else "original"),
    }
    out["requested_run_id"] = run_id
    out["opened_from_variant"] = run_id != anchor_id
    out["chain"] = chain
    labels = _load_library_labels(uid)
    for e in out["experiments"]:
        e["display_name"] = _labels_for("model", e["run_id"], labels, user_id=uid).get("display_name")
    out["anchor"]["display_name"] = _labels_for("model", anchor_id, labels, user_id=uid).get("display_name")
    return out


@app.get("/api/improve/sessions/{run_id}")
async def get_improve_session(run_id: str, http_request: Request, anchor: Optional[str] = None) -> Dict[str, Any]:
    """The improvement workspace of a model. A variant's id opens the session of its original model;
    ``anchor=self`` deliberately opens the session in which this (kept) model is the original."""
    uid = get_current_user_id(http_request)
    rid = validate_id(run_id, kind="run")
    if AUTH_REQUIRED:
        if not uid:
            raise HTTPException(status_code=401, detail="Not authenticated")
        assert_cross_owned(uid, trainer_run_id=rid)
    return await run_in_threadpool(_improve_session_payload, rid, uid, anchor == "self")


class ImproveDecisionRequest(BaseModel):
    decision: str
    confirm: bool = False
    preferred: bool = False


@app.post("/api/improve/candidates/{run_id}/decision")
async def decide_improve_candidate(run_id: str, body: ImproveDecisionRequest, http_request: Request) -> Dict[str, Any]:
    """Keep (promote), discard (archive, never delete) or restore an Improve candidate. Requires ``confirm``."""
    from app.services import improve_sessions, improve_store

    uid = get_current_user_id(http_request)
    rid = validate_id(run_id, kind="run")
    if AUTH_REQUIRED:
        if not uid:
            raise HTTPException(status_code=401, detail="Not authenticated")
        assert_cross_owned(uid, trainer_run_id=rid)
    if body.decision not in improve_sessions.DECISIONS:
        raise HTTPException(status_code=400, detail="decision must be keep, discard or restore")
    if not body.confirm:
        raise HTTPException(status_code=400, detail="Confirm the decision explicitly")
    views = _improve_views(uid)
    view = views.get(rid)
    if view is None:
        raise HTTPException(status_code=404, detail="Trainer run not found")
    if not _improve_experiment(view):
        raise HTTPException(status_code=400, detail="Only Improve experiments can be kept or discarded; ordinary models are unaffected")
    if body.decision == "keep" and canonical_run_status(view.status) != "succeeded":
        raise HTTPException(status_code=409, detail="Only a completed experiment can be kept")
    record = improve_sessions.apply_decision(view.decision, body.decision, at=time.time(), preferred=body.preferred)
    try:
        improve_store.save_decision(view, record)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Trainer run not found") from exc
    if body.preferred and body.decision == "keep":
        anchor_id, _ = _improve_resolve(rid, views)
        for other_id, other in views.items():
            if other_id == rid or not (other.decision or {}).get("preferred"):
                continue
            if _improve_resolve(other_id, views)[0] == anchor_id:
                improve_store.save_decision(other, {**other.decision, "preferred": False})
    # Discarded candidates use the library's existing archive flag, so every list hides them the same way.
    _update_library_label("model", rid, {"archived": body.decision == "discard"}, user_id=uid)
    return {
        "run_id": rid,
        "decision": record,
        "lifecycle": improve_sessions.lifecycle_of(_improve_experiment(view), record),
    }


def _trainer_config(request: TrainerRequest) -> Dict[str, Any]:
    """The run configuration: the request plus the protocol of the trainer that will run it.
    Older runs have no trainer_protocol key and keep their original meaning."""
    from runners.trainer_options import PROTOCOL

    return {**request.dict(), "trainer_protocol": PROTOCOL}


def _label_window_settings(request: TrainerRequest, uid: Optional[str]) -> Dict[str, Any]:
    """Outcome horizon for purging: the user's explicit value, else the generator's settings."""
    if request.label_horizon_bars is not None:
        return {
            "label_horizon_bars": request.label_horizon_bars,
            "label_timeframe": request.label_timeframe or "1d",
            "label_horizon_source": "user",
        }
    gid = request.generator_run_id
    if not gid and request.dataset_id:
        gid = _resolve_generator_run_id_for_dataset(request.dataset_id, uid)
    gen = _load_generator_config_from_disk(str(gid)) if gid else None
    if gen and gen.get("horizonBars") and gen.get("timeframe") in ("1d", "1wk", "1mo"):
        return {
            "label_horizon_bars": int(gen["horizonBars"]),
            "label_timeframe": gen["timeframe"],
            "label_horizon_source": "generator_config",
        }
    return {"label_horizon_source": None}


def _validate_training_options(request: TrainerRequest) -> None:
    from runners import trainer_options
    from runners.cnn_architectures import check_input, resolve

    try:
        arch = resolve(request.architecture)
        if not request.use_standard_config and request.image_height and request.image_width:
            check_input(arch, (request.image_height, request.image_width))
        else:
            check_input(arch, (224, 224))
        opts = trainer_options.resolve(_trainer_config(request))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if opts["transfer"]["mode"] != "scratch" and not arch.supports_transfer:
        raise HTTPException(status_code=400, detail=f"{arch.label} has no pretrained weights; train it from scratch")
    if request.validation_method not in (None, "random", "chronological"):
        raise HTTPException(status_code=400, detail="validation_method must be 'random' or 'chronological'")
    if request.validation_source not in (None, "internal", "external_dataset"):
        raise HTTPException(status_code=400, detail="validation_source must be 'internal' or 'external_dataset'")
    if request.validation_source == "external_dataset" and not request.validation_dataset_id:
        raise HTTPException(status_code=400, detail="validation_dataset_id is required for external validation")
    if request.input_pipeline not in (None, "files", "shards"):
        raise HTTPException(status_code=400, detail="input_pipeline must be 'files' or 'shards'")
    if request.embargo_days is not None and not 0 <= request.embargo_days <= 3650:
        raise HTTPException(status_code=400, detail="embargo_days must be between 0 and 3650")
    if request.accelerator not in (None, "cpu", "gpu"):
        raise HTTPException(status_code=400, detail="accelerator must be 'cpu' or 'gpu'")
    if request.accelerator == "gpu" and not (trainer_jobs.job_mode_enabled() and trainer_jobs.gpu_enabled()):
        raise HTTPException(status_code=409, detail="GPU training is not available on this server")


def _resolve_validation_images(request: "TrainerRequest", uid: Optional[str]) -> Optional[str]:
    """Images folder for a separate validation dataset, or None when validation is internal."""
    if (request.validation_source or "internal") != "external_dataset":
        return None
    if not request.validation_dataset_id:
        raise HTTPException(status_code=400, detail="validation_dataset_id is required for external validation")
    if request.dataset_id and request.validation_dataset_id == request.dataset_id:
        raise HTTPException(
            status_code=400,
            detail="The validation dataset must be different from the training dataset",
        )
    assert_cross_owned(uid, dataset_id=request.validation_dataset_id)
    located = _locate_dataset_dir(request.validation_dataset_id, uid)
    images_dir = os.path.join(located, "images") if located else ""
    if not located or not os.path.isdir(images_dir):
        raise HTTPException(status_code=400, detail=f"Validation dataset {request.validation_dataset_id} not found")
    return images_dir


@app.get("/trainer/architectures")
async def list_trainer_architectures():
    """Versioned CNN profiles. convolve-cnn-v1 is the default and the original model."""
    from runners.cnn_architectures import public_catalog
    from runners.trainer_options import public_schema

    return {
        "architectures": public_catalog(),
        "accelerators": ["cpu", "gpu"] if trainer_jobs.job_mode_enabled() and trainer_jobs.gpu_enabled() else ["cpu"],
        "options": public_schema(),
    }


@app.post("/trainer/split-preview")
async def trainer_split_preview(body: SplitPreviewRequest, http_request: Request):
    """Partitions a run with these settings would use: counts, label distributions, periods and
    purged charts. The same code splits the data at training time (runners/data_split.py /
    runners/validation_dataset.py)."""
    from starlette.concurrency import run_in_threadpool

    from runners import data_split
    from runners import validation_dataset as vds

    uid = get_current_user_id(http_request)
    assert_cross_owned(uid, dataset_id=body.dataset_id)
    if body.generator_run_id:
        assert_cross_owned(uid, run_id=body.generator_run_id)
    located = _locate_dataset_dir(body.dataset_id, uid)
    images_dir = os.path.join(located, "images") if located else ""
    if not located or not os.path.isdir(images_dir):
        raise HTTPException(status_code=404, detail="Dataset not found")
    window = _label_window_settings(
        TrainerRequest(
            model_name="preview.keras",
            dataset_id=body.dataset_id,
            generator_run_id=body.generator_run_id,
            label_horizon_bars=body.label_horizon_bars,
            label_timeframe=body.label_timeframe,
        ),
        uid,
    )
    source = body.validation_source or "internal"
    if source == "external_dataset":
        if not body.validation_dataset_id:
            return {"ok": False, "error": "Choose a separate validation dataset.", "label_window": window}
        if body.validation_dataset_id == body.dataset_id:
            return {
                "ok": False,
                "error": "The validation dataset must be different from the training dataset.",
                "label_window": window,
            }
        assert_cross_owned(uid, dataset_id=body.validation_dataset_id)
        val_located = _locate_dataset_dir(body.validation_dataset_id, uid)
        val_images = os.path.join(val_located, "images") if val_located else ""
        if not val_located or not os.path.isdir(val_images):
            return {"ok": False, "error": "Validation dataset not found.", "label_window": window}
        try:
            plan, ext_meta = await run_in_threadpool(
                lambda: vds.plan_external_validation(
                    images_dir,
                    val_images,
                    horizon_bars=window.get("label_horizon_bars"),
                    timeframe=window.get("label_timeframe"),
                    test_fraction=float(body.test_fraction or 0.0),
                    seed=7 if body.random_seed is None else int(body.random_seed),
                    purge_chart_windows=True if body.purge_chart_windows is None else bool(body.purge_chart_windows),
                    embargo_bars=int(body.embargo_bars or 0),
                    require_compatible=True,
                )
            )
        except (data_split.SplitError, vds.ValidationDatasetError) as exc:
            return {"ok": False, "error": str(exc), "label_window": window}
        return {
            "ok": True,
            "plan": plan.summary(),
            "label_window": window,
            "validation_source": "external_dataset",
            "validation_dataset_id": body.validation_dataset_id,
            "external_validation": {
                k: v for k, v in ext_meta.items() if k != "compatibility"
            },
            "compatibility": {
                "compatible": (ext_meta.get("compatibility") or {}).get("compatible"),
                "reason": (ext_meta.get("compatibility") or {}).get("reason"),
                "mismatches": (ext_meta.get("compatibility") or {}).get("mismatches"),
                "warnings": (ext_meta.get("compatibility") or {}).get("warnings"),
                "symbol_universe": (ext_meta.get("compatibility") or {}).get("symbol_universe"),
                "natural_stream": (ext_meta.get("compatibility") or {}).get("natural_stream"),
                "economic_readiness": (ext_meta.get("compatibility") or {}).get("economic_readiness"),
                "train": {
                    "decision_period": (ext_meta.get("compatibility") or {}).get("train", {}).get("decision_period"),
                    "symbols": (ext_meta.get("compatibility") or {}).get("train", {}).get("symbols"),
                    "label_counts": (ext_meta.get("compatibility") or {}).get("train", {}).get("label_counts"),
                    "n_sample_records": (ext_meta.get("compatibility") or {}).get("train", {}).get("n_sample_records"),
                    "missing_metadata": (ext_meta.get("compatibility") or {}).get("train", {}).get("missing_metadata"),
                    "config_sha256": (ext_meta.get("compatibility") or {}).get("train", {}).get("config_sha256"),
                },
                "validation": {
                    "decision_period": (ext_meta.get("compatibility") or {}).get("validation", {}).get("decision_period"),
                    "symbols": (ext_meta.get("compatibility") or {}).get("validation", {}).get("symbols"),
                    "label_counts": (ext_meta.get("compatibility") or {}).get("validation", {}).get("label_counts"),
                    "n_sample_records": (ext_meta.get("compatibility") or {}).get("validation", {}).get("n_sample_records"),
                    "missing_metadata": (ext_meta.get("compatibility") or {}).get("validation", {}).get("missing_metadata"),
                    "config_sha256": (ext_meta.get("compatibility") or {}).get("validation", {}).get("config_sha256"),
                    "natural_stream": (ext_meta.get("compatibility") or {}).get("validation", {}).get("natural_stream"),
                    "economic_readiness": (ext_meta.get("compatibility") or {}).get("validation", {}).get(
                        "economic_readiness"
                    ),
                },
            },
        }

    method = body.validation_method or "chronological"
    try:
        plan = await run_in_threadpool(
            lambda: data_split.plan_from_folder(
                images_dir,
                horizon_bars=window.get("label_horizon_bars"),
                timeframe=window.get("label_timeframe"),
                method=method,
                val_fraction=0.2 if body.val_split is None else float(body.val_split),
                test_fraction=float(body.test_fraction or 0.0),
                seed=7 if body.random_seed is None else int(body.random_seed),
                purge_chart_windows=True if body.purge_chart_windows is None else bool(body.purge_chart_windows),
                embargo_bars=int(body.embargo_bars or 0),
            )
        )
    except data_split.SplitError as exc:
        return {"ok": False, "error": str(exc), "label_window": window, "validation_source": "internal"}
    return {"ok": True, "plan": plan.summary(), "label_window": window, "validation_source": "internal"}


@app.post("/trainer/runs/{run_id}/resume")
async def resume_trainer_run(run_id: str = Depends(require_owned_run)):
    """Continue a failed, interrupted or cancelled job-mode run from its last epoch checkpoint
    (same run id, same configuration, remaining epochs only). Starting again from scratch is a new run."""
    from starlette.concurrency import run_in_threadpool

    from app.billing.gates import require_feature

    owner = lookup_run_owner(run_id)
    require_feature(owner, "research.run")
    beta_limits.check_tool_submission(owner, tool="trainer")
    if not trainer_jobs.job_mode_enabled():
        raise HTTPException(
            status_code=409,
            detail="Resuming needs TRAINER_EXECUTION=local_process (local) or cloud_run_job",
        )
    ok, detail = await run_in_threadpool(trainer_jobs.requeue_for_resume, run_id)
    if not ok:
        raise HTTPException(status_code=409, detail=detail)
    return {
        "run_id": run_id,
        "status": "queued" if detail == "queued" else "starting",
        "continuation_mode": "approximate",
    }


def _request_params(request: BaseModel) -> Dict[str, Any]:
    dump = getattr(request, "model_dump", None)
    return dump() if callable(dump) else request.dict()


def _trainer_price(request: TrainerRequest, images_dir: Optional[str]):
    return pricing.quote(
        "trainer",
        {
            "use_standard_config": request.use_standard_config,
            "image_height": request.image_height,
            "image_width": request.image_width,
            "epochs": request.epochs,
            "val_split": request.val_split,
            "dataset_images": _count_dataset_images(images_dir),
        },
    )


async def _start_trainer_job(
    request: TrainerRequest, uid: Optional[str], http_request: Optional[Request] = None
) -> RunResponse:
    """Queue the run and start a training worker (local_process or Cloud Run Job). No TF in the API."""
    from starlette.concurrency import run_in_threadpool

    from app.services.durable_outputs import publish_dataset_dir

    if not uid or not is_user_uuid(uid):
        raise HTTPException(status_code=400, detail="Job-mode training requires a signed-in user")
    if not request.dataset_id:
        raise HTTPException(status_code=400, detail="Job-mode training requires a dataset_id")
    if request.accelerator == "gpu" and trainer_jobs.local_process_mode():
        raise HTTPException(status_code=400, detail="GPU training is not available with local_process on this machine")
    located = _locate_dataset_dir(request.dataset_id, uid)
    images_dir = os.path.join(located, "images") if located else ""
    if not located or not os.path.isdir(images_dir):
        raise HTTPException(status_code=400, detail=f"Dataset {request.dataset_id} not found")
    from app.services.dataset_provenance import is_test_dataset
    if is_test_dataset(located):
        raise HTTPException(
            status_code=422,
            detail="This dataset is designated as an independent test set and cannot be used for model training. Choose a training dataset and reserve test sets for Backtester.",
        )
    val_images = _resolve_validation_images(request, uid)
    epochs = 30 if request.use_standard_config else request.epochs
    eff_img_dim = max(int(request.image_height or 224), int(request.image_width or 224))
    train_img_count = _count_dataset_images(images_dir)
    val_img_count = _count_dataset_images(val_images) if val_images else 0
    # BETA-01: Enforce admission, concurrency, epochs, and combined train+val image cap
    # BEFORE publishing datasets to durable storage or allocating worker jobs.
    beta_limits.check_trainer(
        uid,
        training_images=train_img_count,
        validation_images=val_img_count,
        epochs=int(epochs or 30),
        image_dimension=eff_img_dim,
        tool="improve" if getattr(request, "parent_run_id", None) else "trainer",
    )
    # Ensure an ownership row exists for local disk datasets (registry may be SQLite-only).
    if APP_PROFILE == "local":
        record_user_dataset(request.dataset_id, uid, source="local_disk", kind="training", path=located)
    stored, err = trainer_jobs.dataset_is_stored(request.dataset_id, uid)
    if not stored:
        ok, publish_err = await run_in_threadpool(publish_dataset_dir, request.dataset_id, uid, Path(located))
        stored, err = trainer_jobs.dataset_is_stored(request.dataset_id, uid) if ok else (False, publish_err)
    # Local: images on disk are enough even if durable metadata could not be written.
    if not stored and APP_PROFILE == "local" and os.path.isdir(images_dir):
        stored, err = True, ""
    if not stored:
        raise HTTPException(status_code=409, detail=err)
    if val_images and request.validation_dataset_id:
        val_located = _locate_dataset_dir(request.validation_dataset_id, uid)
        if APP_PROFILE == "local" and val_located:
            record_user_dataset(
                request.validation_dataset_id, uid, source="local_disk", kind="validation", path=val_located
            )
        val_stored, val_err = trainer_jobs.dataset_is_stored(request.validation_dataset_id, uid)
        if not val_stored and val_located:
            ok, publish_err = await run_in_threadpool(
                publish_dataset_dir, request.validation_dataset_id, uid, Path(val_located)
            )
            val_stored, val_err = (
                trainer_jobs.dataset_is_stored(request.validation_dataset_id, uid)
                if ok
                else (False, publish_err)
            )
        if not val_stored and APP_PROFILE == "local" and val_images:
            val_stored, val_err = True, ""
        if not val_stored:
            raise HTTPException(status_code=409, detail=val_err or "Validation dataset is not stored durably")
    refusal = await run_in_threadpool(
        trainer_jobs.queue_admission_error, uid, train_img_count + val_img_count, epochs
    )
    if refusal:
        raise HTTPException(status_code=429, detail=refusal)

    run_id = generate_run_id()
    register_run(
        run_id, "trainer", f"/tools/trainer/runs/{run_id}", user_id=uid, status="queued",
        price=_trainer_price(request, images_dir), http_request=http_request,
        params=_request_params(request),
    )
    _job_inherit: List[tuple] = []
    if request.dataset_id:
        _job_inherit.append(("dataset", request.dataset_id))
    if request.validation_dataset_id:
        _job_inherit.append(("dataset", request.validation_dataset_id))
    if request.generator_run_id:
        _job_inherit.append(("run", request.generator_run_id))
    job_assignment = _assign_run_to_experiment_folder(
        uid, run_id, experiment_folder_id=request.experiment_folder_id, inherit_from=_job_inherit
    )
    # The job owns progress; a cached registry entry here would hide its updates.
    all_runs.pop(run_id, None)
    trainer_config = {**_trainer_config(request), **_label_window_settings(request, uid)}
    trainer_config["folder_name"] = images_dir
    if val_images:
        trainer_config["validation_dataset_path"] = val_images
        trainer_config["validation_source"] = "external_dataset"
        trainer_config["validation_dataset_id"] = request.validation_dataset_id
    try:
        metadata = _write_trainer_model_metadata(run_id, request, trainer_config)
        trainer_jobs.save_job_payload(
            run_id, trainer_config, request.dataset_id, metadata, accelerator=request.accelerator or "cpu"
        )
        ok, detail = await run_in_threadpool(trainer_jobs.submit, run_id, uid)
    except Exception as exc:
        update_pipeline_run_state(
            run_id,
            status="failed",
            progress=0.0,
            stage="error",
            message=f"Could not enqueue training job: {exc}"[:500],
        )
        raise HTTPException(
            status_code=503,
            detail={"code": "worker_unavailable", "message": f"Could not enqueue training job: {exc}"[:500], "run_id": run_id},
        ) from exc
    if not ok:
        raise HTTPException(status_code=503, detail=detail)
    return RunResponse(run_id=run_id, experiment_assignment=job_assignment)


@app.post("/trainer/runs/{run_id}/cancel")
async def cancel_trainer_run(run_id: str = Depends(require_owned_run)):
    """Cancel a running trainer job"""
    run = trainer_runs.get(run_id)
    if not run:
        # Still try unified cancel (progress + registry) so UI can clear the run
        return cancel_run_process(run_id, "Training cancelled")
    if run.get("status") != "running":
        return {"status": run.get("status"), "message": "Run is not active"}
    return cancel_run_process(run_id, "Training cancelled")

@app.get("/trainer/runs/{run_id}", response_model=TrainerProgressResponse)
async def get_trainer_progress(run_id: str = Depends(require_owned_run)):
    """Trainer run status plus the full session view (works after navigation, refresh and API restart)."""
    from app.services import trainer_session

    row = fetch_pipeline_run_state(run_id)
    if run_id in trainer_runs:
        live = trainer_runs[run_id]
        run_dir = str(live.get("run_dir") or get_run_dir(run_id))
        session = trainer_session.build_session(
            run_id,
            run_dir,
            status=live["status"],
            progress=live.get("progress") or {},
            live_history=live.get("history") or None,
            live_state=live.get("training_state") or None,
            row=row,
            dataset_summary=_trainer_dataset_summary(run_dir),
            worker_active=bool(live.get("worker_active")),
        )
        return TrainerProgressResponse(
            status=live["status"],
            progress=live.get("progress") or {},
            last_metrics=live.get("last_metrics"),
            history_preview=live.get("history_preview") or [],
            artifact_paths=live.get("artifact_paths") or [],
            session=session,
        )

    if trainer_jobs.job_mode_enabled():
        from starlette.concurrency import run_in_threadpool

        # Pollers advance the queue: no API instance has to stay up just to start waiting runs.
        await run_in_threadpool(trainer_jobs.pump_queue_if_due)
    job_view = trainer_jobs.progress_response(run_id)
    if job_view is not None:
        run_dir = get_run_dir(run_id)
        session = trainer_session.build_session(
            run_id,
            run_dir,
            status=job_view["status"],
            progress=job_view["progress"],
            live_history=job_view.get("history") or None,
            live_state=job_view.get("training_state") or None,
            row=job_view.get("row") or row,
            dataset_summary=_trainer_dataset_summary(run_dir),
            worker_active=None,
            worker_timings=job_view.get("worker_timings") or None,
        )
        session["resumable_from_epoch"] = job_view.get("resumable_from_epoch")
        if job_view.get("resumable_from_epoch"):
            session["continuation_mode"] = "approximate"
        elif job_view["status"] in ("failed", "cancelled"):
            session["retry_only"] = True
        session["queue"] = (job_view.get("progress") or {}).get("queue")
        return TrainerProgressResponse(
            status=job_view["status"],
            progress=job_view["progress"],
            last_metrics=job_view.get("last_metrics"),
            history_preview=job_view.get("history_preview") or [],
            artifact_paths=job_view.get("artifact_paths") or [],
            session=session,
        )

    # Not owned by this process: rebuild from the run directory and the pipeline_runs row.
    run_dir = get_run_dir(run_id)
    has_dir = os.path.isdir(run_dir)
    model_found = has_dir and _find_trained_model_file(run_dir) is not None
    db_status = canonical_run_status((row or {}).get("status"))
    finished_on_disk = model_found and os.path.isfile(os.path.join(run_dir, "summary.json"))
    if db_status == "succeeded" or (finished_on_disk and db_status in (None, "running")):
        status, progress = "done", {"phase": "completed", "percent": 100, "message": "Training completed"}
    elif db_status in ("failed", "interrupted"):
        message = (row or {}).get("error_summary") or (row or {}).get("message") or "Training failed"
        if db_status == "interrupted":
            message = (
                "Training stopped because the API process exited before this worker finished. "
                "If a recovery checkpoint exists, use Resume to continue from the last completed epoch."
            )
        status, progress = "failed", {"phase": "error", "percent": 0, "message": message}
    elif db_status == "cancelled":
        status, progress = "cancelled", {"phase": "cancelled", "percent": 0, "message": "Training cancelled"}
    elif db_status in ("running", "queued"):
        # A row says running but no live state here: another worker may own it. Report what is recorded.
        status = "running"
        progress = {
            "phase": (row or {}).get("stage") or "starting",
            "percent": round(float((row or {}).get("progress") or 0) * 100),
            "message": (row or {}).get("message") or "",
        }
    else:
        raise HTTPException(status_code=404, detail="Trainer run not found")

    if status == "done" and db_status == "succeeded" and not model_found and not has_dir:
        raise HTTPException(status_code=404, detail="Trainer run not found")

    session = trainer_session.build_session(
        run_id,
        run_dir if has_dir else None,
        status=status,
        progress=progress,
        row=row,
        dataset_summary=_trainer_dataset_summary(run_dir) if has_dir else None,
        worker_active=False if status != "running" else None,
    )
    if status in ("failed", "cancelled") and db_status in ("failed", "interrupted", "cancelled"):
        owner = (row or {}).get("user_id") or lookup_run_owner(run_id)
        session["resumable_from_epoch"] = trainer_jobs.disk_checkpoint_epochs(run_id, owner)
        if session.get("resumable_from_epoch"):
            session["continuation_mode"] = "approximate"
        else:
            session["retry_only"] = True
    history = session.get("history") or []
    return TrainerProgressResponse(
        status=status,
        progress=progress,
        last_metrics=history[-1] if history else None,
        history_preview=history[-20:],
        artifact_paths=["model", "metrics", "summary", "history"] if status == "done" else [],
        session=session,
    )


def _trainer_dataset_summary(run_dir: str) -> Optional[Dict[str, Any]]:
    """summary.json of the dataset a training run used (owner lookup via the run's owner)."""
    meta = _read_json_dict(os.path.join(run_dir, "model_metadata.json")) or {}
    dataset_id = meta.get("dataset_id")
    if not dataset_id:
        return None
    try:
        located = _locate_dataset_dir(str(dataset_id), lookup_run_owner(Path(run_dir).name), restore=False)
    except Exception:
        return None
    if not located:
        return None
    return _read_json_dict(os.path.join(located, "summary.json"))


@app.get("/trainer/runs/{run_id}/history")
async def get_trainer_history(run_id: str = Depends(require_owned_run)):
    """Per-epoch metrics: history.json after training, metrics.jsonl while it runs. Missing values are null.

    Analysis runs resolve to the trainer run recorded in their analysis_context.json.
    """
    from app.services import trainer_session

    run_dir = get_run_dir(run_id)
    if not os.path.exists(run_dir):
        raise HTTPException(status_code=404, detail="Trainer run not found")
    source_dir = run_dir
    context = _read_json_dict(os.path.join(run_dir, "analysis_context.json")) or {}
    source_trainer = context.get("source_trainer_run_id")
    if source_trainer and not trainer_session.disk_history(run_dir):
        try:
            validate_id(str(source_trainer))
            owner = lookup_run_owner(run_id)
            if AUTH_REQUIRED and owner:
                assert_cross_owned(owner, trainer_run_id=str(source_trainer))
            source_dir = get_run_dir(str(source_trainer))
        except HTTPException:
            return []
        except ValueError:
            return []
    summary = _read_json_dict(os.path.join(source_dir, "summary.json")) or {}
    val_samples = summary.get("val_samples")
    return trainer_session.normalize_history(
        trainer_session.disk_history(source_dir),
        val_samples=val_samples if isinstance(val_samples, int) else None,
    )


@app.get("/trainer/runs/{run_id}/download/model")
async def download_trainer_model(run_id: str = Depends(require_owned_run)):
    """Download the trained model file"""
    run_dir = get_run_dir(run_id)
    if not os.path.exists(run_dir):
        raise HTTPException(status_code=404, detail="Trainer run not found")

    # Look for model files in the run directory
    model_extensions = ['.keras', '.h5', '.pkl', '.joblib']
    model_file = None
    for filename in os.listdir(run_dir):
        if any(filename.endswith(ext) for ext in model_extensions):
            model_file = filename
            break

    if not model_file:
        raise HTTPException(status_code=404, detail="Model not found")

    model_path = os.path.join(run_dir, model_file)
    # Prefer the user-facing training name so re-uploads can rematch by filename.
    download_name = model_file
    meta = _read_json_dict(os.path.join(run_dir, "model_metadata.json")) or {}
    named = meta.get("model_name")
    if isinstance(named, str) and named.strip().lower().endswith((".keras", ".h5")):
        download_name = Path(named.strip()).name

    return stream_file_response(model_path, os.path.basename(download_name))


@app.get("/trainer/runs/{run_id}/research")
async def trainer_research_summary(run_id: str = Depends(require_owned_run)):
    """Research checkpoint index + selections for a finished (or in-progress) run."""
    from runners import research_mode as research_mod

    run_dir = Path(get_run_dir(run_id))
    if not run_dir.is_dir():
        raise HTTPException(status_code=404, detail="Trainer run not found")
    summary = _read_json_dict(str(run_dir / "summary.json")) or {}
    index = research_mod.load_index(run_dir) or {}
    research = summary.get("research") if isinstance(summary.get("research"), dict) else {}
    return {
        "run_id": run_id,
        "research": research,
        "index": {
            "retention": index.get("retention"),
            "criteria": index.get("criteria"),
            "primary_metric": index.get("primary_metric"),
            "selections": index.get("selections") or research.get("selections"),
            "checkpoints": index.get("checkpoints") or research.get("checkpoints"),
            "predictions_epochs": sorted(
                int(k) for k in (index.get("predictions") or {}) if str(k).isdigit()
            ),
        },
        "available_weight_epochs": sorted(research_mod.available_weight_epochs(run_dir)),
    }


@app.get("/trainer/runs/{run_id}/research/export")
async def trainer_research_export(
    run_id: str = Depends(require_owned_run),
    export_format: str = "json",
):
    """CSV or JSON export of research configuration, selections, index and per-epoch metrics (no weights)."""
    from runners import research_mode as research_mod

    run_dir = Path(get_run_dir(run_id))
    if not run_dir.is_dir():
        raise HTTPException(status_code=404, detail="Trainer run not found")
    summary = _read_json_dict(str(run_dir / "summary.json")) or {}
    meta = _read_json_dict(str(run_dir / "model_metadata.json")) or {}
    index = research_mod.load_index(run_dir) or {}
    history = trainer_session.normalize_history(
        trainer_session.disk_history(str(run_dir)),
        val_samples=summary.get("val_samples") if isinstance(summary.get("val_samples"), int) else None,
    )
    research = summary.get("research") if isinstance(summary.get("research"), dict) else {}
    selections = (index.get("selections") or research.get("selections") or {})
    fmt = (export_format or "json").strip().lower()
    if fmt == "csv":
        import csv
        import io

        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(
            [
                "epoch",
                "val_loss",
                "val_accuracy",
                "val_precision",
                "val_f1",
                "val_auc",
                "val_pr_auc",
                "val_balanced_accuracy",
                "val_asv",
                "val_vtr",
                "val_positive_predictions",
                "val_positive_signals",
                "val_vtr_executed_trades",
            ]
        )
        for row in history:
            writer.writerow(
                [
                    row.get("epoch"),
                    row.get("val_loss"),
                    row.get("val_accuracy"),
                    row.get("val_precision"),
                    row.get("val_f1"),
                    row.get("val_auc"),
                    row.get("val_pr_auc"),
                    row.get("val_balanced_accuracy"),
                    row.get("val_asv"),
                    row.get("val_vtr"),
                    row.get("val_positive_predictions"),
                    row.get("val_positive_signals"),
                    row.get("val_vtr_executed_trades"),
                ]
            )
        writer.writerow([])
        writer.writerow(["criterion", "status", "epoch", "value", "primary", "reason"])
        for metric, sel in selections.items():
            if not isinstance(sel, dict):
                continue
            writer.writerow(
                [
                    metric,
                    sel.get("status"),
                    sel.get("epoch"),
                    sel.get("value"),
                    sel.get("primary"),
                    sel.get("reason"),
                ]
            )
        out = run_dir / "research" / "research_export.csv"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(buf.getvalue(), encoding="utf-8")
        return stream_file_response(str(out), f"training_{run_id}_research.csv")

    payload = {
        "export_version": 1,
        "run_id": run_id,
        "training_methodology": summary.get("training_methodology") or (summary.get("options") or {}).get("training_methodology"),
        "options": summary.get("options"),
        "training_config": meta.get("training_config"),
        "research": research,
        "checkpoint_index": {
            k: index.get(k)
            for k in (
                "version",
                "retention",
                "primary_metric",
                "criteria",
                "selections",
                "checkpoints",
                "predictions",
                "architecture",
                "manifest_sha256",
            )
            if k in index
        },
        "history": history,
        "reproducibility": summary.get("reproducibility"),
        "asv": summary.get("asv"),
        "vtr": summary.get("vtr"),
        "note": "Weights artifacts are not bundled; download predictions separately if needed.",
    }
    out = run_dir / "research" / "research_export.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")
    return stream_file_response(str(out), f"training_{run_id}_research.json")


@app.get("/trainer/runs/{run_id}/research/predictions/{epoch}")
async def trainer_research_predictions(epoch: int, run_id: str = Depends(require_owned_run)):
    from runners import research_mode as research_mod

    run_dir = Path(get_run_dir(run_id))
    path = research_mod.predictions_path(run_dir, int(epoch))
    if not path.is_file():
        raise HTTPException(status_code=404, detail=f"No research predictions for epoch {epoch}")
    return stream_file_response(str(path), f"training_{run_id}_epoch_{epoch:04d}_predictions.json.gz")


class ResearchMaterializeRequest(BaseModel):
    epoch: int
    criterion: Optional[str] = None
    model_name: Optional[str] = None


@app.post("/trainer/runs/{run_id}/research/materialize")
async def trainer_research_materialize(body: ResearchMaterializeRequest, run_id: str = Depends(require_owned_run)):
    """Materialise a retained research checkpoint as an ordinary .keras model with lineage."""
    from runners import research_mode as research_mod
    from runners.cnn_architectures import build_model as build_arch

    run_dir = Path(get_run_dir(run_id))
    if not run_dir.is_dir():
        raise HTTPException(status_code=404, detail="Trainer run not found")
    if int(body.epoch) not in research_mod.available_weight_epochs(run_dir):
        raise HTTPException(
            status_code=404,
            detail=(
                f"Weights for epoch {body.epoch} are unavailable under the current research retention policy. "
                "Efficient mode only keeps best epochs for selected criteria; Full mode keeps every completed epoch."
            ),
        )
    summary = _read_json_dict(str(run_dir / "summary.json")) or {}
    meta = _read_json_dict(str(run_dir / "model_metadata.json")) or {}
    cfg = meta.get("training_config") if isinstance(meta.get("training_config"), dict) else {}
    opts = summary.get("options") if isinstance(summary.get("options"), dict) else {}
    arch_id = (summary.get("model") or {}).get("architecture") or cfg.get("architecture") or "original_v1"
    img = cfg.get("image_height") or 224
    img_w = cfg.get("image_width") or img
    derived_name = body.model_name or f"{Path(str(meta.get('model_name') or 'model')).stem}_e{int(body.epoch):04d}.keras"
    if not str(derived_name).lower().endswith(".keras"):
        derived_name = f"{derived_name}.keras"
    out_dir = run_dir / "research" / "materialized"
    out_path = out_dir / Path(derived_name).name

    def _build():
        return build_arch(str(arch_id), (int(img), int(img_w)))

    criterion = body.criterion or (opts.get("selection_metric"))
    selection_value = None
    research = summary.get("research") if isinstance(summary.get("research"), dict) else {}
    selections = research.get("selections") if isinstance(research.get("selections"), dict) else {}
    if criterion and isinstance(selections.get(criterion), dict):
        selection_value = selections[criterion].get("value")
    if selection_value is None:
        # Fall back to per-epoch history for this epoch (recorded values only).
        for row in trainer_session.disk_history(str(run_dir)) or []:
            if isinstance(row, dict) and row.get("epoch") == int(body.epoch) and criterion:
                selection_value = row.get(criterion)
                break

    try:
        lineage = research_mod.materialize_checkpoint(
            run_dir,
            int(body.epoch),
            build_model_fn=_build,
            output_path=out_path,
            lineage={
                "parent_research_run_id": run_id,
                "source_checkpoint_epoch": int(body.epoch),
                "selection_criterion": criterion,
                "selection_metric_value": selection_value,
                "original_training_methodology": summary.get("training_methodology") or opts.get("training_methodology"),
                "prediction_threshold": opts.get("prediction_threshold"),
                "economic_costs": opts.get("economic_costs"),
                "execution": opts.get("execution"),
                "dataset_id": meta.get("dataset_id") or cfg.get("dataset_id"),
                "validation_dataset_id": opts.get("validation_dataset_id") or cfg.get("validation_dataset_id"),
                "architecture": arch_id,
                "image_size": [int(img), int(img_w)],
                "training_objective": opts.get("training_objective") or "binary_crossentropy",
            },
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"Materialisation failed: {exc}") from exc

    from app.services import model_identity

    identity = model_identity.identity_block(summary, meta, research_lineage=lineage)
    companion = {
        "schema_version": 1,
        "source": "research_materialized",
        "training_run_id": run_id,
        "model_name": out_path.name,
        "created_at": time.time(),
        "identity": identity,
        "research_lineage": identity.get("research_lineage"),
        "training_methodology": identity.get("training_methodology"),
        "selection_metric": identity.get("selection_metric"),
        "prediction_threshold": identity.get("prediction_threshold"),
        "economic_costs": identity.get("economic_costs") or opts.get("economic_costs"),
        "execution": identity.get("execution") or opts.get("execution"),
        "dataset_id": meta.get("dataset_id"),
        "validation_dataset_id": opts.get("validation_dataset_id"),
        "training_config": meta.get("training_config"),
        "generator_run_id": meta.get("generator_run_id"),
        "generator_config": meta.get("generator_config"),
    }
    for key in ("symbols", "timeframe", "takeProfitFraction", "stopLossFraction", "horizonBars", "imageDimension"):
        if meta.get(key) is not None:
            companion[key] = meta[key]
    try:
        (out_path.with_suffix(out_path.suffix + ".metadata.json")).write_text(
            json.dumps(companion, indent=2, default=str), encoding="utf-8"
        )
    except OSError:
        pass

    library_id = f"{run_id}.e{int(body.epoch):04d}"
    return {
        "status": "ok",
        "run_id": run_id,
        "epoch": int(body.epoch),
        "model_path": str(out_path),
        "model_name": out_path.name,
        "library_model_id": library_id,
        "download_url": f"/trainer/runs/{run_id}/research/materialized/{out_path.name}",
        "backtester_hint": {
            "trainer_run_id": run_id,
            "research_epoch": int(body.epoch),
            "research_model": out_path.name,
            "research_criterion": criterion,
        },
        "lineage": lineage,
        "identity": identity,
    }


@app.get("/trainer/runs/{run_id}/research/materialized/{filename}")
async def download_research_materialized(filename: str, run_id: str = Depends(require_owned_run)):
    run_dir = Path(get_run_dir(run_id))
    path = run_dir / "research" / "materialized" / Path(filename).name
    if not path.is_file() or not str(path.name).lower().endswith((".keras", ".h5")):
        raise HTTPException(status_code=404, detail="Materialised model not found")
    return stream_file_response(str(path), path.name)


class ResearchRetrospectiveRequest(BaseModel):
    metric: str
    prediction_threshold: Optional[float] = None


@app.post("/trainer/runs/{run_id}/research/retrospective")
async def trainer_research_retrospective(body: ResearchRetrospectiveRequest, run_id: str = Depends(require_owned_run)):
    """Identify the best epoch for a criterion from retained history; report weight availability."""
    from runners import research_mode as research_mod
    from runners.checkpoint_selection import SELECTION_METRICS

    if body.metric not in SELECTION_METRICS:
        raise HTTPException(status_code=400, detail=f"Unknown metric '{body.metric}'")
    run_dir = Path(get_run_dir(run_id))
    summary = _read_json_dict(str(run_dir / "summary.json")) or {}
    history = trainer_session.normalize_history(
        trainer_session.disk_history(str(run_dir)),
        val_samples=summary.get("val_samples") if isinstance(summary.get("val_samples"), int) else None,
    )
    # Threshold-dependent retrospective recalculation from predictions is limited to metrics already
    # logged at the run threshold, unless prediction files + outcome panel are used (ASV/VTR below).
    result = research_mod.retrospective_best(history, body.metric)
    available = research_mod.available_weight_epochs(run_dir)
    epoch = result.get("epoch")
    weight_available = epoch in available if epoch is not None else False
    note = None
    if epoch is not None and not weight_available:
        note = (
            "This epoch is identifiable from the logged trajectory, but its weights were not retained "
            "(Research — Efficient only keeps best checkpoints for preselected criteria). "
            "Use Research — Full to materialise arbitrary epochs."
        )
    return {
        **result,
        "weight_available": weight_available,
        "available_weight_epochs": sorted(available),
        "prediction_threshold_requested": body.prediction_threshold,
        "prediction_threshold_note": (
            "Retrospective threshold changes require re-scoring from retained probabilities; "
            "logged history uses the run's configured threshold."
            if body.prediction_threshold is not None
            else None
        ),
        "limitation": note,
    }


DOWNLOAD_CHUNK_BYTES = 1024 * 1024


def _iter_file_chunks(path: str, chunk_size: int = DOWNLOAD_CHUNK_BYTES):
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(chunk_size)
            if not chunk:
                break
            yield chunk


def stream_file_response(
    path: str,
    filename: str,
    media_type: str = "application/octet-stream",
) -> StreamingResponse:
    """Chunked response with no Content-Length.

    Cloud Run rejects HTTP/1 responses over 32 MiB that declare their size;
    chunked transfer encoding is not subject to that limit.
    """
    from urllib.parse import quote

    if filename.isascii() and '"' not in filename and "\\" not in filename:
        disposition = f'attachment; filename="{filename}"'
    else:
        disposition = f"attachment; filename*=utf-8''{quote(filename)}"
    return StreamingResponse(
        _iter_file_chunks(path),
        media_type=media_type,
        headers={"Content-Disposition": disposition, "Cache-Control": "private, no-store"},
    )

_ANALYSIS_ID_RE = re.compile(r"^analysis_[A-Za-z0-9_-]{1,100}$")
_ANALYSIS_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp")


def _analysis_dir_for(run_dir: str, analysis_id: str) -> str:
    """analysis/<analysis_id> inside an owned run; anything else looks missing."""
    if not _ANALYSIS_ID_RE.fullmatch(str(analysis_id or "")):
        raise HTTPException(status_code=404, detail="Analysis not found")
    return os.path.join(run_dir, "analysis", analysis_id)


def _analysis_file(run_dir: str, analysis_id: str, filename: str) -> Optional[Path]:
    if not filename or filename != os.path.basename(filename) or ".." in filename:
        raise HTTPException(status_code=400, detail="Invalid filename")
    return safe_resolve_under(Path(_analysis_dir_for(run_dir, analysis_id)), filename)


def _resolve_trainer_analysis_image(run_dir: str, requested: Optional[str], uid: Optional[str]) -> str:
    """The sample image must come from the dataset this model was trained on (owner's copy).

    ``requested`` may be a filename in that dataset or a path inside its images folder;
    without it the first image (sorted) is used.
    """
    meta = _read_json_dict(os.path.join(run_dir, "model_metadata.json")) or {}
    dataset_id = meta.get("dataset_id")
    images_dir = None
    if isinstance(dataset_id, str) and dataset_id:
        try:
            validate_id(dataset_id, kind="dataset")
            assert_cross_owned(uid, dataset_id=dataset_id)
            located = _locate_dataset_dir(dataset_id, uid)
        except HTTPException:
            located = None
        if located:
            sub = os.path.join(located, "images")
            images_dir = sub if os.path.isdir(sub) else located
    if not images_dir:
        raise HTTPException(status_code=400, detail="The training dataset for this model is not available, so no sample image can be chosen")
    root = os.path.realpath(images_dir)
    if requested:
        name = str(requested).strip()
        candidate = os.path.realpath(name if os.path.isabs(name) else os.path.join(root, name))
        if not candidate.startswith(root + os.sep) or not os.path.isfile(candidate) or not candidate.lower().endswith(_ANALYSIS_IMAGE_EXTS):
            raise HTTPException(status_code=400, detail="The image must be part of this model's training dataset")
        return candidate
    for f in sorted(os.listdir(root)):
        if f.lower().endswith(_ANALYSIS_IMAGE_EXTS) and os.path.isfile(os.path.join(root, f)):
            return os.path.join(root, f)
    raise HTTPException(status_code=400, detail="No images found in the training dataset")


@app.post("/trainer/runs/{run_id}/analysis", response_model=AnalysisResponse)
async def start_trainer_analysis(
    request: AnalysisRequest,
    background_tasks: BackgroundTasks,
    http_request: Request,
    run_id: str = Depends(require_owned_run),
):
    """Start CNN analysis on a trained model"""
    beta_limits.check_tool_submission(get_current_user_id(http_request), tool="analysis")
    try:
        from runners.cnn_analysis_runner import run_cnn_analysis
    except Exception as import_error:
        raise HTTPException(
            status_code=500,
            detail=f"Analysis dependencies not available: {import_error}",
        ) from import_error
    run_dir = get_run_dir(run_id)
    if not os.path.exists(run_dir):
        raise HTTPException(status_code=404, detail="Trainer run not found")

    # Resolve model path from disk to handle server restarts
    model_extensions = ['.keras', '.h5', '.pkl', '.joblib']
    model_file = None
    for filename in os.listdir(run_dir):
        if any(filename.endswith(ext) for ext in model_extensions):
            model_file = filename
            break

    if not model_file:
        raise HTTPException(status_code=400, detail="Training must be completed before analysis")

    img_path = _resolve_trainer_analysis_image(run_dir, request.img_path, get_current_user_id(http_request))

    analysis_id = f"analysis_{generate_run_id()}"
    model_path = Path(run_dir) / model_file

    # Register analysis run globally
    analysis_run_id = f"{run_id}_{analysis_id}"
    register_run(
        analysis_run_id,
        "analysis",
        f"/tools/trainer/runs/{run_id}/analysis",
        run_id,
        trainer_run_id=run_id,
        analysis_id=analysis_id,
        user_id=get_current_user_id(http_request),
        price=pricing.quote("analysis"),
        http_request=http_request,
        params={
            "parent_run_id": run_id,
            "analysis_id": analysis_id,
            "img_path": request.img_path,
        },
    )

    # Initialize analysis status
    analysis_key = f"{run_id}_{analysis_id}"
    trainer_runs[analysis_key] = {
        "status": "running",
        "progress": {"phase": "starting", "percent": 0, "message": "Starting analysis..."},
        "generated_files": [],
        "generated_json_files": [],
        "manifest_file": None,
        "artifact_metadata": [],
        "run_id": run_id,
        "analysis_id": analysis_id
    }

    def analysis_progress_callback(phase: str, percent: int, data: Dict[str, Any]):
        trainer_runs[analysis_key]["progress"] = {
            "phase": phase,
            "percent": percent,
            **data
        }
        if "analysis_files" in data:
            trainer_runs[analysis_key]["generated_files"] = data["analysis_files"]
        if "generated_json_files" in data:
            trainer_runs[analysis_key]["generated_json_files"] = data["generated_json_files"]
        if "manifest_file" in data:
            trainer_runs[analysis_key]["manifest_file"] = data["manifest_file"]
        if "artifact_metadata" in data:
            trainer_runs[analysis_key]["artifact_metadata"] = data["artifact_metadata"]
        if phase == "done":
            trainer_runs[analysis_key]["status"] = "done"
        elif phase == "error":
            trainer_runs[analysis_key]["status"] = "failed"

        # Update global run registry
        message = data.get("message", phase)
        update_run_progress(analysis_run_id, percent / 100.0, phase, message)

    # Prepare analysis config
    trainer_folder = None
    summary_path = os.path.join(run_dir, "summary.json")
    if os.path.exists(summary_path):
        try:
            with open(summary_path, "r") as f:
                summary_data = json.load(f)
                trainer_folder = summary_data.get("config", {}).get("folder_name")
        except (json.JSONDecodeError, IOError):
            trainer_folder = None

    analysis_config = {
        "model_path": str(model_path),
        "img_path": img_path,
        "img_size": [224, 224],  # Default size
        "white_mask_thresh": request.white_mask_thresh,
        "trainer_folder": trainer_folder or "",
        "analysis_id": analysis_id
    }

    # Start analysis in background
    background_tasks.add_task(run_cnn_analysis, analysis_config, str(run_dir), analysis_progress_callback)

    return AnalysisResponse(analysis_id=analysis_id)


@app.get("/trainer/runs/{run_id}/analyses")
async def list_trainer_run_analyses(run_id: str = Depends(require_owned_run)) -> Dict[str, List[str]]:
    """List completed analysis folder IDs under this trainer (or standalone analysis) run."""
    run_dir = get_run_dir(run_id)
    if not os.path.isdir(run_dir):
        raise HTTPException(status_code=404, detail="Run not found")
    analysis_root = os.path.join(run_dir, "analysis")
    if not os.path.isdir(analysis_root):
        return {"analysis_ids": []}
    out: List[str] = []
    for name in os.listdir(analysis_root):
        sub = os.path.join(analysis_root, name)
        if os.path.isdir(sub) and name.startswith("analysis_"):
            out.append(name)
    out.sort()
    return {"analysis_ids": out}


@app.post("/trainer/analysis/standalone", response_model=AnalysisStandaloneResponse)
async def start_standalone_cnn_analysis(
    request: AnalysisStandaloneRequest,
    background_tasks: BackgroundTasks,
    http_request: Request,
):
    """Run CNN analysis from an uploaded .keras model and a dataset ZIP (first image as sample)."""
    uid = get_current_user_id(http_request)
    assert_cross_owned(
        uid,
        dataset_id=request.dataset_id,
        model_id=request.model_id,
        trainer_run_id=request.trainer_run_id,
    )
    beta_limits.check_tool_submission(uid, tool="analysis")
    try:
        from runners.cnn_analysis_runner import run_cnn_analysis
    except Exception as import_error:
        raise HTTPException(
            status_code=500,
            detail=f"Analysis dependencies not available: {import_error}",
        ) from import_error

    if request.trainer_run_id:
        model_file = library_models.owned_model_file(uid, training_run_id=request.trainer_run_id)
    elif request.model_id:
        model_file = library_models.owned_model_file(uid, model_id=request.model_id)
    else:
        raise HTTPException(status_code=422, detail="Provide model_id or trainer_run_id")

    located = _locate_dataset_dir(request.dataset_id, uid)
    dataset_images = os.path.join(located, "images") if located else ""
    if not located or not os.path.isdir(dataset_images):
        raise HTTPException(status_code=404, detail="Dataset not found")

    img_path: Optional[str] = None
    for root, _, files in os.walk(dataset_images):
        for f in sorted(files):
            if f.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
                img_path = os.path.join(root, f)
                break
        if img_path:
            break
    if not img_path:
        raise HTTPException(status_code=400, detail="No images found in the test dataset")

    run_id = generate_run_id()
    uid = get_current_user_id(http_request)
    register_run(
        run_id,
        "analysis",
        f"/products/trainer/analysis/{run_id}",
        user_id=uid,
        price=pricing.quote("analysis"),
        http_request=http_request,
        params={
            "dataset_id": request.dataset_id,
            "model_id": request.model_id,
            "trainer_run_id": request.trainer_run_id,
        },
    )
    _an_inherit: List[tuple] = [("dataset", request.dataset_id)]
    if request.model_id:
        _an_inherit.append(("model", request.model_id))
    if request.trainer_run_id:
        _an_inherit.append(("run", request.trainer_run_id))
        _an_inherit.append(("model", request.trainer_run_id))
    _assign_run_to_experiment_folder(
        uid, run_id, experiment_folder_id=request.experiment_folder_id, inherit_from=_an_inherit
    )
    run_dir = get_run_dir(run_id)
    os.makedirs(run_dir, exist_ok=True)

    # Record what this standalone analysis was run against (lineage)
    try:
        context: Dict[str, Any] = {
            "source": "standalone",
            "dataset_id": request.dataset_id,
            "created_at": time.time(),
        }
        if request.model_id:
            context["model_id"] = request.model_id
        if request.trainer_run_id:
            context["source_trainer_run_id"] = request.trainer_run_id
            from app.services import model_identity

            tdir = get_run_dir(str(request.trainer_run_id))
            tsum = _read_json_dict(os.path.join(tdir, "summary.json")) or {}
            tmeta = _read_json_dict(os.path.join(tdir, "model_metadata.json")) or {}
            identity = model_identity.identity_block(tsum, tmeta)
            context["model_identity"] = {
                k: identity.get(k)
                for k in (
                    "training_methodology",
                    "selection_metric",
                    "selection_metric_label",
                    "selected_epoch",
                    "prediction_threshold",
                    "research_retention",
                    "architecture",
                    "methodology_card",
                )
                if identity.get(k) is not None
            }
            context["model_identity"]["methodology_card"] = model_identity.card_label(identity)
        with open(os.path.join(run_dir, "analysis_context.json"), "w", encoding="utf-8") as f:
            json.dump(context, f, indent=2)
    except OSError as exc:
        logger.warning("Could not write analysis_context.json for %s: %s", run_id, exc)

    analysis_id = f"analysis_{generate_run_id()}"
    analysis_key = f"{run_id}_{analysis_id}"
    analysis_run_id = f"{run_id}_{analysis_id}"
    register_run(
        analysis_run_id,
        "analysis",
        f"/products/trainer/analysis/{run_id}/{analysis_id}",
        None,
        trainer_run_id=run_id,
        analysis_id=analysis_id,
        user_id=uid,
        price=pricing.quote("analysis"),
        http_request=http_request,
        params={
            "dataset_id": request.dataset_id,
            "model_id": request.model_id,
            "trainer_run_id": request.trainer_run_id,
            "analysis_id": analysis_id,
            "parent_run_id": run_id,
        },
    )

    trainer_runs[analysis_key] = {
        "status": "running",
        "progress": {"phase": "starting", "percent": 0, "message": "Starting analysis..."},
        "generated_files": [],
        "generated_json_files": [],
        "manifest_file": None,
        "artifact_metadata": [],
        "run_id": run_id,
        "analysis_id": analysis_id,
    }

    def analysis_progress_callback(phase: str, percent: int, data: Dict[str, Any]):
        trainer_runs[analysis_key]["progress"] = {
            "phase": phase,
            "percent": percent,
            **data,
        }
        if "analysis_files" in data:
            trainer_runs[analysis_key]["generated_files"] = data["analysis_files"]
        if "generated_json_files" in data:
            trainer_runs[analysis_key]["generated_json_files"] = data["generated_json_files"]
        if "manifest_file" in data:
            trainer_runs[analysis_key]["manifest_file"] = data["manifest_file"]
        if "artifact_metadata" in data:
            trainer_runs[analysis_key]["artifact_metadata"] = data["artifact_metadata"]
        if phase == "done":
            trainer_runs[analysis_key]["status"] = "done"
        elif phase == "error":
            trainer_runs[analysis_key]["status"] = "failed"

        message = data.get("message", phase)
        update_run_progress(analysis_run_id, percent / 100.0, phase, message)
        if phase in ("done", "error"):
            update_run_progress(run_id, percent / 100.0, phase, message)

    analysis_config = {
        "model_path": str(model_file.resolve()),
        "img_path": img_path,
        "img_size": [224, 224],
        "white_mask_thresh": 0.96,
        "trainer_folder": "",
        "analysis_id": analysis_id,
    }

    background_tasks.add_task(run_cnn_analysis, analysis_config, str(run_dir), analysis_progress_callback)

    return AnalysisStandaloneResponse(run_id=run_id, analysis_id=analysis_id)


@app.get("/trainer/runs/{run_id}/analysis/{analysis_id}", response_model=AnalysisStatusResponse)
async def get_analysis_status(analysis_id: str, run_id: str = Depends(require_owned_run)):
    """Get CNN analysis status"""
    # Check if run directory exists (don't rely on in-memory trainer_runs)
    run_dir = get_run_dir(run_id)
    _analysis_dir_for(run_dir, analysis_id)
    if not os.path.exists(run_dir):
        raise HTTPException(status_code=404, detail="Analysis not found")

    analysis_key = f"{run_id}_{analysis_id}"
    if analysis_key in trainer_runs:
        run_data = trainer_runs[analysis_key]
        progress = run_data.get("progress") or {"phase": "starting", "percent": 0, "message": "Starting analysis..."}
        status = run_data.get("status", "running")
        if progress.get("phase") == "done":
            status = "done"
        elif progress.get("phase") == "error":
            status = "failed"

        return AnalysisStatusResponse(
            status=status,
            progress=progress,
            generated_files=run_data.get("generated_files", []),
            generated_json_files=run_data.get("generated_json_files"),
            manifest_file=run_data.get("manifest_file"),
            artifact_metadata=run_data.get("artifact_metadata"),
        )

    analysis_dir = _analysis_dir_for(run_dir, analysis_id)
    delivery_path = os.path.join(analysis_dir, "delivery_summary.json")

    if os.path.isfile(delivery_path):
        try:
            with open(delivery_path, "r", encoding="utf-8") as f:
                delivery = json.load(f)
            return AnalysisStatusResponse(
                status="done",
                progress={
                    "phase": "done",
                    "percent": 100,
                    "message": "Analysis completed successfully",
                },
                generated_files=delivery.get("generated_files", []),
                generated_json_files=delivery.get("generated_json_files"),
                manifest_file=delivery.get("manifest_file"),
                artifact_metadata=delivery.get("artifacts_summary"),
            )
        except (json.JSONDecodeError, IOError):
            pass

    # Check for completion by looking for ZIP file or analysis folder
    zip_path = os.path.join(run_dir, "cnn_analysis.zip")
    status = "running"
    if os.path.exists(zip_path) or os.path.isdir(analysis_dir):
        status = "done"

    png_files: List[str] = []
    json_files: List[str] = []
    manifest_name: Optional[str] = None
    if os.path.isdir(analysis_dir):
        try:
            names = os.listdir(analysis_dir)
            png_files = sorted(f for f in names if f.endswith(".png"))
            json_files = sorted(
                f for f in names if f.endswith(".json") and f != "analysis_manifest.json"
            )
            if "analysis_manifest.json" in names:
                manifest_name = "analysis_manifest.json"
        except OSError:
            pass

    return AnalysisStatusResponse(
        status=status,
        progress={
            "phase": "done" if status == "done" else "running",
            "percent": 100 if status == "done" else 50,
            "message": "Analysis completed successfully" if status == "done" else "Analysis in progress",
        },
        generated_files=png_files or None,
        generated_json_files=json_files or None,
        manifest_file=manifest_name,
        artifact_metadata=None,
    )

@app.get("/trainer/runs/{run_id}/analysis/{analysis_id}/download")
async def download_analysis_zip(analysis_id: str, run_id: str = Depends(require_owned_run)):
    """Download the CNN analysis ZIP file"""
    run_dir = get_run_dir(run_id)
    _analysis_dir_for(run_dir, analysis_id)
    zip_path = os.path.join(run_dir, "cnn_analysis.zip")

    if not os.path.exists(zip_path):
        raise HTTPException(status_code=404, detail="Analysis ZIP not found")

    return stream_file_response(zip_path, f"cnn_analysis_{run_id}_{analysis_id}.zip", "application/zip")

@app.get("/trainer/runs/{run_id}/analysis/{analysis_id}/images/{filename}")
async def get_analysis_image(analysis_id: str, filename: str, run_id: str = Depends(require_owned_run)):
    """Serve individual analysis images"""
    run_dir = get_run_dir(run_id)
    if not os.path.exists(run_dir):
        raise HTTPException(status_code=404, detail="Analysis not found")

    image_path = _analysis_file(run_dir, analysis_id, filename)
    if image_path is None or not image_path.is_file():
        raise HTTPException(status_code=404, detail="Image not found")

    return FileResponse(str(image_path), headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@app.get("/trainer/runs/{run_id}/analysis/{analysis_id}/artifacts/{filename}")
async def get_analysis_artifact(analysis_id: str, filename: str, run_id: str = Depends(require_owned_run)):
    """Serve analysis JSON manifest, matrix bundles, or other artifacts (same folder as PNGs)."""
    run_dir = get_run_dir(run_id)
    if not os.path.exists(run_dir):
        raise HTTPException(status_code=404, detail="Analysis not found")

    resolved = _analysis_file(run_dir, analysis_id, filename)
    if resolved is None or not resolved.is_file():
        raise HTTPException(status_code=404, detail="Artifact not found")
    file_path = str(resolved)

    media = "application/octet-stream"
    lower = filename.lower()
    if lower.endswith(".json"):
        media = "application/json"
    elif lower.endswith(".png"):
        media = "image/png"

    return FileResponse(
        file_path,
        media_type=media,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )

# Backtester endpoints
backtester_runs = {}  # In-memory storage

@app.post("/runs/backtester/start", response_model=RunResponse)
async def start_backtester_run(
    request: BacktesterStartRequest,
    background_tasks: BackgroundTasks,
    http_request: Request,
):
    """Start a backtester run"""
    uid = get_current_user_id(http_request)
    assert_cross_owned(uid, dataset_id=request.dataset_id, model_id=request.model_id)
    beta_limits.check_tool_submission(uid, tool="backtester")
    run_id = generate_run_id()

    # Resolve model path (canonical resolver + existence check)
    try:
        if request.model_id:
            model_path = str(library_models.owned_model_file(uid, model_id=request.model_id))
        elif request.model_path:
            if AUTH_REQUIRED:
                raise HTTPException(status_code=404, detail="Model not found")
            model_path = require_existing_model_file(request.model_path)
        else:
            raise HTTPException(status_code=400, detail="Either model_path or model_id must be provided")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    # Resolve dataset path
    dataset_path = None
    if request.dataset_id:
        located = _locate_dataset_dir(request.dataset_id, uid)
        abs_dataset_path = os.path.join(located, "images") if located else ""
        if not located or not os.path.exists(abs_dataset_path):
            raise HTTPException(status_code=400, detail=f"Dataset {request.dataset_id} not found")
        dataset_path = abs_dataset_path
    elif request.chart_folder:
        if AUTH_REQUIRED:
            raise HTTPException(status_code=404, detail="Dataset not found")
        dataset_path = request.chart_folder
    else:
        raise HTTPException(status_code=400, detail="Either dataset_id or chart_folder must be provided")

    beta_limits.check_backtester(uid, dataset_images=_count_dataset_images(dataset_path))

    # Register only once the request is valid: registration may charge credits.
    register_run(
        run_id,
        "backtester",
        f"/tools/backtester/runs/{run_id}",
        user_id=uid,
        price=pricing.quote(
            "backtester",
            {"dataset_images": _count_dataset_images(dataset_path), "sample_size": request.sample_size},
        ),
        http_request=http_request,
        params={
            "model_id": request.model_id,
            "model_path": request.model_path,
            "dataset_id": request.dataset_id,
            "sample_size": request.sample_size,
        },
    )
    _bt_inherit: List[tuple] = []
    if request.model_id:
        _bt_inherit.append(("model", request.model_id))
        _bt_inherit.append(("run", request.model_id))  # trained models use training run id
    if request.dataset_id:
        _bt_inherit.append(("dataset", request.dataset_id))
    _assign_run_to_experiment_folder(
        uid, run_id, experiment_folder_id=request.experiment_folder_id, inherit_from=_bt_inherit
    )

    # Create run directory
    run_dir = Path(get_run_dir(run_id))
    run_dir.mkdir(parents=True, exist_ok=True)

    # Store run info
    backtester_runs[run_id] = {
        "run_dir": run_dir,
        "config": request.dict(),
        "status": "running",
        "progress": {"phase": "starting", "percent": 0.05, "message": "Initializing backtester..."},
    }

    # Prepare config for runner
    runner_config = {
        "model_path": model_path,
        "dataset_path": dataset_path,
        "sample_size": request.sample_size,
        "confidence_threshold": request.confidence_threshold,
        "tp_pct": request.tp_pct,
        "sl_pct": request.sl_pct,
        "img_size": request.img_size,
        # Trading parameters
        "starting_capital": request.starting_capital,
        "position_size_pct": request.position_size_pct,
        "commission_pct": request.commission_pct,
        "slippage_pct": request.slippage_pct,
        # Risk management
        "max_drawdown_pct": request.max_drawdown_pct,
        "max_trades_per_day": request.max_trades_per_day,
    }

    # Start the backtester in background
    background_tasks.add_task(run_backtester, runner_config, run_dir, lambda phase, percent, data: update_backtester_progress(run_id, phase, percent, data))

    return RunResponse(run_id=run_id)

def update_backtester_progress(run_id: str, phase: str, percent: float, data: Dict[str, Any]):
    """Update backtester progress"""
    if run_id in backtester_runs:
        backtester_runs[run_id]["progress"] = {
            "phase": phase,
            "percent": percent,
            **data
        }

        # Update local status
        status = "running"
        if phase == "done":
            status = "done"
        elif phase == "error":
            status = "failed"
        backtester_runs[run_id]["status"] = status

        # Update global run registry
        update_run_progress(run_id, percent, phase, data.get("message", ""), status)

@app.get("/runs/backtester/{run_id}/status", response_model=BacktesterStatusResponse)
async def get_backtester_status(run_id: str = Depends(require_owned_run)):
    """Get backtester run status"""
    run_dir = get_run_dir(run_id)
    if not os.path.exists(run_dir):
        raise HTTPException(status_code=404, detail="Backtester run not found")

    if os.path.isfile(os.path.join(run_dir, "backtest_output", "backtest_results.json")):
        return BacktesterStatusResponse(
            status="done", progress=1.0, stage="done", message="Backtest completed successfully!", live_metrics=None
        )
    mem = backtester_runs.get(run_id)
    if mem:
        prog = mem.get("progress") or {}
        return BacktesterStatusResponse(
            status=mem.get("status", "running"),
            progress=float(prog.get("percent", 0.0)),
            stage=str(prog.get("phase", "running")),
            message=strip_paths(str(prog.get("message", ""))),
            live_metrics=None,
        )
    return BacktesterStatusResponse(
        status="interrupted", progress=0.0, stage="interrupted",
        message="No results were written and the run is not active.", live_metrics=None,
    )

@app.get("/runs/backtester/{run_id}/result", response_model=BacktesterResultResponse)
async def get_backtester_result(run_id: str = Depends(require_owned_run)):
    """Get backtester run results"""
    # Check if run directory exists (don't rely on in-memory backtester_runs)
    run_dir = get_run_dir(run_id)
    if not os.path.exists(run_dir):
        raise HTTPException(status_code=404, detail="Backtester run not found")

    # Check if results exist
    results_file = os.path.join(run_dir, "backtest_output", "backtest_results.json")
    if not os.path.exists(results_file):
        raise HTTPException(status_code=404, detail="Results not available yet")

    with open(results_file, 'r') as f:
        results = json.load(f)

    # Generate chart URLs
    charts = {}
    charts_dir = os.path.join(run_dir, "backtest_output", "charts")
    if os.path.exists(charts_dir):
        for filename in os.listdir(charts_dir):
            if filename.endswith('.png'):
                chart_name = filename[:-4]  # Remove .png extension
                charts[chart_name] = f"/runs/backtester/{run_id}/charts/{filename}"

    return BacktesterResultResponse(
        kpis=results.get("kpis", {}),
        charts=charts,
        download_zip_url=f"/runs/backtester/{run_id}/download.zip",
        csv_urls=results.get("csv_urls"),
        summary_url=results.get("summary_url")
    )

@app.get("/runs/backtester/{run_id}/charts/{filename}")
async def get_backtester_chart(filename: str, run_id: str = Depends(require_owned_run)):
    """Serve backtester chart files"""
    run_dir = get_run_dir(run_id)
    if not os.path.exists(run_dir):
        raise HTTPException(status_code=404, detail="Backtester run not found")

    chart_path = safe_resolve_under(Path(run_dir) / "backtest_output", filename)

    if chart_path is None or not chart_path.is_file():
        raise HTTPException(status_code=404, detail="Chart not found")

    return FileResponse(
        chart_path,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )

@app.get("/runs/backtester/{run_id}/download.zip")
async def download_backtester_zip(run_id: str = Depends(require_owned_run)):
    """Download backtester results ZIP"""
    if run_id in backtester_runs:
        run_dir = Path(backtester_runs[run_id]["run_dir"])
    else:
        run_dir = Path(get_run_dir(run_id))
    if not run_dir.is_dir():
        raise HTTPException(status_code=404, detail="Backtester run not found")
    output_dir = run_dir / "backtest_output"

    if not output_dir.exists():
        raise HTTPException(status_code=404, detail="Results not available")

    # Create ZIP file
    import zipfile
    zip_path = run_dir / "backtester_results.zip"

    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zip_file:
        for file_path in output_dir.rglob('*'):
            if file_path.is_file():
                zip_file.write(file_path, file_path.relative_to(output_dir))

    return stream_file_response(zip_path, f"backtester_results_{run_id}.zip", "application/zip")

# ===== NEW BACKTESTER ENDPOINTS WITH REAL-TIME LOGGING =====

@app.post("/api/backtests/run", response_model=RunResponse)
async def start_backtest_run(
    request: BacktestRunRequest,
    background_tasks: BackgroundTasks,
    http_request: Request,
):
    """Start a new backtest run with real-time progress tracking"""
    run_id = str(uuid.uuid4())
    uid = get_current_user_id(http_request)

    payload = request.model_dump()
    raw_ds = str(payload.get("dataset_path") or "").strip()
    dataset_id_from_path = None
    m = _DATASET_PATH_RE.search(raw_ds.replace("\\", "/")) if raw_ds else None
    if m:
        dataset_id_from_path = m.group(1)
    elif raw_ds and not raw_ds.startswith("/") and "/" not in raw_ds.replace("\\", "/"):
        dataset_id_from_path = raw_ds
    assert_cross_owned(
        uid,
        model_id=payload.get("model_id"),
        trainer_run_id=payload.get("trainer_run_id"),
        dataset_id=dataset_id_from_path,
    )
    if AUTH_REQUIRED and payload.get("model_path") and not payload.get("model_id") and not payload.get("trainer_run_id"):
        raise HTTPException(status_code=404, detail="Model not found")
    beta_limits.check_tool_submission(uid, tool="backtester")

    try:
        research_epoch = payload.get("research_epoch")
        if payload.get("trainer_run_id") and research_epoch is not None:
            from runners import research_mode as research_mod
            from runners.cnn_architectures import build_model as build_arch

            tr_id = str(payload["trainer_run_id"])
            # Ownership check via primary model path; research weights live under the same run dir.
            library_models.owned_model_file(uid, training_run_id=tr_id)
            run_dir = Path(get_run_dir(tr_id))
            ep = int(research_epoch)
            if ep not in research_mod.available_weight_epochs(run_dir):
                raise HTTPException(
                    status_code=404,
                    detail=(
                        f"Research weights for epoch {ep} are unavailable. "
                        "Efficient retention only keeps best epochs for preselected criteria."
                    ),
                )
            mat_dir = run_dir / "research" / "materialized"
            mat_dir.mkdir(parents=True, exist_ok=True)
            out_path = mat_dir / f"research_e{ep:04d}.keras"
            if not out_path.is_file():
                summary = _read_json_dict(str(run_dir / "summary.json")) or {}
                meta = _read_json_dict(str(run_dir / "model_metadata.json")) or {}
                cfg = meta.get("training_config") if isinstance(meta.get("training_config"), dict) else {}
                opts = summary.get("options") if isinstance(summary.get("options"), dict) else {}
                arch_id = (summary.get("model") or {}).get("architecture") or cfg.get("architecture") or "original_v1"
                img = int(cfg.get("image_height") or 224)
                img_w = int(cfg.get("image_width") or img)

                def _build():
                    return build_arch(str(arch_id), (img, img_w))

                research_mod.materialize_checkpoint(
                    run_dir,
                    ep,
                    build_model_fn=_build,
                    output_path=out_path,
                    lineage={
                        "parent_research_run_id": tr_id,
                        "source_checkpoint_epoch": ep,
                        "selection_criterion": payload.get("research_criterion"),
                        "original_training_methodology": summary.get("training_methodology")
                        or opts.get("training_methodology"),
                        "materialized_for": "backtester",
                    },
                )
            payload["model_path"] = str(out_path)
            payload["research_lineage"] = {
                "trainer_run_id": tr_id,
                "research_epoch": ep,
                "research_criterion": payload.get("research_criterion"),
            }
        elif payload.get("trainer_run_id"):
            payload["model_path"] = str(
                library_models.owned_model_file(uid, training_run_id=str(payload["trainer_run_id"]))
            )
        elif payload.get("model_id"):
            payload["model_path"] = str(library_models.owned_model_file(uid, model_id=str(payload["model_id"])))
        elif payload.get("model_path"):
            payload["model_path"] = require_existing_model_file(payload["model_path"])
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    # Keep model_id / trainer_run_id in the persisted run_info config for lineage
    # (the runner only reads explicit keys, so extra keys are harmless)
    if not payload.get("model_id"):
        payload.pop("model_id", None)
    if not payload.get("trainer_run_id"):
        payload.pop("trainer_run_id", None)

    # Resolve dataset_path to an absolute on-disk folder. Clients often send
    # "backend/datasets/<id>/images" which breaks when the script cwd is not the repo root.
    if not raw_ds:
        raise HTTPException(status_code=422, detail="dataset_path is required")
    ds_path = Path(raw_ds)
    if dataset_id_from_path:
        located = _locate_dataset_dir(dataset_id_from_path, uid)
        if located:
            ds_path = Path(located) / "images"
    elif not ds_path.is_absolute():
        if (Path(datasets_dir) / raw_ds / "images").is_dir() and not AUTH_REQUIRED:
            ds_path = Path(datasets_dir) / raw_ds / "images"
        elif not AUTH_REQUIRED:
            ds_path = (_BACKEND_ROOT.parent / raw_ds).resolve()
            if not ds_path.is_dir():
                ds_path = (Path(__file__).resolve().parent / raw_ds).resolve()
        else:
            raise HTTPException(status_code=404, detail="Dataset not found")
    elif AUTH_REQUIRED:
        raise HTTPException(status_code=404, detail="Dataset not found")
    if not ds_path.is_dir():
        raise HTTPException(
            status_code=404,
            detail=f"Dataset path does not exist: {raw_ds}",
        )
    payload["dataset_path"] = str(ds_path)
    dataset_dir = ds_path.parent if ds_path.name == "images" else ds_path
    dataset_id = dataset_id_from_path or dataset_dir.name
    payload["dataset_id"] = dataset_id
    beta_limits.check_backtester(uid, dataset_images=_count_dataset_images(ds_path))
    caps = _backtest_dataset_capabilities(dataset_dir)

    engine = request.engine
    if engine == "auto":
        engine = "v2" if caps["engine"] == "v2" else "v1"
    if engine == "v2":
        if caps["engine"] != "v2":
            raise HTTPException(status_code=422, detail=caps["reason"])
        if caps.get("market_data_missing"):
            raise HTTPException(
                status_code=422,
                detail={"code": "market_data_missing", "message": caps["reason"], "symbols": caps["market_data_missing"]},
            )
        ld = caps["label_definition"]
        sent = request.model_fields_set
        if ("tp_pct" in sent and abs(request.tp_pct - ld["tp_frac"] * 100) > 1e-9) or (
            "sl_pct" in sent and abs(request.sl_pct - ld["sl_frac"] * 100) > 1e-9
        ):
            raise HTTPException(
                status_code=422,
                detail=(
                    f"TP/SL must match the dataset's label definition (TP {ld['tp_frac'] * 100:g}%, "
                    f"SL {ld['sl_frac'] * 100:g}%); exits are simulated with the same rules that defined the labels."
                ),
            )
        payload.update(_v2_backtest_context(payload, dataset_dir, uid))
        if payload.get("validation_dataset_id") and str(payload.get("validation_dataset_id")) == str(dataset_id):
            raise HTTPException(
                status_code=422,
                detail="The independent test dataset cannot be used for validation threshold selection.",
            )
        if request.threshold_mode == "validation":
            from app.services.backtest_engine.pipeline import assess_validation_threshold_prerequisites

            ready = assess_validation_threshold_prerequisites(payload)
            if not ready.get("ready"):
                raise HTTPException(
                    status_code=422,
                    detail="Validation threshold unavailable: " + str(ready.get("reason") or "prerequisites missing"),
                )
    else:
        mismatch = label_definition_mismatch(payload, caps.get("summary"))
        if mismatch:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"TP/SL mismatch: this dataset's labels were defined at TP {mismatch['dataset_tp_pct']:g}% / "
                    f"SL {mismatch['dataset_sl_pct']:g}%. Use the same values."
                ),
            )
    payload["engine"] = engine

    # BT-01: Enforce confirmed hard model-vs-dataset incompatibilities on the backend
    # (never rely solely on frontend disabling; cross-asset generalization and
    # external models with unavailable metadata remain allowed with explicit status).
    compat_meta = _load_model_metadata_for_backtest(
        uid,
        trainer_run_id=payload.get("trainer_run_id"),
        model_id=payload.get("model_id"),
    )
    if compat_meta:
        compat_eval = _evaluate_model_dataset_compatibility(compat_meta, dataset_dir, caps)
        if compat_eval["status"] == "incompatible":
            reasons = "; ".join(m["detail"] for m in compat_eval["hard_mismatches"])
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "model_dataset_incompatible",
                    "message": f"Selected dataset is incompatible with this model: {reasons}",
                    "compatibility": compat_eval,
                },
            )
        payload["compatibility_check"] = {
            "status": compat_eval["status"],
            "methodological_notes": compat_eval["methodological_notes"],
            "missing_fields": compat_eval["missing_fields"],
        }

    register_run(
        run_id,
        "backtester",
        f"/tools/backtester/runs/{run_id}",
        user_id=uid,
        price=pricing.quote(
            "backtester",
            {"dataset_images": _count_dataset_images(ds_path), "sample_size": request.sample_size, "engine": engine},
        ),
        http_request=http_request,
        params={
            "dataset_id": dataset_id,
            "model_id": request.model_id,
            "trainer_run_id": request.trainer_run_id,
            "research_epoch": request.research_epoch,
            "research_criterion": request.research_criterion,
            "sample_size": request.sample_size,
            "engine": engine,
            "threshold_mode": request.threshold_mode,
            "confidence_threshold": request.confidence_threshold,
            "starting_capital": request.starting_capital,
            "position_size_pct": request.position_size_pct,
            "commission_pct": request.commission_pct,
            "slippage_pct": request.slippage_pct,
            "max_drawdown_pct": request.max_drawdown_pct,
            "max_exposure_pct": request.max_exposure_pct,
            "max_concurrent_positions": request.max_concurrent_positions,
            "position_policy": request.position_policy,
            "max_positions_per_symbol": request.max_positions_per_symbol,
            "tp_pct": request.tp_pct,
            "sl_pct": request.sl_pct,
            "experiment_folder_id": request.experiment_folder_id,
        },
    )
    _v2_inherit: List[tuple] = [("dataset", dataset_id)]
    if request.model_id:
        _v2_inherit.append(("model", request.model_id))
    if request.trainer_run_id:
        _v2_inherit.append(("run", request.trainer_run_id))
        _v2_inherit.append(("model", request.trainer_run_id))
    exp_assignment = _assign_run_to_experiment_folder(
        uid, run_id, experiment_folder_id=request.experiment_folder_id, inherit_from=_v2_inherit
    )
    if exp_assignment.get("experiment_folder_id"):
        payload["experiment_folder_id"] = exp_assignment["experiment_folder_id"]
    # run_backtester_realtime owns progress in run_info.json + pipeline_runs;
    # leaving a cached "running" entry in all_runs would shadow its completion.
    all_runs.pop(run_id, None)
    payload["user_id"] = uid

    # Persist truthful initial queued run_info before worker dispatch so immediate
    # navigation to /tools/backtester/runs/{run_id} observes queued -> running cleanly.
    from runners.new_backtester_runner import init_queued_run_info
    init_queued_run_info(run_id, payload, uid)

    # Start the backtester in background
    background_tasks.add_task(run_backtester_realtime, run_id, payload)

    return {"run_id": run_id, "experiment_assignment": exp_assignment}

_BACKTEST_TERMINAL = {"succeeded", "failed", "cancelled", "interrupted"}


def _backtest_effective_status(run_id: str, info: Dict[str, Any]) -> str:
    """'interrupted' when a run is recorded as running but its process did not survive an API restart."""
    from app.process_registry import running_processes

    status = str(info.get("status") or "")
    if status in ("cancelled", "canceled"):
        return "cancelled"
    if status in ("running", "queued", "pending") and run_id not in running_processes:
        started = float(info.get("started_at") or 0)
        if started and started < _API_STARTED_AT:
            return "interrupted"
    return status


def _backtest_output_dir(run_id: str, info: Dict[str, Any]) -> Path:
    from app.paths import find_backtest_dir

    d = find_backtest_dir(run_id, info.get("user_id") if isinstance(info.get("user_id"), str) else None)
    return (d / "output") if d else Path(info["output_dir"])


def _backtest_dataset_capabilities(dataset_dir: Path) -> Dict[str, Any]:
    from app.services import dataset_provenance as dprov
    from app.services import trade_outcomes as touts

    summary = _read_json_dict(str(dataset_dir / "summary.json")) or {}
    meta = dprov.load_provenance(dataset_dir)
    out: Dict[str, Any] = {"summary": summary, "label_definition": summary.get("label_definition")}
    if not meta:
        out.update(engine="v1", reason=(
            "This dataset has no stored market data or per-sample outcomes, so only the legacy label-payoff "
            "estimate is possible. Regenerate the test set to run a price-based simulation."
        ))
        return out
    if meta.get("label_method") != touts.LABEL_METHOD_V2:
        out.update(engine="v1", reason=f"Unsupported label method {meta.get('label_method')!r}.")
        return out
    oc = meta.get("outcome") or {}
    out.update(
        engine="v2",
        reason=None,
        label_definition={"horizon_bars": oc.get("horizon_bars"), "tp_frac": oc.get("tp_frac"),
                          "sl_frac": oc.get("sl_frac"), "timeframe": oc.get("timeframe")},
        n_samples=meta.get("n_samples"),
        symbols=sorted(dprov.iter_symbols(meta, "sample")),
        benchmark_symbols=sorted(dprov.iter_symbols(meta, "benchmark")),
        price_adjustment=meta.get("price_adjustment"),
    )
    sample_syms = set(out["symbols"])
    missing = [s for s in dprov.missing_market_data(dataset_dir) if s in sample_syms]
    out["market_data_missing"] = missing
    if missing:
        out["reason"] = (
            f"The stored market data for {', '.join(missing)} is missing from this test dataset, so its labels "
            "cannot be verified against the bars they were computed from. Generate the test dataset again "
            "(same settings) and backtest the new one."
        )
    return out


def _v2_backtest_context(payload: Dict[str, Any], dataset_dir: Path, uid: Optional[str]) -> Dict[str, Any]:
    """Server-side lineage for the v2 engine: model metadata, recorded validation split, training images."""
    meta: Optional[Dict[str, Any]] = None
    model_ref: Dict[str, Any] = {}
    trainer_run_id = payload.get("trainer_run_id")
    if trainer_run_id:
        model_ref["trainer_run_id"] = trainer_run_id
        mpath = os.path.join(get_run_dir(str(trainer_run_id)), "model_metadata.json")
        meta = _read_json_dict(mpath)
        meta_path = mpath if meta else None
    elif payload.get("model_id"):
        model_ref["model_id"] = payload["model_id"]
        side = library_models.uploaded_model_sidecar(str(payload["model_id"]), uid)
        meta_path = str(side) if side and side.is_file() else None
        meta = _read_json_dict(meta_path) if meta_path else None
        if meta and meta.get("training_run_id"):
            trainer_run_id = str(meta["training_run_id"])
    else:
        meta_path = None
    ctx: Dict[str, Any] = {"dataset_dir": str(dataset_dir), "model_ref": model_ref,
                           "training_metadata_path": meta_path, "selection_history": None}
    if ((meta or {}).get("training_config") or {}).get("experiment"):
        from app.services import experiments

        ctx["selection_history"] = experiments.history_of(meta)
    tstate: Dict[str, Any] = {}
    if trainer_run_id:
        try:
            assert_cross_owned(uid, trainer_run_id=str(trainer_run_id))
            state = os.path.join(get_run_dir(str(trainer_run_id)), "training_state.json")
            if os.path.isfile(state):
                ctx["training_state_path"] = state
                tstate = _read_json_dict(state) or {}
            model_ref.setdefault("training_run_id", str(trainer_run_id))
        except HTTPException:
            pass
    tr_ds = (meta or {}).get("dataset_id")
    if tr_ds:
        try:
            located = _locate_dataset_dir(str(tr_ds), uid)
        except HTTPException:
            located = None
        if located and os.path.isdir(os.path.join(located, "images")):
            ctx["training_images_dir"] = os.path.join(located, "images")
        model_ref["training_dataset_id"] = str(tr_ds)
    tcfg = (meta or {}).get("training_config") if isinstance((meta or {}).get("training_config"), dict) else {}
    val_source = (
        (meta or {}).get("validation_source")
        or tcfg.get("validation_source")
        or tstate.get("validation_source")
    )
    val_ds = (
        (meta or {}).get("validation_dataset_id")
        or tcfg.get("validation_dataset_id")
        or tstate.get("validation_dataset_id")
    )
    if val_source:
        ctx["validation_source"] = str(val_source)
    if val_ds:
        ctx["validation_dataset_id"] = str(val_ds)
        try:
            located_val = _locate_dataset_dir(str(val_ds), uid)
        except HTTPException:
            located_val = None
        if located_val and os.path.isdir(os.path.join(located_val, "images")):
            ctx["validation_images_dir"] = os.path.join(located_val, "images")
    recorded = _prior_validation_locked_threshold(
        uid,
        trainer_run_id=str(trainer_run_id) if trainer_run_id else None,
        model_id=str(payload["model_id"]) if payload.get("model_id") else None,
        validation_dataset_id=str(val_ds) if val_ds else None,
        current_config=payload,
    )
    if recorded:
        ctx["recorded_validation_threshold"] = recorded
    ctx["prior_runs_same_pair"] = _count_prior_backtests(uid, payload.get("dataset_id"), model_ref)
    return ctx


def _prior_validation_locked_threshold(
    uid: Optional[str],
    *,
    trainer_run_id: Optional[str],
    model_id: Optional[str],
    validation_dataset_id: Optional[str],
    current_config: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """A succeeded validation-locked threshold for this exact checkpoint and methodology."""
    from app.paths import backtests_dir_for, runs_root
    from app.services.backtest_engine.pipeline import checkpoint_identity, threshold_reuse_compatible

    if not trainer_run_id and not model_id:
        return None
    root = backtests_dir_for(uid) if is_user_uuid(uid) else runs_root() / "backtests"
    best: Optional[Dict[str, Any]] = None
    best_ts = -1.0
    current = dict(current_config or {})
    if trainer_run_id:
        current.setdefault("trainer_run_id", trainer_run_id)
    if model_id:
        current.setdefault("model_id", model_id)
    if validation_dataset_id:
        current.setdefault("validation_dataset_id", validation_dataset_id)
    for d in root.iterdir() if root.is_dir() else []:
        info = _read_json_dict(str(d / "run_info.json")) or {}
        if info.get("status") != "succeeded":
            continue
        cfg = info.get("config") or {}
        same_model = (trainer_run_id and cfg.get("trainer_run_id") == trainer_run_id) or (
            model_id and cfg.get("model_id") == model_id
        )
        if not same_model:
            continue
        results = _read_json_dict(str(d / "output" / "backtest_results.json")) or {}
        threshold = results.get("threshold") if isinstance(results.get("threshold"), dict) else {}
        if threshold.get("source") != "validation_locked":
            continue
        try:
            value = float(threshold.get("value"))
        except (TypeError, ValueError):
            continue
        selection = threshold.get("selection") if isinstance(threshold.get("selection"), dict) else {}
        prior_val = cfg.get("validation_dataset_id") or selection.get("validation_dataset_id")
        prior_cfg = dict(cfg)
        model_block = results.get("model") if isinstance(results.get("model"), dict) else {}
        if model_block.get("checksum") and not prior_cfg.get("model_checksum"):
            prior_cfg["model_checksum"] = model_block.get("checksum")
        recorded = {
            "threshold": value,
            "source": "validation_locked",
            "run_id": d.name,
            "validation_dataset_id": prior_val,
            "checkpoint": checkpoint_identity(prior_cfg),
            "methodology": {
                "rule": selection.get("rule"),
                "grid": selection.get("grid"),
                "min_predicted_positives": selection.get("min_predicted_positives"),
            },
        }
        if not threshold_reuse_compatible(recorded, current):
            continue
        ts = float(info.get("finished_at") or info.get("updated_at") or 0)
        if ts >= best_ts:
            best_ts = ts
            best = recorded
    return best


def _count_prior_backtests(uid: Optional[str], dataset_id: Optional[str], model_ref: Dict[str, Any]) -> int:
    from app.paths import backtests_dir_for, runs_root

    if not dataset_id:
        return 0
    root = backtests_dir_for(uid) if is_user_uuid(uid) else runs_root() / "backtests"
    n = 0
    for d in root.iterdir() if root.is_dir() else []:
        info = _read_json_dict(str(d / "run_info.json")) or {}
        cfg = info.get("config") or {}
        if cfg.get("dataset_id") != dataset_id or info.get("status") != "succeeded":
            continue
        if any(cfg.get(k) and cfg.get(k) == model_ref.get(k) for k in ("model_id", "trainer_run_id")):
            n += 1
    return n


def _dataset_contract_metadata(dataset_dir: Path, summary: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Extract recorded chart/labeling contract metadata for a dataset without inventing defaults."""
    s = summary if isinstance(summary, dict) else (_read_json_dict(str(dataset_dir / "summary.json")) or {})
    ld = s.get("label_definition") if isinstance(s.get("label_definition"), dict) else {}
    # For older test datasets whose summary.json predates chart fields, read the originating
    # testdata_config.json or generator config if recorded on disk.
    source_cfg: Dict[str, Any] = {}
    src_run = s.get("source_run_id")
    if isinstance(src_run, str) and src_run:
        source_cfg = _read_json_dict(os.path.join(get_run_dir(src_run), "testdata_config.json")) or {}
    gen_cfg: Dict[str, Any] = {}
    gen_run = s.get("generator_run_id")
    if isinstance(gen_run, str) and gen_run:
        g_dir = get_run_dir(gen_run)
        gen_cfg = (
            _read_json_dict(os.path.join(g_dir, "request.json"))
            or _read_json_dict(os.path.join(g_dir, "config.json"))
            or {}
        )

    def _pick(*vals: Any) -> Any:
        for v in vals:
            if v is not None and v != "":
                return v
        return None

    prov_adj = None
    try:
        from app.services import dataset_provenance as dprov

        prov = dprov.load_provenance(dataset_dir)
        if isinstance(prov, dict):
            prov_adj = prov.get("price_adjustment")
    except Exception:
        prov_adj = None

    return {
        "dataset_id": dataset_dir.name,
        "kind": s.get("kind") or ("test" if str(s.get("source") or "").lower() == "testdata" else None),
        "symbols": _pick(s.get("symbols"), source_cfg.get("symbols"), gen_cfg.get("symbols")),
        "timeframe": _pick(s.get("timeframe"), ld.get("timeframe"), source_cfg.get("timeframe"), gen_cfg.get("timeframe")),
        "use_candles": _pick(s.get("use_candles"), source_cfg.get("use_candles"), gen_cfg.get("useCandles")),
        "timespan_unit": _pick(s.get("span_unit"), s.get("timespan_unit"), source_cfg.get("span_unit"), gen_cfg.get("timespanUnit")),
        "timespan_count": _pick(s.get("span_units_count"), s.get("timespan_count"), source_cfg.get("span_units_count"), gen_cfg.get("timespanCount")),
        "image_dimension": _pick(s.get("img_dim"), s.get("image_dimension"), source_cfg.get("img_dim"), gen_cfg.get("imageDimension")),
        "use_sma": _pick(s.get("use_sma"), source_cfg.get("use_sma"), gen_cfg.get("useSma")),
        "sma_length": _pick(s.get("sma_length"), source_cfg.get("sma_length"), gen_cfg.get("smaLength")),
        "take_profit_fraction": _pick(ld.get("tp_frac"), source_cfg.get("tp_frac"), gen_cfg.get("takeProfitFraction")),
        "stop_loss_fraction": _pick(ld.get("sl_frac"), source_cfg.get("sl_frac"), gen_cfg.get("stopLossFraction")),
        "horizon_bars": _pick(ld.get("horizon_bars"), source_cfg.get("future_horizon_bars"), gen_cfg.get("horizonBars")),
        "period_start": _pick(s.get("period_start"), source_cfg.get("test_period_start")),
        "period_end": _pick(s.get("period_end"), source_cfg.get("test_period_end")),
        "price_adjustment": _pick(prov_adj, s.get("price_adjustment")),
    }


def _load_model_metadata_for_backtest(
    uid: Optional[str],
    *,
    trainer_run_id: Optional[str] = None,
    model_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Load persisted model metadata for compatibility validation (returns None if unavailable)."""
    meta: Optional[Dict[str, Any]] = None
    if trainer_run_id:
        mpath = os.path.join(get_run_dir(str(trainer_run_id)), "model_metadata.json")
        meta = _read_json_dict(mpath)
        if not meta:
            tstate = _read_json_dict(os.path.join(get_run_dir(str(trainer_run_id)), "training_state.json")) or {}
            tcfg = tstate.get("config") if isinstance(tstate.get("config"), dict) else None
            if tcfg:
                meta = {"training_run_id": str(trainer_run_id), "training_config": tcfg}
    elif model_id:
        try:
            side = library_models.uploaded_model_sidecar(str(model_id), uid)
            if side and side.is_file():
                meta = _read_json_dict(str(side))
        except Exception:
            meta = None
        if meta and meta.get("training_run_id"):
            tr_meta = _read_json_dict(os.path.join(get_run_dir(str(meta["training_run_id"])), "model_metadata.json"))
            if tr_meta:
                merged = dict(tr_meta)
                merged.update({k: v for k, v in meta.items() if v is not None})
                meta = merged
    if not isinstance(meta, dict):
        return None
    # Enrich with generator_config mirrors if top-level keys were absent
    gen = meta.get("generator_config") if isinstance(meta.get("generator_config"), dict) else {}
    out = dict(meta)
    for k in _GENERATOR_MIRROR_KEYS:
        if out.get(k) is None and k in gen and gen[k] is not None:
            out[k] = gen[k]
    return out


def _norm_symbols_set(raw: Any) -> set:
    if isinstance(raw, (list, tuple, set)):
        return {str(s).strip().upper() for s in raw if str(s).strip()}
    if isinstance(raw, str):
        return {s.strip().upper() for s in raw.replace(";", ",").split(",") if s.strip()}
    return set()


def _evaluate_model_dataset_compatibility(
    model_meta: Optional[Dict[str, Any]],
    dataset_dir: Path,
    caps: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Classify compatibility between a model's recorded contract and a dataset.

    Returns:
      - status: 'compatible' | 'incompatible' | 'insufficient_metadata'
      - hard_mismatches: list of confirmed contract violations that invalidate inference/labeling
      - methodological_notes: list of scientific disclosures (in-sample, period overlap, cross-asset, etc.)
      - missing_fields: list of specific fields absent from model or dataset metadata
    """
    summary = (caps or {}).get("summary") if isinstance(caps, dict) else None
    ds = _dataset_contract_metadata(dataset_dir, summary=summary)
    ld = (caps or {}).get("label_definition") if isinstance(caps, dict) else None
    if isinstance(ld, dict):
        ds["timeframe"] = ds.get("timeframe") or ld.get("timeframe")
        ds["take_profit_fraction"] = ds.get("take_profit_fraction") if ds.get("take_profit_fraction") is not None else ld.get("tp_frac")
        ds["stop_loss_fraction"] = ds.get("stop_loss_fraction") if ds.get("stop_loss_fraction") is not None else ld.get("sl_frac")
        ds["horizon_bars"] = ds.get("horizon_bars") if ds.get("horizon_bars") is not None else ld.get("horizon_bars")
    if isinstance(caps, dict) and caps.get("price_adjustment") and not ds.get("price_adjustment"):
        ds["price_adjustment"] = caps.get("price_adjustment")

    hard: List[Dict[str, Any]] = []
    notes: List[Dict[str, Any]] = []
    missing: List[str] = []

    if not model_meta:
        return {
            "status": "insufficient_metadata",
            "hard_mismatches": [],
            "methodological_notes": [],
            "missing_fields": ["model_metadata"],
            "summary": "Model training metadata is unavailable; chart and label compatibility cannot be verified automatically.",
        }

    m_tf = model_meta.get("timeframe")
    d_tf = ds.get("timeframe")
    if m_tf and d_tf:
        if str(m_tf).strip().lower() != str(d_tf).strip().lower():
            hard.append({
                "field": "timeframe",
                "expected": str(m_tf),
                "actual": str(d_tf),
                "detail": f"Timeframe mismatch (model trained on {m_tf}, dataset uses {d_tf})",
            })
    else:
        missing.append("timeframe")

    m_candles = model_meta.get("useCandles")
    d_candles = ds.get("use_candles")
    if isinstance(m_candles, bool) and isinstance(d_candles, bool):
        if m_candles != d_candles:
            exp_lbl = "candlestick" if m_candles else "line"
            act_lbl = "candlestick" if d_candles else "line"
            hard.append({
                "field": "chart_representation",
                "expected": exp_lbl,
                "actual": act_lbl,
                "detail": f"Chart representation mismatch (model expects {exp_lbl}, dataset has {act_lbl})",
            })
    else:
        missing.append("chart_representation")

    m_unit = model_meta.get("timespanUnit")
    m_cnt = model_meta.get("timespanCount")
    d_unit = ds.get("timespan_unit")
    d_cnt = ds.get("timespan_count")
    if m_unit and m_cnt is not None and d_unit and d_cnt is not None:
        if str(m_unit).strip().lower() != str(d_unit).strip().lower() or int(m_cnt) != int(d_cnt):
            hard.append({
                "field": "lookback",
                "expected": f"{m_cnt} {m_unit}",
                "actual": f"{d_cnt} {d_unit}",
                "detail": f"Lookback window mismatch (model expects {m_cnt} {m_unit}, dataset uses {d_cnt} {d_unit})",
            })
    else:
        missing.append("lookback")

    m_dim = model_meta.get("imageDimension")
    d_dim = ds.get("image_dimension")
    if m_dim is not None and d_dim is not None:
        if int(m_dim) != int(d_dim):
            hard.append({
                "field": "image_dimension",
                "expected": f"{int(m_dim)}px",
                "actual": f"{int(d_dim)}px",
                "detail": f"Image resolution mismatch (model trained at {int(m_dim)}px, dataset rendered at {int(d_dim)}px)",
            })

    m_sma = model_meta.get("useSma")
    d_sma = ds.get("use_sma")
    if isinstance(m_sma, bool) and isinstance(d_sma, bool):
        if m_sma != d_sma:
            hard.append({
                "field": "indicator_overlay",
                "expected": f"SMA({model_meta.get('smaLength')})" if m_sma else "no SMA overlay",
                "actual": f"SMA({ds.get('sma_length')})" if d_sma else "no SMA overlay",
                "detail": "Moving-average overlay mismatch between model training charts and test charts",
            })
        elif m_sma and d_sma and model_meta.get("smaLength") is not None and ds.get("sma_length") is not None:
            if int(model_meta["smaLength"]) != int(ds["sma_length"]):
                hard.append({
                    "field": "sma_length",
                    "expected": f"SMA({int(model_meta['smaLength'])})",
                    "actual": f"SMA({int(ds['sma_length'])})",
                    "detail": f"SMA period mismatch (model expects SMA({int(model_meta['smaLength'])}), dataset has SMA({int(ds['sma_length'])}))",
                })

    # Labeling definition: TP, SL, horizon must match the model's label convention for valid exit simulation.
    for field_key, m_key, d_key, label, is_pct in (
        ("take_profit", "takeProfitFraction", "take_profit_fraction", "Take-profit", True),
        ("stop_loss", "stopLossFraction", "stop_loss_fraction", "Stop-loss", True),
        ("horizon_bars", "horizonBars", "horizon_bars", "Prediction horizon", False),
    ):
        mv = model_meta.get(m_key)
        dv = ds.get(d_key)
        if mv is not None and dv is not None:
            if abs(float(mv) - float(dv)) > 1e-6:
                exp_s = f"{float(mv) * 100:g}%" if is_pct else f"{int(mv)} bars"
                act_s = f"{float(dv) * 100:g}%" if is_pct else f"{int(dv)} bars"
                hard.append({
                    "field": field_key,
                    "expected": exp_s,
                    "actual": act_s,
                    "detail": f"{label} mismatch (model trained on {exp_s}, dataset labeled at {act_s})",
                })
        else:
            missing.append(field_key)

    # Methodological disclosures (never treated as hard incompatibility unless user shouldn't mistake them).
    m_ds_id = model_meta.get("dataset_id")
    if m_ds_id and str(m_ds_id) == str(ds.get("dataset_id")):
        notes.append({
            "code": "in_sample_dataset",
            "severity": "warning",
            "detail": "This is the same dataset used to train the model (in-sample evaluation, not independent).",
        })
    elif ds.get("kind") == "training":
        notes.append({
            "code": "training_dataset_kind",
            "severity": "warning",
            "detail": "This is a training dataset rather than a dedicated test dataset; verify chronological separation.",
        })

    # Period overlap disclosure
    tr_start = model_meta.get("training_period_start")
    tr_end = model_meta.get("training_period_end")
    ds_start = ds.get("period_start")
    ds_end = ds.get("period_end")
    if tr_start and tr_end and ds_start and ds_end:
        if str(ds_start) <= str(tr_end) and str(ds_end) >= str(tr_start):
            notes.append({
                "code": "period_overlap",
                "severity": "warning",
                "detail": f"Dataset dates ({ds_start} → {ds_end}) overlap training dates ({tr_start} → {tr_end}).",
            })

    # Cross-asset disclosure (explicitly supported for generalisation testing)
    m_syms = _norm_symbols_set(model_meta.get("symbols"))
    d_syms = _norm_symbols_set(ds.get("symbols"))
    if m_syms and d_syms and not d_syms.issubset(m_syms):
        notes.append({
            "code": "cross_asset_universe",
            "severity": "info",
            "detail": f"Cross-asset generalisation test: model trained on {', '.join(sorted(m_syms))}, evaluating on {', '.join(sorted(d_syms))}.",
        })

    # Price adjustment disclosure if recorded on both and differing
    m_adj = model_meta.get("price_adjustment")
    d_adj = ds.get("price_adjustment")
    if m_adj and d_adj and str(m_adj) != str(d_adj):
        notes.append({
            "code": "price_adjustment_difference",
            "severity": "warning",
            "detail": f"Price adjustment differs (model: {m_adj}, dataset: {d_adj}).",
        })

    if hard:
        status = "incompatible"
        summary_text = f"{len(hard)} requirement mismatch{'es' if len(hard) != 1 else ''}: " + "; ".join(m["detail"] for m in hard)
    elif missing:
        status = "insufficient_metadata"
        summary_text = f"No confirmed conflicts, but {', '.join(missing)} could not be verified from stored metadata."
    else:
        status = "compatible"
        summary_text = "Verified compatible with the model's chart and labeling requirements."

    return {
        "status": status,
        "hard_mismatches": hard,
        "methodological_notes": notes,
        "missing_fields": missing,
        "summary": summary_text,
    }


@app.get("/api/backtests/dataset-capabilities/{dataset_id}")
async def get_backtest_dataset_capabilities(
    dataset_id: str,
    http_request: Request,
    trainer_run_id: Optional[str] = None,
    model_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Which engine a dataset supports, its recorded chart/label contract, and optional model compatibility."""
    uid = get_current_user_id(http_request)
    assert_cross_owned(
        uid,
        dataset_id=dataset_id,
        trainer_run_id=trainer_run_id,
        model_id=model_id,
    )
    located = _locate_dataset_dir(dataset_id, uid)
    if not located:
        raise HTTPException(status_code=404, detail="Dataset not found")
    dataset_dir = Path(located)
    caps = _backtest_dataset_capabilities(dataset_dir)
    chart_contract = _dataset_contract_metadata(dataset_dir, summary=caps.get("summary"))
    compatibility: Optional[Dict[str, Any]] = None
    if trainer_run_id or model_id:
        model_meta = _load_model_metadata_for_backtest(
            uid, trainer_run_id=trainer_run_id, model_id=model_id
        )
        compatibility = _evaluate_model_dataset_compatibility(model_meta, dataset_dir, caps)
    caps.pop("summary", None)
    out: Dict[str, Any] = {
        "dataset_id": dataset_id,
        **caps,
        "chart_contract": chart_contract,
    }
    if compatibility is not None:
        out["compatibility"] = compatibility
    return out


@app.get("/api/backtests/{run_id}", response_model=BacktestStatusResponse)
async def get_backtest_status(run_id: str = Depends(require_owned_run)):
    """Get backtest run status with structured stage, accepted config, and experiment continuity."""
    from runners.new_backtester_runner import get_run_info, infer_stage_from_progress, methodology_of
    from app.services import experiment_workspaces as exp_ws
    from app.services.review_meta import sanitize_config

    info = get_run_info(run_id)
    if not info:
        raise HTTPException(status_code=404, detail="Run not found")

    status = _backtest_effective_status(run_id, info)
    result_ready = status == "succeeded" and (_backtest_output_dir(run_id, info) / "backtest_results.json").exists()
    message = info.get("message", "")
    if status == "interrupted":
        message = "The server restarted while this backtest was running. It was not resumed or retried; start a new run."

    progress = float(info.get("progress") or 0.0)
    inferred_stage, inferred_done, inferred_total = infer_stage_from_progress(progress, message, status)
    stage = info.get("stage") or inferred_stage
    units_done = info.get("units_done") if info.get("units_done") is not None else inferred_done
    units_total = info.get("units_total") if info.get("units_total") is not None else inferred_total

    raw_cfg = info.get("config") if isinstance(info.get("config"), dict) else {}
    safe_cfg = sanitize_config(raw_cfg)
    safe_cfg.pop("compatibility_evaluation", None)

    # Resolve authoritative experiment membership from DB first, falling back to accepted config.
    owner_uid = info.get("user_id")
    cfg_exp_id: Optional[str] = (
        safe_cfg["experiment_folder_id"].strip()
        if isinstance(safe_cfg.get("experiment_folder_id"), str) and safe_cfg["experiment_folder_id"].strip()
        else None
    )
    exp_id: Optional[str] = None
    try:
        hits = exp_ws.experiments_for_assets(owner_uid, [("run", run_id)])
        hit_ids = [
            h["id"].strip()
            for h in (hits or [])
            if isinstance(h, dict) and isinstance(h.get("id"), str) and h["id"].strip()
        ]
        if cfg_exp_id and cfg_exp_id in hit_ids:
            exp_id = cfg_exp_id
        elif hit_ids:
            exp_id = hit_ids[0]
    except Exception:
        exp_id = None
    if not exp_id and cfg_exp_id:
        exp_id = cfg_exp_id

    # Safe dataset summary metadata (symbols, timeframe, period, label_definition) from stored summary.json.
    ds_meta: Optional[Dict[str, Any]] = None
    ds_summary = _v1_dataset_summary(info)
    if isinstance(ds_summary, dict):
        ld = ds_summary.get("label_definition") if isinstance(ds_summary.get("label_definition"), dict) else None
        syms = ds_summary.get("symbols") or ds_summary.get("tickers")
        if isinstance(syms, str):
            syms = [s.strip() for s in syms.split(",") if s.strip()]
        ds_meta = {
            "dataset_id": safe_cfg.get("dataset_id") or ds_summary.get("dataset_id"),
            "name": ds_summary.get("name") or ds_summary.get("dataset_name"),
            "symbols": syms if isinstance(syms, list) else None,
            "timeframe": ds_summary.get("timeframe") or ds_summary.get("interval"),
            "start_date": ds_summary.get("start_date") or ds_summary.get("first_decision"),
            "end_date": ds_summary.get("end_date") or ds_summary.get("last_decision"),
            "total_images": ds_summary.get("total_images") or ds_summary.get("n_images"),
            "label_definition": (
                {
                    "tp_frac": ld.get("tp_frac"),
                    "sl_frac": ld.get("sl_frac"),
                    "horizon_bars": ld.get("horizon_bars"),
                }
                if ld
                else None
            ),
        }

    return {
        "status": status,
        "progress": progress,
        "message": strip_paths(message),
        "log_tail": strip_paths(info.get("logs", "")),
        "result_ready": result_ready,
        "engine": info.get("engine") or "v1",
        "methodology": methodology_of(info),
        "terminal": status in _BACKTEST_TERMINAL,
        "started_at": info.get("started_at"),
        "updated_at": info.get("updated_at"),
        "stage": stage,
        "units_done": units_done,
        "units_total": units_total,
        "experiment_folder_id": exp_id,
        "config": safe_cfg or None,
        "dataset_meta": ds_meta,
    }


def _load_backtest_results(run_id: str) -> Tuple[Dict[str, Any], Dict[str, Any], Path]:
    from runners.new_backtester_runner import get_run_info

    info = get_run_info(run_id)
    if not info:
        raise HTTPException(status_code=404, detail="Run not found")
    if _backtest_effective_status(run_id, info) != "succeeded":
        raise HTTPException(status_code=409, detail="Results not ready yet")
    out = _backtest_output_dir(run_id, info)
    results = _read_json_dict(str(out / "backtest_results.json"))
    if results is None:
        raise HTTPException(status_code=409, detail="Results file not found")
    return info, results, out


def _is_v2(info: Dict[str, Any], results: Dict[str, Any]) -> bool:
    return info.get("engine") == "v2" and (results.get("methodology") or {}).get("id") == "price_sim_v2"


def _v1_dataset_summary(info: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    ds = str((info.get("config") or {}).get("dataset_path") or "")
    if not ds:
        return None
    p = Path(ds)
    return _read_json_dict(str((p.parent if p.name == "images" else p) / "summary.json"))


@app.get("/api/backtests/{run_id}/results")
async def get_backtest_results(run_id: str = Depends(require_owned_run)):
    """Legacy-compatible results; v1 runs are returned through the sanitizing adapter."""
    info, results, _ = _load_backtest_results(run_id)
    if _is_v2(info, results):
        return v2_public(results)
    out = v1_public(results, info, _v1_dataset_summary(info))
    if not out.get("timestamp") and info.get("started_at"):
        out["timestamp"] = datetime.fromtimestamp(info["started_at"]).isoformat()
    return out


@app.get("/api/v2/backtests/{run_id}/summary")
async def get_backtest_summary_v2(run_id: str = Depends(require_owned_run)):
    info, results, _ = _load_backtest_results(run_id)
    if _is_v2(info, results):
        return v2_public(results)
    out = v1_public(results, info, _v1_dataset_summary(info))
    if not out.get("timestamp") and info.get("started_at"):
        out["timestamp"] = datetime.fromtimestamp(info["started_at"]).isoformat()
    return out


def _require_v2(run_id: str) -> Tuple[Dict[str, Any], Dict[str, Any], Path]:
    info, results, out = _load_backtest_results(run_id)
    if not _is_v2(info, results):
        raise HTTPException(status_code=404, detail="Not available for legacy label-payoff runs")
    return info, results, out


@app.get("/api/v2/backtests/{run_id}/trades")
async def get_backtest_trades_v2(
    run_id: str = Depends(require_owned_run),
    offset: int = 0,
    limit: int = 100,
    q: Optional[str] = None,
    symbol: Optional[str] = None,
    status: Optional[str] = None,
    exit_reason: Optional[str] = None,
    outcome: Optional[str] = None,
    prob_min: Optional[float] = None,
    prob_max: Optional[float] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    sort: Optional[str] = None,
    order: str = "asc",
):
    _, _, out = _require_v2(run_id)
    return query_rows(read_artifact(out, "trades"), offset=offset, limit=limit, q=q, symbol=symbol, status=status,
                      exit_reason=exit_reason, outcome=outcome, prob_min=prob_min, prob_max=prob_max,
                      date_from=date_from, date_to=date_to, date_field="entry_ts", sort=sort, order=order)


@app.get("/api/v2/backtests/{run_id}/predictions")
async def get_backtest_predictions_v2(
    run_id: str = Depends(require_owned_run), offset: int = 0, limit: int = 200, symbol: Optional[str] = None,
    sort: Optional[str] = None, order: str = "asc",
):
    _, _, out = _require_v2(run_id)
    return query_rows(read_artifact(out, "predictions"), offset=offset, limit=limit, symbol=symbol, sort=sort, order=order)


@app.get("/api/v2/backtests/{run_id}/skipped")
async def get_backtest_skipped_v2(run_id: str = Depends(require_owned_run), offset: int = 0, limit: int = 200):
    _, _, out = _require_v2(run_id)
    return query_rows(read_artifact(out, "skipped"), offset=offset, limit=limit)


@app.get("/api/v2/backtests/{run_id}/signals")
async def get_backtest_signals_v2(
    run_id: str = Depends(require_owned_run),
    symbol: Optional[str] = None,
):
    """Historical prediction timeline reconciled with stored OHLCV, trades, and skipped signals (BT-03)."""
    from app.services.backtest_signals import build_signals_payload

    info, results, out = _require_v2(run_id)
    return build_signals_payload(out, info, results, symbol=symbol)


@app.get("/api/v2/backtests/{run_id}/equity")
async def get_backtest_equity_v2(run_id: str = Depends(require_owned_run)):
    _, results, out = _require_v2(run_id)
    return {"equity": read_artifact(out, "equity"), "benchmarks": read_artifact(out, "benchmarks"),
            "benchmark_info": results.get("benchmarks")}


@app.get("/api/v2/backtests/{run_id}/metrics")
async def get_backtest_metrics_v2(run_id: str = Depends(require_owned_run)):
    _, results, _ = _require_v2(run_id)
    return {k: results.get(k) for k in ("trading_metrics", "classification_metrics", "robustness",
                                        "threshold_sweep", "threshold", "diagnostics")}


@app.get("/api/v2/backtests/{run_id}/findings")
async def get_backtest_findings_v2(run_id: str = Depends(require_owned_run)):
    _, results, _ = _require_v2(run_id)
    return {"findings": results.get("findings") or [], "evaluation_class": results.get("evaluation_class"),
            "leakage_audit": results.get("leakage_audit")}


@app.get("/api/v2/backtests/{run_id}/artifacts/{name}.csv")
async def download_backtest_artifact_v2(name: str, run_id: str = Depends(require_owned_run)):
    _, _, out = _require_v2(run_id)
    fname = ARTIFACT_FILES.get(name)
    if not fname or not (out / fname).is_file():
        raise HTTPException(status_code=404, detail="Artifact not found")
    return FileResponse(
        out / fname,
        media_type="text/csv",
        filename=f"{run_id[:8]}_{fname}",
        headers={"Cache-Control": "private, no-store"},
    )


@app.get("/api/v2/backtests/{run_id}/sample-image/{image_id}")
async def get_backtest_sample_image(image_id: str, run_id: str = Depends(require_owned_run)):
    """Chart image of a test sample, addressed by basename within the run's own dataset."""
    from runners.new_backtester_runner import get_run_info
    from app.services.cnn_lab.core import image_path

    info = get_run_info(run_id) or {}
    ds = str((info.get("config") or {}).get("dataset_path") or "")
    if not ds:
        raise HTTPException(status_code=404, detail="Image not found")
    path = image_path(ds, image_id)
    if not path:
        raise HTTPException(status_code=404, detail="Image not found")
    return FileResponse(
        path,
        media_type="image/png",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )

@app.get("/api/backtests/{run_id}/files/{path:path}")
async def get_backtest_file(path: str, run_id: str = Depends(require_owned_run)):
    """Serve backtest files (charts, logs, etc.)"""
    from runners.new_backtester_runner import get_run_info

    info = get_run_info(run_id)
    if not info:
        raise HTTPException(status_code=404, detail="Run not found")

    output_dir = Path(info["output_dir"])
    file_path = safe_resolve_under(output_dir, path)
    if file_path is None or not file_path.is_file():
        raise HTTPException(status_code=404, detail="File not found")

    return FileResponse(file_path, headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})

# Test Data Generator endpoints
testdata_runs = {}  # In-memory storage

@app.post("/runs/testdata/start", response_model=RunResponse)
async def start_testdata_run(
    request: TestDataGeneratorRequest,
    background_tasks: BackgroundTasks,
    http_request: Request,
):
    """Start a test data generation run"""
    uid = get_current_user_id(http_request)
    assert_cross_owned(
        uid,
        model_id=request.model_id,
        trainer_run_id=request.training_run_id,
        run_id=request.generator_run_id,
    )
    run_id = generate_run_id()
    beta_limits.check_testdata(
        request.symbols,
        request.img_dim,
        uid,
        period_length_units=getattr(request, "period_length_units", None),
        timeframe=getattr(request, "timeframe", "1d") or "1d",
        request=request.dict() if hasattr(request, "dict") else request.model_dump(),
    )

    assignment_holder: Dict[str, Any] = {}

    def register(status: str = "running") -> None:
        qs_parts = [f"runId={run_id}"]
        if request.training_run_id:
            qs_parts.append(f"modelRunId={request.training_run_id}")
        elif request.model_id:
            qs_parts.append(f"modelId={request.model_id}")
        if request.experiment_folder_id:
            qs_parts.append(f"experiment={request.experiment_folder_id}")
        register_run(
            run_id,
            "testdata",
            f"/tools/backtester?{'&'.join(qs_parts)}",
            user_id=uid,
            status=status,
            price=pricing.quote("testdata", request.dict() if hasattr(request, "dict") else request.model_dump()),
            http_request=http_request,
        )
        _td_inherit: List[tuple] = []
        if request.model_id:
            _td_inherit.append(("model", request.model_id))
        if request.training_run_id:
            _td_inherit.append(("run", request.training_run_id))
            _td_inherit.append(("model", request.training_run_id))
        if request.generator_run_id:
            _td_inherit.append(("run", request.generator_run_id))
        assignment_holder["assignment"] = _assign_run_to_experiment_folder(
            uid, run_id, experiment_folder_id=request.experiment_folder_id, inherit_from=_td_inherit
        )

    cfg = request.dict()
    cfg["user_id"] = uid
    td_quote = pricing.quote("testdata", cfg)
    cfg["estimated_images"] = int((td_quote.inputs or {}).get("estimated_images") or td_quote.inputs.get("charts") or 0)
    if research_jobs.enabled() and uid:
        _queue_research_run(run_id, "testdata", cfg, uid, lambda: register("queued"))
        return RunResponse(run_id=run_id, experiment_assignment=assignment_holder.get("assignment"))

    register()

    # Create run directory
    run_dir = Path(get_run_dir(run_id))
    run_dir.mkdir(parents=True, exist_ok=True)

    # Persist request for recovery / linkage (model_id, training_run_id, periods)
    try:
        with open(run_dir / "testdata_config.json", "w") as f:
            json.dump(cfg, f, indent=2)
    except OSError as exc:
        logger.warning("Could not write testdata_config.json for %s: %s", run_id, exc)

    # Store run info
    testdata_runs[run_id] = {
        "run_dir": run_dir,
        "config": cfg,
        "status": "running",
        "progress": {"phase": "starting", "percent": 0.05, "message": "Initializing test data generator..."},
    }
    update_testdata_progress(run_id, "starting", 0.05, {"message": "Initializing test data generator..."})

    # Start the testdata generator in background
    background_tasks.add_task(
        run_testdata_generator,
        cfg,
        run_dir,
        lambda phase, percent, data: update_testdata_progress(run_id, phase, percent, data),
        run_id,
    )

    return RunResponse(run_id=run_id, experiment_assignment=assignment_holder.get("assignment"))

def update_testdata_progress(run_id: str, phase: str, percent: float, data: Dict[str, Any]):
    """Update testdata progress (in-memory + progress.json on disk for recovery)"""
    # Never clobber a cancelled status with a late "generating" tick
    if phase not in ("cancelled", "canceled"):
        in_mem = testdata_runs.get(run_id) or {}
        if str(in_mem.get("status") or "").lower() in ("cancelled", "canceled"):
            return
        if _progress_phase_is_cancelled(run_id):
            return

    if run_id in testdata_runs:
        testdata_runs[run_id]["progress"] = {
            "phase": phase,
            "percent": percent,
            **data
        }

        # Update global run registry
        status = "running"
        if phase == "done":
            status = "succeeded"
        elif phase == "error":
            status = "failed"
        elif phase in ("cancelled", "canceled"):
            status = "cancelled"
        testdata_runs[run_id]["status"] = status

        update_run_progress(run_id, percent, phase, data.get("message", ""), status)

    # progress.json on disk → run survives restarts via the disk-merged runs discovery
    try:
        progress_payload = {
            "phase": phase,
            "percent": percent * 100 if percent <= 1.0 else percent,
            "elapsed_s": 0,
            "step": None,
            "total_steps": None,
        }
        if phase == "error" and data.get("message"):
            progress_payload["error_message"] = data["message"]
        with open(os.path.join(get_run_dir(run_id), "progress.json"), "w") as f:
            json.dump(progress_payload, f)
    except OSError:
        pass

_TESTDATA_RECOVERY_QUIET_S = 120


def _maybe_recover_testdata_run(run_id: str, run_dir: Path) -> Optional[Dict[str, Any]]:
    """If a run left PNGs in output/ but never wrote results (crash/timeout/restart), finalize now."""
    results_file = run_dir / "testdata_results.json"
    if results_file.is_file():
        try:
            with open(results_file, "r") as f:
                data = json.load(f)
            return data if isinstance(data, dict) else None
        except (json.JSONDecodeError, OSError):
            return None
    if research_jobs.is_research_run(run_id):
        return None  # its worker finalizes it; finalizing here too would duplicate the dataset
    output_dir = run_dir / "output"
    if not output_dir.is_dir():
        return None
    try:
        png_count = sum(1 for _ in output_dir.glob("*.png"))
    except OSError:
        png_count = 0
    if png_count <= 0:
        return None
    # Only auto-finalize when the in-memory job is gone (process finished / server restarted)
    # or when progress already looks terminal/stale.
    in_mem = testdata_runs.get(run_id)
    if in_mem and in_mem.get("status") == "running":
        return None
    # A generator that outlived this API process (restart / reload) may still be writing charts:
    # finalizing now would register a truncated dataset without its provenance.
    if not (output_dir / "_provenance" / "provenance.json").is_file():
        try:
            newest = max(p.stat().st_mtime for p in output_dir.iterdir())
        except (OSError, ValueError):
            newest = 0.0
        if time.time() - newest < _TESTDATA_RECOVERY_QUIET_S:
            return None
    cfg = _load_testdata_config(run_dir)
    if not cfg:
        cfg = {"dataset_name": f"testset_{run_id[-8:]}"}
    return _finalize_testdata_from_output(
        cfg,
        run_dir,
        lambda phase, percent, data: update_testdata_progress(run_id, phase, percent, data),
    )


@app.post("/runs/testdata/{run_id}/cancel")
async def cancel_testdata_run(run_id: str = Depends(require_owned_run)):
    """Cancel a running testdata generator job"""
    return cancel_run_process(run_id, "Test data generation cancelled by user")


@app.get("/runs/testdata/{run_id}/status", response_model=TestDataGeneratorStatusResponse)
async def get_testdata_status(run_id: str = Depends(require_owned_run)):
    """Get testdata run status (in-memory, with disk fallback after restarts)"""
    remote = research_jobs.status_view(run_id)
    if remote is not None and remote["status"] != "succeeded":
        return TestDataGeneratorStatusResponse(**remote)
    run_dir = Path(get_run_dir(run_id))
    if remote is not None and not (run_dir / "testdata_results.json").is_file():
        return TestDataGeneratorStatusResponse(**remote)
    if run_id in testdata_runs:
        run_dir = Path(testdata_runs[run_id]["run_dir"])

    # Recover orphaned output folders so the UI can show Download / Use as test set.
    recovered = _maybe_recover_testdata_run(run_id, run_dir)
    if recovered and run_id in testdata_runs:
        testdata_runs[run_id]["status"] = "succeeded"

    if run_id in testdata_runs:
        run_data = testdata_runs[run_id]
        progress = run_data["progress"]
        return TestDataGeneratorStatusResponse(
            status=run_data["status"],
            progress=progress["percent"],
            stage=progress["phase"],
            message=progress.get("message", ""),
            live_metrics=progress.get("live_metrics")
        )

    # Disk fallback: progress.json written by update_testdata_progress
    progress_file = run_dir / "progress.json"
    if (run_dir / "testdata_results.json").is_file():
        results = _read_json_dict(str(run_dir / "testdata_results.json")) or {}
        total = (results.get("summary") or {}).get("total_images")
        return TestDataGeneratorStatusResponse(
            status="succeeded",
            progress=1.0,
            stage="done",
            message=f"Generated {total} labeled images successfully!" if total else "Completed",
        )
    if not progress_file.is_file():
        raise HTTPException(status_code=404, detail="Testdata run not found")
    try:
        with open(progress_file, "r") as f:
            pr = json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise HTTPException(status_code=500, detail=f"Could not read run progress: {exc}") from exc
    status, stage, message = _progress_phase_to_run_fields(pr.get("phase"), pr.get("error_message"))
    pct = float(pr.get("percent") or 0.0)
    return TestDataGeneratorStatusResponse(
        status=status,
        progress=pct / 100.0 if pct > 1.0 else pct,
        stage=stage,
        message=message,
    )

@app.get("/runs/testdata/{run_id}/result", response_model=TestDataGeneratorResultResponse)
async def get_testdata_result(run_id: str = Depends(require_owned_run)):
    """Get testdata run results"""
    run_dir = Path(get_run_dir(run_id))
    if run_id in testdata_runs:
        run_dir = Path(testdata_runs[run_id]["run_dir"])

    results = _maybe_recover_testdata_run(run_id, run_dir)
    results_file = run_dir / "testdata_results.json"
    if not results and results_file.exists():
        with open(results_file, 'r') as f:
            results = json.load(f)
    if not results:
        raise HTTPException(status_code=404, detail="Results not available")

    return TestDataGeneratorResultResponse(
        dataset_id=results["dataset_id"],
        download_zip_url=f"/runs/testdata/{run_id}/download.zip",
        dataset_name=results.get("dataset_name"),
        summary=results.get("summary", {}),
        experiment_assignment=results.get("experiment_assignment"),
    )

@app.get("/runs/testdata/{run_id}/config")
async def get_testdata_config(run_id: str = Depends(require_owned_run)) -> Dict[str, Any]:
    """Saved request for this test dataset run (linkage / history UI)."""
    path = Path(get_run_dir(run_id)) / "testdata_config.json"
    if not path.is_file():
        raise HTTPException(status_code=404, detail="No saved configuration for this run")
    try:
        with open(path, "r") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise HTTPException(status_code=500, detail=f"Could not read configuration: {exc}") from exc

@app.get("/runs/testdata/{run_id}/download.zip")
async def download_testdata_zip(run_id: str = Depends(require_owned_run)):
    """Download testdata results ZIP (prebuilt on finalize; rebuilt on demand if missing)."""
    run_dir = Path(get_run_dir(run_id))
    if run_id in testdata_runs:
        run_dir = Path(testdata_runs[run_id]["run_dir"])
    # Ensure orphaned runs still get a registered dataset + zip.
    _maybe_recover_testdata_run(run_id, run_dir)
    output_dir = run_dir / "output"
    zip_path = run_dir / "testdata.zip"

    if not zip_path.is_file():
        if not output_dir.is_dir():
            raise HTTPException(status_code=404, detail="Results not available")
        with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zip_file:
            for file_path in output_dir.rglob('*'):
                if file_path.is_file():
                    zip_file.write(file_path, file_path.relative_to(output_dir))

    return stream_file_response(zip_path, f"testdata_{run_id}.zip", "application/zip")

def _run_public_dict(run: GlobalRun, user_id: Optional[str] = None, labels: Optional[Dict[str, Dict[str, Any]]] = None) -> Dict[str, Any]:
    """Serialize a run with the label overlay so every tool sees the same display name."""
    payload = run.model_dump()
    overlay = _labels_for("run", run.id, labels, user_id=user_id)
    dn = overlay.get("display_name") or run.display_name
    payload["display_name"] = dn
    if dn:
        payload["auto_name"] = payload.get("auto_name") or run.id
    return payload


# Global run management endpoints
@app.get("/runs/active")
async def get_active_runs_endpoint(http_request: Request):
    """Active (running/queued) runs, merged from disk + memory."""
    user_id = get_current_user_id(http_request)
    rows = discover_runs_merged_from_disk_and_memory(400, user_id)
    if AUTH_REQUIRED and user_id:
        owned = owned_run_ids(user_id)
        rows = [r for r in rows if r.id in owned]
    labels = _load_library_labels(user_id)
    active_runs = [r for r in rows if r.status in ("running", "queued")]
    return {"runs": [_run_public_dict(r, user_id, labels) for r in active_runs]}

@app.get("/runs/{run_id}")
async def get_run_endpoint(http_request: Request, run_id: str = Depends(require_owned_run)):
    """Get details for a specific run (reconciled against terminal DB/disk state)."""
    run = try_resolve_run_from_disk(run_id) or get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    return _run_public_dict(run, get_current_user_id(http_request))

@app.get("/runs")
async def get_all_runs_endpoint(http_request: Request, limit: int = 200):
    """Recent runs: in-memory registry merged with disk. When auth is on, only this user's runs."""
    user_id = get_current_user_id(http_request)
    rows = discover_runs_merged_from_disk_and_memory(limit, user_id)
    if AUTH_REQUIRED and user_id:
        owned = owned_run_ids(user_id)
        rows = [r for r in rows if r.id in owned]
    labels = _load_library_labels(user_id)
    return {"runs": [_run_public_dict(r, user_id, labels) for r in rows]}


# ===== Review overview (best-effort metadata aggregation, no DB) =====

def _read_json_dict(path: str) -> Optional[Dict[str, Any]]:
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except (json.JSONDecodeError, OSError):
        return None


# ---------------------------------------------------------------------------
# Library labels — user-editable organization overlay for models, datasets and runs.
#
# Authenticated users' labels live in the ``asset_labels`` table. The legacy JSON
# registry (backend/library_labels.json) is still read underneath as a fallback, and
# remains the store for the auth-off single-user mode. Artifacts are never touched.
# ---------------------------------------------------------------------------
_LIBRARY_LABELS_PATH = os.path.join(os.path.dirname(__file__), "..", "library_labels.json")
_LIBRARY_LABEL_FIELDS = ("display_name", "tags", "favorite", "archived", "notes")


def _load_library_labels(user_id: Optional[str] = None) -> Dict[str, Dict[str, Any]]:
    data = _read_json_dict(_LIBRARY_LABELS_PATH) or {}
    store = data if isinstance(data, dict) else {}
    if user_id and asset_labels.supports_db_labels(user_id):
        db_labels = asset_labels.load_user_labels(user_id)
        if APP_PROFILE == "local":
            # Local dual-write: a fresher on-disk rename must not be overwritten by a stale
            # remote row after reconnect. File entries win on display_name conflicts.
            merged = dict(store)
            for key, entry in db_labels.items():
                file_entry = merged.get(key)
                if not isinstance(file_entry, dict):
                    merged[key] = entry
                elif file_entry.get("display_name"):
                    merged[key] = {**entry, **file_entry}
                else:
                    merged[key] = {**file_entry, **entry}
            store = merged
        else:
            store = {**store, **db_labels}
    return store


def _save_library_labels(data: Dict[str, Dict[str, Any]]) -> None:
    tmp = f"{_LIBRARY_LABELS_PATH}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, _LIBRARY_LABELS_PATH)


def _label_key(kind: str, entity_id: str, user_id: Optional[str] = None) -> str:
    if user_id:
        return f"{user_id}:{kind}:{entity_id}"
    return f"{kind}:{entity_id}"


def _labels_for(
    kind: str,
    entity_id: str,
    labels: Optional[Dict[str, Dict[str, Any]]] = None,
    user_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Return the user label overlay for one entity (empty dict when none)."""
    store = labels if labels is not None else _load_library_labels(user_id)
    entry = store.get(_label_key(kind, entity_id, user_id)) or {}
    out: Dict[str, Any] = {
        "display_name": entry.get("display_name"),
        "tags": entry.get("tags") if isinstance(entry.get("tags"), list) else [],
        "favorite": bool(entry.get("favorite")),
        "archived": bool(entry.get("archived")),
        "notes": entry.get("notes"),
    }
    return out


def _apply_label_overlay(
    item: Dict[str, Any],
    kind: str,
    entity_id: str,
    labels: Dict[str, Dict[str, Any]],
    user_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Merge user labels into a listing item. `display_name` (when set) wins for `name`."""
    overlay = _labels_for(kind, entity_id, labels, user_id=user_id)
    item["display_name"] = overlay["display_name"]
    item["tags"] = overlay["tags"]
    item["favorite"] = overlay["favorite"]
    item["archived"] = overlay["archived"]
    item["notes"] = overlay["notes"]
    if overlay["display_name"]:
        # Keep the machine name available, but prefer the user's chosen label.
        item["auto_name"] = item.get("name")
        item["name"] = overlay["display_name"]
    return item


def _dataset_organization_entity_id(item: Dict[str, Any]) -> str:
    """Durable organisation key for a review dataset row (extracted id or generator run id)."""
    did = item.get("dataset_id")
    if did:
        return str(did)
    gid = item.get("generator_run_id")
    if gid:
        return str(gid)
    raw = str(item.get("id") or "")
    if raw.startswith("generated:"):
        return raw.split(":", 1)[1]
    return raw


def _merge_label_overlays(primary: Dict[str, Any], fallback: Dict[str, Any]) -> Dict[str, Any]:
    """Prefer primary fields; inherit unset favourite/archive/name/tags/notes from fallback."""
    out = dict(primary)
    if not out.get("display_name") and fallback.get("display_name"):
        out["display_name"] = fallback["display_name"]
    if not out.get("notes") and fallback.get("notes"):
        out["notes"] = fallback["notes"]
    if not out.get("favorite") and fallback.get("favorite"):
        out["favorite"] = True
    if not out.get("archived") and fallback.get("archived"):
        out["archived"] = True
    primary_tags = out.get("tags") if isinstance(out.get("tags"), list) else []
    fallback_tags = fallback.get("tags") if isinstance(fallback.get("tags"), list) else []
    if not primary_tags and fallback_tags:
        out["tags"] = list(fallback_tags)
    return out


def _apply_dataset_label_overlay(
    item: Dict[str, Any],
    labels: Dict[str, Dict[str, Any]],
    user_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Apply labels for extracted and archive-only datasets without losing archive org state.

    When both an extracted ``dataset_id`` and a ``generator_run_id`` exist, overlays from
    either key are merged (unset fields inherit). Archive rows also inherit labels stored
    under linked extracted ids in ``extracted_as`` so favourites do not diverge after ingest.
    """
    org = _dataset_organization_entity_id(item)
    overlay = _labels_for("dataset", org, labels, user_id=user_id) if org else {
        "display_name": None,
        "tags": [],
        "favorite": False,
        "archived": False,
        "notes": None,
    }
    did = item.get("dataset_id")
    gid = item.get("generator_run_id")
    if did and gid and str(did) != str(gid):
        archive = _labels_for("dataset", str(gid), labels, user_id=user_id)
        extracted = _labels_for("dataset", str(did), labels, user_id=user_id)
        # Bidirectional: either representation may hold the user's favourite/name.
        overlay = _merge_label_overlays(_merge_label_overlays(overlay, archive), extracted)
    extracted_as = item.get("extracted_as") or []
    if isinstance(extracted_as, list):
        for eid in extracted_as:
            if not eid or str(eid) == str(org):
                continue
            overlay = _merge_label_overlays(
                overlay, _labels_for("dataset", str(eid), labels, user_id=user_id)
            )
    item["display_name"] = overlay["display_name"]
    item["tags"] = overlay["tags"]
    item["favorite"] = overlay["favorite"]
    item["archived"] = overlay["archived"]
    item["notes"] = overlay["notes"]
    item["organization_id"] = org or None
    if overlay["display_name"]:
        item["auto_name"] = item.get("name")
        item["name"] = overlay["display_name"]
    return item


def _dataset_label_sibling_ids(org_id: str, uid: Optional[str]) -> List[str]:
    """Other durable dataset organisation keys that share generator provenance with org_id."""
    siblings: List[str] = []
    # Extracted folder whose extra_json points at this generator run.
    try:
        from app.db import SessionLocal
        from app.models import UserDataset

        if uid and SessionLocal is not None:
            with SessionLocal() as db:
                owner = uuid.UUID(str(uid))
                rows = (
                    db.query(UserDataset)
                    .filter(UserDataset.user_id == owner)
                    .all()
                )
                for row in rows:
                    extra = {}
                    try:
                        extra = json.loads(row.extra_json) if row.extra_json else {}
                    except Exception:
                        extra = {}
                    gid = str(extra.get("generator_run_id") or "").strip()
                    rid = str(row.id)
                    if org_id == gid and rid not in siblings and rid != org_id:
                        siblings.append(rid)
                    if org_id == rid and gid and gid not in siblings:
                        siblings.append(gid)
    except Exception:
        logger.exception("dataset label sibling lookup failed for %s", org_id)
    return siblings


def _update_library_label(
    kind: str, entity_id: str, patch: Dict[str, Any], user_id: Optional[str] = None
) -> Dict[str, Any]:
    """Apply a partial update to one entity's label entry and persist. Returns the new overlay."""
    if kind not in asset_labels.LABEL_KINDS:
        raise ValueError(f"kind must be one of {asset_labels.LABEL_KINDS}")
    use_db = asset_labels.supports_db_labels(user_id)
    store = _load_library_labels(user_id if use_db else None)
    key = _label_key(kind, entity_id, user_id)
    entry = dict(store.get(key) or {})
    if "display_name" in patch:
        dn = patch["display_name"]
        entry["display_name"] = (str(dn).strip() or None) if dn is not None else None
    if "notes" in patch:
        nt = patch["notes"]
        entry["notes"] = (str(nt) if nt is not None and str(nt).strip() else None)
    if "favorite" in patch and patch["favorite"] is not None:
        entry["favorite"] = bool(patch["favorite"])
    if "archived" in patch and patch["archived"] is not None:
        entry["archived"] = bool(patch["archived"])
    if "tags" in patch and patch["tags"] is not None:
        raw = patch["tags"]
        if isinstance(raw, list):
            seen: List[str] = []
            for t in raw:
                s = str(t).strip()
                if s and s.lower() not in {x.lower() for x in seen}:
                    seen.append(s)
            entry["tags"] = seen[:24]
    # Drop empties so the file stays tidy.
    entry = {k: v for k, v in entry.items() if v not in (None, [], "")}
    if use_db:
        asset_labels.save_user_label(str(user_id), kind, entity_id, entry)
        # Local research must keep names without Supabase: mirror into library_labels.json
        # so a SQLite fallback or offline restart still sees renames.
        if APP_PROFILE == "local":
            file_store = _read_json_dict(_LIBRARY_LABELS_PATH) or {}
            if not isinstance(file_store, dict):
                file_store = {}
            if entry:
                file_store[key] = entry
            else:
                file_store.pop(key, None)
            _save_library_labels(file_store)
        overlay = _labels_for(kind, entity_id, {key: entry}, user_id=user_id)
        if kind == "run":
            _mirror_run_display_name_to_manifest(entity_id, overlay.get("display_name"), user_id)
        return overlay
    if entry:
        store[key] = entry
    else:
        store.pop(key, None)
    _save_library_labels(store)
    overlay = _labels_for(kind, entity_id, store, user_id=user_id)
    if kind == "run":
        _mirror_run_display_name_to_manifest(entity_id, overlay.get("display_name"), user_id)
    return overlay


def _mirror_run_display_name_to_manifest(
    run_id: str, display_name: Optional[str], user_id: Optional[str] = None
) -> None:
    """Keep display_name on run_manifest.json so local reopen does not depend on the DB."""
    try:
        path = Path(get_run_dir(run_id)) / "run_manifest.json"
        if not path.is_file():
            # Backtests live under runs/.../backtests/<id>/; still stamp run_info for reopen UIs.
            from app.paths import find_backtest_dir

            bdir = find_backtest_dir(run_id, user_id)
            if bdir is None:
                return
            info_path = bdir / "run_info.json"
            if not info_path.is_file():
                return
            info = _read_json_dict(str(info_path)) or {}
            info["display_name"] = display_name
            info_path.write_text(json.dumps(info, indent=2), encoding="utf-8")
            return
        data = _read_json_dict(str(path)) or {}
        data["display_name"] = display_name
        path.write_text(json.dumps(data, indent=2), encoding="utf-8")
        if run_id in all_runs:
            all_runs[run_id].display_name = display_name
    except OSError:
        logger.exception("Could not mirror display_name onto run %s", run_id)


_DATASET_PATH_RE = re.compile(r"datasets[/\\]([A-Za-z0-9_.-]+)[/\\]")
# Per-user layout: datasets/<user uuid>/<dataset id>/...
_USER_DATASET_PATH_RE = re.compile(
    r"datasets[/\\][0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}[/\\]([A-Za-z0-9_.-]+)[/\\]"
)
_RUNS_MODEL_PATH_RE = re.compile(r"runs[/\\]([A-Za-z0-9_.-]+)[/\\][^/\\]+\.(?:keras|h5)$")


def _parse_backtest_links(cfg: Dict[str, Any]) -> Dict[str, Optional[str]]:
    """Extract recorded references from a backtest config (paths only — nothing guessed)."""
    model_path = str(cfg.get("model_path") or "")
    dataset_path = str(cfg.get("dataset_path") or "")
    out: Dict[str, Optional[str]] = {
        "model_id": cfg.get("model_id"),
        "trainer_run_id": cfg.get("trainer_run_id"),
        "dataset_id": None,
    }
    m = _RUNS_MODEL_PATH_RE.search(model_path)
    if m and not out["trainer_run_id"]:
        out["trainer_run_id"] = m.group(1)
    elif not out["model_id"]:
        # Uploaded models follow the model_<ts>_<hex>.keras naming convention
        base = os.path.basename(model_path)
        if base.startswith("model_") and base.endswith(".keras"):
            out["model_id"] = base[: -len(".keras")]
    dm = _USER_DATASET_PATH_RE.search(dataset_path) or _DATASET_PATH_RE.search(dataset_path)
    if dm:
        out["dataset_id"] = dm.group(1)
    return out


def _find_trained_model_file(run_dir: str) -> Optional[str]:
    """First model artifact (.keras/.h5) directly inside a trainer run dir, or None."""
    try:
        for fn in sorted(os.listdir(run_dir)):
            if fn.endswith((".keras", ".h5")) and os.path.isfile(os.path.join(run_dir, fn)):
                return fn
    except OSError:
        pass
    return None


def _library_scope(user_id: Optional[str]) -> Optional[str]:
    """None means every row (auth off). Authenticated lists stay on one user."""
    if AUTH_REQUIRED:
        return user_id
    return None


def _append_models_from_catalog(models: List[Dict[str, Any]], user_id: Optional[str]) -> None:
    """Add models that exist only as database metadata. Does not download weights."""
    if AUTH_REQUIRED and not user_id:
        return
    seen = {str(m.get("model_id")) for m in models}
    catalog = fetch_library_catalog(_library_scope(user_id))
    for row in catalog["trainers"]:
        if row["id"] in seen:
            continue
        models.append(_model_row_from_trainer(row))
        seen.add(row["id"])
    for row in catalog["models"]:
        if row["id"] in seen:
            continue
        if row.get("source") == "trainer":
            # Succeeded trainer rows already carry metrics. This covers a weights
            # record whose pipeline row has no durable summary.
            item = _model_row_from_upload(row)
            item["kind"] = "trained"
            item["training_run_id"] = row["id"]
            item["name"] = os.path.basename(str(row.get("storage_key") or "")) or row["id"]
            item["download_url"] = f"/trainer/runs/{row['id']}/download/model"
            item.update({"lifecycle": "model", "improve": None})
            models.append(item)
        else:
            models.append({**_model_row_from_upload(row), "lifecycle": "model", "improve": None})
        seen.add(row["id"])


_LISTED_METRIC_KEYS = (
    "accuracy", "val_accuracy", "loss", "val_loss",
    "auc", "val_auc", "pr_auc", "val_pr_auc",
    "balanced_accuracy", "val_balanced_accuracy",
    "precision", "val_precision", "val_recall", "val_f1",
    "label_1_recall", "val_label_1_recall", "val_label_1_accuracy",
)


def _listed_model_metrics(summary: Dict[str, Any]) -> Dict[str, Any]:
    """Saved-epoch measurements already on the summary. Nothing is derived."""
    final = review_meta.saved_model_metrics(summary) if isinstance(summary, dict) else {}
    metrics: Dict[str, Any] = {}
    if isinstance(final, dict):
        for key in _LISTED_METRIC_KEYS:
            value = final.get(key)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                metrics[key] = value
    if isinstance(summary, dict) and isinstance(summary.get("epochs_trained"), (int, float)) and not isinstance(summary.get("epochs_trained"), bool):
        metrics["epochs_trained"] = summary.get("epochs_trained")
    return metrics


def _listed_setup(summary: Dict[str, Any]) -> Dict[str, Any]:
    """Recorded training configuration for the library card. Missing fields stay absent."""
    if not isinstance(summary, dict):
        return {}
    config = summary.get("config") if isinstance(summary.get("config"), dict) else {}
    setup: Dict[str, Any] = {}
    architecture = config.get("architecture")
    if isinstance(architecture, str) and architecture:
        setup["architecture"] = architecture
    for key in ("val_split", "validation_method"):
        if config.get(key) is not None:
            setup[key] = config.get(key)
    monitor = summary.get("best_epoch_monitor")
    if isinstance(monitor, str) and monitor:
        setup["selection_monitor"] = monitor
    return setup


def _model_row_from_trainer(row: Dict[str, Any]) -> Dict[str, Any]:
    extra = row.get("extra") if isinstance(row.get("extra"), dict) else {}
    durable = extra.get("durable") if isinstance(extra.get("durable"), dict) else {}
    summary = durable.get("metadata") if isinstance(durable.get("metadata"), dict) else {}
    files = durable.get("files") if isinstance(durable.get("files"), list) else []
    model_file = None
    for item in files:
        if not isinstance(item, dict):
            continue
        rel = str(item.get("rel") or "")
        if "/" in rel or "\\" in rel:
            continue
        if rel.lower().endswith((".keras", ".h5", ".pkl", ".joblib")):
            model_file = rel
            break
    config = summary.get("config") if isinstance(summary.get("config"), dict) else {}
    metrics = _listed_model_metrics(summary)
    dataset_id = config.get("dataset_id")
    return {
        "model_id": row["id"],
        "kind": "trained",
        "name": model_file or row["id"],
        "model_path": f"backend/runs/{row['id']}/{model_file}" if model_file else None,
        "training_run_id": row["id"],
        "dataset_id": str(dataset_id) if dataset_id else None,
        "generator_run_id": None,
        "symbols": None,
        "timeframe": None,
        "timespan_unit": None,
        "timespan_count": None,
        "horizon_bars": None,
        "take_profit_fraction": None,
        "stop_loss_fraction": None,
        "image_dimension": None,
        "metrics": metrics or None,
        "setup": _listed_setup(summary) or None,
        "created_at": row.get("created_at"),
        "metadata_available": bool(metrics or dataset_id),
        "download_url": f"/trainer/runs/{row['id']}/download/model",
        **_improve_listing_fields(summary, None, extra),
    }


def _model_row_from_upload(row: Dict[str, Any]) -> Dict[str, Any]:
    extra = row.get("extra") if isinstance(row.get("extra"), dict) else {}
    key = str(row.get("storage_key") or "")
    filename = extra.get("original_filename") or (os.path.basename(key) if key else None) or row["id"]
    return {
        "model_id": row["id"],
        "kind": "uploaded",
        "name": filename,
        "model_path": None,
        "training_run_id": extra.get("training_run_id"),
        "dataset_id": extra.get("dataset_id"),
        "generator_run_id": extra.get("generator_run_id"),
        "symbols": extra.get("symbols"),
        "timeframe": extra.get("timeframe"),
        "timespan_unit": extra.get("timespanUnit"),
        "timespan_count": extra.get("timespanCount"),
        "horizon_bars": extra.get("horizonBars"),
        "take_profit_fraction": extra.get("takeProfitFraction"),
        "stop_loss_fraction": extra.get("stopLossFraction"),
        "image_dimension": extra.get("imageDimension"),
        "metrics": None,
        "created_at": extra.get("uploaded_at") or row.get("created_at"),
        "metadata_available": bool(extra.get("training_run_id") or extra.get("generator_run_id")),
        "download_url": None,
    }


def _append_datasets_from_catalog(
    out: List[Dict[str, Any]],
    user_id: Optional[str],
    labels: Dict[str, Dict[str, Any]],
    test_index: Dict[str, Dict[str, Any]],
) -> None:
    """Add datasets recorded in the database whose files are not on this machine."""
    if AUTH_REQUIRED and not user_id:
        return
    seen = {str(item.get("dataset_id")) for item in out}
    for row in fetch_library_catalog(_library_scope(user_id))["datasets"]:
        if row["id"] in seen:
            continue
        out.append(_dataset_row_from_catalog(row, labels, test_index, user_id))
        seen.add(row["id"])


def _dataset_row_from_catalog(
    row: Dict[str, Any],
    labels: Dict[str, Dict[str, Any]],
    test_index: Dict[str, Dict[str, Any]],
    user_id: Optional[str],
) -> Dict[str, Any]:
    extra = row.get("extra") if isinstance(row.get("extra"), dict) else {}
    durable = extra.get("durable") if isinstance(extra.get("durable"), dict) else {}
    summary = durable.get("summary") if isinstance(durable.get("summary"), dict) else {}
    did = row["id"]
    test_info = test_index.get(did)
    source = str(row.get("source") or summary.get("source") or "").lower()
    kind_hint = str(row.get("kind") or summary.get("kind") or "").lower()
    total = summary.get("total_images")
    symbols = summary.get("symbols") or (test_info or {}).get("symbols")
    gen_run = summary.get("generator_run_id") or extra.get("generator_run_id")
    period_start = summary.get("period_start")
    period_end = summary.get("period_end")
    if kind_hint == "test" or source == "testdata" or test_info:
        kind = "test"
        name = (
            summary.get("dataset_name")
            or (test_info or {}).get("name")
            or (f"Test set · {symbols}" if symbols else did)
        )
        period_start = period_start or (test_info or {}).get("test_period_start")
        period_end = period_end or (test_info or {}).get("test_period_end")
    elif gen_run or source == "generator" or kind_hint == "training":
        kind = "training"
        bits = [b for b in (symbols, f"{total} imgs" if total else None) if b]
        name = summary.get("dataset_name") or (" · ".join(bits) if bits else did)
    else:
        kind = "unknown"
        name = summary.get("dataset_name") or (f"{symbols} · {total} imgs" if symbols else did)
    created = summary.get("created_at")
    if created is None:
        created = row.get("created_at")
    item = {
        "dataset_id": did,
        "name": name,
        "kind": kind,
        "total_images": total,
        "symbols": symbols,
        "timeframe": summary.get("timeframe"),
        "period_start": period_start,
        "period_end": period_end,
        "generator_run_id": gen_run,
        "created_at": created,
        "example_filenames": summary.get("example_filenames") or [],
    }
    return _apply_label_overlay(item, "dataset", did, labels, user_id=user_id)


_TRAINER_STOPPED = ("failed", "cancelled")


def _trainer_output_complete(row_status: Optional[str], *, has_summary: bool, manifest_status: Optional[str] = None) -> bool:
    """Whether a trainer run directory holding a model file is a finished, saved model.

    The trainer saves the model file before writing summary.json and before the run is marked
    succeeded, so a model file alone can belong to a failed, cancelled or still-running run.
    A succeeded row is authoritative. Failed and cancelled runs are never models. Otherwise
    (no row, or a row left running/interrupted by a restart) summary.json, the trainer's last
    artifact, proves the training finished.
    """
    status = canonical_run_status(row_status) if row_status else None
    if status == "succeeded":
        return True
    if status in _TRAINER_STOPPED:
        return False
    if status is None and str(manifest_status or "").lower() in _TRAINER_STOPPED:
        return False
    return has_summary


def _improve_listing_fields(
    summary: Optional[Dict[str, Any]],
    meta: Optional[Dict[str, Any]],
    row_extra: Optional[Dict[str, Any]],
    run_dir: Optional[str] = None,
) -> Dict[str, Any]:
    """``lifecycle`` and ``improve`` keys of a trained-model listing item."""
    from app.services import improve_sessions, improve_store

    exp = improve_sessions.experiment_of_summary(summary, meta)
    decision = (row_extra or {}).get(improve_sessions.DECISION_KEY)
    if not isinstance(decision, dict) and run_dir:
        decision = _read_json_dict(os.path.join(run_dir, improve_store.DECISION_FILE))
    lifecycle = improve_sessions.lifecycle_of(exp, decision if isinstance(decision, dict) else None)
    if not exp:
        return {"lifecycle": lifecycle, "improve": None}
    return {
        "lifecycle": lifecycle,
        "improve": {
            "parent_run_id": exp.get("parent_run_id"),
            "anchor_run_id": exp.get("anchor_run_id"),
            "session_id": exp.get("session_id"),
            "variant_key": exp.get("variant_key"),
            "preferred": bool((decision or {}).get("preferred")) if isinstance(decision, dict) else False,
        },
    }


def _collect_internal_models(user_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """All models known to this workspace: trained (trainer run dirs) + uploaded (.keras storage).

    Trained models keep their full provenance (training run, dataset, generator config);
    uploaded models only carry what their sidecar recorded. Nothing is guessed.
    """
    from app.services import improve_store

    models: List[Dict[str, Any]]
    models = []
    owned_runs = owned_run_ids(user_id) if AUTH_REQUIRED and user_id else None
    owned_models = owned_model_ids(user_id) if AUTH_REQUIRED and user_id else None
    trainer_rows = improve_store.trainer_rows(user_id if AUTH_REQUIRED else None)

    for name, run_dir_p, owner in iter_run_dirs():
        if AUTH_REQUIRED and user_id:
            if name not in (owned_runs or set()) and owner != user_id:
                continue
        run_dir = str(run_dir_p)
        model_file = _find_trained_model_file(run_dir)
        if not model_file:
            continue
        summary = _read_json_dict(os.path.join(run_dir, "summary.json")) or {}
        meta = _read_json_dict(os.path.join(run_dir, "model_metadata.json")) or {}
        manifest = _read_json_dict(os.path.join(run_dir, "run_manifest.json")) or {}
        if not (summary or meta or manifest.get("tool") == "trainer"):
            continue  # model-looking file in a non-trainer dir; skip
        row = trainer_rows.get(name)
        if not _trainer_output_complete(
            (row or {}).get("status"), has_summary=bool(summary), manifest_status=manifest.get("status")
        ):
            continue
        tconf = summary.get("config") if isinstance(summary.get("config"), dict) else {}
        dataset_id = (tconf or {}).get("dataset_id") or meta.get("dataset_id")
        generator_run_id = meta.get("generator_run_id")
        if not generator_run_id and dataset_id:
            generator_run_id = _resolve_generator_run_id_for_dataset(
                str(dataset_id), user_id, restore=False
            )
        derived: Dict[str, Any] = {}
        if generator_run_id:
            gen_cfg = _load_generator_config_from_disk(str(generator_run_id))
            if gen_cfg:
                derived = _derive_model_fields_from_generator_config(gen_cfg)
        metrics = _listed_model_metrics(summary)
        try:
            created_at: Optional[float] = os.path.getmtime(os.path.join(run_dir, model_file))
        except OSError:
            created_at = manifest.get("created_at")
        models.append(
            {
                "model_id": name,
                "kind": "trained",
                "name": model_file,
                "model_path": f"backend/runs/{name}/{model_file}",
                "training_run_id": name,
                "dataset_id": str(dataset_id) if dataset_id else None,
                "generator_run_id": generator_run_id,
                "symbols": meta.get("symbols") or derived.get("symbols"),
                "timeframe": meta.get("timeframe") or derived.get("timeframe"),
                "timespan_unit": meta.get("timespanUnit") or derived.get("timespanUnit"),
                "timespan_count": meta.get("timespanCount") or derived.get("timespanCount"),
                "horizon_bars": meta.get("horizonBars") or derived.get("horizonBars"),
                "take_profit_fraction": meta.get("takeProfitFraction") or derived.get("takeProfitFraction"),
                "stop_loss_fraction": meta.get("stopLossFraction") or derived.get("stopLossFraction"),
                "image_dimension": meta.get("imageDimension") or derived.get("imageDimension"),
                "metrics": metrics or None,
                "setup": _listed_setup(summary) or None,
                "created_at": created_at,
                "metadata_available": bool(
                    (meta.get("symbols") or derived.get("symbols")) is not None
                    or meta.get("generator_config")
                ),
                "download_url": f"/trainer/runs/{name}/download/model",
                **_improve_listing_fields(summary, meta, (row or {}).get("extra"), run_dir),
            }
        )

    # Uploaded models: .keras files in the upload storage root (+ optional sidecars)
    try:
        storage_root = Path(MODEL_STORAGE_ROOT)
        keras_files: List[Path] = []
        if storage_root.is_dir():
            if AUTH_REQUIRED and user_id and is_user_uuid(user_id):
                nested = storage_root / user_id
                if nested.is_dir():
                    keras_files.extend(nested.glob("*.keras"))
            else:
                keras_files.extend(storage_root.glob("*.keras"))
                keras_files.extend(storage_root.glob("*/*.keras"))
        for f in sorted(set(keras_files)):
            mid = f.stem
            if AUTH_REQUIRED and owned_models is not None and mid not in owned_models:
                continue
            sidecar = _read_json_dict(str(f.with_name(f"{mid}.metadata.json"))) or {}
            try:
                mtime: Optional[float] = f.stat().st_mtime
            except OSError:
                mtime = None
            models.append(
                {
                    "model_id": mid,
                    "kind": "uploaded",
                    "name": sidecar.get("original_filename") or f.name,
                    "model_path": None,
                    "training_run_id": sidecar.get("training_run_id"),
                    "dataset_id": sidecar.get("dataset_id"),
                    "generator_run_id": sidecar.get("generator_run_id"),
                    "symbols": sidecar.get("symbols"),
                    "timeframe": sidecar.get("timeframe"),
                    "timespan_unit": sidecar.get("timespanUnit"),
                    "timespan_count": sidecar.get("timespanCount"),
                    "horizon_bars": sidecar.get("horizonBars"),
                    "take_profit_fraction": sidecar.get("takeProfitFraction"),
                    "stop_loss_fraction": sidecar.get("stopLossFraction"),
                    "image_dimension": sidecar.get("imageDimension"),
                    "metrics": None,
                    "created_at": sidecar.get("uploaded_at") or mtime,
                    "metadata_available": bool(
                        sidecar.get("training_run_id") or sidecar.get("generator_run_id")
                    ),
                    "download_url": None,
                    "lifecycle": "model",
                    "improve": None,
                }
            )
    except OSError as exc:
        logger.warning("Internal models: could not scan model storage root: %s", exc)

    _append_models_from_catalog(models, user_id)

    def _created_sort_key(model: Dict[str, Any]) -> float:
        v = model.get("created_at")
        if isinstance(v, (int, float)):
            return float(v)
        if isinstance(v, str):
            try:
                return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
            except ValueError:
                return 0.0
        return 0.0

    models.sort(key=_created_sort_key, reverse=True)
    labels = _load_library_labels(user_id)
    for m in models:
        _apply_label_overlay(m, "model", str(m.get("model_id")), labels, user_id=user_id)
    # Favorites first, then newest.
    models.sort(key=lambda m: (1 if m.get("favorite") else 0, _created_sort_key(m)), reverse=True)
    return models


@app.get("/api/models")
async def list_internal_models(http_request: Request) -> Dict[str, Any]:
    """Unified model registry. Metadata only; weights download when a tool opens the model."""
    return {"models": _collect_internal_models(get_current_user_id(http_request))}


class LibraryLabelPatch(BaseModel):
    display_name: Optional[str] = None
    tags: Optional[List[str]] = None
    favorite: Optional[bool] = None
    archived: Optional[bool] = None
    notes: Optional[str] = None


@app.patch("/api/models/{model_id}/label")
async def update_model_label(model_id: str, patch: LibraryLabelPatch, http_request: Request) -> Dict[str, Any]:
    """Rename / tag / favorite / archive a model (overlay only — never touches artifacts)."""
    uid = get_current_user_id(http_request)
    assert_cross_owned(uid, model_id=model_id)
    overlay = _update_library_label("model", model_id, patch.dict(exclude_unset=True), user_id=uid)
    return {"model_id": model_id, **overlay}


# --- Model classification labels (T0-C2B) — distinct from asset_labels tags ---


class ModelClassLabelCreate(BaseModel):
    name: str
    color: str


class ModelClassLabelPatch(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None


@app.get("/api/research/model-labels")
async def get_model_class_labels(http_request: Request) -> Dict[str, Any]:
    """Reusable account label catalog + assignments. Not scientific results."""
    from app.services import model_class_labels as mcl

    uid = get_current_user_id(http_request)
    return mcl.catalog_payload(uid)


@app.post("/api/research/model-labels")
async def create_model_class_label(body: ModelClassLabelCreate, http_request: Request) -> Dict[str, Any]:
    from app.services import model_class_labels as mcl

    uid = get_current_user_id(http_request)
    if not uid:
        raise HTTPException(status_code=401, detail="Sign in to create model labels.")
    try:
        return mcl.create_label(uid, body.name, body.color)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.patch("/api/research/model-labels/{label_id}")
async def patch_model_class_label(label_id: str, body: ModelClassLabelPatch, http_request: Request) -> Dict[str, Any]:
    from app.services import model_class_labels as mcl

    uid = get_current_user_id(http_request)
    if not uid:
        raise HTTPException(status_code=401, detail="Sign in to edit model labels.")
    try:
        return mcl.update_label(uid, label_id, name=body.name, color=body.color)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/research/model-labels/{label_id}")
async def delete_model_class_label(label_id: str, http_request: Request) -> Dict[str, Any]:
    from app.services import model_class_labels as mcl

    uid = get_current_user_id(http_request)
    if not uid:
        raise HTTPException(status_code=401, detail="Sign in to delete model labels.")
    ok = mcl.delete_label(uid, label_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Label not found.")
    return {"ok": True, "id": label_id}


@app.post("/api/research/models/{model_id}/labels/{label_id}")
async def assign_model_class_label(model_id: str, label_id: str, http_request: Request) -> Dict[str, Any]:
    from app.services import model_class_labels as mcl

    uid = get_current_user_id(http_request)
    if not uid:
        raise HTTPException(status_code=401, detail="Sign in to assign model labels.")
    assert_cross_owned(uid, model_id=model_id)
    try:
        labels = mcl.assign(uid, model_id, label_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"model_id": model_id, "class_labels": labels, "max_per_model": mcl.MAX_LABELS_PER_MODEL}


@app.delete("/api/research/models/{model_id}/labels/{label_id}")
async def unassign_model_class_label(model_id: str, label_id: str, http_request: Request) -> Dict[str, Any]:
    from app.services import model_class_labels as mcl

    uid = get_current_user_id(http_request)
    if not uid:
        raise HTTPException(status_code=401, detail="Sign in to remove model labels.")
    assert_cross_owned(uid, model_id=model_id)
    labels = mcl.unassign(uid, model_id, label_id)
    return {"model_id": model_id, "class_labels": labels, "max_per_model": mcl.MAX_LABELS_PER_MODEL}


def _resolve_dataset_organization_id(raw: str, uid: Optional[str]) -> str:
    """Map overview / archive dataset keys to a durable label and membership id.

    Extracted folders keep their registered dataset id. Archive-only generator
    outputs organise under the generator run id (validated as a run the caller owns).
    The synthetic overview key ``generated:<runId>`` is accepted as an alias.
    """
    s = str(raw or "").strip()
    if not s:
        raise HTTPException(status_code=404, detail="dataset not found")
    if s.startswith("generated:"):
        gid = s.split(":", 1)[1].strip()
        validate_id(gid, kind="run")
        assert_cross_owned(uid, run_id=gid)
        run_dir = get_run_dir(gid)
        zip_path = os.path.join(run_dir, f"training-dataset-{gid}.zip")
        if not os.path.isfile(zip_path) and not os.path.isfile(os.path.join(run_dir, "artifacts", "dataset_stats.json")):
            raise HTTPException(status_code=404, detail="Generator dataset archive not found")
        return gid
    # Prefer extracted dataset ownership when the id is a registered folder.
    try:
        validate_id(s, kind="dataset")
        assert_cross_owned(uid, dataset_id=s)
        return s
    except HTTPException:
        # Fall through: a generator run id used as organisation key.
        pass
    validate_id(s, kind="run")
    assert_cross_owned(uid, run_id=s)
    run_dir = get_run_dir(s)
    zip_path = os.path.join(run_dir, f"training-dataset-{s}.zip")
    if not os.path.isfile(zip_path) and not os.path.isfile(os.path.join(run_dir, "artifacts", "dataset_stats.json")):
        raise HTTPException(status_code=404, detail="dataset not found")
    return s


@app.patch("/api/datasets/{dataset_id}/label")
async def update_dataset_label(dataset_id: str, patch: LibraryLabelPatch, http_request: Request) -> Dict[str, Any]:
    """Rename / tag / favorite / archive a dataset (overlay only — never touches artifacts).

    Accepts extracted dataset ids and archive aliases (``generated:<runId>`` or the
    generator run id). Persistence always uses the durable organisation id.
    When an archive and extracted folder share ``generator_run_id``, the same patch is
    mirrored to the sibling organisation key so favourites stay aligned after ingest.
    """
    uid = get_current_user_id(http_request)
    org_id = _resolve_dataset_organization_id(dataset_id, uid)
    body = patch.dict(exclude_unset=True)
    overlay = _update_library_label("dataset", org_id, body, user_id=uid)
    for sibling in _dataset_label_sibling_ids(org_id, uid):
        try:
            _update_library_label("dataset", sibling, body, user_id=uid)
        except Exception:
            logger.exception("Could not mirror dataset label to sibling %s", sibling)
    return {"dataset_id": org_id, "organization_id": org_id, **overlay}


def _testdata_dataset_index() -> Dict[str, Dict[str, Any]]:
    """Map dataset_id -> test-run metadata (customer-given name, periods) from testdata runs."""
    index: Dict[str, Dict[str, Any]] = {}
    for name, path, _owner in iter_run_dirs():
        res = _read_json_dict(os.path.join(str(path), "testdata_results.json"))
        if not res:
            continue
        did = res.get("dataset_id")
        if did:
            index[str(did)] = {
                "name": res.get("dataset_name"),
                "symbols": res.get("symbols"),
                "test_period_start": res.get("test_period_start"),
                "test_period_end": res.get("test_period_end"),
                "model_id": res.get("model_id"),
                "training_run_id": res.get("training_run_id"),
            }
    return index


@app.get("/api/datasets")
async def list_datasets(http_request: Request) -> Dict[str, Any]:
    """List datasets from local files and database metadata.

    Does not download chart images. Training and other consumers restore files
    when they open a dataset id.
    """
    test_index = _testdata_dataset_index()
    uid = get_current_user_id(http_request)
    labels = _load_library_labels(uid)
    exp_membership: Dict[str, List[str]] = {}
    try:
        from app.services import experiment_workspaces as exp_ws

        exp_membership = exp_ws.membership_index(uid)
    except Exception:
        exp_membership = {}
    out: List[Dict[str, Any]] = []
    owned_ds = owned_dataset_ids(uid) if AUTH_REQUIRED and uid else None
    for did, ddir_p, owner in iter_dataset_dirs():
        if AUTH_REQUIRED and uid:
            if did not in (owned_ds or set()) and owner != uid:
                continue
        ddir = str(ddir_p)
        images_dir = os.path.join(ddir, "images")
        if not os.path.isdir(images_dir):
            continue
        summary = _read_json_dict(os.path.join(ddir, "summary.json")) or {}
        total = summary.get("total_images")
        if total is None:
            try:
                total = sum(
                    1 for f in os.listdir(images_dir) if f.lower().endswith((".png", ".jpg", ".jpeg", ".webp"))
                )
            except OSError:
                total = 0
        created = summary.get("created_at")
        if created is None:
            try:
                created = os.path.getmtime(os.path.join(ddir, "summary.json"))
            except OSError:
                created = None
        meta = _dataset_meta_from_disk(did, restore=False)
        symbols = summary.get("symbols") or meta.get("symbols")
        gen_run = summary.get("generator_run_id")
        test_info = test_index.get(did)
        summary_source = str(summary.get("source") or "").lower()
        summary_kind = str(summary.get("kind") or "").lower()

        period_start = summary.get("period_start") or meta.get("period_start")
        period_end = summary.get("period_end") or meta.get("period_end")

        # Prefer metadata written ON the dataset (durable, self-describing); fall back to
        # the run-scan index for older datasets that predate self-describing summaries.
        if summary_kind == "test" or summary_source == "testdata" or test_info:
            kind = "test"
            symbols = symbols or (test_info or {}).get("symbols")
            name = (
                summary.get("dataset_name")
                or (test_info or {}).get("name")
                or f"Test set · {symbols or did[-8:]}"
            )
            period_start = period_start or (test_info or {}).get("test_period_start")
            period_end = period_end or (test_info or {}).get("test_period_end")
        elif gen_run or summary_source == "generator" or summary_kind == "training":
            kind = "training"
            bits = [b for b in (symbols, f"{total} imgs" if total else None) if b]
            name = summary.get("dataset_name") or (" · ".join(bits) if bits else did)
        else:
            kind = "unknown"
            name = summary.get("dataset_name") or (f"{symbols} · {total} imgs" if symbols else did)

        contract = _dataset_contract_metadata(ddir_p, summary=summary)
        ds_exp_ids: List[str] = list(exp_membership.get(f"dataset:{did}", []))
        if gen_run:
            for eid in exp_membership.get(f"dataset:generated:{gen_run}", []):
                if eid not in ds_exp_ids:
                    ds_exp_ids.append(eid)
        item = {
            "dataset_id": did,
            "name": name,
            "kind": kind,
            "total_images": total,
            "symbols": symbols,
            "timeframe": contract.get("timeframe") or summary.get("timeframe"),
            "period_start": period_start,
            "period_end": period_end,
            "generator_run_id": gen_run,
            "created_at": created,
            "example_filenames": summary.get("example_filenames") or [],
            "use_candles": contract.get("use_candles"),
            "timespan_unit": contract.get("timespan_unit"),
            "timespan_count": contract.get("timespan_count"),
            "image_dimension": contract.get("image_dimension"),
            "use_sma": contract.get("use_sma"),
            "sma_length": contract.get("sma_length"),
            "take_profit_fraction": contract.get("take_profit_fraction"),
            "stop_loss_fraction": contract.get("stop_loss_fraction"),
            "horizon_bars": contract.get("horizon_bars"),
            "price_adjustment": contract.get("price_adjustment"),
            "experiment_ids": ds_exp_ids,
        }
        out.append(_apply_label_overlay(item, "dataset", did, labels, user_id=uid))
    _append_datasets_from_catalog(out, uid, labels, test_index)
    # Favorites float to the top, then newest first.
    out.sort(key=lambda d: (1 if d.get("favorite") else 0, d.get("created_at") or 0), reverse=True)
    return {"datasets": out}


@app.get("/api/review/overview")
async def get_review_overview(http_request: Request) -> Dict[str, Any]:
    """Aggregate runs, models, datasets, bots and their provenance edges for the Review workspace.

    Only relationships recorded somewhere (configs, manifests, sidecars, recorded paths,
    bot provenance columns) become edges. Each edge says whether it was recorded or
    recovered heuristically (chart-filename match), and on what basis.
    """
    user_id = get_current_user_id(http_request)
    return await run_in_threadpool(_build_review_overview, user_id)


_FAILED_STATUSES = ("failed", "cancelled", "interrupted")


def _dataset_generator_link(dataset_id: str, user_id: Optional[str]) -> Optional[str]:
    """'recorded' | 'recovered' for a dataset's stored generator link, None when it has none."""
    located = _locate_dataset_dir(str(dataset_id), user_id, restore=False)
    if not located:
        return None
    summary = _read_json_dict(os.path.join(located, "summary.json")) or {}
    if not summary.get("generator_run_id"):
        return None
    return "recovered" if summary.get("generator_link_recovered_by") else "recorded"


def _review_model_from_internal(m: Dict[str, Any]) -> Dict[str, Any]:
    """Map an /api/models catalog row onto the Review model shape."""
    return {
        "id": m["model_id"],
        "name": m.get("name"),
        "source": m.get("kind") or "unknown",
        "created_at": m.get("created_at") if isinstance(m.get("created_at"), (int, float)) else None,
        "training_run_id": m.get("training_run_id"),
        "dataset_id": m.get("dataset_id"),
        "generator_run_id": m.get("generator_run_id"),
        "symbols": m.get("symbols"),
        "timeframe": m.get("timeframe"),
        "take_profit_fraction": m.get("take_profit_fraction"),
        "stop_loss_fraction": m.get("stop_loss_fraction"),
        "horizon_bars": m.get("horizon_bars"),
        "image_dimension": m.get("image_dimension"),
        "metrics": m.get("metrics"),
        "download_url": m.get("download_url"),
        "metadata_available": bool(m.get("metadata_available")),
        "status": "succeeded" if m.get("kind") == "trained" else None,
        "catalog_only": True,
        "lifecycle": m.get("lifecycle") or "model",
        "improve": m.get("improve"),
    }


def _build_review_overview(user_id: Optional[str]) -> Dict[str, Any]:
    # Local historical recovery: re-insert missing pipeline_runs rows from disk so pre-SQLite
    # artifacts remain listable without inventing metadata or requiring Supabase.
    if APP_PROFILE == "local" and user_id and is_user_uuid(user_id):
        try:
            from app.db import SessionLocal as _SessionLocal
            from app.models import PipelineRun as _PipelineRun
            from app.ownership import _as_uuid, _disk_owned_run_ids, heal_pipeline_run_from_disk

            _db = _SessionLocal()
            try:
                db_ids = {
                    r[0]
                    for r in _db.query(_PipelineRun.id)
                    .filter(_PipelineRun.user_id == _as_uuid(user_id))
                    .all()
                }
            finally:
                _db.close()
            for rid in _disk_owned_run_ids(user_id) - db_ids:
                heal_pipeline_run_from_disk(rid, user_id)
        except Exception:
            logger.exception("Overview: local historical run heal failed")

    runs = discover_runs_merged_from_disk_and_memory(500, user_id)
    owned: Optional[set] = owned_run_ids(user_id) if AUTH_REQUIRED and user_id else None
    if owned is not None:
        runs = [r for r in runs if r.id in owned]
    runs_by_id: Dict[str, GlobalRun] = {r.id: r for r in runs}

    # Backtests: namespaced + legacy dirs; never surface another user's run.
    backtest_infos: Dict[str, Dict[str, Any]] = {}
    backtest_dirs: Dict[str, Path] = {}
    try:
        for name, child, owner in iter_backtest_dirs():
            if owned is not None and name not in owned and owner != user_id:
                continue
            info = _read_json_dict(str(child / "run_info.json"))
            if info:
                backtest_infos[name] = info
                backtest_dirs[name] = child
    except Exception as exc:  # noqa: BLE001 — overview must degrade gracefully
        logger.warning("Review overview: could not scan backtests root: %s", exc)

    for rid, info in backtest_infos.items():
        if rid in runs_by_id:
            continue
        st = str(info.get("status", "running"))
        status = st if st in ("succeeded", "failed", "queued") else "running"
        started = float(info.get("started_at", 0) or 0)
        updated = float(info.get("updated_at", started) or started)
        runs_by_id[rid] = GlobalRun(
            id=rid,
            tool="backtester",
            status=status,
            progress=float(info.get("progress", 0.0) or 0.0),
            stage=st,
            message=str(info.get("message", "") or ""),
            created_at=started or updated,
            updated_at=updated or started,
            route=f"/tools/backtester/runs/{rid}",
        )

    # Backtest completion lives in run_info.json. Runners before Backtester 2.0 never wrote a terminal
    # status to pipeline_runs, so the orphan reconciler marked finished runs interrupted after a restart.
    reconciled_from_disk: set = set()
    for rid, info in backtest_infos.items():
        r = runs_by_id.get(rid)
        if r is None or r.status not in ("running", "queued", "interrupted"):
            continue
        if info.get("status") == "succeeded" and (backtest_dirs[rid] / "output" / "backtest_results.json").is_file():
            runs_by_id[rid] = r.model_copy(update={"status": "succeeded", "progress": 1.0})
            reconciled_from_disk.add(rid)
        elif info.get("status") == "failed":
            runs_by_id[rid] = r.model_copy(update={"status": "failed", "message": strip_paths(str(info.get("message") or ""))})
            reconciled_from_disk.add(rid)

    if owned is not None:
        owned = owned_run_ids(user_id)
        runs_by_id = {rid: row for rid, row in runs_by_id.items() if rid in owned}

    scope = user_id if AUTH_REQUIRED and user_id else None
    try:
        persisted_states = {s["id"]: s for s in list_pipeline_run_states(scope, limit=1000)}
    except Exception as exc:  # noqa: BLE001
        logger.warning("Review overview: could not load pipeline run states: %s", exc)
        persisted_states = {}
    from app.services import improve_store

    improve_decisions = improve_store.decisions_by_run(user_id, AUTH_REQUIRED)

    run_rows: List[Dict[str, Any]] = []
    models: List[Dict[str, Any]] = []
    datasets_by_key: Dict[str, Dict[str, Any]] = {}
    testdata_rows: List[Dict[str, Any]] = []
    analysis_rows: List[Dict[str, Any]] = []
    backtest_rows: List[Dict[str, Any]] = []
    generator_runs: Dict[str, Dict[str, Any]] = {}
    trainer_dataset_usage: Dict[str, List[str]] = {}

    edges: List[Dict[str, Any]] = []
    edge_index: Dict[Tuple[str, str, str], Dict[str, Any]] = {}

    def add_edge(source: str, target: str, relation: str, provenance: str, basis: str) -> None:
        key = (source, target, relation)
        existing = edge_index.get(key)
        if existing is not None:
            # Two sources disagree: keep the weaker claim so a recovered link never reads as verified.
            if provenance == "recovered" and existing["provenance"] != "recovered":
                existing["provenance"] = "recovered"
                existing["basis"] = basis
            return
        edge = {"source": source, "target": target, "relation": relation, "provenance": provenance, "basis": basis}
        edge_index[key] = edge
        edges.append(edge)

    # Lazily-built index of generator outputs, used to backtrace datasets/models that
    # predate explicit generator linkage. Built at most once per request, and only when
    # something actually needs it (write-back makes future requests hit the fast path).
    _gen_index_holder: Dict[str, Dict[str, set]] = {}

    def _generator_index() -> Dict[str, set]:
        if "idx" not in _gen_index_holder:
            _gen_index_holder["idx"] = _build_generator_output_index(user_id)
        return _gen_index_holder["idx"]

    def _resolve_or_match_generator(dataset_id: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
        """(generator run, 'recorded'|'recovered') for a dataset: recorded link first, else chart match."""
        if not dataset_id:
            return None, None
        gid = _resolve_generator_run_id_for_dataset(str(dataset_id), user_id, restore=False)
        if gid:
            return gid, _dataset_generator_link(str(dataset_id), user_id) or "recorded"
        gid = _match_generator_run_for_dataset(str(dataset_id), _generator_index(), user_id)
        if gid:
            _persist_dataset_generator_link(str(dataset_id), gid, user_id)
            return gid, "recovered"
        return None, None

    for run in sorted(runs_by_id.values(), key=lambda r: r.updated_at, reverse=True):
        row = run.model_dump()
        row.pop("user_id", None)
        links: Dict[str, Any] = {}
        details: Dict[str, Any] = {}
        run_dir = get_run_dir(run.id)
        node = f"run:{run.id}"

        state = persisted_states.get(run.id) or {}
        if run.id in reconciled_from_disk:
            state = {k: v for k, v in state.items() if k != "error_summary"}
        terminal = run.status in TERMINAL_RUN_STATUSES
        finished_at = state.get("finished_at") or (run.updated_at if terminal else None)
        row["finished_at"] = finished_at
        row["duration_s"] = (
            round(finished_at - run.created_at, 3)
            if finished_at and run.created_at and finished_at >= run.created_at
            else None
        )
        row["error"] = (
            (state.get("error_summary") or run.message or None) if run.status in _FAILED_STATUSES else None
        )

        if run.tool == "training-chart-generator":
            cfg = _read_json_dict(os.path.join(run_dir, "generator_config.json")) or {}
            stats = _read_json_dict(os.path.join(run_dir, "artifacts", "dataset_stats.json")) or {}
            has_zip = os.path.isfile(os.path.join(run_dir, f"training-dataset-{run.id}.zip"))
            gsum = review_meta.generator_summary(cfg, stats)
            details = {k: v for k, v in (gsum.get("config") or {}).items()}
            if stats.get("total_charts") is not None:
                details["total_charts"] = stats.get("total_charts")
            row["generator"] = gsum
            generator_runs[run.id] = {"config": cfg, "stats": stats, "has_zip": has_zip, "run": run}
            if has_zip or cfg:
                key = f"generated:{run.id}"
                datasets_by_key[key] = {
                    "id": key,
                    "dataset_id": None,
                    "name": str(cfg.get("datasetName") or "").strip()
                    or (f"training-dataset-{run.id}.zip" if has_zip else f"Generator run {run.id}"),
                    "dataset_name": str(cfg.get("datasetName") or "").strip() or None,
                    "kind": "training",
                    "source": "generated",
                    "representation": "archive",
                    "created_at": run.created_at,
                    "generator_run_id": run.id,
                    "generator_link": "recorded",
                    "symbols": cfg.get("symbols"),
                    "timeframe": cfg.get("timeframe"),
                    "period_start": cfg.get("trainingStartIso") if cfg.get("volumeMode") == "by_period" else None,
                    "period_end": cfg.get("referenceEndIso"),
                    "timespan_unit": cfg.get("timespanUnit"),
                    "timespan_count": cfg.get("timespanCount"),
                    "take_profit_fraction": cfg.get("takeProfitFraction"),
                    "stop_loss_fraction": cfg.get("stopLossFraction"),
                    "horizon_bars": cfg.get("horizonBars"),
                    "image_dimension": cfg.get("imageDimension"),
                    "total_images": stats.get("total_charts"),
                    "label_distribution": gsum.get("label_distribution"),
                    "download_url": f"/api/training-chart-generator/download/{run.id}" if has_zip else None,
                }
                add_edge(node, f"dataset:{key}", "produced", "recorded", "Generator run output archive")

        elif run.tool == "trainer":
            meta = _read_json_dict(os.path.join(run_dir, "model_metadata.json")) or {}
            summary = _read_json_dict(os.path.join(run_dir, "summary.json")) or {}
            model_file = _find_trained_model_file(run_dir)
            tconf = summary.get("config") if isinstance(summary.get("config"), dict) else {}
            dataset_id = (tconf or {}).get("dataset_id") or meta.get("dataset_id")
            generator_run_id = meta.get("generator_run_id") or (tconf or {}).get("generator_run_id")
            generator_link = "recorded" if generator_run_id else None
            if not generator_run_id and dataset_id:
                # Older metadata files may predate the link; recover it from the dataset
                # summary or, failing that, by matching the dataset's charts to a generator run.
                generator_run_id, generator_link = _resolve_or_match_generator(str(dataset_id))
            # Read-time enrichment: mirror generator settings when the metadata file
            # lacks them but the linked generator config is on disk (recorded, not guessed)
            gen_fields: Dict[str, Any] = {
                k: meta.get(k)
                for k in (
                    "symbols",
                    "timeframe",
                    "takeProfitFraction",
                    "stopLossFraction",
                    "horizonBars",
                    "imageDimension",
                    "training_period_start",
                    "training_period_end",
                )
            }
            if generator_run_id and gen_fields.get("symbols") is None:
                gen_cfg = _load_generator_config_from_disk(str(generator_run_id))
                if gen_cfg:
                    derived = _derive_model_fields_from_generator_config(gen_cfg)
                    for k in gen_fields:
                        if gen_fields[k] is None and derived.get(k) is not None:
                            gen_fields[k] = derived[k]
            # Last-resort recovery: parse symbols + covered period from the dataset's
            # chart filenames when no generator config is linked (older runs).
            if gen_fields.get("symbols") is None and dataset_id:
                ds_meta = _dataset_meta_from_disk(str(dataset_id), restore=False)
                if ds_meta.get("symbols"):
                    gen_fields["symbols"] = ds_meta["symbols"]
                if gen_fields.get("training_period_start") is None and ds_meta.get("period_start"):
                    gen_fields["training_period_start"] = ds_meta["period_start"]
                if gen_fields.get("training_period_end") is None and ds_meta.get("period_end"):
                    gen_fields["training_period_end"] = ds_meta["period_end"]
            if dataset_id:
                links["dataset_id"] = str(dataset_id)
                trainer_dataset_usage.setdefault(str(dataset_id), []).append(run.id)
                add_edge(f"dataset:{dataset_id}", node, "trained_on", "recorded", "Trainer config dataset_id")
                if generator_run_id:
                    ds_link = _dataset_generator_link(str(dataset_id), user_id) or generator_link or "recorded"
                    add_edge(
                        f"run:{generator_run_id}",
                        f"dataset:{dataset_id}",
                        "produced",
                        ds_link,
                        "Chart filename overlap ≥ 90%"
                        if ds_link == "recovered"
                        else "Generator link recorded with the dataset / model metadata",
                    )
            elif generator_run_id:
                add_edge(
                    f"dataset:generated:{generator_run_id}",
                    node,
                    "trained_on",
                    generator_link or "recorded",
                    "model_metadata.json generator_run_id",
                )
            if generator_run_id:
                links["generator_run_id"] = generator_run_id
            experiment = (meta.get("training_config") or {}).get("experiment")
            if isinstance(experiment, dict) and experiment.get("parent_run_id"):
                parent = str(experiment["parent_run_id"])
                links["experiment_parent_run_id"] = parent
                add_edge(f"model:{parent}", node, "improved_into", "recorded", "Improve experiment record")
                origin = str(experiment.get("origin") or "")
                if origin.startswith("backtest:") and len(origin) > len("backtest:"):
                    add_edge(f"run:{origin[len('backtest:'):]}", node, "informed", "recorded", "Improve experiment origin")
                row["experiment"] = {
                    k: experiment.get(k)
                    for k in (
                        "parent_run_id", "anchor_run_id", "session_id", "variant_key", "replicate",
                        "preset", "origin", "origin_kind", "changed", "selection",
                    )
                }
            training = review_meta.trainer_summary(summary, meta)
            metrics = dict(training.get("metrics") or {})
            row["training"] = training
            persisted = persisted_states.get(run.id) or {}
            if model_file and _trainer_output_complete(
                persisted.get("status"), has_summary=bool(summary), manifest_status=run.status
            ):
                models.append(
                    {
                        "id": run.id,
                        "name": model_file or summary.get("model_name") or meta.get("model_name"),
                        "source": "trained",
                        "created_at": run.created_at,
                        "training_run_id": run.id,
                        "dataset_id": str(dataset_id) if dataset_id else None,
                        "generator_run_id": generator_run_id,
                        "generator_link": generator_link,
                        "symbols": gen_fields.get("symbols"),
                        "timeframe": gen_fields.get("timeframe"),
                        "take_profit_fraction": gen_fields.get("takeProfitFraction"),
                        "stop_loss_fraction": gen_fields.get("stopLossFraction"),
                        "horizon_bars": gen_fields.get("horizonBars"),
                        "image_dimension": gen_fields.get("imageDimension"),
                        "training_period_start": gen_fields.get("training_period_start"),
                        "training_period_end": gen_fields.get("training_period_end"),
                        "metrics": metrics or None,
                        "training": {k: v for k, v in training.items() if k != "metrics"} or None,
                        "training_methodology": training.get("training_methodology"),
                        "selection_metric": training.get("selection_metric"),
                        "methodology_card": training.get("methodology_card"),
                        "research_retention": training.get("research_retention"),
                        "research_derived": False,
                        "download_url": f"/trainer/runs/{run.id}/download/model" if model_file else None,
                        "metadata_available": bool(meta) or gen_fields.get("symbols") is not None,
                        "status": run.status,
                        **_improve_listing_fields(
                            summary, meta, {"improve_decision": improve_decisions.get(run.id)}, run_dir
                        ),
                    }
                )
                add_edge(node, f"model:{run.id}", "produced", "recorded", "Trainer run artifact")
                # Materialised research checkpoints (ordinary .keras under research/materialized/).
                mat_dir = Path(run_dir) / "research" / "materialized"
                if mat_dir.is_dir():
                    from app.services import model_identity

                    for keras_path in sorted(mat_dir.glob("*.keras")):
                        lineage_path = keras_path.with_suffix(keras_path.suffix + ".research.json")
                        lineage = _read_json_dict(str(lineage_path)) or {}
                        epoch = lineage.get("source_checkpoint_epoch") or lineage.get("source_epoch")
                        if epoch is None:
                            # Fallback: research_e0007.keras
                            stem = keras_path.stem
                            if "_e" in stem:
                                try:
                                    epoch = int(stem.rsplit("_e", 1)[-1])
                                except ValueError:
                                    epoch = None
                        if epoch is None:
                            continue
                        mid = f"{run.id}.e{int(epoch):04d}"
                        identity = model_identity.identity_block(summary, meta, research_lineage=lineage)
                        models.append(
                            {
                                "id": mid,
                                "name": keras_path.name,
                                "source": "trained",
                                "created_at": lineage.get("materialized_at") or run.created_at,
                                "training_run_id": run.id,
                                "dataset_id": str(dataset_id) if dataset_id else None,
                                "generator_run_id": generator_run_id,
                                "generator_link": generator_link,
                                "symbols": gen_fields.get("symbols"),
                                "timeframe": gen_fields.get("timeframe"),
                                "take_profit_fraction": gen_fields.get("takeProfitFraction"),
                                "stop_loss_fraction": gen_fields.get("stopLossFraction"),
                                "horizon_bars": gen_fields.get("horizonBars"),
                                "image_dimension": gen_fields.get("imageDimension"),
                                "training_period_start": gen_fields.get("training_period_start"),
                                "training_period_end": gen_fields.get("training_period_end"),
                                "metrics": None,
                                "training": {
                                    k: identity.get(k)
                                    for k in (
                                        "training_methodology",
                                        "selection_metric",
                                        "selection_metric_label",
                                        "selected_epoch",
                                        "selected_metric_value",
                                        "prediction_threshold",
                                        "research_retention",
                                        "research_lineage",
                                        "parent_training_methodology",
                                        "architecture",
                                    )
                                    if identity.get(k) is not None
                                },
                                "training_methodology": identity.get("training_methodology"),
                                "selection_metric": identity.get("selection_metric"),
                                "methodology_card": model_identity.card_label(identity),
                                "research_retention": identity.get("research_retention"),
                                "research_derived": True,
                                "research_lineage": identity.get("research_lineage"),
                                "download_url": f"/trainer/runs/{run.id}/research/materialized/{keras_path.name}",
                                "metadata_available": True,
                                "status": run.status,
                            }
                        )
                        add_edge(
                            f"model:{run.id}",
                            f"model:{mid}",
                            "exported_as",
                            "recorded",
                            "Research checkpoint materialisation",
                        )
            details = {
                k: v
                for k, v in {
                    "model_name": summary.get("model_name"),
                    "dataset_id": str(dataset_id) if dataset_id else None,
                    "epochs_trained": summary.get("epochs_trained"),
                    "val_accuracy": metrics.get("val_accuracy"),
                    "training_methodology": training.get("training_methodology"),
                    "selection_metric": training.get("selection_metric"),
                    "methodology_card": training.get("methodology_card"),
                    "research_retention": training.get("research_retention"),
                    "architecture": training.get("architecture"),
                }.items()
                if v is not None
            }
            research_idx = _read_json_dict(os.path.join(run_dir, "research", "index.json")) or {}
            if training.get("research_enabled") or research_idx.get("run_id") == run.id:
                ckpts = research_idx.get("checkpoints") if isinstance(research_idx.get("checkpoints"), dict) else {}
                row["research"] = {
                    "enabled": True,
                    "retention": training.get("research_retention") or research_idx.get("retention"),
                    "primary_metric": research_idx.get("primary_metric") or training.get("selection_metric"),
                    "criteria": research_idx.get("criteria") or training.get("research_criteria"),
                    "checkpoint_count": len(ckpts),
                    "continuation_mode": research_idx.get("continuation_mode"),
                }

        elif run.tool == "testdata":
            cfg = _read_json_dict(os.path.join(run_dir, "testdata_config.json")) or {}
            res = _read_json_dict(os.path.join(run_dir, "testdata_results.json")) or {}
            for src_key, dst_key in (
                ("model_id", "model_id"),
                ("training_run_id", "trainer_run_id"),
                ("generator_run_id", "generator_run_id"),
            ):
                v = cfg.get(src_key) or res.get(src_key)
                if v:
                    links[dst_key] = v
            src_model = links.get("model_id") or links.get("trainer_run_id")
            if src_model:
                add_edge(f"model:{src_model}", node, "test_set_for", "recorded", "Test-data config model reference")
            elif links.get("generator_run_id"):
                add_edge(
                    f"run:{links['generator_run_id']}", node, "configured_from", "recorded", "Test-data config generator_run_id"
                )
            ds_id = res.get("dataset_id")
            if ds_id:
                links["dataset_id"] = str(ds_id)
                add_edge(node, f"dataset:{ds_id}", "produced", "recorded", "Test-data run result")
            details = {
                k: cfg.get(k)
                for k in ("symbols", "timeframe", "dataset_name", "test_period_start", "test_period_end")
                if cfg.get(k) is not None
            }
            testdata_rows.append({"run": run, "config": cfg, "results": res})
            if ds_id:
                ds_summary = res.get("summary") if isinstance(res.get("summary"), dict) else {}
                datasets_by_key[str(ds_id)] = {
                    "id": str(ds_id),
                    "dataset_id": str(ds_id),
                    "name": cfg.get("dataset_name") or str(ds_id),
                    "kind": "test",
                    "source": "generated",
                    "representation": "extracted",
                    "created_at": run.created_at,
                    "testdata_run_id": run.id,
                    "model_id": cfg.get("model_id"),
                    "training_run_id": cfg.get("training_run_id"),
                    "generator_run_id": cfg.get("generator_run_id"),
                    "symbols": cfg.get("symbols"),
                    "timeframe": cfg.get("timeframe"),
                    "period_start": cfg.get("test_period_start") or (ds_summary or {}).get("start_date"),
                    "period_end": cfg.get("test_period_end") or (ds_summary or {}).get("end_date"),
                    "take_profit_fraction": cfg.get("tp_frac"),
                    "stop_loss_fraction": cfg.get("sl_frac"),
                    "horizon_bars": cfg.get("future_horizon_bars"),
                    "total_images": (ds_summary or {}).get("total_images"),
                    "label_distribution": (ds_summary or {}).get("label_distribution"),
                    "download_url": f"/runs/testdata/{run.id}/download.zip",
                }

        elif run.tool == "backtester":
            info = backtest_infos.get(run.id) or {}
            cfg = info.get("config") if isinstance(info.get("config"), dict) else {}
            if cfg:
                parsed = _parse_backtest_links(cfg)
                for k in ("model_id", "trainer_run_id", "dataset_id"):
                    if parsed.get(k):
                        links[k] = parsed[k]
                explicit = bool(cfg.get("model_id") or cfg.get("trainer_run_id"))
                src_model = parsed.get("trainer_run_id") or parsed.get("model_id")
                if src_model:
                    add_edge(
                        f"model:{src_model}",
                        node,
                        "backtested",
                        "recorded",
                        "Backtest config model reference" if explicit else "Model path recorded in backtest config",
                    )
                if parsed.get("dataset_id"):
                    add_edge(
                        f"dataset:{parsed['dataset_id']}",
                        node,
                        "evaluated_on",
                        "recorded",
                        "Dataset path recorded in backtest config",
                    )
            results = None
            bdir = backtest_dirs.get(run.id)
            if bdir is not None and run.status == "succeeded":
                results = review_meta.read_json_dict_cached(str(bdir / "output" / "backtest_results.json"))
                if results is None and info.get("output_dir"):
                    results = review_meta.read_json_dict_cached(
                        os.path.join(str(info["output_dir"]), "backtest_results.json")
                    )
            bsum = review_meta.backtest_summary(info, results)
            row["backtest"] = bsum
            perf = bsum.get("performance") or {}
            details = {
                k: v
                for k, v in {
                    "return_pct": perf.get("return_pct"),
                    "trades": perf.get("trades"),
                    "confidence_threshold": cfg.get("confidence_threshold"),
                    "tp_pct": cfg.get("tp_pct"),
                    "sl_pct": cfg.get("sl_pct"),
                }.items()
                if v is not None
            }
            backtest_rows.append({"run": run, "links": dict(links)})

        elif run.tool == "analysis":
            if run.trainer_run_id:
                links["trainer_run_id"] = run.trainer_run_id
            if run.analysis_id:
                links["analysis_id"] = run.analysis_id
            # Lab sessions have no trainer_run_id; their analysis_context.json is in their own run directory.
            ctx_run = run.trainer_run_id or (run.id if not run.analysis_id else None)
            ctx = _read_json_dict(os.path.join(get_run_dir(str(ctx_run)), "analysis_context.json")) if ctx_run else None
            if ctx:
                ctx_model = ctx.get("model_id") or ctx.get("source_trainer_run_id")
                if ctx_model:
                    links["model_id"] = ctx_model
                    add_edge(f"model:{ctx_model}", node, "analyzed", "recorded", "analysis_context.json model_id")
                if ctx.get("dataset_id"):
                    links["dataset_id"] = ctx["dataset_id"]
                    add_edge(
                        f"dataset:{ctx['dataset_id']}", node, "analysis_input", "recorded", "analysis_context.json dataset_id"
                    )
                details["standalone"] = True
            elif run.trainer_run_id:
                add_edge(f"model:{run.trainer_run_id}", node, "analyzed", "recorded", "Analysis of trainer run")
            if run.trainer_run_id and run.analysis_id:
                delivery = _read_json_dict(
                    os.path.join(
                        get_run_dir(str(run.trainer_run_id)), "analysis", str(run.analysis_id), "delivery_summary.json"
                    )
                )
                asum = review_meta.analysis_summary(delivery)
                if asum:
                    details["artifact_count"] = asum.get("artifact_count")
                    row["analysis"] = {"artifact_count": asum.get("artifact_count")}
            analysis_rows.append({"run": run, "links": dict(links)})

        elif run.tool == "labeling-optimizer":
            ocfg = _read_json_dict(os.path.join(run_dir, "optimizer_config.json"))
            ometrics = review_meta.read_json_dict_cached(os.path.join(run_dir, "artifacts", "metrics.json"))
            osum = review_meta.optimizer_summary(ocfg, ometrics)
            row["optimizer"] = osum
            oc = osum.get("config") or {}
            best = osum.get("best") or {}
            details = {
                k: v
                for k, v in {
                    "symbol": oc.get("symbol"),
                    "timeframe": oc.get("timeframe"),
                    "start": oc.get("start"),
                    "end": oc.get("end"),
                    "objective": oc.get("objective"),
                    "best_tp": best.get("best_tp"),
                    "best_sl": best.get("best_sl"),
                    "best_h": best.get("best_h"),
                }.items()
                if v is not None
            }

        row["links"] = links
        row["details"] = details

        # Artifact / recovery availability (no invented metadata — only what is on disk or in DB).
        has_dir = os.path.isdir(run_dir)
        availability = "metadata"
        if run.tool == "trainer":
            if _find_trained_model_file(run_dir):
                availability = "complete"
            elif os.path.isfile(os.path.join(run_dir, "history.json")) or os.path.isfile(
                os.path.join(run_dir, "checkpoint", "state.json")
            ):
                availability = "partial"
            elif has_dir:
                availability = "metadata"
            else:
                availability = "missing"
            if run.status in ("failed", "interrupted", "cancelled"):
                epochs = trainer_jobs.disk_checkpoint_epochs(run.id, user_id)
                row["recovery"] = {
                    "resumable_from_epoch": epochs,
                    "continuation_mode": "approximate" if epochs else None,
                    "retry_only": epochs is None,
                }
                if epochs:
                    availability = "checkpoint"
        elif run.tool == "backtester":
            bdir = backtest_dirs.get(run.id)
            if bdir and (bdir / "output" / "backtest_results.json").is_file():
                availability = "complete"
            elif bdir and (bdir / "run_info.json").is_file():
                availability = "partial"
            else:
                availability = "missing" if not has_dir else "metadata"
        elif has_dir:
            availability = "complete" if run.status == "succeeded" else "partial"
        else:
            availability = "missing" if run.status == "succeeded" else "metadata"
        row["availability"] = availability

        # Prefer manifest/display overlay already applied elsewhere; stamp from disk when unset.
        if not row.get("display_name"):
            mf = _read_json_dict(os.path.join(run_dir, "run_manifest.json")) or {}
            if mf.get("display_name"):
                row["display_name"] = mf["display_name"]

        run_rows.append(row)

    # Uploaded models (.keras under the upload storage root + optional metadata sidecars)
    try:
        storage_root = Path(MODEL_STORAGE_ROOT)
        keras_files: List[Path] = []
        if storage_root.is_dir():
            if AUTH_REQUIRED and user_id and is_user_uuid(user_id):
                nested = storage_root / user_id
                if nested.is_dir():
                    keras_files.extend(nested.glob("*.keras"))
            else:
                keras_files.extend(storage_root.glob("*.keras"))
                keras_files.extend(storage_root.glob("*/*.keras"))
        owned_m = owned_model_ids(user_id) if AUTH_REQUIRED and user_id else None
        for f in sorted(set(keras_files)):
            mid = f.stem
            if owned_m is not None and mid not in owned_m:
                continue
            sidecar = _read_json_dict(str(f.with_name(f"{mid}.metadata.json"))) or {}
            try:
                mtime: Optional[float] = f.stat().st_mtime
            except OSError:
                mtime = None
            has_provenance = bool(sidecar.get("training_run_id") or sidecar.get("generator_run_id"))
            if sidecar.get("dataset_id"):
                add_edge(
                    f"dataset:{sidecar['dataset_id']}", f"model:{mid}", "trained_on", "recorded", "Upload metadata sidecar"
                )
            if sidecar.get("training_run_id"):
                add_edge(
                    f"run:{sidecar['training_run_id']}", f"model:{mid}", "exported_as", "recorded", "Upload metadata sidecar"
                )
            models.append(
                {
                    "id": mid,
                    "name": sidecar.get("original_filename") or f.name,
                    "source": "uploaded",
                    "created_at": mtime,
                    "uploaded_at": sidecar.get("uploaded_at"),
                    "training_run_id": sidecar.get("training_run_id"),
                    "dataset_id": sidecar.get("dataset_id"),
                    "generator_run_id": sidecar.get("generator_run_id"),
                    "symbols": sidecar.get("symbols"),
                    "timeframe": sidecar.get("timeframe"),
                    "take_profit_fraction": sidecar.get("takeProfitFraction"),
                    "stop_loss_fraction": sidecar.get("stopLossFraction"),
                    "horizon_bars": sidecar.get("horizonBars"),
                    "image_dimension": sidecar.get("imageDimension"),
                    "training_period_start": sidecar.get("training_period_start"),
                    "training_period_end": sidecar.get("training_period_end"),
                    "metrics": None,
                    "byte_size": sidecar.get("byte_size"),
                    "download_url": None,
                    "metadata_available": has_provenance,
                    "status": None,
                }
            )
    except OSError as exc:
        logger.warning("Review overview: could not scan model storage root: %s", exc)

    # Extracted datasets (backend/datasets/*/summary.json)
    try:
        owned_ds = owned_dataset_ids(user_id) if AUTH_REQUIRED and user_id else None
        for name, ddir_p, owner in iter_dataset_dirs():
            if AUTH_REQUIRED and user_id:
                if name not in (owned_ds or set()) and owner != user_id:
                    continue
            ddir = str(ddir_p)
            summary = _read_json_dict(os.path.join(ddir, "summary.json"))
            if not summary:
                continue
            ds_id = str(summary.get("dataset_id") or name)
            existing = datasets_by_key.get(ds_id)
            if existing:
                if existing.get("total_images") is None:
                    existing["total_images"] = summary.get("total_images")
                if existing.get("label_distribution") is None:
                    existing["label_distribution"] = summary.get("label_distribution")
                if not existing.get("symbols") or not existing.get("period_start"):
                    fb = _parse_meta_from_chart_filenames(summary.get("example_filenames") or [])
                    existing.setdefault("symbols", fb.get("symbols"))
                    if not existing.get("period_start"):
                        existing["period_start"] = fb.get("period_start")
                        if fb.get("period_start"):
                            existing["period_source"] = "sample_filenames"
                    if not existing.get("period_end"):
                        existing["period_end"] = fb.get("period_end")
                existing["extracted"] = True
                continue
            gen_run = summary.get("generator_run_id")
            gen_link = ("recovered" if summary.get("generator_link_recovered_by") else "recorded") if gen_run else None
            if not gen_run:
                # Backtrace the source generator run by matching the dataset's charts.
                gen_run, gen_link = _resolve_or_match_generator(ds_id)
            is_generated = bool(gen_run) or summary.get("source") == "generator"
            # Recover symbols/period from filenames when the summary lacks a generator link.
            fb = _parse_meta_from_chart_filenames(summary.get("example_filenames") or [])
            gen_cfg = _load_generator_config_from_disk(str(gen_run)) if gen_run else None
            gen_derived = _derive_model_fields_from_generator_config(gen_cfg) if gen_cfg else {}
            ds_kind = (
                str(summary.get("kind") or "")
                if summary.get("kind") in ("training", "test")
                else ("training" if is_generated else "unknown")
            )
            inherited_gen_name = (
                str(gen_cfg.get("datasetName") or "").strip()
                if isinstance(gen_cfg, dict) and ds_kind != "test" and not summary.get("source_run_id")
                else ""
            )
            datasets_by_key[ds_id] = {
                "id": ds_id,
                "dataset_id": ds_id,
                "name": str(summary.get("dataset_name") or "").strip() or inherited_gen_name or ds_id,
                "dataset_name": str(summary.get("dataset_name") or "").strip() or inherited_gen_name or None,
                "kind": ds_kind,
                "source": "generated" if is_generated else "uploaded",
                "representation": "extracted",
                "created_at": summary.get("created_at"),
                "testdata_run_id": summary.get("source_run_id") if ds_kind == "test" else None,
                "generator_run_id": gen_run,
                "generator_link": gen_link,
                "symbols": summary.get("symbols") or gen_derived.get("symbols") or fb.get("symbols"),
                "timeframe": summary.get("timeframe") or gen_derived.get("timeframe"),
                # Recorded generator config first; sample filenames only cover a handful of charts.
                "period_start": gen_derived.get("training_period_start") or fb.get("period_start"),
                "period_end": gen_derived.get("training_period_end") or fb.get("period_end"),
                "period_source": (
                    "generator_config"
                    if gen_derived.get("training_period_start")
                    else ("sample_filenames" if fb.get("period_start") else None)
                ),
                "take_profit_fraction": gen_derived.get("takeProfitFraction"),
                "stop_loss_fraction": gen_derived.get("stopLossFraction"),
                "horizon_bars": gen_derived.get("horizonBars"),
                "image_dimension": gen_derived.get("imageDimension"),
                "total_images": summary.get("total_images"),
                "label_distribution": summary.get("label_distribution"),
                "download_url": None,
                "extracted": True,
            }
            if gen_run:
                add_edge(
                    f"run:{gen_run}",
                    f"dataset:{ds_id}",
                    "produced",
                    gen_link or "recorded",
                    "Chart filename overlap ≥ 90%" if gen_link == "recovered" else "Dataset summary generator_run_id",
                )
    except OSError as exc:
        logger.warning("Review overview: could not scan datasets dir: %s", exc)

    # Database catalog: assets persisted for this user whose files are not on this machine
    # (cloud workers, durable storage). Metadata only; nothing is downloaded.
    catalog_used = False
    if not (AUTH_REQUIRED and not user_id):
        try:
            seen_models = {str(m["id"]) for m in models}
            catalog_models: List[Dict[str, Any]] = []
            _append_models_from_catalog(catalog_models, user_id)
            for cm in catalog_models:
                if str(cm.get("model_id")) in seen_models:
                    continue
                models.append(_review_model_from_internal(cm))
                seen_models.add(str(cm["model_id"]))
                catalog_used = True
                if cm.get("kind") == "trained" and cm.get("training_run_id"):
                    add_edge(
                        f"run:{cm['training_run_id']}", f"model:{cm['model_id']}", "produced", "recorded", "Trainer run artifact"
                    )
                if cm.get("dataset_id"):
                    add_edge(
                        f"dataset:{cm['dataset_id']}",
                        f"run:{cm['training_run_id']}" if cm.get("training_run_id") else f"model:{cm['model_id']}",
                        "trained_on",
                        "recorded",
                        "Persisted trainer config dataset_id",
                    )
            seen_ds = {str(d.get("dataset_id") or d["id"]) for d in datasets_by_key.values()}
            for row in fetch_library_catalog(_library_scope(user_id))["datasets"]:
                if row["id"] in seen_ds:
                    continue
                item = _dataset_row_from_catalog(row, {}, {}, user_id)
                datasets_by_key[row["id"]] = {
                    "id": row["id"],
                    "dataset_id": row["id"],
                    "name": item.get("name") or row["id"],
                    "kind": item.get("kind") or "unknown",
                    "source": "generated" if item.get("generator_run_id") else (row.get("source") or "unknown"),
                    "representation": "extracted",
                    "created_at": item.get("created_at"),
                    "generator_run_id": item.get("generator_run_id"),
                    "generator_link": "recorded" if item.get("generator_run_id") else None,
                    "symbols": item.get("symbols"),
                    "timeframe": item.get("timeframe"),
                    "period_start": item.get("period_start"),
                    "period_end": item.get("period_end"),
                    "total_images": item.get("total_images"),
                    "label_distribution": None,
                    "download_url": None,
                    "catalog_only": True,
                }
                seen_ds.add(row["id"])
                catalog_used = True
                if item.get("generator_run_id"):
                    add_edge(
                        f"run:{item['generator_run_id']}",
                        f"dataset:{row['id']}",
                        "produced",
                        "recorded",
                        "Persisted dataset summary generator_run_id",
                    )
        except Exception as exc:  # noqa: BLE001 — catalog is additive context
            logger.warning("Review overview: could not read library catalog: %s", exc)

    # Mark datasets actually used for training
    for ds_id, trainer_ids in trainer_dataset_usage.items():
        ds_row = datasets_by_key.get(ds_id)
        if ds_row:
            ds_row["used_by_training_runs"] = trainer_ids
            if ds_row.get("kind") == "unknown":
                ds_row["kind"] = "training"

    # Archive ↔ extracted copy of the same training generator output: grouped, never merged.
    # Independent test datasets (kind == "test" or with testdata_run_id) carry generator_run_id
    # only as inherited config lineage, never as an extracted copy of the training archive.
    for ds in datasets_by_key.values():
        gid = ds.get("generator_run_id")
        is_test_ds = ds.get("kind") == "test" or bool(ds.get("testdata_run_id"))
        if (
            not is_test_ds
            and ds.get("representation") == "extracted"
            and gid
            and f"generated:{gid}" in datasets_by_key
        ):
            ds["archive_key"] = f"generated:{gid}"
            datasets_by_key[f"generated:{gid}"].setdefault("extracted_as", []).append(ds["id"])

    # ---- Lineages (table fallback; only explicitly recorded edges) ----
    lineages: List[Dict[str, Any]] = []
    consumed_generator_runs: set = set()
    consumed_testdata: set = set()

    def _matching_testdata(model_row: Dict[str, Any]) -> List[Dict[str, Any]]:
        out = []
        for t in testdata_rows:
            cfg = t["config"]
            if (
                (cfg.get("model_id") and cfg.get("model_id") == model_row.get("id"))
                or (cfg.get("training_run_id") and cfg.get("training_run_id") == model_row.get("training_run_id"))
                or (
                    cfg.get("generator_run_id")
                    and model_row.get("generator_run_id")
                    and cfg.get("generator_run_id") == model_row.get("generator_run_id")
                )
            ):
                out.append(t)
        return out

    # Deployed bots. Provenance is only what was recorded at deploy time.
    bots_summary: List[Dict[str, Any]] = []
    try:
        from app.db import SessionLocal
        from app.models import Bot

        db = SessionLocal()
        try:
            q = db.query(Bot)
            if AUTH_REQUIRED and user_id:
                q = q.filter(Bot.user_id == user_id)
            for b in q.order_by(Bot.created_at.desc()).limit(100).all():
                src_model = b.source_model_id or b.source_training_run_id
                if src_model:
                    add_edge(f"model:{src_model}", f"bot:{b.id}", "deployed_as", "recorded", "Recorded at deploy")
                if b.source_backtest_run_id:
                    add_edge(
                        f"run:{b.source_backtest_run_id}", f"bot:{b.id}", "informed", "recorded", "Recorded at deploy"
                    )
                bots_summary.append(
                    {
                        "id": b.id,
                        "name": b.name,
                        "symbol": b.symbol,
                        "model_filename": b.model_filename,
                        "is_active": bool(b.is_active),
                        "lifecycle_state": b.lifecycle_state,
                        "created_at": b.created_at.timestamp() if b.created_at else None,
                        "tp_pct": b.tp_pct,
                        "sl_pct": b.sl_pct,
                        "confidence_threshold": b.confidence_threshold,
                        "starting_capital": b.starting_capital,
                        "commission_pct": b.commission_pct,
                        "slippage_pct": b.slippage_pct,
                        "last_signal": b.last_signal,
                        "last_run_at": b.last_run_at.timestamp() if b.last_run_at else None,
                        "provenance": b.provenance or "unknown",
                        "source_model_id": b.source_model_id,
                        "source_training_run_id": b.source_training_run_id,
                        "source_backtest_run_id": b.source_backtest_run_id,
                    }
                )
        finally:
            db.close()
    except Exception as exc:  # noqa: BLE001 — bots are optional context
        logger.warning("Review overview: could not load bots: %s", exc)

    bots_by_model: Dict[str, Dict[str, Any]] = {}
    for b in bots_summary:
        src = b.get("source_model_id") or b.get("source_training_run_id")
        if src:
            bots_by_model.setdefault(str(src), b)

    for model_row in models:
        is_trained = model_row["source"] == "trained"
        gid = model_row.get("generator_run_id")
        if gid:
            consumed_generator_runs.add(gid)
        tds = _matching_testdata(model_row)
        for t in tds:
            consumed_testdata.add(t["run"].id)
        test_ds_ids = {str(t["results"].get("dataset_id")) for t in tds if t["results"].get("dataset_id")}
        ana = [
            a
            for a in analysis_rows
            if (is_trained and a["links"].get("trainer_run_id") == model_row.get("training_run_id"))
            or (a["links"].get("model_id") and a["links"].get("model_id") == model_row.get("id"))
        ]
        bts = []
        for b in backtest_rows:
            bl = b["links"]
            if (
                (is_trained and bl.get("trainer_run_id") == model_row.get("training_run_id"))
                or (bl.get("model_id") and bl.get("model_id") == model_row.get("id"))
                or (bl.get("dataset_id") and bl.get("dataset_id") in test_ds_ids)
            ):
                bts.append(b)

        training_dataset_ref = None
        if gid and f"generated:{gid}" in datasets_by_key:
            training_dataset_ref = {
                "key": f"generated:{gid}",
                "label": datasets_by_key[f"generated:{gid}"]["name"],
                "generator_run_id": gid,
                "symbols": datasets_by_key[f"generated:{gid}"].get("symbols") or model_row.get("symbols"),
            }
        elif model_row.get("dataset_id"):
            ds_key = str(model_row["dataset_id"])
            ds_row = datasets_by_key.get(ds_key) or {}
            syms = ds_row.get("symbols") or model_row.get("symbols")
            training_dataset_ref = {
                "key": ds_key,
                "label": ds_row.get("name") or (f"{syms} · {ds_key[:8]}" if syms else ds_key),
                "dataset_id": ds_key,
                "symbols": syms,
            }

        bot = bots_by_model.get(str(model_row["id"]))
        lineages.append(
            {
                "key": f"model:{model_row['id']}",
                "training_dataset": training_dataset_ref,
                "training_run": (
                    {"id": model_row["training_run_id"], "status": model_row.get("status")} if is_trained else None
                ),
                "model": {
                    "id": model_row["id"],
                    "name": model_row.get("name"),
                    "source": model_row["source"],
                    "metadata_available": model_row.get("metadata_available", False),
                },
                "test_datasets": [
                    {
                        "run_id": t["run"].id,
                        "dataset_id": t["results"].get("dataset_id"),
                        "name": t["config"].get("dataset_name"),
                        "status": t["run"].status,
                    }
                    for t in tds
                ],
                "analyses": [
                    {
                        "run_id": a["run"].id,
                        "trainer_run_id": a["links"].get("trainer_run_id"),
                        "analysis_id": a["links"].get("analysis_id"),
                        "status": a["run"].status,
                    }
                    for a in ana
                ],
                "backtests": [{"run_id": b["run"].id, "status": b["run"].status} for b in bts],
                "bot": {"id": bot["id"], "name": bot.get("name"), "symbol": bot.get("symbol")} if bot else None,
                "updated_at": model_row.get("created_at") or 0,
            }
        )

    # Generator runs not consumed by any model → partial chains (what's missing is visible)
    for gid, g in generator_runs.items():
        if gid in consumed_generator_runs:
            continue
        tds = [
            t
            for t in testdata_rows
            if t["config"].get("generator_run_id") == gid and t["run"].id not in consumed_testdata
        ]
        lineages.append(
            {
                "key": f"generator:{gid}",
                "training_dataset": {
                    "key": f"generated:{gid}",
                    "label": datasets_by_key.get(f"generated:{gid}", {}).get("name") or f"Generator run {gid}",
                    "generator_run_id": gid,
                },
                "training_run": None,
                "model": None,
                "test_datasets": [
                    {
                        "run_id": t["run"].id,
                        "dataset_id": t["results"].get("dataset_id"),
                        "name": t["config"].get("dataset_name"),
                        "status": t["run"].status,
                    }
                    for t in tds
                ],
                "analyses": [],
                "backtests": [],
                "bot": None,
                "updated_at": g["run"].updated_at,
            }
        )

    lineages.sort(key=lambda x: x.get("updated_at") or 0, reverse=True)
    models.sort(key=lambda m: m.get("created_at") or 0, reverse=True)
    dataset_rows = sorted(datasets_by_key.values(), key=lambda d: d.get("created_at") or 0, reverse=True)

    statuses = [r["status"] for r in run_rows]
    # Overlay user labels (rename/tags/favorite/archive/notes) without touching artifacts.
    _labels = _load_library_labels(user_id)
    for _m in models:
        _apply_label_overlay(_m, "model", str(_m.get("id")), _labels, user_id=user_id)
    for _d in dataset_rows:
        _apply_dataset_label_overlay(_d, _labels, user_id=user_id)
    for _r in run_rows:
        _apply_label_overlay(_r, "run", str(_r.get("id")), _labels, user_id=user_id)

    from app.services import experiment_workspaces as exp_ws
    from app.services import model_class_labels as mcl

    class_label_stats = mcl.attach_to_models(models, user_id)

    exp_block = exp_ws.overview_payload(user_id, runs=run_rows, models=models, datasets=dataset_rows)

    return {
        "summary": {
            "totalRuns": len(run_rows),
            "runningRuns": sum(1 for s in statuses if s in ("running", "queued")),
            "completedRuns": sum(1 for s in statuses if s == "succeeded"),
            "interruptedRuns": sum(1 for s in statuses if s == "interrupted"),
            "failedRuns": sum(1 for s in statuses if s == "failed"),
            "cancelledRuns": sum(1 for s in statuses if s == "cancelled"),
            "totalModels": len(models),
            "totalDatasets": len(dataset_rows),
            "totalTrainingRuns": sum(1 for r in run_rows if r["tool"] == "trainer"),
            "totalBacktests": sum(1 for r in run_rows if r["tool"] == "backtester"),
            "totalAnalyses": sum(1 for r in run_rows if r["tool"] == "analysis"),
            "totalOptimizerRuns": sum(1 for r in run_rows if r["tool"] == "labeling-optimizer"),
            "totalBots": len(bots_summary),
            "researchRuns": sum(1 for r in run_rows if isinstance(r.get("research"), dict) and r["research"].get("enabled")),
            "totalExperiments": len(exp_block.get("experiments") or []),
            "unassignedAssets": (exp_block.get("unassigned") or {}).get("total") or 0,
            "favouriteModels": sum(1 for m in models if m.get("favorite") and not m.get("archived")),
            "labelledModels": class_label_stats.get("labelledModels") or 0,
            "unlabelledModels": class_label_stats.get("unlabelledModels") or 0,
            "labelCatalogSize": class_label_stats.get("labelCatalogSize") or 0,
        },
        "runs": run_rows,
        "models": models,
        "datasets": dataset_rows,
        "lineages": lineages,
        "bots": bots_summary,
        "edges": edges,
        "experiments": exp_block.get("experiments") or [],
        "unassigned": exp_block.get("unassigned") or {},
        "unassigned_ids": exp_block.get("unassigned_ids") or {},
        "model_label_distribution": class_label_stats.get("labelDistribution") or [],
        "sources": {"filesystem": True, "catalog": catalog_used},
        "generated_at": time.time(),
    }


# ---------------------------------------------------------------------------
# Review asset inspector: one compact, sanitized payload per asset.
# ---------------------------------------------------------------------------

_REVIEW_ASSET_KINDS = ("model", "dataset", "run")


def _review_run_detail(run_id: str, user_id: Optional[str]) -> Dict[str, Any]:
    run = try_resolve_run_from_disk(run_id)
    bt_dir = find_backtest_dir(run_id, user_id) if run is None or run.tool == "backtester" else None
    if run is None and bt_dir is None:
        raise HTTPException(status_code=404, detail="Run not found")
    tool = run.tool if run else "backtester"
    out: Dict[str, Any] = {"kind": "run", "id": run_id, "tool": tool}
    if run:
        out["run"] = {k: v for k, v in run.model_dump().items() if k != "user_id"}
    run_dir = get_run_dir(run_id)

    if tool == "training-chart-generator":
        cfg = _read_json_dict(os.path.join(run_dir, "generator_config.json"))
        stats = _read_json_dict(os.path.join(run_dir, "artifacts", "dataset_stats.json"))
        out["generator"] = review_meta.generator_summary(cfg, stats)
    elif tool == "trainer":
        out.update(_review_trained_model_detail(run_id))
    elif tool == "backtester":
        bdir = bt_dir or find_backtest_dir(run_id, user_id)
        info = _read_json_dict(str(bdir / "run_info.json")) if bdir else None
        info = info or {}
        results = None
        results_dir: Optional[str] = None
        if bdir is not None:
            results = review_meta.read_json_dict_cached(str(bdir / "output" / "backtest_results.json"))
            results_dir = str(bdir / "output") if results is not None else None
            if results is None and info.get("output_dir"):
                results = review_meta.read_json_dict_cached(os.path.join(str(info["output_dir"]), "backtest_results.json"))
                results_dir = str(info["output_dir"]) if results is not None else None
        cfg = info.get("config") if isinstance(info.get("config"), dict) else {}
        out["backtest"] = review_meta.backtest_summary(info, results)
        out["backtest"]["links"] = _parse_backtest_links(cfg) if cfg else {}
        out["backtest"]["equity"] = review_meta.backtest_equity(results, output_dir=results_dir)
        out["backtest"]["benchmark"] = (
            {k: v for k, v in (results or {}).get("benchmark", {}).items() if k in ("spy_ticker", "underlying_ticker", "phase_start", "phase_end", "error")}
            if isinstance((results or {}).get("benchmark"), dict)
            else None
        )
        if review_meta.is_price_sim(results):
            out["backtest"]["trade_count"] = (results.get("trading_metrics") or {}).get("executed_trades")
        else:
            out["backtest"]["trade_count"] = len(results.get("trades") or []) if results else None
        out["backtest"]["status"] = info.get("status")
    elif tool == "labeling-optimizer":
        ocfg = _read_json_dict(os.path.join(run_dir, "optimizer_config.json"))
        ometrics = review_meta.read_json_dict_cached(os.path.join(run_dir, "artifacts", "metrics.json"))
        out["optimizer"] = review_meta.optimizer_summary(ocfg, ometrics)
        yearly = _read_json_dict(os.path.join(run_dir, "artifacts", "yearly_compounded.json"))
        if yearly:
            out["optimizer"]["yearly"] = {
                k: yearly.get(k) for k in ("years", "strategy_compounded_pct", "price_compounded_pct") if yearly.get(k) is not None
            }
    elif tool == "testdata":
        cfg = _read_json_dict(os.path.join(run_dir, "testdata_config.json")) or {}
        res = _read_json_dict(os.path.join(run_dir, "testdata_results.json")) or {}
        out["testdata"] = {
            "config": review_meta.sanitize_config(cfg),
            "dataset_id": res.get("dataset_id"),
            "summary": review_meta.sanitize_config(res.get("summary") if isinstance(res.get("summary"), dict) else {}),
        }
    elif tool == "analysis" and run and run.trainer_run_id and run.analysis_id:
        tdir = get_run_dir(str(run.trainer_run_id))
        delivery = _read_json_dict(os.path.join(tdir, "analysis", str(run.analysis_id), "delivery_summary.json"))
        asum = review_meta.analysis_summary(delivery)
        base = f"/trainer/runs/{run.trainer_run_id}/analysis/{run.analysis_id}/images/"
        asum["image_urls"] = {f: base + f for f in asum.get("images", [])}
        ctx = _read_json_dict(os.path.join(tdir, "analysis_context.json"))
        if ctx:
            asum["context"] = {
                k: ctx.get(k)
                for k in ("source", "model_id", "dataset_id", "created_at", "source_trainer_run_id", "model_identity")
                if ctx.get(k)
            }
        out["analysis"] = asum
    return out


def _review_trained_model_detail(run_id: str, *, research_epoch: Optional[int] = None) -> Dict[str, Any]:
    run_dir = get_run_dir(run_id)
    summary = _read_json_dict(os.path.join(run_dir, "summary.json")) or {}
    meta = _read_json_dict(os.path.join(run_dir, "model_metadata.json")) or {}
    history = review_meta.read_json_cached(os.path.join(run_dir, "history.json"))
    gen_cfg = meta.get("generator_config") if isinstance(meta.get("generator_config"), dict) else None
    gid = meta.get("generator_run_id")
    if gen_cfg is None and gid:
        gen_cfg = _load_generator_config_from_disk(str(gid))
    lineage = None
    model_file = _find_trained_model_file(run_dir)
    if research_epoch is not None:
        mat_dir = Path(run_dir) / "research" / "materialized"
        # Prefer exact epoch sidecar; fall back to any matching epoch in name.
        for keras_path in sorted(mat_dir.glob("*.keras")) if mat_dir.is_dir() else []:
            side = _read_json_dict(str(keras_path.with_suffix(keras_path.suffix + ".research.json"))) or {}
            ep = side.get("source_checkpoint_epoch") or side.get("source_epoch")
            if ep is None and "_e" in keras_path.stem:
                try:
                    ep = int(keras_path.stem.rsplit("_e", 1)[-1])
                except ValueError:
                    ep = None
            if ep == int(research_epoch):
                lineage = side
                model_file = keras_path.name
                companion = _read_json_dict(str(keras_path.with_suffix(keras_path.suffix + ".metadata.json")))
                if companion:
                    meta = {**meta, **companion}
                break
    training = review_meta.trainer_summary(summary, meta)
    if lineage:
        from app.services import model_identity

        identity = model_identity.identity_block(summary, meta, research_lineage=lineage)
        training.update({k: identity[k] for k in identity})
        training["methodology_card"] = model_identity.card_label(identity)
        training["research_derived"] = True
    return {
        "training": training,
        "training_config": review_meta.sanitize_config(
            meta.get("training_config") if isinstance(meta.get("training_config"), dict) else summary.get("config")
        ),
        "generator_config": {k: gen_cfg.get(k) for k in review_meta.GENERATOR_CONFIG_KEYS if gen_cfg.get(k) is not None}
        if gen_cfg
        else None,
        "history": review_meta.history_series(history) if research_epoch is None else [],
        "model_file": model_file,
        "metadata_schema_version": meta.get("schema_version"),
        "research_lineage": lineage,
    }


@app.get("/api/review/assets/{kind}/{asset_id}")
async def get_review_asset(kind: str, asset_id: str, http_request: Request) -> Dict[str, Any]:
    """Inspector payload for one owned asset. Paths are stripped; large series are thinned."""
    if kind not in _REVIEW_ASSET_KINDS:
        raise HTTPException(status_code=404, detail="Unknown asset kind")
    uid = get_current_user_id(http_request)
    if AUTH_REQUIRED and not uid:
        raise HTTPException(status_code=401, detail="Not authenticated")

    def _build() -> Dict[str, Any]:
        if kind == "run":
            validate_id(asset_id, kind="run")
            assert_cross_owned(uid, run_id=asset_id)
            return _review_run_detail(asset_id, uid)
        if kind == "model":
            validate_id(asset_id, kind="model")
            from app.services import model_identity

            research_ref = model_identity.parse_research_model_id(asset_id)
            if research_ref:
                parent = research_ref["parent_run_id"]
                validate_id(parent, kind="run")
                assert_cross_owned(uid, trainer_run_id=parent)
                return {
                    "kind": "model",
                    "id": asset_id,
                    "source": "trained",
                    "research_derived": True,
                    **_review_trained_model_detail(parent, research_epoch=research_ref["epoch"]),
                }
            run_dir = get_run_dir(asset_id)
            if os.path.isdir(run_dir) and (AUTH_REQUIRED and uid) and asset_id in owned_run_ids(uid):
                return {"kind": "model", "id": asset_id, "source": "trained", **_review_trained_model_detail(asset_id)}
            if not AUTH_REQUIRED and os.path.isfile(os.path.join(run_dir, "summary.json")):
                return {"kind": "model", "id": asset_id, "source": "trained", **_review_trained_model_detail(asset_id)}
            assert_cross_owned(uid, model_id=asset_id)
            sidecar_path = library_models.uploaded_model_sidecar(asset_id, uid)
            sidecar = _read_json_dict(str(sidecar_path)) if sidecar_path else None
            return {
                "kind": "model",
                "id": asset_id,
                "source": "uploaded",
                "sidecar": review_meta.sanitize_config(sidecar) if sidecar else None,
            }
        # dataset
        if asset_id.startswith("generated:"):
            gid = asset_id.split(":", 1)[1]
            validate_id(gid, kind="run")
            assert_cross_owned(uid, run_id=gid)
            run_dir = get_run_dir(gid)
            cfg = _read_json_dict(os.path.join(run_dir, "generator_config.json"))
            stats = _read_json_dict(os.path.join(run_dir, "artifacts", "dataset_stats.json"))
            return {
                "kind": "dataset",
                "id": asset_id,
                "representation": "archive",
                "generator_run_id": gid,
                "generator": review_meta.generator_summary(cfg, stats),
            }
        validate_id(asset_id, kind="dataset")
        assert_cross_owned(uid, dataset_id=asset_id)
        located = _locate_dataset_dir(asset_id, uid, restore=False)
        summary = _read_json_dict(os.path.join(located, "summary.json")) if located else None
        out: Dict[str, Any] = {"kind": "dataset", "id": asset_id, "representation": "extracted", "on_disk": bool(located)}
        if summary:
            out["summary"] = {
                k: summary.get(k)
                for k in (
                    "total_images",
                    "label_distribution",
                    "created_at",
                    "symbols",
                    "timeframe",
                    "period_start",
                    "period_end",
                    "dataset_name",
                    "kind",
                    "source",
                    "generator_run_id",
                    "generator_link_recovered_by",
                )
                if summary.get(k) is not None
            }
            out["example_filenames"] = [str(x) for x in (summary.get("example_filenames") or [])[:12]]
            gid = summary.get("generator_run_id")
            if gid:
                out["generator_link"] = "recovered" if summary.get("generator_link_recovered_by") else "recorded"
                gcfg = _load_generator_config_from_disk(str(gid))
                if gcfg:
                    out["generator"] = review_meta.generator_summary(gcfg, None)
        meta = _dataset_meta_from_disk(asset_id, restore=False) if located else {}
        if meta:
            out["filename_coverage"] = meta
        return out

    return await run_in_threadpool(_build)


class ReviewLabelPatch(BaseModel):
    display_name: Optional[str] = None
    tags: Optional[List[str]] = None
    favorite: Optional[bool] = None
    archived: Optional[bool] = None
    notes: Optional[str] = None


@app.patch("/api/review/labels/run/{run_id}")
async def update_run_label(run_id: str, patch: ReviewLabelPatch, http_request: Request) -> Dict[str, Any]:
    """Tag / annotate / favorite a run (backtest, analysis, …). Overlay only."""
    uid = get_current_user_id(http_request)
    validate_id(run_id, kind="run")
    assert_cross_owned(uid, run_id=run_id)
    overlay = _update_library_label("run", run_id, patch.dict(exclude_unset=True), user_id=uid)
    return {"run_id": run_id, **overlay}


# ---------------------------------------------------------------------------
# Experiment workspaces (Phase 4) — soft membership folders in local SQLite.
# ---------------------------------------------------------------------------


class ExperimentInitialMember(BaseModel):
    kind: str  # model | dataset | run
    asset_id: str


class ExperimentFolderCreate(BaseModel):
    name: str
    description: Optional[str] = None
    notes: Optional[str] = None
    parent_id: Optional[str] = None
    guided_plan: Optional[Dict[str, Any]] = None
    initial_members: Optional[List[ExperimentInitialMember]] = None


class ExperimentGuidedPlanBody(BaseModel):
    template_id: str
    objective: Optional[str] = None
    active_dataset_id: Optional[str] = None
    active_model_id: Optional[str] = None
    active_test_dataset_id: Optional[str] = None
    skipped_stages: Optional[List[str]] = None
    adopted_evidence: Optional[Dict[str, Any]] = None
    accepted_runs: Optional[List[Dict[str, Any]]] = None


class ExperimentFolderPatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    notes: Optional[str] = None
    archived: Optional[bool] = None
    parent_id: Optional[str] = None
    """Set null by sending empty string or the dedicated clear_parent flag."""
    clear_parent: Optional[bool] = None


class ExperimentMemberBody(BaseModel):
    kind: str  # model | dataset | run
    asset_id: str
    from_experiment_id: Optional[str] = None  # when moving


@app.get("/api/review/experiments")
async def list_experiment_folders(http_request: Request) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    return {"experiments": exp_ws.list_folders(uid)}


@app.post("/api/review/experiments")
async def create_experiment_folder(body: ExperimentFolderCreate, http_request: Request) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    resolved_members: List[Tuple[str, str]] = []
    for item in body.initial_members or []:
        resolved_members.append(_resolve_experiment_member_ref(item.kind, item.asset_id, uid))
    try:
        return exp_ws.create_folder(
            uid,
            name=body.name,
            description=body.description,
            notes=body.notes,
            parent_id=body.parent_id,
            guided_plan=body.guided_plan,
            initial_members=resolved_members,
        )
    except (exp_ws.HierarchyError, exp_ws.GuidedPlanError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/review/experiments/{experiment_id}/plan")
async def put_experiment_guided_plan(
    experiment_id: str, body: ExperimentGuidedPlanBody, http_request: Request
) -> Dict[str, Any]:
    """Attach or update a persistent T0-C3B guided research plan for an experiment."""
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    try:
        row = exp_ws.set_guided_plan(uid, experiment_id, body.model_dump(exclude_unset=True))
    except exp_ws.GuidedPlanError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if row is None:
        raise HTTPException(status_code=404, detail="Experiment not found")
    return row


@app.delete("/api/review/experiments/{experiment_id}/plan")
async def delete_experiment_guided_plan(
    experiment_id: str, http_request: Request
) -> Dict[str, Any]:
    """Leave guided mode without deleting underlying experiment research or memberships."""
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    row = exp_ws.set_guided_plan(uid, experiment_id, None)
    if row is None:
        raise HTTPException(status_code=404, detail="Experiment not found")
    return row


@app.get("/api/review/experiments/suggest")
async def suggest_experiment_folders(
    http_request: Request,
    kind: Optional[str] = None,
    asset_id: Optional[str] = None,
    kinds: Optional[str] = None,
    asset_ids: Optional[str] = None,
) -> Dict[str, Any]:
    """Folders containing the given asset(s). Used for auto-assign / override UI."""
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    refs: List[tuple] = []
    if kind and asset_id:
        refs.append((kind, asset_id))
    if kinds and asset_ids:
        ks = [k.strip() for k in kinds.split(",") if k.strip()]
        aids = [a.strip() for a in asset_ids.split(",") if a.strip()]
        refs.extend(zip(ks, aids))
    folders = exp_ws.experiments_for_assets(uid, refs)
    unambiguous = folders[0]["id"] if len(folders) == 1 else None
    return {"experiments": folders, "unambiguous_id": unambiguous, "ambiguous": len(folders) > 1}


@app.get("/api/review/experiments/{experiment_id}")
async def get_experiment_folder(experiment_id: str, http_request: Request) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    row = exp_ws.get_folder(uid, experiment_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Experiment not found")
    return row


@app.patch("/api/review/experiments/{experiment_id}")
async def patch_experiment_folder(
    experiment_id: str, body: ExperimentFolderPatch, http_request: Request
) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    clear_parent = bool(body.clear_parent) or (body.parent_id is not None and str(body.parent_id).strip() == "")
    parent_id = None if clear_parent else body.parent_id
    try:
        row = exp_ws.update_folder(
            uid,
            experiment_id,
            name=body.name,
            description=body.description,
            notes=body.notes,
            archived=body.archived,
            parent_id=parent_id,
            clear_parent=clear_parent,
        )
    except exp_ws.HierarchyError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if row is None:
        raise HTTPException(status_code=404, detail="Experiment not found")
    return row


@app.delete("/api/review/experiments/{experiment_id}")
async def delete_experiment_folder(
    experiment_id: str,
    http_request: Request,
    children_mode: Optional[str] = None,
) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    try:
        ok = exp_ws.delete_folder(uid, experiment_id, children_mode=children_mode)
    except exp_ws.HierarchyError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not ok:
        raise HTTPException(status_code=404, detail="Experiment not found")
    return {"ok": True}


def _resolve_experiment_member_ref(kind: str, asset_id: str, uid: Optional[str]) -> Tuple[str, str]:
    """Normalise membership refs. Archive datasets become ``dataset`` + generator run id."""
    if kind == "run":
        validate_id(asset_id, kind="run")
        assert_cross_owned(uid, run_id=asset_id)
        return "run", asset_id
    if kind == "model":
        validate_id(asset_id, kind="model")
        assert_cross_owned(uid, model_id=asset_id)
        return "model", asset_id
    if kind == "dataset":
        org = _resolve_dataset_organization_id(asset_id, uid)
        return "dataset", org
    raise HTTPException(status_code=400, detail="kind must be model, dataset, or run")


@app.post("/api/review/experiments/{experiment_id}/members")
async def add_experiment_member(
    experiment_id: str, body: ExperimentMemberBody, http_request: Request
) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    kind, asset_id = _resolve_experiment_member_ref(body.kind, body.asset_id, uid)
    if body.from_experiment_id:
        row = exp_ws.move_member(
            uid,
            kind=kind,
            asset_id=asset_id,
            from_experiment_id=body.from_experiment_id,
            to_experiment_id=experiment_id,
        )
    else:
        row = exp_ws.add_member(uid, experiment_id, kind, asset_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Experiment not found")
    return row


@app.delete("/api/review/experiments/{experiment_id}/members/{kind}/{asset_id}")
async def remove_experiment_member(
    experiment_id: str, kind: str, asset_id: str, http_request: Request
) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    resolved_kind, resolved_id = _resolve_experiment_member_ref(kind, asset_id, uid)
    row = exp_ws.remove_member(uid, experiment_id, resolved_kind, resolved_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Experiment not found")
    return row


class ExperimentSavedComparisonBody(BaseModel):
    name: str
    description: Optional[str] = None
    payload: Optional[Dict[str, Any]] = None


class ExperimentSavedComparisonPatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    payload: Optional[Dict[str, Any]] = None


@app.get("/api/review/experiments/{experiment_id}/comparisons")
async def list_experiment_comparisons(experiment_id: str, http_request: Request) -> Dict[str, Any]:
    """List saved comparisons for a folder. References only — never copies research."""
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    if exp_ws.get_folder(uid, experiment_id) is None:
        raise HTTPException(status_code=404, detail="Experiment not found")
    return {"comparisons": exp_ws.list_saved_comparisons(uid, experiment_id)}


@app.post("/api/review/experiments/{experiment_id}/comparisons")
async def create_experiment_comparison(
    experiment_id: str, body: ExperimentSavedComparisonBody, http_request: Request
) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    try:
        row = exp_ws.create_saved_comparison(
            uid,
            experiment_id,
            name=body.name,
            description=body.description,
            payload=body.payload,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if row is None:
        raise HTTPException(status_code=404, detail="Experiment not found")
    return row


@app.patch("/api/review/experiments/{experiment_id}/comparisons/{comparison_id}")
async def update_experiment_comparison(
    experiment_id: str,
    comparison_id: str,
    body: ExperimentSavedComparisonPatch,
    http_request: Request,
) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    validate_id(comparison_id, kind="comparison")
    try:
        row = exp_ws.update_saved_comparison(
            uid,
            experiment_id,
            comparison_id,
            name=body.name,
            description=body.description,
            payload=body.payload,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if row is None:
        raise HTTPException(status_code=404, detail="Comparison not found")
    return row


@app.delete("/api/review/experiments/{experiment_id}/comparisons/{comparison_id}")
async def delete_experiment_comparison(
    experiment_id: str, comparison_id: str, http_request: Request
) -> Dict[str, Any]:
    from app.services import experiment_workspaces as exp_ws

    uid = get_current_user_id(http_request)
    validate_id(experiment_id, kind="experiment")
    validate_id(comparison_id, kind="comparison")
    ok = exp_ws.delete_saved_comparison(uid, experiment_id, comparison_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Comparison not found")
    return {"ok": True}


@app.head("/datasets/test")
async def test_datasets_endpoint():
    """Test endpoint for connectivity checks"""
    return {"status": "ok"}

@app.get("/")
def health():
    """Health check endpoint"""
    return {"status": "ok"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=8000,
        reload=True,
        reload_includes=["*.py"],
        reload_excludes=["runs/*", "runs/**/*", "*.pyc", "__pycache__"]
    )
