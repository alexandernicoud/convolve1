"""Market-data orchestration, canonical model-input resolution, and Deploy preflight readiness."""

from __future__ import annotations

import json
import logging
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd

from app.db import SessionLocal
from app.models import PipelineRun, UserModel
from app.ownership import _load_extra, assert_model_owner, assert_run_owner, lookup_run_owner
from app.paths import run_dir_for, validate_id
from app.config import AUTH_REQUIRED
from app.services.cnn_inference import INFERENCE_CONTRACT_VERSION, PREPROCESS_ID
from app.services.market_data.cache import get_market_data_cache
from app.services.market_data.calendars import (
    DEFAULT_PUBLICATION_BUFFER,
    calendar_supported,
    expected_latest_completed_period,
)
from app.services.market_data.contracts import (
    SUPPORTED_CHART_TYPES,
    SUPPORTED_SPAN_UNITS,
    SUPPORTED_TIMEFRAMES,
    ChartInputSpecification,
    ExecutionState,
    PreparedMarketData,
    PriceAdjustmentPolicy,
    ResolvedInstrument,
)
from app.services.market_data.providers import MarketDataProvider, ProviderError, get_market_data_provider
from app.services.market_data.validation import validate_candles

logger = logging.getLogger(__name__)


def _read_json(path: Path) -> Optional[Dict[str, Any]]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _extract_provenance_chart_fields(
    owner_id: Optional[str],
    *,
    model_id: Optional[str],
    training_run_id: Optional[str],
) -> Dict[str, Any]:
    """Read authoritative persisted model & dataset chart parameters without inventing missing fields."""
    out: Dict[str, Any] = {}
    rid: Optional[str] = None
    extra: Dict[str, Any] = {}

    if training_run_id:
        rid = validate_id(training_run_id, kind="run")
        if AUTH_REQUIRED and owner_id:
            assert_run_owner(rid, str(owner_id))
    elif model_id:
        mid = validate_id(model_id, kind="model")
        if AUTH_REQUIRED and owner_id:
            assert_model_owner(mid, str(owner_id))
        db = SessionLocal()
        try:
            row = db.get(UserModel, mid)
            if row is not None:
                extra = _load_extra(row.extra_json)
                if extra.get("training_run_id"):
                    rid = str(extra["training_run_id"])
            else:
                run_row = db.get(PipelineRun, mid)
                if run_row is not None and run_row.tool == "trainer":
                    rid = mid
        finally:
            db.close()

    # Read Trainer run_info.json + Generator provenance/config if linked
    run_meta: Dict[str, Any] = {}
    gen_cfg: Dict[str, Any] = {}
    if rid:
        rdir = run_dir_for(rid, lookup_run_owner(rid))
        info = _read_json(rdir / "run_info.json") or {}
        if isinstance(info.get("config"), dict):
            run_meta.update(info["config"])
        if isinstance(info.get("dataset_metadata"), dict):
            gen_cfg.update(info["dataset_metadata"])
        gen_rid = info.get("generator_run_id") or run_meta.get("generator_run_id") or extra.get("generator_run_id")
        if gen_rid:
            gdir = run_dir_for(str(gen_rid), lookup_run_owner(str(gen_rid)))
            ginfo = _read_json(gdir / "run_info.json") or {}
            if isinstance(ginfo.get("config"), dict):
                gen_cfg = {**ginfo["config"], **gen_cfg}
            gprov = _read_json(gdir / "provenance" / "provenance.json") or {}
            if isinstance(gprov.get("params"), dict):
                gen_cfg = {**gprov["params"], **gen_cfg}
            if isinstance(gprov.get("price_adjustment"), str):
                out["price_adjustment"] = gprov["price_adjustment"]

    merged = {**extra, **gen_cfg, **run_meta}

    # Chart type (use_candles bool or explicit chart_type string)
    if "use_candles" in merged and isinstance(merged["use_candles"], bool):
        out["chart_type"] = "candlestick" if merged["use_candles"] else "line"
    elif isinstance(merged.get("chart_type"), str) and merged["chart_type"].lower() in SUPPORTED_CHART_TYPES:
        out["chart_type"] = merged["chart_type"].lower()

    # Lookback span
    unit = merged.get("timespan_unit") or merged.get("chart_span_unit")
    count = merged.get("timespan_count") or merged.get("chart_span_count")
    if isinstance(unit, str) and unit.lower() in SUPPORTED_SPAN_UNITS and count is not None:
        try:
            ci = int(count)
            if ci > 0:
                out["lookback_unit"] = unit.lower()
                out["lookback_count"] = ci
        except (TypeError, ValueError):
            pass

    # Timeframe
    tf = merged.get("timeframe")
    if isinstance(tf, str) and tf.strip() in SUPPORTED_TIMEFRAMES:
        out["timeframe"] = tf.strip()

    # Image dimensions
    img_dim = merged.get("image_dimension") or merged.get("img_size")
    if img_dim is not None:
        try:
            di = int(img_dim)
            if di >= 64:
                out["image_dimension"] = di
        except (TypeError, ValueError):
            pass

    # Price adjustment (Convolve Generator uses yfinance auto_adjust=True)
    if "price_adjustment" not in out and (rid or gen_cfg):
        out["price_adjustment"] = PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST.value

    return out


