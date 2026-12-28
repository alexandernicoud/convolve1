import logging
import os
import shutil
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.config import (
    BOT_DATA_DIR,
    BOT_INPROCESS_SCHEDULER,
    BOT_SCHEDULE_TZ,
    LIVE_DEPLOY_ENABLED,
    SCHEDULED_BOTS_ENABLED,
)
from app.db import get_db
from app.jobs.run_due_bots import run_due_bots_once
from app.services import direct_uploads, library_models
from app.storage import save_bot_keras_file, save_bot_keras_upload
from app.models import Bot, BotExecutionAttempt, BotRun, BotTrade
from app.schemas.bot import (
    BotActiveLeaseOut,
    BotDetailOut,
    BotExecutionAttemptOut,
    BotOperationsOut,
    BotOut,
    BotRetryStateOut,
    BotRunOut,
    BotScheduleSpecOut,
    BotTradingDetailFullOut,
    FleetOperationsBotItemOut,
    FleetOperationsSummaryOut,
)
from app.services.bot_status import (
    derive_bot_status,
    derive_operational_condition,
    next_scheduled_run_iso,
)
from app.services.bot_scheduler import scheduler_status
from app.services.inference_supervisor import worker_capacity_snapshot
from app.services.bot_trading_payload import build_trading_detail_full
from app.services import bot_analytics, bot_jobs, paper_engine, paper_wallet, policy_compatibility
from app.services.bot_schedule import CHART_SPAN_UNITS, TIMEFRAMES, utc, valid_timezone
from app.services.market_data.contracts import SUPPORTED_CHART_TYPES, PriceAdjustmentPolicy
from app.services.market_data.providers import get_market_data_provider
from app.services.market_data.service import preflight_readiness, resolve_model_input_spec
from app.services.trade_lifecycle import record_equity_snapshot
from app.services.bot_execution import (
    MAX_ATTEMPTS,
    BotNotExecutable,
    BotRunOutcome,
    MarketDataUnavailable,
    execute_bot_run,
    is_runtime_expired,
    load_completed_bars,
)
from app.ownership import bot_scope_clause, bot_scope_owner_id, bot_write_owner_id


router = APIRouter(prefix="/api/bots", tags=["bots"])
logger = logging.getLogger(__name__)

LIVE_DEPLOY_DISABLED_DETAIL = (
    "Live bot deployment/execution is disabled in this environment. "
    "Training, analysis and backtesting are available."
)


def _require_live_deploy() -> None:
    if not LIVE_DEPLOY_ENABLED:
        raise HTTPException(status_code=403, detail=LIVE_DEPLOY_DISABLED_DETAIL)


def _require_deployment_slot(db: Session, owner_id: Optional[str], exclude_bot_id: Optional[str] = None) -> None:
    """Billing: an active subscription with a free paper-deployment slot (no-op while billing is off)."""
    from app.billing import BillingError, service as billing
    from app.services import market_data_access

    market_data_access.check(owner_id, "bots")
    try:
        billing.check_deployment(db, owner_id, exclude_bot_id=exclude_bot_id)
    except BillingError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail()) from exc


def _require_deploy_entitlement(owner_id: Optional[str]) -> None:
    from app.billing import BillingError, service as billing
    from app.services import market_data_access

    market_data_access.check(owner_id, "bots")
    try:
        billing.require(owner_id, "deploy")
    except BillingError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail()) from exc


def _normalize_run_time_hhmm(raw: str) -> str:
    """
    Accept HH:MM or HH.MM (e.g. 22.00) with optional whitespace.
    Stored as zero-padded HH:MM for scheduling (see run_due_bots._parse_hhmm).
    """
    s = (raw or "").strip()
    if not s:
        raise HTTPException(
            status_code=400,
            detail="run_time is required (HH:MM or HH.MM, e.g. 22:00)",
        )
    s = s.replace(".", ":").replace(",", ":")
    parts = s.split(":")
    if len(parts) != 2:
        raise HTTPException(
            status_code=400,
            detail="run_time must be HH:MM (e.g. 22:00 or 22.00)",
        )
    try:
        h, m = int(parts[0]), int(parts[1])
    except ValueError as e:
        raise HTTPException(status_code=400, detail="run_time must be valid numbers") from e
    if not (0 <= h <= 23 and 0 <= m <= 59):
        raise HTTPException(status_code=400, detail="run_time out of range (hour 0–23, minute 0–59)")
    return f"{h:02d}:{m:02d}"


SUPPORTED_EXECUTION_POLICIES = ("single_position_per_symbol", "multiple_positions_per_symbol")
UNSUPPORTED_EXECUTION_POLICIES: tuple[str, ...] = ()


def _validate_bot_config(
    *,
    symbol: str,
    img_size: int,
    position_policy: str,
    max_concurrent_positions: int = 1,
    max_gross_exposure_pct: float = 100.0,
    max_positions_per_symbol: Optional[int] = None,
    tp_pct: float,
    sl_pct: float,
    confidence_threshold: float,
    starting_capital: float,
    horizon_bars: int,
    position_size_pct: float,
    commission_pct: float,
    slippage_pct: float,
    runtime_days: Optional[int],
    timezone_name: str,
    timeframe: str,
    chart_span_unit: Optional[str],
    chart_span_count: Optional[int],
    chart_type: Optional[str] = None,
    price_adjustment: Optional[str] = None,
) -> None:
    problems = []
    cleaned_symbol = (symbol or "").strip().upper()
    if not cleaned_symbol:
        problems.append("symbol is required")
    elif any(sep in cleaned_symbol for sep in (",", ";", " ", "\t")):
        problems.append("paper deployment currently supports one asset symbol per bot")
    if not (64 <= int(img_size) <= 1024):
        problems.append("image size must be between 64 and 1024 px")
    normalized_policy = (position_policy or "single_position_per_symbol").strip()
    if normalized_policy not in SUPPORTED_EXECUTION_POLICIES:
        problems.append(
            f"execution policy '{normalized_policy}' is not supported by Deploy "
            f"(supported: {', '.join(SUPPORTED_EXECUTION_POLICIES)})"
        )
    if normalized_policy == "single_position_per_symbol":
        if int(max_concurrent_positions) != 1:
            problems.append("single_position_per_symbol requires max_concurrent_positions = 1")
        if max_positions_per_symbol is not None and int(max_positions_per_symbol) != 1:
            problems.append("single_position_per_symbol requires max_positions_per_symbol = 1 (or unset)")
    else:
        if not (1 <= int(max_concurrent_positions) <= 500):
            problems.append("max_concurrent_positions must be between 1 and 500")
        if max_positions_per_symbol is not None:
            if not (1 <= int(max_positions_per_symbol) <= 500):
                problems.append("max_positions_per_symbol must be between 1 and 500")
            elif int(max_positions_per_symbol) > int(max_concurrent_positions):
                problems.append("max_positions_per_symbol cannot exceed max_concurrent_positions")
    if not (0 < float(max_gross_exposure_pct) <= 100):
        problems.append("max_gross_exposure_pct must be in (0, 100]% (cash-backed long-only, no leverage)")
    if not (tp_pct > 0):
        problems.append("take profit must be positive")
    if not (0 < sl_pct < 100):
        problems.append("stop loss must be between 0 and 100%")
    if not (0 < confidence_threshold < 1):
        problems.append("confidence threshold must be between 0 and 1")
    if not (starting_capital > 0):
        problems.append("starting capital must be positive")
    if not (1 <= horizon_bars <= 260):
        problems.append("horizon must be 1-260 bars")
    if not (0 < position_size_pct <= 100):
        problems.append("position size must be in (0, 100]%")
    if commission_pct < 0 or slippage_pct < 0 or commission_pct > 5 or slippage_pct > 5:
        problems.append("commission and slippage must be between 0 and 5%")
    if runtime_days is not None and runtime_days < 1:
        problems.append("runtime must be at least one day")
    if not valid_timezone(timezone_name or ""):
        problems.append("unknown timezone")
    if timeframe not in TIMEFRAMES:
        problems.append(f"timeframe must be one of {', '.join(TIMEFRAMES)}")
    if not chart_span_unit or not chart_span_count:
        problems.append(
            "chart history span (unit and count) is required — Deploy does not silently fall back to a default 6-month window"
        )
    elif chart_span_unit not in CHART_SPAN_UNITS or not (0 < int(chart_span_count) <= 520):
        problems.append("invalid chart span")
    if chart_type is not None and chart_type.strip().lower() not in SUPPORTED_CHART_TYPES:
        problems.append(f"chart type must be one of {', '.join(SUPPORTED_CHART_TYPES)}")
    if price_adjustment is not None:
        valid_adj = {p.value for p in (PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST, PriceAdjustmentPolicy.RAW)}
        if price_adjustment not in valid_adj:
            problems.append(f"unsupported price adjustment policy '{price_adjustment}'")
    if problems:
        raise HTTPException(status_code=400, detail="; ".join(problems).capitalize())


