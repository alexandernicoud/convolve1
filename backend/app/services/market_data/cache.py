"""Calendar-aware, thread-safe market-data cache with per-key in-flight deduplication.

- Cache identity accounts for: provider, canonical instrument, exchange, timeframe, adjustment policy,
  and start-date coverage.
- Failed or empty responses never overwrite a valid cached entry and are not cached as empty datasets.
- Private bot configuration and account-specific data are never stored in this cache.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Dict, Optional, Tuple

from app.services.market_data.calendars import (
    DEFAULT_PUBLICATION_BUFFER,
    calendar_supported,
    expected_latest_completed_period,
)
from app.services.market_data.contracts import CanonicalSeries, PriceAdjustmentPolicy, ResolvedInstrument

CacheKey = Tuple[str, str, str, str, str]  # (provider_id, canonical_id, exchange_code, timeframe, adjustment)


@dataclass
class _Entry:
    series: CanonicalSeries
    covered_from: date
    latest_session_id: Optional[str]
    stored_at_utc: datetime


class MarketDataCache:
    """In-memory shared OHLCV history cache with calendar-aware freshness and singleflight locking."""

    def __init__(self, max_entries: int = 256, min_recheck_seconds: int = 30) -> None:
        self._lock = threading.Lock()
        self._key_locks: Dict[CacheKey, threading.Lock] = {}
        self._entries: Dict[CacheKey, _Entry] = {}
        self._max_entries = max_entries
        self._min_recheck = timedelta(seconds=min_recheck_seconds)

    def _key_for(
        self,
        *,
        provider_id: str,
        instrument: ResolvedInstrument,
        timeframe: str,
        adjustment: PriceAdjustmentPolicy,
    ) -> CacheKey:
        return (
            provider_id,
            instrument.canonical_id,
            instrument.exchange_code or "UNKNOWN",
            timeframe,
            adjustment.value,
        )

    def _get_key_lock(self, key: CacheKey) -> threading.Lock:
        with self._lock:
            lk = self._key_locks.get(key)
            if lk is None:
                lk = threading.Lock()
                self._key_locks[key] = lk
            return lk

    def peek(
        self,
        *,
        provider_id: str,
        instrument: ResolvedInstrument,
        timeframe: str,
        adjustment: PriceAdjustmentPolicy,
    ) -> Optional[CanonicalSeries]:
        """Read-only peek for passive readiness checks without triggering any external fetch."""
        key = self._key_for(
            provider_id=provider_id,
            instrument=instrument,
            timeframe=timeframe,
            adjustment=adjustment,
        )
        with self._lock:
            entry = self._entries.get(key)
            return entry.series if entry else None

    def _is_fresh(
        self,
        entry: _Entry,
        *,
        instrument: ResolvedInstrument,
        timeframe: str,
        required_start: date,
        now_utc: datetime,
        publication_buffer: timedelta = DEFAULT_PUBLICATION_BUFFER,
    ) -> bool:
        if entry.covered_from > required_start:
            return False
        if not entry.latest_session_id:
            return False
        if not calendar_supported(instrument.calendar_id) or not instrument.calendar_id:
            return False
        expected_sched, _, _ = expected_latest_completed_period(
            instrument.calendar_id, timeframe, now_utc, publication_buffer
        )
        cached_date = date.fromisoformat(entry.latest_session_id)
        if timeframe == "1d":
            up_to_date = cached_date >= expected_sched.session_date
        elif timeframe == "1wk":
            up_to_date = cached_date.isocalendar()[:2] >= expected_sched.session_date.isocalendar()[:2]
        else:
            up_to_date = (cached_date.year, cached_date.month) >= (
                expected_sched.session_date.year,
                expected_sched.session_date.month,
            )
        if up_to_date:
            return True
        # Avoid hammering the upstream provider faster than min_recheck when awaiting publication.
        return (now_utc - entry.stored_at_utc) < self._min_recheck

    def get_or_fetch(
        self,
        *,
        provider_id: str,
        instrument: ResolvedInstrument,
        timeframe: str,
        adjustment: PriceAdjustmentPolicy,
        required_start: date,
        now_utc: datetime,
        fetcher: Callable[[date], CanonicalSeries],
        publication_buffer: timedelta = DEFAULT_PUBLICATION_BUFFER,
    ) -> Tuple[CanonicalSeries, bool]:
        """Return (CanonicalSeries, cache_hit). Concurrent callers for the same key share one fetch."""
        now = now_utc.replace(tzinfo=timezone.utc) if now_utc.tzinfo is None else now_utc.astimezone(timezone.utc)
        key = self._key_for(
            provider_id=provider_id,
            instrument=instrument,
            timeframe=timeframe,
            adjustment=adjustment,
        )
        with self._lock:
            existing = self._entries.get(key)
            if existing and self._is_fresh(
                existing,
                instrument=instrument,
                timeframe=timeframe,
                required_start=required_start,
                now_utc=now,
                publication_buffer=publication_buffer,
            ):
                return existing.series, True

        key_lock = self._get_key_lock(key)
        with key_lock:
            with self._lock:
                existing = self._entries.get(key)
                if existing and self._is_fresh(
                    existing,
                    instrument=instrument,
                    timeframe=timeframe,
                    required_start=required_start,
                    now_utc=now,
                    publication_buffer=publication_buffer,
                ):
                    return existing.series, True

            fetch_start = min(required_start, existing.covered_from) if existing else required_start
            series = fetcher(fetch_start)
            if series.candles:
                latest_complete = next((c.session_id for c in reversed(series.candles) if c.is_complete), None)
                entry = _Entry(
                    series=series,
                    covered_from=fetch_start,
                    latest_session_id=latest_complete,
                    stored_at_utc=now,
                )
                with self._lock:
                    if len(self._entries) >= self._max_entries and key not in self._entries:
                        oldest_key = min(self._entries, key=lambda k: self._entries[k].stored_at_utc)
                        self._entries.pop(oldest_key, None)
                    self._entries[key] = entry
            return series, False


_SHARED_CACHE = MarketDataCache()


def get_market_data_cache() -> MarketDataCache:
    return _SHARED_CACHE