def resolve_model_input_spec(
    owner_id: Optional[str],
    *,
    model_id: Optional[str] = None,
    training_run_id: Optional[str] = None,
    chart_type: Optional[str] = None,
    lookback_unit: Optional[str] = None,
    lookback_count: Optional[int] = None,
    timeframe: Optional[str] = None,
    img_size: Optional[int] = None,
    price_adjustment: Optional[str] = None,
) -> ChartInputSpecification:
    """Resolve canonical model input specification with strict source precedence & conflict detection.

    Precedence: persisted provenance > explicit user input. Never silently falls back to 6 months.
    """
    prov = (
        _extract_provenance_chart_fields(owner_id, model_id=model_id, training_run_id=training_run_id)
        if (model_id or training_run_id)
        else {}
    )
    field_sources: Dict[str, str] = {}
    conflicts: List[str] = []
    missing_required: List[str] = []

    # 1. Chart type
    prov_ct = prov.get("chart_type")
    req_ct = chart_type.strip().lower() if isinstance(chart_type, str) and chart_type.strip() else None
    if prov_ct:
        if req_ct and req_ct != prov_ct:
            conflicts.append(f"Chart type set to '{req_ct}', but model provenance recorded '{prov_ct}'.")
            resolved_ct = req_ct
            field_sources["chart_type"] = "manual"
        else:
            resolved_ct = prov_ct
            field_sources["chart_type"] = "provenance"
    elif req_ct in SUPPORTED_CHART_TYPES:
        resolved_ct = req_ct
        field_sources["chart_type"] = "manual"
    else:
        resolved_ct = None
        field_sources["chart_type"] = "missing"
        missing_required.append("chart_type")

    # 2. Lookback span (NO silent 6-month fallback!)
    prov_u, prov_c = prov.get("lookback_unit"), prov.get("lookback_count")
    req_u = lookback_unit.strip().lower() if isinstance(lookback_unit, str) and lookback_unit.strip() else None
    req_c = int(lookback_count) if lookback_count is not None and int(lookback_count) > 0 else None
    if prov_u and prov_c:
        if req_u and req_c and (req_u != prov_u or req_c != prov_c):
            conflicts.append(
                f"Chart history set to {req_c} {req_u}, but model provenance recorded {prov_c} {prov_u}."
            )
            resolved_u, resolved_c = req_u, req_c
            field_sources["lookback"] = "manual"
        else:
            resolved_u, resolved_c = prov_u, prov_c
            field_sources["lookback"] = "provenance"
    elif req_u in SUPPORTED_SPAN_UNITS and req_c:
        resolved_u, resolved_c = req_u, req_c
        field_sources["lookback"] = "manual"
    else:
        resolved_u, resolved_c = None, None
        field_sources["lookback"] = "missing"
        missing_required.append("chart_span")

    # 3. Timeframe
    prov_tf = prov.get("timeframe")
    req_tf = timeframe.strip() if isinstance(timeframe, str) and timeframe.strip() else None
    if prov_tf:
        if req_tf and req_tf != prov_tf:
            conflicts.append(f"Timeframe set to '{req_tf}', but model provenance recorded '{prov_tf}'.")
            resolved_tf = req_tf
            field_sources["timeframe"] = "manual"
        else:
            resolved_tf = prov_tf
            field_sources["timeframe"] = "provenance"
    elif req_tf in SUPPORTED_TIMEFRAMES:
        resolved_tf = req_tf
        field_sources["timeframe"] = "manual"
    else:
        resolved_tf = None
        field_sources["timeframe"] = "missing"
        missing_required.append("timeframe")

    # 4. Image size
    prov_dim = prov.get("image_dimension")
    req_dim = int(img_size) if img_size is not None and int(img_size) >= 64 else None
    if prov_dim:
        if req_dim and req_dim != prov_dim:
            conflicts.append(f"Image dimensions set to {req_dim}px, but model provenance recorded {prov_dim}px.")
            resolved_dim = req_dim
            field_sources["image_size"] = "manual"
        else:
            resolved_dim = prov_dim
            field_sources["image_size"] = "provenance"
    elif req_dim:
        resolved_dim = req_dim
        field_sources["image_size"] = "manual"
    else:
        resolved_dim = None
        field_sources["image_size"] = "missing"
        missing_required.append("image_size")

    # 5. Price adjustment policy
    raw_adj = price_adjustment or prov.get("price_adjustment") or PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST.value
    try:
        adj_policy = PriceAdjustmentPolicy(raw_adj)
    except ValueError:
        adj_policy = PriceAdjustmentPolicy.UNKNOWN
    if prov.get("price_adjustment") and price_adjustment and price_adjustment != prov["price_adjustment"]:
        conflicts.append(
            f"Price adjustment set to '{price_adjustment}', conflicting with provenance '{prov['price_adjustment']}'."
        )
    field_sources["price_adjustment"] = "provenance" if prov.get("price_adjustment") and not price_adjustment else "manual"

    return ChartInputSpecification(
        chart_type=resolved_ct,
        lookback_unit=resolved_u,
        lookback_count=resolved_c,
        sampling_convention="calendar_offset",
        timeframe=resolved_tf,
        image_width=resolved_dim,
        image_height=resolved_dim,
        preprocess_id=PREPROCESS_ID,
        preprocess_version=INFERENCE_CONTRACT_VERSION,
        price_adjustment=adj_policy,
        model_input_shape=(resolved_dim, resolved_dim, 3) if resolved_dim else None,
        field_sources=field_sources,
        conflicts=tuple(conflicts),
        missing_required=tuple(missing_required),
    )