def _user_scope_filter(owner_id: str):
    return bot_scope_clause(owner_id)


def _get_bot(db: Session, bot_id: str, owner_id: str) -> Bot:
    bot = (
        db.query(Bot)
        .filter(Bot.id == bot_id, _user_scope_filter(owner_id))
        .first()
    )
    if not bot:
        raise HTTPException(status_code=404, detail="Bot not found")
    return bot


def _assert_bot_runnable(bot: Bot) -> None:
    ls = getattr(bot, "lifecycle_state", "active")
    if ls != "active":
        raise HTTPException(status_code=400, detail=f"Bot is not runnable (state={ls})")
    if not (bot.symbol or "").strip():
        raise HTTPException(status_code=400, detail="Bot has no symbol")


def _safe_path(path: str) -> str:
    data_root = Path(BOT_DATA_DIR).resolve()
    resolved = Path(path).resolve()
    if data_root not in resolved.parents and data_root != resolved:
        raise HTTPException(status_code=403, detail="Access denied")
    return str(resolved)


def _artifact_file(stored: str, bot_id: str, run_id: str, name: str) -> Optional[str]:
    """Local path for a run artifact; bucket copies (scheduled job runs) are fetched once."""
    if stored.startswith("gcs://"):
        from app.services.durable_outputs import get_artifact_store

        dest = Path(BOT_DATA_DIR) / "runs" / bot_id / "_remote" / run_id / name
        if not dest.is_file():
            try:
                get_artifact_store().materialize(stored, dest)
            except Exception:
                logger.warning("Could not fetch %s for bot run %s", name, run_id, exc_info=True)
                return None
        return str(dest)
    file_path = _safe_path(stored)
    return file_path if os.path.exists(file_path) else None


def _enrich_bot_out(db: Session, bot: Bot) -> BotOut:
    latest_run = (
        db.query(BotRun)
        .filter(BotRun.bot_id == bot.id)
        .order_by(BotRun.run_finished_at.desc(), BotRun.run_at.desc())
        .first()
    )
    bot_out = BotOut.model_validate(bot)
    if latest_run:
        bot_out.latest_run = BotRunOut.model_validate(latest_run)
    now_utc = datetime.now(timezone.utc)
    status = derive_bot_status(bot, now_utc=now_utc, latest_run=latest_run)
    next_iso = next_scheduled_run_iso(bot, now_utc, latest_run)
    return bot_out.model_copy(
        update={
            "derived_status": status,
            "lifecycle_state": getattr(bot, "lifecycle_state", "active"),
            "next_scheduled_run_iso": next_iso,
            "execution_assumptions": paper_engine.assumptions(bot),
        }
    )


def run_active_bots_once() -> None:
    """Startup hook: same due-bot batch as the scheduled job (per-bot TZ + run_time)."""
    run_due_bots_once()


@router.get("/capabilities")
def get_deploy_capabilities(owner_id: str = Depends(bot_scope_owner_id)):
    """Read-only operational capabilities of the paper-trading deployment engine."""
    _ = owner_id
    prov_caps = get_market_data_provider().capabilities().as_dict()
    return {
        "paper_only": True,
        "engine_version": paper_engine.ENGINE_VERSION,
        "live_deploy_enabled": bool(LIVE_DEPLOY_ENABLED),
        "scheduled_bots_enabled": bool(SCHEDULED_BOTS_ENABLED),
        "inprocess_scheduler_enabled": bool(BOT_INPROCESS_SCHEDULER),
        "supported_execution_policies": list(SUPPORTED_EXECUTION_POLICIES),
        "unsupported_execution_policies": list(UNSUPPORTED_EXECUTION_POLICIES),
        "supported_timeframes": list(TIMEFRAMES),
        "supported_chart_types": list(SUPPORTED_CHART_TYPES),
        "multi_asset_per_bot": False,
        "data_source": prov_caps["licence_note"],
        "market_data_provider": prov_caps,
    }


