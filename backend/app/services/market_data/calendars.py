"""Exchange-aware market calendar service with holidays, early closes, DST, and weekly/monthly boundaries.

Does NOT substitute a global Monday-to-Friday calendar for unknown exchanges.
Unknown exchanges explicitly surface ``UnsupportedCalendarError`` / ``calendar_supported() == False``.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

DEFAULT_PUBLICATION_BUFFER = timedelta(minutes=20)


class UnsupportedCalendarError(ValueError):
    """Raised when an exchange does not have a supported authoritative calendar."""


@dataclass(frozen=True)
class ExchangeCalendarSpec:
    calendar_id: str  # ISO 10383 MIC
    exchange_name: str
    timezone_name: str
    regular_open: time
    regular_close: time
    early_close: Optional[time]
    country: str


@dataclass(frozen=True)
class SessionSchedule:
    calendar_id: str
    session_date: date
    open_utc: datetime
    close_utc: datetime
    is_early_close: bool


SUPPORTED_CALENDARS: Dict[str, ExchangeCalendarSpec] = {
    "XNYS": ExchangeCalendarSpec("XNYS", "New York Stock Exchange", "America/New_York", time(9, 30), time(16, 0), time(13, 0), "US"),
    "XNAS": ExchangeCalendarSpec("XNAS", "Nasdaq", "America/New_York", time(9, 30), time(16, 0), time(13, 0), "US"),
    "ARCX": ExchangeCalendarSpec("ARCX", "NYSE Arca", "America/New_York", time(9, 30), time(16, 0), time(13, 0), "US"),
    "BATS": ExchangeCalendarSpec("BATS", "Cboe BZX", "America/New_York", time(9, 30), time(16, 0), time(13, 0), "US"),
    "XTSE": ExchangeCalendarSpec("XTSE", "Toronto Stock Exchange", "America/Toronto", time(9, 30), time(16, 0), time(13, 0), "CA"),
    "XLON": ExchangeCalendarSpec("XLON", "London Stock Exchange", "Europe/London", time(8, 0), time(16, 30), time(12, 30), "GB"),
    "XSWX": ExchangeCalendarSpec("XSWX", "SIX Swiss Exchange", "Europe/Zurich", time(9, 0), time(17, 30), None, "CH"),
    "XPAR": ExchangeCalendarSpec("XPAR", "Euronext Paris", "Europe/Paris", time(9, 0), time(17, 30), time(14, 5), "FR"),
    "XETR": ExchangeCalendarSpec("XETR", "Deutsche Boerse XETRA", "Europe/Berlin", time(9, 0), time(17, 30), None, "DE"),
    "XAMS": ExchangeCalendarSpec("XAMS", "Euronext Amsterdam", "Europe/Amsterdam", time(9, 0), time(17, 30), time(14, 5), "NL"),
    "XTKS": ExchangeCalendarSpec("XTKS", "Tokyo Stock Exchange", "Asia/Tokyo", time(9, 0), time(15, 30), None, "JP"),
    "XHKG": ExchangeCalendarSpec("XHKG", "Hong Kong Stock Exchange", "Asia/Hong_Kong", time(9, 30), time(16, 0), time(12, 0), "HK"),
    "XASX": ExchangeCalendarSpec("XASX", "Australian Securities Exchange", "Australia/Sydney", time(10, 0), time(16, 0), time(14, 10), "AU"),
}

# Authoritative mapping from Yahoo Finance exchange codes -> ISO 10383 MIC calendar ids.
YAHOO_EXCHANGE_TO_CALENDAR: Dict[str, str] = {
    "NMS": "XNAS",
    "NGM": "XNAS",
    "NCM": "XNAS",
    "NAS": "XNAS",
    "NASDAQ": "XNAS",
    "NYQ": "XNYS",
    "NYSE": "XNYS",
    "ASE": "XNYS",
    "PCX": "ARCX",
    "ARCA": "ARCX",
    "BTS": "BATS",
    "BATS": "BATS",
    "TOR": "XTSE",
    "TSX": "XTSE",
    "LSE": "XLON",
    "LON": "XLON",
    "EBS": "XSWX",
    "SWX": "XSWX",
    "PAR": "XPAR",
    "GER": "XETR",
    "FRA": "XETR",
    "AMS": "XAMS",
    "JPX": "XTKS",
    "TYO": "XTKS",
    "HKG": "XHKG",
    "ASX": "XASX",
}


def calendar_supported(calendar_id: Optional[str]) -> bool:
    return bool(calendar_id and calendar_id.upper() in SUPPORTED_CALENDARS)


def get_calendar_spec(calendar_id: str) -> ExchangeCalendarSpec:
    key = (calendar_id or "").strip().upper()
    if key not in SUPPORTED_CALENDARS:
        raise UnsupportedCalendarError(f"Exchange calendar '{calendar_id}' is not supported")
    return SUPPORTED_CALENDARS[key]


def map_provider_exchange(provider_exchange: Optional[str]) -> Optional[str]:
    if not provider_exchange:
        return None
    raw = provider_exchange.strip().upper()
    if raw in SUPPORTED_CALENDARS:
        return raw
    return YAHOO_EXCHANGE_TO_CALENDAR.get(raw)


def _easter_sunday(year: int) -> date:
    """Anonymous Gregorian Easter algorithm."""
    a = year % 19
    b = year // 100
    c = year % 100
    d = b // 4
    e = b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i = c // 4
    k = c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = ((h + l - 7 * m + 114) % 31) + 1
    return date(year, month, day)


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    """n-th occurrence (1-indexed) of weekday (0=Mon..6=Sun) in month."""
    first = date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return first + timedelta(days=offset + 7 * (n - 1))


def _last_weekday(year: int, month: int, weekday: int) -> date:
    if month == 12:
        nxt = date(year + 1, 1, 1)
    else:
        nxt = date(year, month + 1, 1)
    last = nxt - timedelta(days=1)
    offset = (last.weekday() - weekday) % 7
    return last - timedelta(days=offset)


def _observed_us(d: date) -> date:
    if d.weekday() == 5:  # Saturday -> Friday
        return d - timedelta(days=1)
    if d.weekday() == 6:  # Sunday -> Monday
        return d + timedelta(days=1)
    return d


def _observed_next_monday(d: date) -> date:
    if d.weekday() == 5:
        return d + timedelta(days=2)
    if d.weekday() == 6:
        return d + timedelta(days=1)
    return d


def _holidays_and_early_closes(country: str, year: int) -> Tuple[set[date], set[date]]:
    """Return (full_holidays, early_close_dates) for supported exchange countries."""
    easter = _easter_sunday(year)
    good_friday = easter - timedelta(days=2)
    easter_monday = easter + timedelta(days=1)
    holidays: set[date] = set()
    early: set[date] = set()

    if country == "US":
        # NYSE / NASDAQ holiday schedule
        ny = _observed_us(date(year, 1, 1))
        if ny.year == year:
            holidays.add(ny)
        # If Jan 1 of next year is Saturday, Dec 31 of this year is NOT closed on NYSE (per NYSE Rule 7.2).
        holidays.add(_nth_weekday(year, 1, 0, 3))  # MLK Day
        holidays.add(_nth_weekday(year, 2, 0, 3))  # Presidents' Day
        holidays.add(good_friday)
        holidays.add(_last_weekday(year, 5, 0))  # Memorial Day
        if year >= 2022:
            holidays.add(_observed_us(date(year, 6, 19)))  # Juneteenth
        july4 = _observed_us(date(year, 7, 4))
        holidays.add(july4)
        holidays.add(_nth_weekday(year, 9, 0, 1))  # Labor Day
        thanksgiving = _nth_weekday(year, 11, 3, 4)  # 4th Thursday of Nov
        holidays.add(thanksgiving)
        holidays.add(_observed_us(date(year, 12, 25)))  # Christmas

        # Early closes (13:00 ET)
        day_after_tg = thanksgiving + timedelta(days=1)
        if day_after_tg.weekday() < 5 and day_after_tg not in holidays:
            early.add(day_after_tg)
        july3 = date(year, 7, 3)
        if july3.weekday() < 5 and july3 not in holidays and date(year, 7, 4).weekday() not in (5, 6):
            early.add(july3)
        xmas_eve = date(year, 12, 24)
        if xmas_eve.weekday() < 5 and xmas_eve not in holidays:
            early.add(xmas_eve)

    elif country == "CA":
        holidays.add(_observed_next_monday(date(year, 1, 1)))
        holidays.add(_nth_weekday(year, 2, 0, 3))  # Family Day
        holidays.add(good_friday)
        # Victoria Day: Monday preceding May 25
        may24 = date(year, 5, 24)
        holidays.add(may24 - timedelta(days=may24.weekday()))
        holidays.add(_observed_next_monday(date(year, 7, 1)))  # Canada Day
        holidays.add(_nth_weekday(year, 8, 0, 1))  # Civic Holiday
        holidays.add(_nth_weekday(year, 9, 0, 1))  # Labour Day
        holidays.add(_nth_weekday(year, 10, 0, 2))  # Thanksgiving
        xmas = date(year, 12, 25)
        boxing = date(year, 12, 26)
        if xmas.weekday() == 5:
            holidays.update({date(year, 12, 27), date(year, 12, 28)})
        elif xmas.weekday() == 6:
            holidays.update({date(year, 12, 26), date(year, 12, 27)})
        elif xmas.weekday() == 4:
            holidays.update({xmas, date(year, 12, 28)})
        else:
            holidays.update({xmas, boxing})
        xmas_eve = date(year, 12, 24)
        if xmas_eve.weekday() < 5 and xmas_eve not in holidays:
            early.add(xmas_eve)

    elif country == "GB":
        holidays.add(_observed_next_monday(date(year, 1, 1)))
        holidays.add(good_friday)
        holidays.add(easter_monday)
        holidays.add(_nth_weekday(year, 5, 0, 1))  # Early May Bank Holiday
        holidays.add(_last_weekday(year, 5, 0))  # Spring Bank Holiday
        holidays.add(_last_weekday(year, 8, 0))  # Summer Bank Holiday
        xmas = date(year, 12, 25)
        boxing = date(year, 12, 26)
        if xmas.weekday() == 5:
            holidays.update({date(year, 12, 27), date(year, 12, 28)})
        elif xmas.weekday() == 6:
            holidays.update({date(year, 12, 26), date(year, 12, 27)})
        elif xmas.weekday() == 4:
            holidays.update({xmas, date(year, 12, 28)})
        else:
            holidays.update({xmas, boxing})
        for d in (date(year, 12, 24), date(year, 12, 31)):
            if d.weekday() < 5 and d not in holidays:
                early.add(d)

    elif country == "CH":
        # SIX Swiss Exchange
        holidays.update(
            {
                date(year, 1, 1),
                date(year, 1, 2),
                good_friday,
                easter_monday,
                date(year, 5, 1),
                easter + timedelta(days=39),  # Ascension Day
                easter + timedelta(days=50),  # Whit Monday
                date(year, 8, 1),  # Swiss National Day
                date(year, 12, 24),
                date(year, 12, 25),
                date(year, 12, 26),
                date(year, 12, 31),
            }
        )

    elif country in ("FR", "NL"):
        # Euronext Paris / Amsterdam
        holidays.update(
            {
                date(year, 1, 1),
                good_friday,
                easter_monday,
                date(year, 5, 1),
                date(year, 12, 25),
                date(year, 12, 26),
            }
        )
        for d in (date(year, 12, 24), date(year, 12, 31)):
            if d.weekday() < 5 and d not in holidays:
                early.add(d)

    elif country == "DE":
        # XETRA
        holidays.update(
            {
                date(year, 1, 1),
                good_friday,
                easter_monday,
                date(year, 5, 1),
                date(year, 12, 24),
                date(year, 12, 25),
                date(year, 12, 26),
                date(year, 12, 31),
            }
        )

    elif country == "JP":
        # TSE core fixed / Monday holidays
        holidays.update(
            {
                date(year, 1, 1),
                date(year, 1, 2),
                date(year, 1, 3),
                _nth_weekday(year, 1, 0, 2),  # Coming of Age Day
                _observed_next_monday(date(year, 2, 11)),
                _observed_next_monday(date(year, 2, 23)),
                _observed_next_monday(date(year, 4, 29)),
                date(year, 5, 3),
                date(year, 5, 4),
                date(year, 5, 5),
                _nth_weekday(year, 7, 0, 3),
                _observed_next_monday(date(year, 8, 11)),
                _nth_weekday(year, 9, 0, 3),
                _nth_weekday(year, 10, 0, 2),
                _observed_next_monday(date(year, 11, 3)),
                _observed_next_monday(date(year, 11, 23)),
                date(year, 12, 31),
            }
        )

    elif country == "HK":
        holidays.update(
            {
                _observed_next_monday(date(year, 1, 1)),
                good_friday,
                easter_monday,
                _observed_next_monday(date(year, 5, 1)),
                _observed_next_monday(date(year, 7, 1)),
                _observed_next_monday(date(year, 10, 1)),
                _observed_next_monday(date(year, 12, 25)),
                _observed_next_monday(date(year, 12, 26)),
            }
        )
        for d in (date(year, 12, 24), date(year, 12, 31)):
            if d.weekday() < 5 and d not in holidays:
                early.add(d)

    elif country == "AU":
        holidays.update(
            {
                _observed_next_monday(date(year, 1, 1)),
                _observed_next_monday(date(year, 1, 26)),
                good_friday,
                easter_monday,
                date(year, 4, 25),
                _nth_weekday(year, 6, 0, 2),
                _observed_next_monday(date(year, 12, 25)),
                _observed_next_monday(date(year, 12, 26)),
            }
        )
        for d in (date(year, 12, 24), date(year, 12, 31)):
            if d.weekday() < 5 and d not in holidays:
                early.add(d)

    return holidays, early


_YEAR_CACHE: Dict[Tuple[str, int], Tuple[set[date], set[date]]] = {}


def _year_sets(country: str, year: int) -> Tuple[set[date], set[date]]:
    key = (country, year)
    cached = _YEAR_CACHE.get(key)
    if cached is None:
        cached = _holidays_and_early_closes(country, year)
        _YEAR_CACHE[key] = cached
    return cached


def is_trading_session(calendar_id: str, session_date: date) -> bool:
    spec = get_calendar_spec(calendar_id)
    if session_date.weekday() >= 5:
        return False
    holidays, _ = _year_sets(spec.country, session_date.year)
    return session_date not in holidays


def session_schedule(calendar_id: str, session_date: date) -> Optional[SessionSchedule]:
    """Return UTC open/close timestamps for a valid session, or None if the exchange is closed."""
    spec = get_calendar_spec(calendar_id)
    if not is_trading_session(calendar_id, session_date):
        return None
    _, early = _year_sets(spec.country, session_date.year)
    is_early = session_date in early and spec.early_close is not None
    close_local = spec.early_close if is_early and spec.early_close is not None else spec.regular_close
    tz = ZoneInfo(spec.timezone_name)
    open_utc = datetime.combine(session_date, spec.regular_open, tzinfo=tz).astimezone(timezone.utc)
    close_utc = datetime.combine(session_date, close_local, tzinfo=tz).astimezone(timezone.utc)
    return SessionSchedule(
        calendar_id=spec.calendar_id,
        session_date=session_date,
        open_utc=open_utc,
        close_utc=close_utc,
        is_early_close=is_early,
    )


def previous_session(calendar_id: str, ref_date: date) -> date:
    """Most recent valid trading session strictly before ``ref_date``."""
    get_calendar_spec(calendar_id)
    d = ref_date - timedelta(days=1)
    for _ in range(30):
        if is_trading_session(calendar_id, d):
            return d
        d -= timedelta(days=1)
    raise UnsupportedCalendarError(f"Could not locate previous session for {calendar_id} before {ref_date}")


def next_session(calendar_id: str, ref_date: date) -> date:
    """Earliest valid trading session strictly after ``ref_date``."""
    get_calendar_spec(calendar_id)
    d = ref_date + timedelta(days=1)
    for _ in range(30):
        if is_trading_session(calendar_id, d):
            return d
        d += timedelta(days=1)
    raise UnsupportedCalendarError(f"Could not locate next session for {calendar_id} after {ref_date}")


def sessions_in_range(calendar_id: str, start_date: date, end_date: date) -> List[date]:
    """All valid trading sessions in [start_date, end_date] inclusive."""
    get_calendar_spec(calendar_id)
    if end_date < start_date:
        return []
    out: List[date] = []
    d = start_date
    while d <= end_date:
        if is_trading_session(calendar_id, d):
            out.append(d)
        d += timedelta(days=1)
    return out


def completed_sessions(
    calendar_id: str,
    start_date: date,
    end_date: date,
    now_utc: datetime,
    publication_buffer: timedelta = DEFAULT_PUBLICATION_BUFFER,
) -> List[SessionSchedule]:
    """Completed trading sessions in [start_date, end_date] whose close + buffer <= now_utc."""
    now = now_utc.replace(tzinfo=timezone.utc) if now_utc.tzinfo is None else now_utc.astimezone(timezone.utc)
    out: List[SessionSchedule] = []
    for d in sessions_in_range(calendar_id, start_date, end_date):
        sched = session_schedule(calendar_id, d)
        if sched is not None and sched.close_utc + publication_buffer <= now:
            out.append(sched)
    return out


def _week_bounds(d: date) -> Tuple[date, date]:
    monday = d - timedelta(days=d.weekday())
    return monday, monday + timedelta(days=6)


def _month_bounds(d: date) -> Tuple[date, date]:
    first = d.replace(day=1)
    if d.month == 12:
        last = date(d.year + 1, 1, 1) - timedelta(days=1)
    else:
        last = date(d.year, d.month + 1, 1) - timedelta(days=1)
    return first, last


def period_close_schedule(
    calendar_id: str,
    anchor_date: date,
    timeframe: str,
) -> Optional[SessionSchedule]:
    """Final scheduled trading session for the daily/weekly/monthly period containing ``anchor_date``."""
    spec = get_calendar_spec(calendar_id)
    if timeframe == "1d":
        return session_schedule(spec.calendar_id, anchor_date)
    if timeframe == "1wk":
        start_d, end_d = _week_bounds(anchor_date)
    elif timeframe == "1mo":
        start_d, end_d = _month_bounds(anchor_date)
    else:
        return None
    sess = sessions_in_range(spec.calendar_id, start_d, end_d)
    if not sess:
        return None
    return session_schedule(spec.calendar_id, sess[-1])


def expected_latest_completed_period(
    calendar_id: str,
    timeframe: str,
    now_utc: datetime,
    publication_buffer: timedelta = DEFAULT_PUBLICATION_BUFFER,
) -> Tuple[SessionSchedule, Optional[datetime], str]:
    """Return (expected_completed_period_close_schedule, next_eligible_close_utc, market_phase).

    ``market_phase`` is one of:
    - ``"post_close_eligible"``: the latest session/period has closed and the publication buffer elapsed.
    - ``"awaiting_bar_completion"``: a session for today/current period is open or within its post-close buffer.
    - ``"market_closed"``: today is a weekend or exchange holiday (latest expected period is the prior completed one).
    """
    spec = get_calendar_spec(calendar_id)
    now = now_utc.replace(tzinfo=timezone.utc) if now_utc.tzinfo is None else now_utc.astimezone(timezone.utc)
    tz = ZoneInfo(spec.timezone_name)
    local_today = now.astimezone(tz).date()

    if timeframe == "1d":
        today_sched = session_schedule(spec.calendar_id, local_today)
        if today_sched is not None:
            if today_sched.close_utc + publication_buffer <= now:
                nxt = session_schedule(spec.calendar_id, next_session(spec.calendar_id, local_today))
                return today_sched, (nxt.close_utc + publication_buffer if nxt else None), "post_close_eligible"
            prev = session_schedule(spec.calendar_id, previous_session(spec.calendar_id, local_today))
            assert prev is not None
            return prev, today_sched.close_utc + publication_buffer, "awaiting_bar_completion"
        prev = session_schedule(spec.calendar_id, previous_session(spec.calendar_id, local_today))
        nxt = session_schedule(spec.calendar_id, next_session(spec.calendar_id, local_today))
        assert prev is not None
        return prev, (nxt.close_utc + publication_buffer if nxt else None), "market_closed"

    if timeframe == "1wk":
        cur_sched = period_close_schedule(spec.calendar_id, local_today, "1wk")
        if cur_sched is not None and cur_sched.close_utc + publication_buffer <= now:
            nxt_mon = _week_bounds(local_today)[0] + timedelta(days=7)
            nxt_sched = period_close_schedule(spec.calendar_id, nxt_mon, "1wk")
            return cur_sched, (nxt_sched.close_utc + publication_buffer if nxt_sched else None), "post_close_eligible"
        prev_mon = _week_bounds(local_today)[0] - timedelta(days=7)
        prev_sched = period_close_schedule(spec.calendar_id, prev_mon, "1wk")
        assert prev_sched is not None
        phase = "awaiting_bar_completion" if is_trading_session(spec.calendar_id, local_today) else "market_closed"
        return prev_sched, (cur_sched.close_utc + publication_buffer if cur_sched else None), phase

    if timeframe == "1mo":
        cur_sched = period_close_schedule(spec.calendar_id, local_today, "1mo")
        if cur_sched is not None and cur_sched.close_utc + publication_buffer <= now:
            nxt_anchor = _month_bounds(local_today)[1] + timedelta(days=1)
            nxt_sched = period_close_schedule(spec.calendar_id, nxt_anchor, "1mo")
            return cur_sched, (nxt_sched.close_utc + publication_buffer if nxt_sched else None), "post_close_eligible"
        prev_anchor = _month_bounds(local_today)[0] - timedelta(days=1)
        prev_sched = period_close_schedule(spec.calendar_id, prev_anchor, "1mo")
        assert prev_sched is not None
        phase = "awaiting_bar_completion" if is_trading_session(spec.calendar_id, local_today) else "market_closed"
        return prev_sched, (cur_sched.close_utc + publication_buffer if cur_sched else None), phase

    raise ValueError(f"Unsupported timeframe: {timeframe}")