def slice_visible_chart_window(bars: pd.DataFrame, unit: str, count: int) -> pd.DataFrame:
    """Slice exact visible chart window ending at the decision candle (inclusive) without leaking warm-up bars."""
    if bars is None or bars.empty:
        return bars
    end = pd.Timestamp(bars.index[-1])
    start = end - pd.DateOffset(**{unit: int(count)})
    return bars[bars.index > start]


def _compute_fetch_start(
    now_utc: datetime,
    *,
    lookback_unit: str,
    lookback_count: int,
    indicator_warmup_bars: int,
    timeframe: str,
    earliest_needed_date: Optional[date],
) -> date:
    """Compute required provider history start separating visible lookback from warm-up & settlement history."""
    base = pd.Timestamp(now_utc) - pd.DateOffset(**{lookback_unit: int(lookback_count)})
    # Add calendar cushion for causal indicators (if any) and settlement horizons without expanding visible window.
    bar_days = 1 if timeframe == "1d" else (7 if timeframe == "1wk" else 31)
    warmup_calendar_days = max(60, int(indicator_warmup_bars * bar_days * 1.6) + 20)
    start = (base - pd.Timedelta(days=warmup_calendar_days)).date()
    if earliest_needed_date is not None:
        start = min(start, earliest_needed_date - timedelta(days=10))
    return start


