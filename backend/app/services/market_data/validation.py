"""Structural, missing-session, and calendar-relative freshness validation for canonical OHLCV candles.

Never forward-fills, interpolates, or fabricates missing OHLC observations.
Exact duplicate rows are deduplicated with an explicit diagnostic; conflicting duplicates are rejected.
"""

from __future__ import annotations

import math
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional, Sequence, Tuple

from app.services.market_data.calendars import (
    DEFAULT_PUBLICATION_BUFFER,
    calendar_supported,
    expected_latest_completed_period,
    sessions_in_range,
)
from app.services.market_data.contracts import (
    SUPPORTED_TIMEFRAMES,
    CanonicalCandle,
    DataValidationResult,
    ExecutionState,
    PriceAdjustmentPolicy,
    ResolvedInstrument,
)


def _finite_pos(v: Optional[float]) -> bool:
    return v is not None and isinstance(v, (int, float)) and math.isfinite(v) and v > 0.0


def validate_candles(
    *,
    instrument: ResolvedInstrument,
    timeframe: str,
    candles: Sequence[CanonicalCandle],
    expected_adjustment: PriceAdjustmentPolicy,
    now_utc: datetime,
    min_bars: int = 2,
    visible_window_start: Optional[date] = None,
    publication_buffer: timedelta = DEFAULT_PUBLICATION_BUFFER,
) -> Tuple[Tuple[CanonicalCandle, ...], DataValidationResult]:
    """Validate structural integrity, exact vs conflicting duplicates, missing sessions, and freshness."""
    errors: List[str] = []
    warnings: List[str] = []

    if timeframe not in SUPPORTED_TIMEFRAMES:
        return (), DataValidationResult(
            ok=False,
            state=ExecutionState.UNSUPPORTED_TIMEFRAME,
            errors=(f"Timeframe '{timeframe}' is not supported.",),
        )

    if instrument.resolution_status == "unsupported_calendar" or not calendar_supported(instrument.calendar_id):
        return (), DataValidationResult(
            ok=False,
            state=ExecutionState.UNSUPPORTED_CALENDAR,
            errors=(f"Exchange calendar for {instrument.symbol} ({instrument.exchange_code or 'unknown'}) is not supported.",),
        )

    if instrument.resolution_status != "resolved" or not instrument.calendar_id:
        return (), DataValidationResult(
            ok=False,
            state=ExecutionState.UNSUPPORTED_INSTRUMENT,
            errors=(f"Instrument {instrument.symbol} could not be resolved to an authoritative exchange and timezone.",),
        )

    if not candles:
        return (), DataValidationResult(
            ok=False,
            state=ExecutionState.MISSING_MARKET_DATA,
            errors=(f"Provider returned no candles for {instrument.symbol}.",),
        )

    # 1. Structural & duplicate checks (deduplicate exact duplicates; reject conflicting duplicates)
    by_session: Dict[str, CanonicalCandle] = {}
    ordered_sessions: List[str] = []
    dedup_exact = 0
    prev_close: Optional[datetime] = None

    for c in candles:
        if c.adjustment_policy != expected_adjustment:
            errors.append(
                f"Candle {c.session_id} used adjustment policy '{c.adjustment_policy.value}', expected '{expected_adjustment.value}'."
            )
            continue
        if not (_finite_pos(c.open) and _finite_pos(c.high) and _finite_pos(c.low) and _finite_pos(c.close)):
            errors.append(f"Candle {c.session_id} has missing, non-finite, or non-positive OHLC prices.")
            continue
        if c.high < max(c.open, c.close) - 1e-9:
            errors.append(f"Candle {c.session_id} has High ({c.high}) below Open/Close ({c.open}/{c.close}).")
            continue
        if c.low > min(c.open, c.close) + 1e-9:
            errors.append(f"Candle {c.session_id} has Low ({c.low}) above Open/Close ({c.open}/{c.close}).")
            continue
        if c.high < c.low - 1e-9:
            errors.append(f"Candle {c.session_id} has High ({c.high}) below Low ({c.low}).")
            continue
        if c.volume is not None and (not math.isfinite(c.volume) or c.volume < 0):
            errors.append(f"Candle {c.session_id} has invalid volume ({c.volume}).")
            continue

        existing = by_session.get(c.session_id)
        if existing is not None:
            same = (
                abs(existing.open - c.open) <= 1e-9
                and abs(existing.high - c.high) <= 1e-9
                and abs(existing.low - c.low) <= 1e-9
                and abs(existing.close - c.close) <= 1e-9
            )
            if same:
                dedup_exact += 1
                continue
            errors.append(f"Conflicting duplicate candles received for session {c.session_id}.")
            continue

        if prev_close is not None and c.close_time_utc < prev_close:
            errors.append(f"Candles are not in chronological order near session {c.session_id}.")
            continue

        by_session[c.session_id] = c
        ordered_sessions.append(c.session_id)
        prev_close = c.close_time_utc

    if errors:
        return (), DataValidationResult(
            ok=False,
            state=ExecutionState.INVALID_MARKET_DATA,
            errors=tuple(errors[:10]),
            deduplicated_exact_count=dedup_exact,
        )

    if dedup_exact > 0:
        warnings.append(f"Removed {dedup_exact} exact duplicate candle(s).")

    # Keep only completed candles for inference / settlement
    completed = tuple(by_session[s] for s in ordered_sessions if by_session[s].is_complete)
    if len(completed) < min_bars:
        return completed, DataValidationResult(
            ok=False,
            state=ExecutionState.INSUFFICIENT_HISTORY,
            errors=(f"Only {len(completed)} completed {timeframe} candle(s) available; at least {min_bars} required.",),
            warnings=tuple(warnings),
            deduplicated_exact_count=dedup_exact,
        )

    # 2. Calendar-relative freshness check
    expected_sched, next_eligible_utc, market_phase = expected_latest_completed_period(
        instrument.calendar_id, timeframe, now_utc, publication_buffer
    )
    expected_session_id = expected_sched.session_date.isoformat()
    latest = completed[-1]
    latest_date = date.fromisoformat(latest.session_id)

    # 3. Missing-session check inside visible daily window (strictly no forward-fill / fabrication)
    missing_sessions: List[str] = []
    if timeframe == "1d" and visible_window_start is not None:
        observed_dates = {date.fromisoformat(c.session_id) for c in completed}
        expected_window_sessions = sessions_in_range(
            instrument.calendar_id,
            max(visible_window_start, date.fromisoformat(completed[0].session_id)),
            latest_date,
        )
        for sess in expected_window_sessions:
            if sess not in observed_dates:
                missing_sessions.append(sess.isoformat())

    if missing_sessions:
        return completed, DataValidationResult(
            ok=False,
            state=ExecutionState.MISSING_MARKET_DATA,
            errors=(
                f"Missing {len(missing_sessions)} exchange trading session(s) in the visible chart window "
                f"(first missing: {missing_sessions[0]}). Missing bars are never forward-filled or fabricated.",
            ),
            warnings=tuple(warnings),
            deduplicated_exact_count=dedup_exact,
            missing_sessions=tuple(missing_sessions[:20]),
            expected_session_id=expected_session_id,
            latest_session_id=latest.session_id,
            next_eligible_close_utc=next_eligible_utc,
        )

    # Check if latest candle matches expected completed period
    if timeframe == "1d":
        is_current = latest_date >= expected_sched.session_date
    elif timeframe == "1wk":
        # Weekly provider timestamps may anchor on Monday or Friday of the same ISO week
        is_current = latest_date.isocalendar()[:2] >= expected_sched.session_date.isocalendar()[:2]
    else:  # 1mo
        is_current = (latest_date.year, latest_date.month) >= (
            expected_sched.session_date.year,
            expected_sched.session_date.month,
        )

    if not is_current:
        # Distinguish awaiting recent provider publication vs genuinely stale history
        elapsed_since_close = now_utc - expected_sched.close_utc
        if elapsed_since_close <= timedelta(hours=6):
            state = ExecutionState.AWAITING_PROVIDER_PUBLICATION
            msg = (
                f"Expected completed candle {expected_session_id} is not yet published by {instrument.provider_id} "
                f"(latest available: {latest.session_id})."
            )
        else:
            state = ExecutionState.STALE_MARKET_DATA
            msg = (
                f"Latest available candle ({latest.session_id}) is older than the expected completed session "
                f"({expected_session_id})."
            )
        return completed, DataValidationResult(
            ok=False,
            state=state,
            errors=(msg,),
            warnings=tuple(warnings),
            deduplicated_exact_count=dedup_exact,
            expected_session_id=expected_session_id,
            latest_session_id=latest.session_id,
            next_eligible_close_utc=next_eligible_utc,
        )

    if market_phase == "market_closed":
        warnings.append("Exchange is currently closed; latest expected completed candle is current.")

    return completed, DataValidationResult(
        ok=True,
        state=ExecutionState.READY_FOR_INFERENCE,
        warnings=tuple(warnings),
        deduplicated_exact_count=dedup_exact,
        expected_session_id=expected_session_id,
        latest_session_id=latest.session_id,
        next_eligible_close_utc=next_eligible_utc,
    )
