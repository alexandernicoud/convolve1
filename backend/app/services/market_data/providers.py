"""Provider-independent market-data adapter protocol and Yahoo Finance development adapter."""

from __future__ import annotations

import logging
import math
import threading
from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Optional, Protocol
from zoneinfo import ZoneInfo

import pandas as pd

from app.services.market_data.calendars import (
    DEFAULT_PUBLICATION_BUFFER,
    SUPPORTED_CALENDARS,
    calendar_supported,
    get_calendar_spec,
    map_provider_exchange,
    period_close_schedule,
    session_schedule,
)
from app.services.market_data.contracts import (
    SUPPORTED_TIMEFRAMES,
    CanonicalCandle,
    CanonicalSeries,
    PriceAdjustmentPolicy,
    ProviderCapabilities,
    ResolvedInstrument,
)

logger = logging.getLogger(__name__)


class ProviderError(RuntimeError):
    """Sanitized upstream market-data provider error (never leaks credentials or private config)."""


class MarketDataProvider(Protocol):
    """Minimal reusable contract every current and future licensed market-data provider implements."""

    def capabilities(self) -> ProviderCapabilities: ...

    def resolve_instrument(
        self,
        symbol: str,
        *,
        exchange_hint: Optional[str] = None,
        allow_network: bool = True,
    ) -> ResolvedInstrument: ...

    def fetch_history(
        self,
        instrument: ResolvedInstrument,
        *,
        timeframe: str,
        start: date,
        end: date,
        adjustment: PriceAdjustmentPolicy,
        now_utc: datetime,
    ) -> CanonicalSeries: ...