def prepare_inference_bars(
    *,
    symbol: str,
    timeframe: str,
    lookback_unit: Optional[str],
    lookback_count: Optional[int],
    adjustment: PriceAdjustmentPolicy = PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST,
    exchange_hint: Optional[str] = None,
    now_utc: Optional[datetime] = None,
    indicator_warmup_bars: int = 0,
    earliest_needed_date: Optional[date] = None,
    provider: Optional[MarketDataProvider] = None,
) -> PreparedMarketData:
    """End-to-end provider-independent market-data preparation for scheduled paper inference & settlement."""
    now = (
        datetime.now(timezone.utc)
        if now_utc is None
        else (now_utc.replace(tzinfo=timezone.utc) if now_utc.tzinfo is None else now_utc.astimezone(timezone.utc))
    )
    prov = provider or get_market_data_provider()
    instrument = prov.resolve_instrument(symbol, exchange_hint=exchange_hint, allow_network=True)

    if timeframe not in SUPPORTED_TIMEFRAMES:
        return PreparedMarketData(
            state=ExecutionState.UNSUPPORTED_TIMEFRAME,
            message=f"Timeframe '{timeframe}' is not supported for scheduled paper execution.",
            instrument=instrument,
            provider_id=prov.capabilities().provider_id,
            retrieved_at_utc=now,
        )

    if not lookback_unit or not lookback_count or lookback_unit not in SUPPORTED_SPAN_UNITS or int(lookback_count) <= 0:
        return PreparedMarketData(
            state=ExecutionState.INCOMPATIBLE_CHART_SPECIFICATION,
            message="Chart history lookback is missing. Deploy will not silently substitute a default 6-month window.",
            instrument=instrument,
            provider_id=prov.capabilities().provider_id,
            retrieved_at_utc=now,
        )

    if instrument.resolution_status == "unsupported_calendar" or not calendar_supported(instrument.calendar_id):
        return PreparedMarketData(
            state=ExecutionState.UNSUPPORTED_CALENDAR,
            message=instrument.note or f"Exchange calendar for {symbol} is not yet supported for scheduled execution.",
            instrument=instrument,
            provider_id=prov.capabilities().provider_id,
            retrieved_at_utc=now,
        )

    if instrument.resolution_status != "resolved" or not instrument.calendar_id:
        return PreparedMarketData(
            state=ExecutionState.UNSUPPORTED_INSTRUMENT,
            message=instrument.note or f"Exchange and timezone could not be verified for {symbol}.",
            instrument=instrument,
            provider_id=prov.capabilities().provider_id,
            retrieved_at_utc=now,
        )

    expected_sched, next_eligible_utc, market_phase = expected_latest_completed_period(
        instrument.calendar_id, timeframe, now, DEFAULT_PUBLICATION_BUFFER
    )
    fetch_start = _compute_fetch_start(
        now,
        lookback_unit=lookback_unit,
        lookback_count=int(lookback_count),
        indicator_warmup_bars=indicator_warmup_bars,
        timeframe=timeframe,
        earliest_needed_date=earliest_needed_date,
    )

    cache = get_market_data_cache()
    try:
        series, cache_hit = cache.get_or_fetch(
            provider_id=prov.capabilities().provider_id,
            instrument=instrument,
            timeframe=timeframe,
            adjustment=adjustment,
            required_start=fetch_start,
            now_utc=now,
            fetcher=lambda s: prov.fetch_history(
                instrument,
                timeframe=timeframe,
                start=s,
                end=now.date(),
                adjustment=adjustment,
                now_utc=now,
            ),
        )
    except ProviderError as exc:
        return PreparedMarketData(
            state=ExecutionState.PROVIDER_UNAVAILABLE,
            message=str(exc),
            instrument=instrument,
            provider_id=prov.capabilities().provider_id,
            expected_session_id=expected_sched.session_date.isoformat(),
            next_eligible_close_utc=next_eligible_utc,
            retrieved_at_utc=now,
        )

    # Visible lookback start boundary (for missing-session validation)
    visible_start = (pd.Timestamp(expected_sched.session_date) - pd.DateOffset(**{lookback_unit: int(lookback_count)})).date()

    valid_candles, validation = validate_candles(
        instrument=instrument,
        timeframe=timeframe,
        candles=series.candles,
        expected_adjustment=adjustment,
        now_utc=now,
        min_bars=2,
        visible_window_start=visible_start,
    )

    if not validation.ok:
        user_msg = validation.errors[0] if validation.errors else "Market data did not pass quality validation."
        return PreparedMarketData(
            state=validation.state,
            message=user_msg,
            instrument=instrument,
            validation=validation,
            provider_id=series.provider_id,
            cache_hit=cache_hit,
            expected_session_id=validation.expected_session_id or expected_sched.session_date.isoformat(),
            next_eligible_close_utc=validation.next_eligible_close_utc or next_eligible_utc,
            retrieved_at_utc=series.retrieved_at_utc,
            diagnostics={"market_phase": market_phase, "validation": validation.as_dict()},
        )

    settlement_df = series.dataframe
    chart_df = slice_visible_chart_window(settlement_df, lookback_unit, int(lookback_count))
    if chart_df is None or len(chart_df) < 2:
        return PreparedMarketData(
            state=ExecutionState.INSUFFICIENT_HISTORY,
            message=f"Insufficient completed bars ({0 if chart_df is None else len(chart_df)}) inside the {lookback_count} {lookback_unit} chart window.",
            instrument=instrument,
            validation=validation,
            provider_id=series.provider_id,
            cache_hit=cache_hit,
            expected_session_id=expected_sched.session_date.isoformat(),
            next_eligible_close_utc=next_eligible_utc,
            retrieved_at_utc=series.retrieved_at_utc,
        )

    decision_candle = valid_candles[-1]
    return PreparedMarketData(
        state=ExecutionState.READY_FOR_INFERENCE,
        message=f"Completed candle {decision_candle.session_id} verified and ready for inference.",
        instrument=instrument,
        validation=validation,
        decision_candle=decision_candle,
        settlement_bars=settlement_df,
        chart_bars=chart_df,
        provider_id=series.provider_id,
        cache_hit=cache_hit,
        expected_session_id=expected_sched.session_date.isoformat(),
        next_eligible_close_utc=next_eligible_utc,
        retrieved_at_utc=series.retrieved_at_utc,
        diagnostics={"market_phase": market_phase, "validation": validation.as_dict()},
    )