@router.get("/preflight")
async def get_deploy_preflight(
    symbol: Optional[str] = None,
    timeframe: str = "1d",
    source_model_id: Optional[str] = None,
    source_training_run_id: Optional[str] = None,
    chart_type: Optional[str] = None,
    chart_span_unit: Optional[str] = None,
    chart_span_count: Optional[int] = None,
    img_size: Optional[int] = None,
    resolve_live: bool = False,
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Read-only Deploy preflight for Instrument, Model Input Integrity, and Operational Data.

    Passive by default (uses cached metadata only); set ``resolve_live=true`` on explicit check.
    """
    return await run_in_threadpool(
        preflight_readiness,
        owner_id,
        symbol=symbol,
        timeframe=timeframe,
        model_id=source_model_id,
        training_run_id=source_training_run_id,
        chart_type=chart_type,
        chart_span_unit=chart_span_unit,
        chart_span_count=chart_span_count,
        img_size=img_size,
        resolve_live=resolve_live,
    )


@router.get("/policy-compatibility")
async def get_policy_compatibility(
    backtest_run_id: str,
    symbol: Optional[str] = None,
    timeframe: str = "1d",
    position_policy: str = "single_position_per_symbol",
    starting_capital: float = 10000.0,
    position_size_pct: float = 10.0,
    max_concurrent_positions: int = 1,
    max_gross_exposure_pct: float = 100.0,
    max_positions_per_symbol: Optional[int] = None,
    confidence_threshold: float = 0.5,
    tp_pct: Optional[float] = None,
    sl_pct: Optional[float] = None,
    horizon_days: int = 5,
    commission_pct: float = 0.1,
    slippage_pct: float = 0.05,
    price_adjustment: Optional[str] = None,
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Canonical dimension-by-dimension compatibility assessment between an owned Backtester run and proposed Deploy config."""
    return await run_in_threadpool(
        policy_compatibility.assess_backtest_compatibility,
        owner_id,
        backtest_run_id=backtest_run_id,
        deploy_config={
            "symbol": symbol,
            "timeframe": timeframe,
            "position_policy": position_policy,
            "starting_capital": starting_capital,
            "position_size_pct": position_size_pct,
            "max_concurrent_positions": max_concurrent_positions,
            "max_gross_exposure_pct": max_gross_exposure_pct,
            "max_positions_per_symbol": max_positions_per_symbol,
            "confidence_threshold": confidence_threshold,
            "tp_pct": tp_pct,
            "sl_pct": sl_pct,
            "horizon_days": horizon_days,
            "commission_pct": commission_pct,
            "slippage_pct": slippage_pct,
            "price_adjustment": price_adjustment,
        },
    )


@router.post("", response_model=BotOut)
async def create_bot(
    model_file: Optional[UploadFile] = File(None),
    model_upload_id: Optional[str] = Form(None),
    symbol: str = Form(...),
    confidence_threshold: float = Form(0.5),
    img_size: int = Form(224),
    tp_pct: float = Form(...),
    sl_pct: float = Form(...),
    runtime_days: Optional[int] = Form(None),
    name: Optional[str] = Form(None),
    starting_capital: float = Form(10000.0),
    horizon_days: int = Form(5),
    position_size_pct: float = Form(10.0),
    commission_pct: float = Form(0.1),
    slippage_pct: float = Form(0.05),
    run_time: str = Form(..., description="Daily run time HH:MM or HH.MM in the bot timezone"),
    timezone: str = Form(default=BOT_SCHEDULE_TZ),
    timeframe: str = Form("1d"),
    chart_span_unit: Optional[str] = Form(None),
    chart_span_count: Optional[int] = Form(None),
    chart_type: Optional[str] = Form(None),
    price_adjustment: Optional[str] = Form(None),
    position_policy: str = Form("single_position_per_symbol"),
    max_concurrent_positions: Optional[int] = Form(None),
    max_gross_exposure_pct: float = Form(100.0),
    max_positions_per_symbol: Optional[int] = Form(None),
    acknowledge_policy_mismatch: bool = Form(False),
    idempotency_key: Optional[str] = Form(None),
    wallet_currency: Optional[str] = Form(None),
    source_model_id: Optional[str] = Form(None),
    source_training_run_id: Optional[str] = Form(None),
    source_backtest_run_id: Optional[str] = Form(None),
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_write_owner_id),
):
    from app.services import beta_policy

    # BETA-01 / D10: cheap preflight BEFORE touching uploaded model files or paper wallet capital.
    # The same checks are repeated under a Profile lock inside the write transaction below.
    # Do not hold that lock across model I/O.
    beta_policy.enforce_bot_deployment(db, owner_id, lock=False)

    from_library = bool(source_model_id or source_training_run_id)
    supplied = sum((model_file is not None, bool(model_upload_id), from_library))
    if supplied != 1:
        raise HTTPException(
            status_code=400,
            detail="Provide exactly one of model_file, model_upload_id, or a library model",
        )
    if source_backtest_run_id and not from_library:
        raise HTTPException(status_code=400, detail="source_backtest_run_id requires a library model")

    # Authoritative model-input specification resolution (provenance > explicit user values; no 6-month fallback).
    input_spec = await run_in_threadpool(
        resolve_model_input_spec,
        owner_id,
        model_id=source_model_id if from_library else None,
        training_run_id=source_training_run_id if from_library else None,
        chart_type=chart_type,
        lookback_unit=chart_span_unit,
        lookback_count=chart_span_count,
        timeframe=timeframe,
        img_size=img_size,
        price_adjustment=price_adjustment,
    )
    resolved_span_unit = input_spec.lookback_unit
    resolved_span_count = input_spec.lookback_count
    resolved_chart_type = input_spec.chart_type or "candlestick"
    resolved_adjustment = input_spec.price_adjustment.value
    span_source = input_spec.field_sources.get("lookback")

    normalized_policy = (position_policy or "single_position_per_symbol").strip()
    eff_max_conc = (
        1
        if normalized_policy == "single_position_per_symbol"
        else (int(max_concurrent_positions) if max_concurrent_positions is not None else 10)
    )
    eff_max_sym = (
        1
        if normalized_policy == "single_position_per_symbol"
        else (int(max_positions_per_symbol) if max_positions_per_symbol is not None else None)
    )

    _validate_bot_config(
        symbol=symbol,
        img_size=img_size,
        position_policy=normalized_policy,
        max_concurrent_positions=eff_max_conc,
        max_gross_exposure_pct=max_gross_exposure_pct,
        max_positions_per_symbol=eff_max_sym,
        tp_pct=tp_pct,
        sl_pct=sl_pct,
        confidence_threshold=confidence_threshold,
        starting_capital=starting_capital,
        horizon_bars=horizon_days,
        position_size_pct=position_size_pct,
        commission_pct=commission_pct,
        slippage_pct=slippage_pct,
        runtime_days=runtime_days,
        timezone_name=timezone,
        timeframe=timeframe,
        chart_span_unit=resolved_span_unit,
        chart_span_count=resolved_span_count,
        chart_type=resolved_chart_type,
        price_adjustment=resolved_adjustment,
    )
    schedule_time = _normalize_run_time_hhmm(run_time)
    _require_deployment_slot(db, owner_id)

    if source_backtest_run_id:
        compat = policy_compatibility.assess_backtest_compatibility(
            owner_id,
            backtest_run_id=source_backtest_run_id,
            deploy_config={
                "symbol": symbol.strip().upper(),
                "timeframe": timeframe,
                "position_policy": normalized_policy,
                "starting_capital": starting_capital,
                "position_size_pct": position_size_pct,
                "max_concurrent_positions": eff_max_conc,
                "max_gross_exposure_pct": max_gross_exposure_pct,
                "max_positions_per_symbol": eff_max_sym,
                "confidence_threshold": confidence_threshold,
                "tp_pct": tp_pct,
                "sl_pct": sl_pct,
                "horizon_days": horizon_days,
                "commission_pct": commission_pct,
                "slippage_pct": slippage_pct,
                "price_adjustment": resolved_adjustment,
            },
        )
        if not compat.get("available"):
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "informing_backtest_unavailable",
                    "message": "The informing backtest could not be re-read. Retry compatibility before deploying.",
                },
            )
        if compat.get("blocks_deployment"):
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "informing_backtest_unsupported",
                    "message": "The informing backtest used an execution methodology that paper deployment cannot execute.",
                    "unsupported_features": compat.get("unsupported_features") or [],
                },
            )
        if compat.get("requires_acknowledgement") and not acknowledge_policy_mismatch:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "informing_backtest_deviation",
                    "message": (
                        "This deployment differs from the informing backtest. "
                        "Acknowledge the deviation before confirmation. Parity is not claimed."
                    ),
                    "overall_status": compat.get("overall_status"),
                    "unsupported_features": compat.get("unsupported_features") or [],
                },
            )

    # Verify instrument exchange & calendar on the backend before accepting deployment.
    prov = get_market_data_provider()
    resolved_inst = await run_in_threadpool(prov.resolve_instrument, symbol, allow_network=True)
    if resolved_inst.resolution_status == "unsupported_calendar":
        raise HTTPException(
            status_code=400,
            detail=resolved_inst.note or f"Exchange calendar for {symbol.strip().upper()} is not yet supported for scheduled operation.",
        )
    if resolved_inst.resolution_status != "resolved":
        raise HTTPException(
            status_code=400,
            detail=resolved_inst.note or f"Could not verify exchange and timezone for {symbol.strip().upper()}.",
        )

    bot_id = str(uuid.uuid4())
    # D4: Resolve authoritative bot accounting currency from D2 instrument metadata (no blind USD assumption).
    resolved_ccy = (resolved_inst.currency or "").strip().upper()
    if not resolved_ccy:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "instrument_currency_unresolved",
                "message": (
                    f"Could not resolve the paper-wallet currency for {symbol.strip().upper()}. "
                    "Currency is not assumed to be USD."
                ),
            },
        )
    if wallet_currency and wallet_currency.strip().upper() != resolved_ccy:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "unsupported_currency_conversion",
                "message": (
                    f"Cross-currency deployment ({wallet_currency.strip().upper()} wallet -> {resolved_ccy} instrument) "
                    f"is not supported without an authoritative FX conversion transaction. "
                    f"Fund and allocate from your {resolved_ccy} paper wallet compartment."
                ),
                "wallet_currency": wallet_currency.strip().upper(),
                "instrument_currency": resolved_ccy,
            },
        )
    try:
        bot_currency = paper_wallet.normalize_currency(resolved_ccy)
    except paper_wallet.WalletError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message}) from exc

    # D4: Idempotency check BEFORE staging artifacts or locking wallet (prevents double-click duplicate bots).
    clean_ikey = (idempotency_key or "").strip() or None
    if clean_ikey:
        existing_bot = (
            db.query(Bot)
            .filter(Bot.user_id == owner_id, Bot.creation_idempotency_key == clean_ikey)
            .first()
        )
        if existing_bot is not None:
            if (
                existing_bot.symbol != symbol.strip().upper()
                or abs(float(existing_bot.starting_capital) - float(starting_capital)) > 1e-4
            ):
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "idempotency_conflict",
                        "message": "This deployment submission key was already used for a different symbol or capital amount.",
                    },
                )
            return _enrich_bot_out(db, existing_bot)

    # D4: Fast pre-check of authoritative wallet balance BEFORE performing external file copy.
    pre_summary = paper_wallet.get_account_summary(db, owner_id)
    pre_comp = next((c for c in pre_summary["compartments"] if c["currency"] == bot_currency), None)
    if pre_comp is None or (not pre_comp["initialized"] and pre_comp["unallocated_cash"] < starting_capital - 1e-4):
        raise HTTPException(
            status_code=400,
            detail={
                "code": "wallet_uninitialized",
                "message": f"Your {bot_currency} paper wallet has not been funded yet. Add simulated {bot_currency} funds before deploying.",
                "currency": bot_currency,
                "requested": float(starting_capital),
                "available": float(pre_comp["unallocated_cash"]) if pre_comp else 0.0,
            },
        )
    if float(pre_comp["unallocated_cash"]) + 1e-4 < float(starting_capital):
        avail = float(pre_comp["unallocated_cash"])
        raise HTTPException(
            status_code=400,
            detail={
                "code": "insufficient_funds",
                "message": (
                    f"Insufficient unallocated {bot_currency} paper wallet funds: "
                    f"requested {starting_capital:,.2f} {bot_currency}, available {avail:,.2f} {bot_currency}. "
                    "Reduce the allocation, add simulated funds, or return idle cash from an existing bot."
                ),
                "currency": bot_currency,
                "requested": float(starting_capital),
                "available": avail,
            },
        )

    # Stage bot-owned model artifact outside the DB write transaction so locks are never held during file I/O.
    if model_file is not None:
        artifact = await save_bot_keras_upload(model_file, bot_id, user_id=owner_id)
    elif model_upload_id:
        artifact = await run_in_threadpool(_adopt_bot_model_upload, model_upload_id, bot_id, owner_id)
    else:
        artifact = await run_in_threadpool(
            _adopt_library_model,
            owner_id,
            source_model_id,
            source_training_run_id,
            source_backtest_run_id,
            bot_id,
            normalized_policy,
            acknowledge_policy_mismatch,
        )

    bot = Bot(
        id=bot_id,
        user_id=owner_id,
        name=name,
        symbol=symbol.strip().upper(),
        model_path=artifact.absolute_path,
        model_filename=artifact.original_filename,
        confidence_threshold=confidence_threshold,
        img_size=img_size,
        tp_pct=tp_pct,
        sl_pct=sl_pct,
        runtime_days=runtime_days,
        run_time=schedule_time,
        timezone=timezone or BOT_SCHEDULE_TZ,
        timeframe=timeframe,
        chart_span_unit=resolved_span_unit,
        chart_span_count=resolved_span_count,
        chart_type=resolved_chart_type,
        chart_span_source=span_source if span_source in ("provenance", "manual") else None,
        exchange=resolved_inst.exchange_code,
        exchange_calendar=resolved_inst.calendar_id,
        exchange_timezone=resolved_inst.exchange_timezone,
        price_adjustment=resolved_adjustment,
        market_data_provider=prov.capabilities().provider_id,
        engine_version=paper_engine.ENGINE_VERSION_V2,
        position_policy=normalized_policy,
        sizing_basis=paper_engine.SIZING_PREV_CLOSE_EQUITY,
        max_concurrent_positions=eff_max_conc,
        max_gross_exposure_pct=float(max_gross_exposure_pct),
        max_positions_per_symbol=eff_max_sym,
        currency=bot_currency,
        additional_capital_contributed=0.0,
        capital_returned=0.0,
        funding_source="paper_wallet",
        creation_idempotency_key=clean_ikey,
        starting_capital=starting_capital,
        horizon_days=horizon_days,
        position_size_pct=position_size_pct,
        commission_pct=commission_pct,
        slippage_pct=slippage_pct,
        is_active=True,
        lifecycle_state="active",
        provenance="library" if from_library else "upload",
        source_model_id=source_model_id if from_library else None,
        source_training_run_id=source_training_run_id if from_library else None,
        source_backtest_run_id=source_backtest_run_id if from_library else None,
    )

    # Atomic DB transaction: Profile lock + recheck, wallet lock, insert bot, ledger, notify.
    # Lock order: Profile → PaperWalletAccount → Bot. Never invert wallet → bot.
    try:
        beta_policy.enforce_bot_deployment(db, owner_id, lock=True)
        if clean_ikey:
            replay = (
                db.query(Bot)
                .filter(Bot.user_id == owner_id, Bot.creation_idempotency_key == clean_ikey)
                .first()
            )
            if replay is not None:
                db.rollback()
                if artifact.absolute_path and os.path.exists(artifact.absolute_path):
                    try:
                        os.remove(artifact.absolute_path)
                    except OSError:
                        pass
                return _enrich_bot_out(db, replay)
        paper_wallet.lock_compartment_in_tx(db, owner_id, bot_currency)
        db.add(bot)
        db.flush()
        paper_wallet.allocate_to_new_bot_in_tx(
            db,
            owner_id,
            bot=bot,
            currency=bot_currency,
            amount=float(starting_capital),
            idempotency_key=clean_ikey or bot_id,
        )
        from app.services import notifications as notif_svc
        notif_svc.emit_lifecycle_event_in_tx(
            db, bot, event_type="lifecycle.deployed", actor="user", transition_ref=f"deploy:{bot.id}"
        )
        db.commit()
    except HTTPException:
        db.rollback()
        if artifact.absolute_path and os.path.exists(artifact.absolute_path):
            try:
                os.remove(artifact.absolute_path)
            except OSError:
                pass
        raise
    except paper_wallet.WalletError as exc:
        db.rollback()
        if artifact.absolute_path and os.path.exists(artifact.absolute_path):
            try:
                os.remove(artifact.absolute_path)
            except OSError:
                pass
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": exc.message, **exc.details},
        ) from exc
    except Exception:
        db.rollback()
        if artifact.absolute_path and os.path.exists(artifact.absolute_path):
            try:
                os.remove(artifact.absolute_path)
            except OSError:
                pass
        raise

    db.refresh(bot)
    # The new bot is due (bot_schedule.is_due): its first run goes through the same job and
    # per-bar claim as scheduled runs. Starting the job now only removes the wait for the next tick.
    bot_jobs.request_batch()

    return _enrich_bot_out(db, bot)