class YahooFinanceProvider:
    """Development/non-commercial Yahoo Finance adapter via ``yfinance``.

    Explicitly declares ``intraday_supported=False`` and non-commercial status.
    Normalises provider timestamps into exchange-calendar UTC open/close bounds at the provider boundary.
    """

    PROVIDER_ID = "yahoo_finance"

    def __init__(self) -> None:
        self._instrument_lock = threading.Lock()
        self._instrument_cache: Dict[str, ResolvedInstrument] = {}
        self._last_health: str = "unchecked"

    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(
            provider_id=self.PROVIDER_ID,
            display_name="Yahoo Finance (development adapter)",
            supported_exchanges=tuple(sorted(SUPPORTED_CALENDARS.keys())),
            supported_asset_classes=("equity", "etf"),
            supported_timeframes=SUPPORTED_TIMEFRAMES,
            intraday_supported=False,
            historical_available=True,
            adjustment_policies=(PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST, PriceAdjustmentPolicy.RAW),
            default_adjustment_policy=PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST,
            publication_delay_minutes=int(DEFAULT_PUBLICATION_BUFFER.total_seconds() // 60),
            supports_symbol_resolution=True,
            health_state=self._last_health,
            licence_note="Non-commercial development market data (Yahoo Finance). Commercial redistribution or brokerage rights are not assumed.",
        )

    def _from_known_exchange(
        self,
        symbol: str,
        *,
        provider_exchange: Optional[str],
        exchange_timezone: Optional[str],
        currency: Optional[str],
        asset_class: Optional[str],
        now_utc: datetime,
    ) -> ResolvedInstrument:
        cal_id = map_provider_exchange(provider_exchange)
        if cal_id and calendar_supported(cal_id):
            spec = get_calendar_spec(cal_id)
            return ResolvedInstrument(
                canonical_id=f"{spec.calendar_id}:{symbol}",
                symbol=symbol,
                provider_symbol=symbol,
                exchange_code=spec.calendar_id,
                exchange_name=spec.exchange_name,
                asset_class=asset_class or "equity",
                currency=currency,
                exchange_timezone=spec.timezone_name,
                calendar_id=spec.calendar_id,
                resolution_status="resolved",
                provider_id=self.PROVIDER_ID,
                resolved_at_utc=now_utc,
                note=None,
            )
        if provider_exchange:
            return ResolvedInstrument(
                canonical_id=f"UNSUPPORTED:{provider_exchange}:{symbol}",
                symbol=symbol,
                provider_symbol=symbol,
                exchange_code=provider_exchange,
                exchange_name=provider_exchange,
                asset_class=asset_class,
                currency=currency,
                exchange_timezone=exchange_timezone,
                calendar_id=None,
                resolution_status="unsupported_calendar",
                provider_id=self.PROVIDER_ID,
                resolved_at_utc=now_utc,
                note=f"Exchange '{provider_exchange}' does not have a supported calendar in Convolve yet.",
            )
        return ResolvedInstrument(
            canonical_id=f"UNRESOLVED:{symbol}",
            symbol=symbol,
            provider_symbol=symbol,
            exchange_code=None,
            exchange_name=None,
            asset_class=asset_class,
            currency=currency,
            exchange_timezone=exchange_timezone,
            calendar_id=None,
            resolution_status="unresolved",
            provider_id=self.PROVIDER_ID,
            resolved_at_utc=now_utc,
            note="Exchange and timezone metadata could not be established reliably for this symbol.",
        )

    def resolve_instrument(
        self,
        symbol: str,
        *,
        exchange_hint: Optional[str] = None,
        allow_network: bool = True,
    ) -> ResolvedInstrument:
        sym = (symbol or "").strip().upper()
        now_utc = datetime.now(timezone.utc)
        if not sym or any(sep in sym for sep in (",", ";", " ", "\t")):
            return ResolvedInstrument(
                canonical_id=f"UNRESOLVED:{sym or 'EMPTY'}",
                symbol=sym,
                provider_symbol=sym,
                exchange_code=None,
                exchange_name=None,
                asset_class=None,
                currency=None,
                exchange_timezone=None,
                calendar_id=None,
                resolution_status="unresolved",
                provider_id=self.PROVIDER_ID,
                resolved_at_utc=now_utc,
                note="A single market ticker symbol is required.",
            )

        # Authoritative persisted exchange hint (e.g. recorded on an existing bot) works without network.
        if exchange_hint:
            mapped = map_provider_exchange(exchange_hint)
            if mapped and calendar_supported(mapped):
                return self._from_known_exchange(
                    sym,
                    provider_exchange=mapped,
                    exchange_timezone=get_calendar_spec(mapped).timezone_name,
                    currency=None,
                    asset_class=None,
                    now_utc=now_utc,
                )

        with self._instrument_lock:
            cached = self._instrument_cache.get(sym)
            if cached is not None:
                return cached

        if not allow_network:
            return ResolvedInstrument(
                canonical_id=f"UNCHECKED:{sym}",
                symbol=sym,
                provider_symbol=sym,
                exchange_code=None,
                exchange_name=None,
                asset_class=None,
                currency=None,
                exchange_timezone=None,
                calendar_id=None,
                resolution_status="unchecked",
                provider_id=self.PROVIDER_ID,
                resolved_at_utc=None,
                note="Instrument exchange and calendar have not been verified yet.",
            )

        try:
            import yfinance as yf

            ticker = yf.Ticker(sym)
            fast = getattr(ticker, "fast_info", None)
            exchange_raw: Optional[str] = None
            tz_raw: Optional[str] = None
            currency: Optional[str] = None
            quote_type: Optional[str] = None

            if fast is not None:
                try:
                    exchange_raw = fast.get("exchange") if hasattr(fast, "get") else getattr(fast, "exchange", None)
                    tz_raw = fast.get("timezone") if hasattr(fast, "get") else getattr(fast, "timezone", None)
                    currency = fast.get("currency") if hasattr(fast, "get") else getattr(fast, "currency", None)
                    quote_type = fast.get("quoteType") if hasattr(fast, "get") else getattr(fast, "quote_type", None)
                except Exception:
                    exchange_raw = None

            if not exchange_raw:
                meta = {}
                try:
                    meta = ticker.get_history_metadata() or {}
                except Exception:
                    meta = {}
                exchange_raw = meta.get("exchangeName") or meta.get("fullExchangeName")
                tz_raw = tz_raw or meta.get("exchangeTimezoneName")
                currency = currency or meta.get("currency")
                quote_type = quote_type or meta.get("instrumentType")

            self._last_health = "available"
            asset_class = str(quote_type).lower() if quote_type else None
            resolved = self._from_known_exchange(
                sym,
                provider_exchange=str(exchange_raw).strip() if exchange_raw else None,
                exchange_timezone=str(tz_raw).strip() if tz_raw else None,
                currency=str(currency).strip().upper() if currency else None,
                asset_class=asset_class,
                now_utc=now_utc,
            )
            if resolved.resolution_status in ("resolved", "unsupported_calendar"):
                with self._instrument_lock:
                    self._instrument_cache[sym] = resolved
            return resolved
        except Exception as exc:
            self._last_health = "degraded"
            logger.warning("Yahoo Finance instrument resolution failed for %s: %s", sym, type(exc).__name__)
            return ResolvedInstrument(
                canonical_id=f"UNRESOLVED:{sym}",
                symbol=sym,
                provider_symbol=sym,
                exchange_code=None,
                exchange_name=None,
                asset_class=None,
                currency=None,
                exchange_timezone=None,
                calendar_id=None,
                resolution_status="unresolved",
                provider_id=self.PROVIDER_ID,
                resolved_at_utc=now_utc,
                note="Market-data provider could not verify this instrument right now.",
            )

    def fetch_history(
        self,
        instrument: ResolvedInstrument,
        *,
        timeframe: str,
        start: date,
        end: date,
        adjustment: PriceAdjustmentPolicy,
        now_utc: datetime,
    ) -> CanonicalSeries:
        if timeframe not in SUPPORTED_TIMEFRAMES:
            raise ProviderError(f"Unsupported timeframe: {timeframe}")
        if adjustment not in (PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST, PriceAdjustmentPolicy.RAW):
            raise ProviderError(f"Yahoo Finance adapter does not support adjustment policy '{adjustment.value}'.")
        if not instrument.calendar_id or not calendar_supported(instrument.calendar_id):
            raise ProviderError(f"Unsupported exchange calendar for {instrument.symbol}.")

        auto_adjust = adjustment == PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST
        retrieved_at = datetime.now(timezone.utc)
        now = now_utc.replace(tzinfo=timezone.utc) if now_utc.tzinfo is None else now_utc.astimezone(timezone.utc)
        spec = get_calendar_spec(instrument.calendar_id)
        ex_tz = ZoneInfo(spec.timezone_name)

        try:
            import yfinance as yf

            # yfinance end is exclusive; include +1 day to cover ``end``.
            raw_df = yf.Ticker(instrument.provider_symbol).history(
                start=start.strftime("%Y-%m-%d"),
                end=(end + timedelta(days=1)).strftime("%Y-%m-%d"),
                interval=timeframe,
                auto_adjust=auto_adjust,
            )
            self._last_health = "available"
        except Exception as exc:
            self._last_health = "unavailable"
            logger.warning("Yahoo Finance fetch failed for %s (%s): %s", instrument.symbol, timeframe, type(exc).__name__)
            raise ProviderError(f"Market-data request failed for {instrument.symbol}.") from exc

        if raw_df is None or raw_df.empty:
            return CanonicalSeries(
                instrument=instrument,
                timeframe=timeframe,
                adjustment_policy=adjustment,
                provider_id=self.PROVIDER_ID,
                retrieved_at_utc=retrieved_at,
                candles=(),
                dataframe=pd.DataFrame(),
            )

        # Normalise timestamps explicitly at the provider boundary using the exchange calendar.
        candles: List[CanonicalCandle] = []
        valid_rows: List[Dict[str, object]] = []
        valid_index: List[pd.Timestamp] = []

        for raw_ts, row in raw_df.iterrows():
            ts = pd.Timestamp(raw_ts)
            if pd.isna(ts):
                continue
            local_ts = ts.tz_convert(ex_tz) if ts.tzinfo is not None else ts.tz_localize(ex_tz)
            anchor_date = local_ts.date()

            if timeframe == "1d":
                sched = session_schedule(spec.calendar_id, anchor_date)
                if sched is None:
                    # Provider returned a non-session date (e.g. timezone shift or holiday artifact): keep raw bounds marked incomplete
                    open_utc = datetime.combine(anchor_date, spec.regular_open, tzinfo=ex_tz).astimezone(timezone.utc)
                    close_utc = datetime.combine(anchor_date, spec.regular_close, tzinfo=ex_tz).astimezone(timezone.utc)
                    session_id = anchor_date.isoformat()
                    is_complete = False
                else:
                    open_utc = sched.open_utc
                    close_utc = sched.close_utc
                    session_id = sched.session_date.isoformat()
                    is_complete = (sched.close_utc + DEFAULT_PUBLICATION_BUFFER) <= now
            else:
                sched = period_close_schedule(spec.calendar_id, anchor_date, timeframe)
                if sched is None:
                    continue
                open_utc = datetime.combine(anchor_date, spec.regular_open, tzinfo=ex_tz).astimezone(timezone.utc)
                close_utc = sched.close_utc
                session_id = sched.session_date.isoformat()
                is_complete = (sched.close_utc + DEFAULT_PUBLICATION_BUFFER) <= now

            def _flt(col: str) -> float:
                val = row.get(col) if hasattr(row, "get") else row[col]
                return float(val) if val is not None else float("nan")

            o, h, l, c = _flt("Open"), _flt("High"), _flt("Low"), _flt("Close")
            vol_raw = row.get("Volume") if "Volume" in raw_df.columns else None
            vol = float(vol_raw) if vol_raw is not None and not pd.isna(vol_raw) and math.isfinite(float(vol_raw)) else None

            candle = CanonicalCandle(
                canonical_instrument=instrument.canonical_id,
                provider_symbol=instrument.provider_symbol,
                exchange=instrument.exchange_code,
                timeframe=timeframe,
                session_id=session_id,
                open_time_utc=open_utc,
                close_time_utc=close_utc,
                open=o,
                high=h,
                low=l,
                close=c,
                volume=vol,
                currency=instrument.currency,
                adjustment_policy=adjustment,
                provider_id=self.PROVIDER_ID,
                retrieved_at_utc=retrieved_at,
                is_complete=is_complete,
            )
            candles.append(candle)
            if is_complete:
                # Preserve exchange-local date index expected by downstream settlement & chart rendering
                valid_index.append(pd.Timestamp(datetime.combine(date.fromisoformat(session_id), spec.regular_close, tzinfo=ex_tz)))
                valid_rows.append({"Open": o, "High": h, "Low": l, "Close": c, "Volume": vol if vol is not None else 0.0})

        norm_df = pd.DataFrame(valid_rows, index=pd.DatetimeIndex(valid_index)) if valid_rows else pd.DataFrame()
        return CanonicalSeries(
            instrument=instrument,
            timeframe=timeframe,
            adjustment_policy=adjustment,
            provider_id=self.PROVIDER_ID,
            retrieved_at_utc=retrieved_at,
            candles=tuple(candles),
            dataframe=norm_df,
        )


_DEFAULT_PROVIDER: Optional[MarketDataProvider] = None


def get_market_data_provider() -> MarketDataProvider:
    """Return the active market-data provider adapter (Yahoo Finance in current local/dev profile)."""
    global _DEFAULT_PROVIDER
    if _DEFAULT_PROVIDER is None:
        _DEFAULT_PROVIDER = YahooFinanceProvider()
    return _DEFAULT_PROVIDER