def preflight_readiness(
    owner_id: Optional[str],
    *,
    symbol: Optional[str],
    timeframe: str = "1d",
    model_id: Optional[str] = None,
    training_run_id: Optional[str] = None,
    chart_type: Optional[str] = None,
    chart_span_unit: Optional[str] = None,
    chart_span_count: Optional[int] = None,
    img_size: Optional[int] = None,
    resolve_live: bool = False,
) -> Dict[str, Any]:
    """Read-only Deploy preflight readout covering Instrument, Model input, and Operational data.

    Does NOT trigger external market-data downloads unless ``resolve_live=True`` is explicitly requested.
    """
    prov = get_market_data_provider()
    caps = prov.capabilities()
    now = datetime.now(timezone.utc)

    input_spec = resolve_model_input_spec(
        owner_id,
        model_id=model_id,
        training_run_id=training_run_id,
        chart_type=chart_type,
        lookback_unit=chart_span_unit,
        lookback_count=chart_span_count,
        timeframe=timeframe,
        img_size=img_size,
    )

    sym = (symbol or "").strip().upper()
    instrument: Optional[ResolvedInstrument] = (
        prov.resolve_instrument(sym, allow_network=resolve_live) if sym else None
    )

    latest_cached_session: Optional[str] = None
    expected_session: Optional[str] = None
    next_eligible_iso: Optional[str] = None
    freshness_state: str = "unchecked"
    freshness_note: str = "Run instrument check to verify exchange calendar and latest candle."

    if instrument is not None and instrument.resolution_status == "resolved" and instrument.calendar_id:
        expected_sched, next_eligible_utc, market_phase = expected_latest_completed_period(
            instrument.calendar_id,
            timeframe if timeframe in SUPPORTED_TIMEFRAMES else "1d",
            now,
            DEFAULT_PUBLICATION_BUFFER,
        )
        expected_session = expected_sched.session_date.isoformat()
        next_eligible_iso = next_eligible_utc.isoformat() if next_eligible_utc else None

        cached = get_market_data_cache().peek(
            provider_id=caps.provider_id,
            instrument=instrument,
            timeframe=timeframe if timeframe in SUPPORTED_TIMEFRAMES else "1d",
            adjustment=input_spec.price_adjustment,
        )
        if cached and cached.candles:
            latest_cached_session = next((c.session_id for c in reversed(cached.candles) if c.is_complete), None)
            freshness_state = "cached_current" if latest_cached_session == expected_session else "cached_stale"
            freshness_note = (
                f"Cached completed candle {latest_cached_session} matches expected session {expected_session}."
                if latest_cached_session == expected_session
                else f"Latest cached candle is {latest_cached_session}; expected completed session is {expected_session}."
            )
        else:
            freshness_state = market_phase
            freshness_note = (
                "Waiting for the market to close."
                if market_phase == "awaiting_bar_completion"
                else "Market is closed; latest expected session is " + expected_session + "."
                if market_phase == "market_closed"
                else f"Expected completed candle {expected_session} is eligible for retrieval."
            )
    elif instrument is not None and instrument.resolution_status == "unsupported_calendar":
        freshness_state = ExecutionState.UNSUPPORTED_CALENDAR.value
        freshness_note = instrument.note or "This exchange is not yet supported for scheduled operation."
    elif instrument is not None and instrument.resolution_status == "unresolved":
        freshness_state = ExecutionState.UNSUPPORTED_INSTRUMENT.value
        freshness_note = instrument.note or "Exchange and timezone could not be established for this symbol."

    # Read-only D6 model readiness (never imports or loads TensorFlow during modal open)
    model_readiness: Dict[str, Any] = {
        "artifact_available": False,
        "integrity_status": "unchecked",
        "format_supported": False,
        "runtime_verified": False,
        "checksum_prefix": None,
        "note": "Select a model to check artifact readiness.",
    }
    if model_id or training_run_id:
        try:
            from app.services import library_models
            from app.services.model_cache import inspect_model_readiness_readonly

            src_path, _fname = library_models.resolve_library_model(
                owner_id, model_id=model_id, training_run_id=training_run_id
            )
            model_readiness = inspect_model_readiness_readonly(str(src_path))
        except Exception as exc:
            model_readiness = {
                "artifact_available": False,
                "integrity_status": "unavailable",
                "format_supported": False,
                "runtime_verified": False,
                "checksum_prefix": None,
                "note": f"Could not verify model artifact readiness: {exc}",
            }

    return {
        "instrument": instrument.as_dict() if instrument else None,
        "model_input": input_spec.as_dict(),
        "model_readiness": model_readiness,
        "operational_data": {
            "provider": caps.as_dict(),
            "latest_known_completed_session": latest_cached_session,
            "expected_completed_session": expected_session,
            "next_eligible_close_utc": next_eligible_iso,
            "freshness_state": freshness_state,
            "freshness_note": freshness_note,
        },
    }
