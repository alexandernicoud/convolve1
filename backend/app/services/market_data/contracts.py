"""Canonical typed contracts for provider-independent market data, calendars, and model input integrity."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from enum import Enum
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd


class ExecutionState(str, Enum):
    """Machine-readable execution & data-readiness classification."""

    MARKET_CLOSED = "market_closed"
    AWAITING_BAR_COMPLETION = "awaiting_bar_completion"
    AWAITING_PROVIDER_PUBLICATION = "awaiting_provider_publication"
    ALREADY_PROCESSED = "already_processed"
    PROVIDER_UNAVAILABLE = "provider_unavailable"
    UNSUPPORTED_INSTRUMENT = "unsupported_instrument"
    UNSUPPORTED_CALENDAR = "unsupported_calendar"
    UNSUPPORTED_TIMEFRAME = "unsupported_timeframe"
    INSUFFICIENT_HISTORY = "insufficient_history"
    MISSING_MARKET_DATA = "missing_market_data"
    INVALID_MARKET_DATA = "invalid_market_data"
    STALE_MARKET_DATA = "stale_market_data"
    INCOMPATIBLE_CHART_SPECIFICATION = "incompatible_chart_specification"
    READY_FOR_INFERENCE = "ready_for_inference"


# Recoverable waiting states that must NOT make a healthy bot appear broken.
RECOVERABLE_WAITING_STATES = frozenset(
    {
        ExecutionState.MARKET_CLOSED,
        ExecutionState.AWAITING_BAR_COMPLETION,
        ExecutionState.AWAITING_PROVIDER_PUBLICATION,
        ExecutionState.ALREADY_PROCESSED,
    }
)


class PriceAdjustmentPolicy(str, Enum):
    """Explicit OHLC price-adjustment conventions."""

    YFINANCE_AUTO_ADJUST = "yfinance_auto_adjust"  # Split- and dividend-adjusted OHLC
    SPLIT_ONLY = "split_only"
    RAW = "raw"
    UNKNOWN = "unknown"


SUPPORTED_TIMEFRAMES: Tuple[str, ...] = ("1d", "1wk", "1mo")
SUPPORTED_CHART_TYPES: Tuple[str, ...] = ("candlestick", "line")
SUPPORTED_SPAN_UNITS: Tuple[str, ...] = ("days", "weeks", "months", "years")


@dataclass(frozen=True)
class ProviderCapabilities:
    """Explicit capabilities declared by a market-data provider adapter."""

    provider_id: str
    display_name: str
    supported_exchanges: Tuple[str, ...]
    supported_asset_classes: Tuple[str, ...]
    supported_timeframes: Tuple[str, ...]
    intraday_supported: bool
    historical_available: bool
    adjustment_policies: Tuple[PriceAdjustmentPolicy, ...]
    default_adjustment_policy: PriceAdjustmentPolicy
    publication_delay_minutes: int
    supports_symbol_resolution: bool
    health_state: str  # "available" | "degraded" | "unavailable" | "unchecked"
    licence_note: str

    def as_dict(self) -> Dict[str, Any]:
        return {
            "provider_id": self.provider_id,
            "display_name": self.display_name,
            "supported_exchanges": list(self.supported_exchanges),
            "supported_asset_classes": list(self.supported_asset_classes),
            "supported_timeframes": list(self.supported_timeframes),
            "intraday_supported": self.intraday_supported,
            "historical_available": self.historical_available,
            "adjustment_policies": [p.value for p in self.adjustment_policies],
            "default_adjustment_policy": self.default_adjustment_policy.value,
            "publication_delay_minutes": self.publication_delay_minutes,
            "supports_symbol_resolution": self.supports_symbol_resolution,
            "health_state": self.health_state,
            "licence_note": self.licence_note,
        }


@dataclass(frozen=True)
class ResolvedInstrument:
    """Canonical instrument and exchange resolution result."""

    canonical_id: str  # e.g. "XNAS:QQQ" when resolved, else "UNRESOLVED:QQQ"
    symbol: str
    provider_symbol: str
    exchange_code: Optional[str]  # ISO 10383 MIC when mapped, e.g. "XNAS", "XNYS", "XLON"
    exchange_name: Optional[str]
    asset_class: Optional[str]  # "equity" | "etf" | "index" | "unknown"
    currency: Optional[str]
    exchange_timezone: Optional[str]  # IANA timezone, e.g. "America/New_York"
    calendar_id: Optional[str]  # Exchange calendar key when supported, else None
    resolution_status: str  # "resolved" | "unresolved" | "unsupported_calendar" | "unchecked"
    provider_id: str
    resolved_at_utc: Optional[datetime] = None
    note: Optional[str] = None

    def as_dict(self) -> Dict[str, Any]:
        return {
            "canonical_id": self.canonical_id,
            "symbol": self.symbol,
            "provider_symbol": self.provider_symbol,
            "exchange_code": self.exchange_code,
            "exchange_name": self.exchange_name,
            "asset_class": self.asset_class,
            "currency": self.currency,
            "exchange_timezone": self.exchange_timezone,
            "calendar_id": self.calendar_id,
            "resolution_status": self.resolution_status,
            "provider_id": self.provider_id,
            "resolved_at_utc": self.resolved_at_utc.isoformat() if self.resolved_at_utc else None,
            "note": self.note,
        }


@dataclass(frozen=True)
class CanonicalCandle:
    """Normalised, provider-independent OHLCV candle suitable for daily/weekly/monthly and future intraday bars."""

    canonical_instrument: str
    provider_symbol: str
    exchange: Optional[str]
    timeframe: str
    session_id: str  # Exchange-local session identifier: "YYYY-MM-DD" (or ISO bar start for future intraday)
    open_time_utc: datetime
    close_time_utc: datetime
    open: float
    high: float
    low: float
    close: float
    volume: Optional[float]
    currency: Optional[str]
    adjustment_policy: PriceAdjustmentPolicy
    provider_id: str
    retrieved_at_utc: datetime
    is_complete: bool

    def as_dict(self) -> Dict[str, Any]:
        return {
            "canonical_instrument": self.canonical_instrument,
            "provider_symbol": self.provider_symbol,
            "exchange": self.exchange,
            "timeframe": self.timeframe,
            "session_id": self.session_id,
            "open_time_utc": self.open_time_utc.isoformat(),
            "close_time_utc": self.close_time_utc.isoformat(),
            "open": self.open,
            "high": self.high,
            "low": self.low,
            "close": self.close,
            "volume": self.volume,
            "currency": self.currency,
            "adjustment_policy": self.adjustment_policy.value,
            "provider_id": self.provider_id,
            "retrieved_at_utc": self.retrieved_at_utc.isoformat(),
            "is_complete": self.is_complete,
        }


@dataclass
class CanonicalSeries:
    """Normalised OHLCV candle series returned by a provider adapter."""

    instrument: ResolvedInstrument
    timeframe: str
    adjustment_policy: PriceAdjustmentPolicy
    provider_id: str
    retrieved_at_utc: datetime
    candles: Tuple[CanonicalCandle, ...]
    dataframe: pd.DataFrame  # Indexed by exchange-local timezone-aware timestamps with Open/High/Low/Close/Volume


@dataclass(frozen=True)
class DataValidationResult:
    """Outcome of structural, missing-session, and freshness validation."""

    ok: bool
    state: ExecutionState
    errors: Tuple[str, ...] = ()
    warnings: Tuple[str, ...] = ()
    deduplicated_exact_count: int = 0
    missing_sessions: Tuple[str, ...] = ()
    expected_session_id: Optional[str] = None
    latest_session_id: Optional[str] = None
    next_eligible_close_utc: Optional[datetime] = None

    def as_dict(self) -> Dict[str, Any]:
        return {
            "ok": self.ok,
            "state": self.state.value,
            "errors": list(self.errors),
            "warnings": list(self.warnings),
            "deduplicated_exact_count": self.deduplicated_exact_count,
            "missing_sessions": list(self.missing_sessions),
            "expected_session_id": self.expected_session_id,
            "latest_session_id": self.latest_session_id,
            "next_eligible_close_utc": (
                self.next_eligible_close_utc.isoformat() if self.next_eligible_close_utc else None
            ),
        }


@dataclass(frozen=True)
class ChartInputSpecification:
    """Canonical model inference-input contract with explicit provenance per field."""

    chart_type: Optional[str]  # "candlestick" | "line" | None (unknown)
    lookback_unit: Optional[str]  # "days" | "weeks" | "months" | "years"
    lookback_count: Optional[int]
    sampling_convention: str  # "calendar_offset" (matches Generator & Backtester)
    timeframe: Optional[str]
    image_width: Optional[int]
    image_height: Optional[int]
    candlestick_style: str = "convolve_v1_bull_green_bear_red_w035"
    price_scaling: str = "linear_window_min_max_pad_2pct"
    indicators: Tuple[str, ...] = ()
    indicator_warmup_bars: int = 0
    axis_border: str = "none_full_bleed"
    background: str = "transparent_png_rgba"
    channel_order: str = "RGB_HWC"
    resize_method: str = "tf_resize_area"
    pixel_normalization: str = "float32_div_255"
    preprocess_id: str = "decode_png(rgb)|resize(area)|scale(1/255)|float32"
    preprocess_version: int = 1
    price_adjustment: PriceAdjustmentPolicy = PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST
    model_input_shape: Optional[Tuple[int, int, int]] = None
    field_sources: Dict[str, str] = field(default_factory=dict)  # field -> "provenance" | "manual" | "missing"
    conflicts: Tuple[str, ...] = ()
    missing_required: Tuple[str, ...] = ()

    @property
    def is_complete(self) -> bool:
        return (
            self.chart_type in SUPPORTED_CHART_TYPES
            and self.lookback_unit in SUPPORTED_SPAN_UNITS
            and isinstance(self.lookback_count, int)
            and self.lookback_count > 0
            and self.timeframe in SUPPORTED_TIMEFRAMES
            and isinstance(self.image_width, int)
            and self.image_width >= 64
            and isinstance(self.image_height, int)
            and self.image_height >= 64
        )

    @property
    def provenance_status(self) -> str:
        """verified_provenance | partially_manual | manual_only | incomplete."""
        if not self.is_complete:
            return "incomplete"
        core = ("chart_type", "lookback", "timeframe", "image_size")
        sources = [self.field_sources.get(k, "missing") for k in core]
        if all(s == "provenance" for s in sources):
            return "verified_provenance"
        if any(s == "provenance" for s in sources):
            return "partially_manual"
        return "manual_only"

    def as_dict(self) -> Dict[str, Any]:
        return {
            "chart_type": self.chart_type,
            "lookback_unit": self.lookback_unit,
            "lookback_count": self.lookback_count,
            "sampling_convention": self.sampling_convention,
            "timeframe": self.timeframe,
            "image_width": self.image_width,
            "image_height": self.image_height,
            "candlestick_style": self.candlestick_style,
            "price_scaling": self.price_scaling,
            "indicators": list(self.indicators),
            "indicator_warmup_bars": self.indicator_warmup_bars,
            "axis_border": self.axis_border,
            "background": self.background,
            "channel_order": self.channel_order,
            "resize_method": self.resize_method,
            "pixel_normalization": self.pixel_normalization,
            "preprocess_id": self.preprocess_id,
            "preprocess_version": self.preprocess_version,
            "price_adjustment": self.price_adjustment.value,
            "model_input_shape": list(self.model_input_shape) if self.model_input_shape else None,
            "field_sources": dict(self.field_sources),
            "conflicts": list(self.conflicts),
            "missing_required": list(self.missing_required),
            "is_complete": self.is_complete,
            "provenance_status": self.provenance_status,
        }


@dataclass
class PreparedMarketData:
    """Result of market-data retrieval, calendar check, validation, and visible-window slicing."""

    state: ExecutionState
    message: str
    instrument: ResolvedInstrument
    validation: Optional[DataValidationResult] = None
    decision_candle: Optional[CanonicalCandle] = None
    settlement_bars: Optional[pd.DataFrame] = None  # Full completed history for settlement & causal indicator warm-up
    chart_bars: Optional[pd.DataFrame] = None  # Exact visible chart window ending at decision_candle
    provider_id: Optional[str] = None
    cache_hit: bool = False
    expected_session_id: Optional[str] = None
    next_eligible_close_utc: Optional[datetime] = None
    retrieved_at_utc: Optional[datetime] = None
    diagnostics: Dict[str, Any] = field(default_factory=dict)

    @property
    def ready(self) -> bool:
        return (
            self.state == ExecutionState.READY_FOR_INFERENCE
            and self.decision_candle is not None
            and self.settlement_bars is not None
            and self.chart_bars is not None
            and not self.chart_bars.empty
        )