def _adopt_bot_model_upload(upload_id: str, bot_id: str, owner_id: str):
    with direct_uploads.adopt_upload(owner_id, upload_id, "model") as (staged, local):
        return save_bot_keras_file(local, staged.filename, bot_id, user_id=owner_id)


def _adopt_library_model(
    owner_id: str,
    model_id: Optional[str],
    training_run_id: Optional[str],
    backtest_run_id: Optional[str],
    bot_id: str,
    selected_policy: str = "single_position_per_symbol",
    acknowledge_policy_mismatch: bool = False,
):
    """Bot-owned copy of an owned library model; the source stays untouched."""
    src, filename = library_models.resolve_library_model(
        owner_id, model_id=model_id, training_run_id=training_run_id
    )
    if backtest_run_id:
        if not library_models.backtest_references_model(
            owner_id, backtest_run_id, model_id=model_id, training_run_id=training_run_id
        ):
            raise HTTPException(status_code=400, detail="That backtest was not run on the selected model")
        bt_policy = library_models.backtest_execution_policy(owner_id, backtest_run_id)
        if bt_policy and bt_policy not in SUPPORTED_EXECUTION_POLICIES:
            raise HTTPException(
                status_code=400,
                detail=f"The selected backtest used unsupported execution policy '{bt_policy}', which Deploy cannot execute.",
            )
        if bt_policy and bt_policy != selected_policy and not acknowledge_policy_mismatch:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"The selected informing backtest used '{bt_policy}', whereas this deployment is configured for "
                    f"'{selected_policy}'. Either match the backtest policy or explicitly confirm the difference."
                ),
            )
    return save_bot_keras_file(src, filename, bot_id, user_id=owner_id)


