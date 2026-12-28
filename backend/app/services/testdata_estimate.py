"""Estimate eligible test-dataset charts from calendars, timeframe and label rules.

Quotes never download market history. The estimate is the number of unique
decision bars the generator can label: trading observations in the requested
window, after required lookback, minus observations that cannot complete the
future horizon. Unavailable calendars stay estimates, never exact counts.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from app.services.market_data.calendars import calendar_supported, is_trading_session

US_EQUITY_SUFFIXES = ("",)
FUTURES_SUFFIX = "=F"


def _int(value: Any, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _date(value: Any) -> Optional[date]:
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    raw = str(value or "").strip()[:10]
    if not raw:
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def _symbols(raw: Any) -> List[str]:
    if isinstance(raw, (list, tuple)):
        tokens = [str(s) for s in raw]
    else:
        tokens = str(raw or "").replace(";", ",").split(",")
    out: List[str] = []
    seen = set()
    for token in tokens:
        sym = token.strip().upper()
        if sym and sym not in seen:
            seen.add(sym)
            out.append(sym)
    return out or ["AAPL"]


def _calendar_for_symbol(symbol: str) -> Tuple[Optional[str], str]:
    """Return (calendar_id or None, method). Never invents an exchange for unknown instruments."""
    sym = symbol.upper()
    if sym.endswith(FUTURES_SUFFIX) or sym.endswith("=X"):
        return None, "weekday_sessions"
    # Cash equities and ETFs without a recorded exchange default to the US cash calendar
    # only as an estimate; the quote remains estimated until generation counts real bars.
    return "XNYS", "us_cash_calendar_estimate"


def _session_dates(calendar_id: Optional[str], start: date, end: date) -> List[date]:
    days: List[date] = []
    cursor = start
    while cursor <= end:
        if calendar_id and calendar_supported(calendar_id):
            if is_trading_session(calendar_id, cursor):
                days.append(cursor)
        elif cursor.weekday() < 5:
            days.append(cursor)
        cursor += timedelta(days=1)
    return days


def _bucket_count(sessions: Sequence[date], timeframe: str) -> int:
    tf = (timeframe or "1d").lower()
    if tf == "1d":
        return len(sessions)
    if tf == "1wk":
        return len({(d.isocalendar()[0], d.isocalendar()[1]) for d in sessions})
    if tf == "1mo":
        return len({(d.year, d.month) for d in sessions})
    return len(sessions)


def _lookback_days(span_unit: str, span_count: int) -> int:
    unit = str(span_unit or "months").lower()
    count = max(1, int(span_count or 1))
    if unit.startswith("day"):
        return count
    if unit.startswith("week"):
        return count * 7
    if unit.startswith("year"):
        return count * 365
    return count * 30


def estimate_testdata(params: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    p = dict(params or {})
    symbols = _symbols(p.get("symbols"))
    timeframe = str(p.get("timeframe") or "1d").lower()
    horizon = max(0, _int(p.get("future_horizon_bars"), 7))
    lookback = _lookback_days(str(p.get("span_unit") or "months"), _int(p.get("span_units_count"), 6))
    start = _date(p.get("test_period_start"))
    end = _date(p.get("test_period_end"))
    requested_units = max(1, _int(p.get("period_length_units"), 30))
    end_offset = max(0, _int(p.get("end_offset_units"), 0))
    today = datetime.now(timezone.utc).date()

    if start is None or end is None or start >= end:
        # Reconstruct a calendar window from the generator's --x step count.
        end = today - timedelta(days=end_offset if timeframe == "1d" else end_offset * (7 if timeframe == "1wk" else 30))
        if timeframe == "1wk":
            start = end - timedelta(days=requested_units * 7)
        elif timeframe == "1mo":
            start = end - timedelta(days=requested_units * 30)
        else:
            start = end - timedelta(days=requested_units)
        reconstructed = True
    else:
        reconstructed = False

    per_symbol: List[Dict[str, Any]] = []
    total = 0
    methods = set()
    for symbol in symbols:
        calendar_id, method = _calendar_for_symbol(symbol)
        methods.add(method)
        sessions = _session_dates(calendar_id, start, end)
        observations = _bucket_count(sessions, timeframe)
        # Lookback is downloaded before the window; charts still need that history to exist.
        # Horizon labels need future bars after the decision bar.
        future_cutoff = end
        incomplete_horizon = 0
        if horizon > 0:
            # Sessions after the window that can complete labels.
            after = _session_dates(calendar_id, end + timedelta(days=1), today)
            missing_future = max(0, horizon - _bucket_count(after, timeframe))
            incomplete_horizon = min(observations, missing_future)
        eligible = max(0, observations - incomplete_horizon)
        per_symbol.append(
            {
                "symbol": symbol,
                "calendar_id": calendar_id,
                "method": method,
                "observations": observations,
                "incomplete_horizon": incomplete_horizon,
                "eligible_charts": eligible,
                "lookback_days": lookback,
            }
        )
        total += eligible
        del future_cutoff

    charts = max(1, total)
    return {
        "charts": charts,
        "estimated_images": charts,
        "symbols": len(symbols),
        "timeframe": timeframe,
        "horizon_bars": horizon,
        "lookback_days": lookback,
        "window_start": start.isoformat(),
        "window_end": end.isoformat(),
        "requested_period_units": requested_units,
        "reconstructed_window": reconstructed,
        "kind": "estimated",
        "per_symbol": per_symbol,
        "methods": sorted(methods),
        "note": (
            "Estimated eligible trading observations after lookback and horizon rules. "
            "The generated image count is known only after the run finishes."
        ),
    }