@router.get("", response_model=List[BotOut])
def list_bots(db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    bots = (
        db.query(Bot)
        .filter(_user_scope_filter(owner_id), Bot.lifecycle_state != "archived")
        .order_by(Bot.created_at.desc())
        .all()
    )
    return [_enrich_bot_out(db, bot) for bot in bots]


def _latest_run_for(db: Session, bot_id: str) -> Optional[BotRun]:
    return (
        db.query(BotRun)
        .filter(BotRun.bot_id == bot_id)
        .order_by(BotRun.run_at.desc())
        .first()
    )


def _pause_policy_note(lifecycle_state: str, open_count: int) -> str:
    ls = (lifecycle_state or "active").lower()
    if ls == "paused":
        if open_count > 0:
            return (
                "Paused: new discretionary CNN entries are suspended and unexecuted pending entries were cancelled, "
                "while existing open positions continue validated TP/SL/horizon settlement."
            )
        return "Paused: no new discretionary entries or open positions to settle."
    if ls == "closing":
        return (
            "Closing: new entries are disabled. Remaining open positions await validated market observations "
            "before final cash returns once-only to your paper wallet."
        )
    if ls == "expired":
        if open_count > 0:
            return "Runtime expired: new entries stopped; remaining open positions continue orderly TP/SL/horizon settlement."
        return "Runtime expired: no new entries scheduled."
    if ls == "closed":
        return "Closed: all positions settled and final cash returned to your paper wallet."
    return (
        "Pausing stops new discretionary entries and cancels unexecuted pending entries, "
        "while preserving validated TP/SL/horizon settlement for existing open positions."
    )


@router.get("/operations/summary", response_model=FleetOperationsSummaryOut)
def get_fleet_operations_summary(
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Account-scoped batched operational summary for Fleet (zero per-bot frontend fan-out)."""
    now = datetime.now(timezone.utc)
    bots = (
        db.query(Bot)
        .filter(_user_scope_filter(owner_id), Bot.lifecycle_state != "archived")
        .order_by(Bot.created_at.desc())
        .all()
    )
    counts = {
        "active_healthy": 0,
        "paused": 0,
        "paused_managing_positions": 0,
        "waiting_market_data": 0,
        "waiting_capacity": 0,
        "executing": 0,
        "retrying": 0,
        "blocked": 0,
        "closing_unresolved": 0,
        "closed": 0,
    }
    items: List[FleetOperationsBotItemOut] = []
    for bot in bots:
        lr = _latest_run_for(db, bot.id)
        open_cnt = db.query(BotTrade).filter(BotTrade.bot_id == bot.id, BotTrade.status == "open").count()
        pending_cnt = len(paper_engine.pending_entries(db, bot))
        cond = derive_operational_condition(bot, now_utc=now, latest_run=lr, open_positions_count=open_cnt)
        derived = derive_bot_status(bot, now_utc=now, latest_run=lr)
        if cond == "healthy":
            counts["active_healthy"] += 1
        elif cond == "paused":
            counts["paused"] += 1
        elif cond == "paused_managing_positions":
            counts["paused_managing_positions"] += 1
        elif cond == "waiting_market_data":
            counts["waiting_market_data"] += 1
        elif cond == "waiting_capacity":
            counts["waiting_capacity"] += 1
        elif cond == "executing":
            counts["executing"] += 1
        elif cond == "retrying":
            counts["retrying"] += 1
        elif cond == "blocked":
            counts["blocked"] += 1
        elif cond == "closing_pending_settlement":
            counts["closing_unresolved"] += 1
        elif cond == "closed":
            counts["closed"] += 1

        items.append(
            FleetOperationsBotItemOut(
                bot_id=bot.id,
                name=bot.name,
                symbol=bot.symbol,
                lifecycle_state=bot.lifecycle_state or "active",
                derived_status=derived,
                operational_condition=cond,
                open_positions_count=open_cnt,
                pending_entries_count=pending_cnt,
                missed_decisions_count=int(bot.missed_decisions_count or 0),
                next_scheduled_check=next_scheduled_run_iso(bot, now, lr),
                last_successful_inference=bot.last_inference_at,
                last_successful_settlement=bot.last_settlement_at,
                most_recent_error=bot.last_error,
            )
        )

    cap = worker_capacity_snapshot()
    return FleetOperationsSummaryOut(
        total_bots=len(bots),
        environment_mode=str(cap.get("environment_mode") or "local_machine_dependent"),
        worker_capacity=cap,
        scheduler=scheduler_status(),
        bots=items,
        **counts,
    )


@router.get("/analytics/fleet")
def get_fleet_analytics(
    period: str = "ALL",
    currency: Optional[str] = None,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Authoritative D8 Fleet & Total Paper Account analytics (read-only, currency-separated, zero fan-out)."""
    return bot_analytics.compute_fleet_analytics(db, owner_id, period=period, currency=currency)


@router.get("/{bot_id}/analytics")
def get_bot_analytics(
    bot_id: str,
    period: str = "ALL",
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Authoritative D8 4-domain Individual-Bot analytics (works for active, paused, closing, closed, archived)."""
    bot = _get_bot(db, bot_id, owner_id)
    return bot_analytics.compute_bot_analytics(db, owner_id, bot, period=period)


@router.get("/{bot_id}/operations", response_model=BotOperationsOut)
def get_bot_operations(
    bot_id: str,
    limit: int = 20,
    offset: int = 0,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Individual bot operational observability & bounded paginated execution history (D5)."""
    bot = _get_bot(db, bot_id, owner_id)
    now = datetime.now(timezone.utc)
    safe_limit = max(1, min(int(limit or 20), 100))
    safe_offset = max(0, int(offset or 0))

    lr = _latest_run_for(db, bot.id)
    open_cnt = db.query(BotTrade).filter(BotTrade.bot_id == bot.id, BotTrade.status == "open").count()
    pending_cnt = len(paper_engine.pending_entries(db, bot))
    cond = derive_operational_condition(bot, now_utc=now, latest_run=lr, open_positions_count=open_cnt)
    derived = derive_bot_status(bot, now_utc=now, latest_run=lr)

    active_lease = None
    if lr and lr.status == "running":
        lease_exp = utc(lr.lease_expires_at)
        active_lease = BotActiveLeaseOut(
            run_id=lr.id,
            worker_id=lr.worker_id,
            lease_generation=int(lr.lease_generation or 1),
            lease_expires_at=lr.lease_expires_at,
            heartbeat_at=lr.heartbeat_at,
            execution_stage=lr.execution_stage,
            is_expired=bool(lease_exp is not None and lease_exp <= now),
        )

    retry_state = None
    if lr and lr.status == "error":
        att = int(lr.attempts or 1)
        retry_state = BotRetryStateOut(
            attempts=att,
            max_attempts=MAX_ATTEMPTS,
            failure_class=lr.failure_class,
            next_retry_at=lr.next_retry_at,
            exhausted=bool(lr.failure_class == "permanent_configuration" or att >= MAX_ATTEMPTS),
        )

    # Distinct timestamps: never fabricate values for legacy runs lacking them.
    last_inf_at = bot.last_inference_at
    last_inf_sess = bot.last_inference_session_id
    if last_inf_at is None:
        last_ok = (
            db.query(BotRun)
            .filter(BotRun.bot_id == bot.id, BotRun.status == "success")
            .order_by(BotRun.run_at.desc())
            .first()
        )
        if last_ok is not None:
            last_inf_at = last_ok.run_finished_at or last_ok.run_at
            last_inf_sess = last_ok.decision_session_id

    data_status = bot.last_execution_state or ("healthy" if last_inf_at else "unknown")

    wallet_reconciled = True
    wallet_warning = None
    try:
        rec = paper_wallet.get_account_summary(db, owner_id).get("reconciliation") or {}
        if rec.get("reconciled") is False:
            wallet_reconciled = False
            wallet_warning = rec.get("message") or "Paper wallet reconciliation discrepancy detected."
    except Exception:
        wallet_reconciled = True

    attempts_total = (
        db.query(BotExecutionAttempt).filter(BotExecutionAttempt.bot_id == bot.id).count()
    )
    attempts_rows = (
        db.query(BotExecutionAttempt)
        .filter(BotExecutionAttempt.bot_id == bot.id)
        .order_by(BotExecutionAttempt.started_at.desc())
        .offset(safe_offset)
        .limit(safe_limit)
        .all()
    )

    cap = worker_capacity_snapshot()
    csum = getattr(bot, "model_checksum", None)
    return BotOperationsOut(
        bot_id=bot.id,
        symbol=bot.symbol,
        lifecycle_state=bot.lifecycle_state or "active",
        derived_status=derived,
        operational_condition=cond,
        schedule=BotScheduleSpecOut(
            run_time=bot.run_time,
            user_timezone=bot.timezone,
            exchange=bot.exchange,
            exchange_calendar=bot.exchange_calendar,
            exchange_timezone=bot.exchange_timezone,
            timeframe=bot.timeframe or "1d",
            effective_activated_at=bot.created_at,
            runtime_days=bot.runtime_days,
        ),
        next_scheduled_check=next_scheduled_run_iso(bot, now, lr),
        last_scheduler_attempt=bot.last_attempt_at,
        last_successful_inference=last_inf_at,
        last_successful_inference_session=last_inf_sess,
        last_successful_settlement=bot.last_settlement_at,
        last_successful_settlement_session=bot.last_settlement_session_id,
        last_observed_session_id=bot.last_observed_session_id,
        last_processed_session_id=last_inf_sess,
        active_execution_stage=(lr.execution_stage if lr and lr.status == "running" else None),
        active_lease=active_lease,
        retry_state=retry_state,
        data_availability_status=data_status,
        most_recent_error=bot.last_error,
        missed_decisions_count=int(bot.missed_decisions_count or 0),
        open_positions_count=open_cnt,
        pending_entries_count=pending_cnt,
        pause_policy_note=_pause_policy_note(bot.lifecycle_state or "active", open_cnt),
        wallet_reconciled=wallet_reconciled,
        wallet_reconciliation_warning=wallet_warning,
        model_checksum_prefix=csum[:12] if csum else None,
        environment_mode=str(cap.get("environment_mode") or "local_machine_dependent"),
        worker_capacity=cap,
        attempts_total=attempts_total,
        attempts=[BotExecutionAttemptOut.model_validate(a) for a in attempts_rows],
    )


@router.get("/{bot_id}", response_model=BotDetailOut)
def get_bot_detail(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    bot = _get_bot(db, bot_id, owner_id)
    total_runs = db.query(BotRun).filter(BotRun.bot_id == bot.id).count()
    success_runs = (
        db.query(BotRun).filter(BotRun.bot_id == bot.id, BotRun.status == "success").count()
    )
    error_runs = (
        db.query(BotRun).filter(BotRun.bot_id == bot.id, BotRun.status == "error").count()
    )
    return BotDetailOut(
        bot=_enrich_bot_out(db, bot),
        total_runs=total_runs,
        success_runs=success_runs,
        error_runs=error_runs,
    )


@router.get("/{bot_id}/trading", response_model=BotTradingDetailFullOut)
def get_bot_trading(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    bot = _get_bot(db, bot_id, owner_id)
    return build_trading_detail_full(db, bot)


@router.post("/{bot_id}/pause", response_model=BotOut)
def pause_bot(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    bot = _get_bot(db, bot_id, owner_id)
    if getattr(bot, "lifecycle_state", "active") in ("archived", "closed", "closing"):
        raise HTTPException(status_code=400, detail="Cannot pause this bot")
    now = datetime.now(timezone.utc)
    # Conservative D5 pause default: cancel unexecuted pending entries & release reserved cash once-only;
    # keep existing open positions eligible for validated TP/SL/horizon settlement.
    paper_engine.cancel_pending_entries(db, bot, reason="Cancelled when bot was paused")
    open_cnt = len(paper_engine.open_trades(db, bot))
    bot.lifecycle_state = "paused"
    bot.is_active = False
    bot.lifecycle_changed_at = now
    bot.operational_state = "paused_managing_positions" if open_cnt > 0 else "paused"
    db.add(bot)
    from app.services import notifications as notif_svc
    notif_svc.emit_lifecycle_event_in_tx(
        db, bot, event_type="lifecycle.paused", actor="user", transition_ref=f"pause:{now.isoformat()}"
    )
    db.commit()
    db.refresh(bot)
    return _enrich_bot_out(db, bot)


@router.post("/{bot_id}/resume", response_model=BotOut)
def resume_bot(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    _require_live_deploy()
    bot = _get_bot(db, bot_id, owner_id)
    if bot.lifecycle_state != "paused":
        raise HTTPException(status_code=400, detail="Bot is not paused")
    now = datetime.now(timezone.utc)
    if is_runtime_expired(bot, now):
        raise HTTPException(status_code=400, detail="Runtime expired; cannot resume")
    from app.services import beta_policy
    block_reason = beta_policy.scheduled_new_risk_block_reason(db, owner_id)
    if block_reason:
        raise HTTPException(
            status_code=403,
            detail={
                "code": block_reason,
                "message": "New scheduled trading decisions are currently blocked for this account or environment. Existing positions continue to settle.",
            },
        )
    _require_deployment_slot(db, owner_id, exclude_bot_id=bot.id)
    # Resume restores future eligibility without retroactively replaying missed historical signals.
    bot.lifecycle_state = "active"
    bot.is_active = True
    bot.lifecycle_changed_at = now
    bot.operational_state = "healthy"
    db.add(bot)
    from app.services import notifications as notif_svc
    notif_svc.emit_lifecycle_event_in_tx(
        db, bot, event_type="lifecycle.resumed", actor="user", transition_ref=f"resume:{now.isoformat()}"
    )
    db.commit()
    db.refresh(bot)
    return _enrich_bot_out(db, bot)


@router.post("/{bot_id}/close", response_model=BotTradingDetailFullOut)
def close_bot_lifecycle(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    _require_live_deploy()
    bot = _get_bot(db, bot_id, owner_id)
    if bot.lifecycle_state in ("closed", "archived"):
        raise HTTPException(status_code=400, detail="Bot is already stopped")
    now = datetime.now(timezone.utc)
    # Cancel unexecuted pending entries immediately so no new entry opens while closing.
    paper_engine.cancel_pending_entries(db, bot, reason="Cancelled when bot close was requested")
    try:
        market_data = load_completed_bars(db, bot, now)
    except MarketDataUnavailable as exc:
        # Transition honestly to closing_pending_settlement instead of stranding bot as active or fabricating prices!
        bot.lifecycle_state = "closing"
        bot.is_active = False
        bot.lifecycle_changed_at = now
        bot.operational_state = "closing_pending_settlement"
        bot.last_error = f"Closing pending validated market data: {exc}"
        db.add(bot)
        from app.services import notifications as notif_svc
        notif_svc.emit_lifecycle_event_in_tx(
            db,
            bot,
            event_type="lifecycle.closing_pending_settlement",
            actor="user",
            transition_ref=f"closing:{bot.id}:{now.isoformat()}",
        )
        db.commit()
        db.refresh(bot)
        return build_trading_detail_full(db, bot)

    # Canonical cross-entity lock order: PaperWalletAccount -> Bot
    cur = paper_wallet.normalize_currency(paper_wallet.bot_currency_of(bot))
    paper_wallet._lock_or_create_wallet(db, owner_id, cur)
    db.query(Bot).filter(Bot.id == bot.id).with_for_update().first()

    paper_engine.close_all(db, bot, market_data)
    db.flush()
    # Record final pre-return closing equity snapshot for historical inspection, then return final cash once.
    record_equity_snapshot(db, bot, market_data=market_data, bot_run_id=None)
    try:
        paper_wallet.return_final_bot_capital_in_tx(db, owner_id, bot=bot, market_data=market_data)
    except paper_wallet.WalletError as exc:
        db.rollback()
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": exc.message, **exc.details},
        ) from exc
    bot.lifecycle_state = "closed"
    bot.is_active = False
    bot.lifecycle_changed_at = now
    bot.operational_state = "closed"
    bot.last_settlement_at = now
    db.add(bot)
    from app.services import notifications as notif_svc
    notif_svc.emit_lifecycle_event_in_tx(
        db, bot, event_type="lifecycle.closed", actor="user", transition_ref=f"closed:{bot.id}"
    )
    db.commit()
    db.refresh(bot)
    return build_trading_detail_full(db, bot)


@router.post("/{bot_id}/archive", response_model=BotOut)
def archive_bot(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    bot = _get_bot(db, bot_id, owner_id)
    if paper_engine.open_trades(db, bot) or paper_engine.pending_entries(db, bot):
        raise HTTPException(
            status_code=400,
            detail="Close the bot first to settle open positions and return final capital before archiving.",
        )
    bot.lifecycle_state = "archived"
    bot.is_active = False
    db.add(bot)
    db.commit()
    db.refresh(bot)
    return _enrich_bot_out(db, bot)


@router.get("/{bot_id}/runs", response_model=List[BotRunOut])
def list_bot_runs(bot_id: str, limit: int = 20, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    bot = _get_bot(db, bot_id, owner_id)
    runs = (
        db.query(BotRun)
        .filter(BotRun.bot_id == bot.id)
        .order_by(BotRun.run_at.desc())
        .limit(limit)
        .all()
    )
    return [BotRunOut.model_validate(run) for run in runs]


@router.post("/{bot_id}/toggle", response_model=BotOut)
def toggle_bot(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    bot = _get_bot(db, bot_id, owner_id)
    ls = getattr(bot, "lifecycle_state", "active")
    now = datetime.now(timezone.utc)
    if ls == "active":
        paper_engine.cancel_pending_entries(db, bot, reason="Cancelled when bot was paused")
        open_cnt = len(paper_engine.open_trades(db, bot))
        bot.lifecycle_state = "paused"
        bot.is_active = False
        bot.lifecycle_changed_at = now
        bot.operational_state = "paused_managing_positions" if open_cnt > 0 else "paused"
    elif ls == "paused":
        _require_live_deploy()
        if is_runtime_expired(bot, now):
            raise HTTPException(status_code=400, detail="Runtime expired; cannot resume")
        from app.services import beta_policy
        block_reason = beta_policy.scheduled_new_risk_block_reason(db, owner_id)
        if block_reason:
            raise HTTPException(
                status_code=403,
                detail={
                    "code": block_reason,
                    "message": "New scheduled trading decisions are currently blocked for this account or environment. Existing positions continue to settle.",
                },
            )
        _require_deployment_slot(db, owner_id, exclude_bot_id=bot.id)
        bot.lifecycle_state = "active"
        bot.is_active = True
        bot.lifecycle_changed_at = now
        bot.operational_state = "healthy"
    else:
        raise HTTPException(
            status_code=400,
            detail="Toggle only applies to active or paused bots; use archive/close if needed.",
        )
    db.add(bot)
    db.commit()
    db.refresh(bot)
    return _enrich_bot_out(db, bot)


_MANUAL_OUTCOME_MESSAGES = {
    BotRunOutcome.CREATED_SUCCESS: "Evaluated the latest completed candle.",
    BotRunOutcome.CREATED_ERROR: "Execution encountered an operational error; inspect operational history for details.",
    BotRunOutcome.SKIPPED_ALREADY_RAN: "The latest completed candle has already been evaluated.",
    BotRunOutcome.SKIPPED_IN_PROGRESS: "An execution is already in progress for this bot.",
    BotRunOutcome.FENCED_OUT: "Execution ownership transferred to another worker; no duplicate action was taken.",
}


def _manual_run_response(bot_id: str, db: Session, owner_id: str) -> BotRunOut:
    _require_live_deploy()
    bot = _get_bot(db, bot_id, owner_id)
    _require_deploy_entitlement(bot.user_id or owner_id)
    _assert_bot_runnable(bot)
    from app.services import beta_policy
    block_reason = beta_policy.scheduled_new_risk_block_reason(db, bot.user_id or owner_id)
    if block_reason:
        raise HTTPException(
            status_code=403,
            detail={
                "code": block_reason,
                "message": "New scheduled trading decisions are currently blocked. Existing positions continue to settle.",
            },
        )
    try:
        run, outcome = execute_bot_run(db, bot, trigger="manual")
    except BotNotExecutable as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except MarketDataUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    out = BotRunOut.model_validate(run)
    return out.model_copy(
        update={
            "outcome": outcome.value,
            "outcome_message": _MANUAL_OUTCOME_MESSAGES.get(outcome),
        }
    )


@router.post("/{bot_id}/run", response_model=BotRunOut)
def run_bot_scheduled_shape(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    """Manual run: same execution path as the batch job; ignores schedule, respects idempotency."""
    return _manual_run_response(bot_id, db, owner_id)


@router.post("/{bot_id}/run-now", response_model=BotRunOut)
def run_bot_now(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    """Alias for POST /{bot_id}/run."""
    return _manual_run_response(bot_id, db, owner_id)


@router.delete("/{bot_id}")
def delete_bot(bot_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    bot = _get_bot(db, bot_id, owner_id)
    # D4: Prevent destructive deletion while a bot still holds open positions, pending entries, or unreturned capital.
    opens = paper_engine.open_trades(db, bot)
    pendings = paper_engine.pending_entries(db, bot)
    st = paper_engine.portfolio_state(db, bot, None)
    if opens or pendings:
        raise HTTPException(
            status_code=400,
            detail="Cannot delete a bot with open positions or pending entries. Close the bot first so positions settle and capital returns to your wallet.",
        )
    if bot.final_capital_returned_at is None and st.current_cash > 0.01 and (bot.lifecycle_state or "active") != "archived":
        raise HTTPException(
            status_code=400,
            detail=(
                f"Cannot delete a bot that still holds {st.current_cash:,.2f} {paper_wallet.bot_currency_of(bot)} "
                "of unreturned paper capital. Close the bot first to return its capital to your wallet."
            ),
        )

    model_path = bot.model_path
    runs_dir = Path(os.path.join(BOT_DATA_DIR, "runs", bot.id))

    db.delete(bot)
    db.commit()

    if model_path and os.path.exists(model_path):
        os.remove(model_path)
    if runs_dir.is_dir():
        shutil.rmtree(runs_dir, ignore_errors=True)

    return {"status": "deleted"}


@router.get("/{bot_id}/runs/{run_id}/chart")
def get_run_chart(bot_id: str, run_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    _get_bot(db, bot_id, owner_id)
    run = (
        db.query(BotRun)
        .filter(BotRun.id == run_id, BotRun.bot_id == bot_id)
        .first()
    )
    if not run or not run.chart_path:
        raise HTTPException(status_code=404, detail="Chart not found")
    file_path = _artifact_file(run.chart_path, bot_id, run_id, "chart.png")
    if not file_path:
        raise HTTPException(status_code=404, detail="Chart not found")
    return FileResponse(
        file_path,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/{bot_id}/runs/{run_id}/heatmap")
def get_run_heatmap(bot_id: str, run_id: str, db: Session = Depends(get_db), owner_id: str = Depends(bot_scope_owner_id)):
    _get_bot(db, bot_id, owner_id)
    run = (
        db.query(BotRun)
        .filter(BotRun.id == run_id, BotRun.bot_id == bot_id)
        .first()
    )
    if not run or not run.heatmap_path:
        raise HTTPException(status_code=404, detail="Heatmap not found")
    file_path = _artifact_file(run.heatmap_path, bot_id, run_id, "heatmap.png")
    if not file_path:
        raise HTTPException(status_code=404, detail="Heatmap not found")
    return FileResponse(
        file_path,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )
