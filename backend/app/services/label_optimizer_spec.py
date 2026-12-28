"""Configurable daily search for the labeling optimizer.

Methodology version 2 (label outcomes, 1/horizon sizing, stop-first fills, expiry booked
at 0% in the ranking model) is unchanged. This module decides which of those calculations
a new run actually executes, and it rejects a request rather than silently replacing it.

Pricing does not read this module. Credit quotes still assume the historical 25×25×200 grid.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any, Mapping, Optional

import numpy as np
import pandas as pd

ENGINE_VERSION = "2026-12-11.1"
METHODOLOGY_VERSION = 2
MAX_COMBINATIONS = 125_000
SPREAD_RATE = 0.0001  # 0.01% per round trip, fixed
START_CAPITAL = 100_000.0

# Legacy fixed search. Used only when a saved configuration is incomplete, and recorded
# as reconstructed rather than as a request that was applied.
LEGACY_TP_MIN = 0.005
LEGACY_TP_MAX = 0.40
LEGACY_TP_STEPS = 25
LEGACY_SL_MIN = 0.005
LEGACY_SL_MAX = 0.20
LEGACY_SL_STEPS = 25
LEGACY_HORIZON_MIN = 1
LEGACY_HORIZON_MAX = 200
LEGACY_FEE_PER_SIDE = 0.001
LEGACY_MIN_TRADES = 50

TP_SL_MAX_PCT = 50.0
STEP_MIN = 5
STEP_MAX = 80
HORIZON_MIN_ALLOWED = 1
HORIZON_MAX_ALLOWED = 500
FEE_MAX_PCT = 1.0
MIN_TRADES_MIN = 1
MIN_TRADES_MAX = 5000
AXIS_DECIMALS = 10

TRADE_COUNT = (
    "Counted trades are take-profit exits plus stop exits. "
    "A horizon expiry is not a counted trade."
)
TIE_BREAK = (
    "Among equal objective values, the recorded cell is the smallest take-profit, "
    "then the smallest stop-loss, then the shortest horizon. "
    "That order only identifies one cell. It is not a second objective."
)
SIZING = (
    "One new position at each bar's open, sized at 1/horizon of equity, compounded. "
    "Starting equity is 100,000. Average gross exposure stays near 1."
)
EXPIRY = "In the ranking model an expiry's barrier return is 0. The round-trip cost is still charged."
SAME_BAR = "SL_FIRST"
BOUNDARY = (
    "The ranking series is sliced through the research-end bar before the first-passage scan, "
    "so a later bar is not read. A window that would have needed those later bars expires inside "
    "the slice. That boundary treatment is the existing methodology and is unchanged."
)

OBJECTIVES: dict[str, dict[str, Any]] = {
    "max_cagr": {
        "column": "compounded_cagr_pct",
        "higher_is_better": True,
        "direction": "descending",
        "unit": "percent",
        "kind": "cagr",
        "short": "Compounded CAGR",
        "label": "Compounded CAGR of the label-payoff simulation",
        "definition": (
            "Compounded annual growth of label-payoff equity. Equity starts at 100,000 and each exit "
            "multiplies it by (1 + weight × barrier return − weight × round-trip cost), floored at 0. "
            "An expiry's barrier return is 0. Years are the calendar span divided by 365.25. "
            "This is not a mark-to-market portfolio return."
        ),
    },
    "max_sharpe": {
        "column": "sharpe_annual",
        "higher_is_better": True,
        "direction": "descending",
        "unit": "ratio",
        "kind": "sharpe",
        "short": "Trade-level Sharpe",
        "label": "Trade-level Sharpe, scaled by the square root of counted trades per calendar year",
        "definition": (
            "Mean of the weight-scaled net exit returns on take-profit and stop exits, divided by their "
            "sample standard deviation, times the square root of counted trades per calendar year. "
            "Expiries are excluded from the mean and the variance. "
            "This is not a Sharpe ratio of daily portfolio returns and it is not scaled by the square root of 252."
        ),
    },
    "max_winrate": {
        "column": "label1_ratio",
        "higher_is_better": True,
        "direction": "descending",
        "unit": "fraction",
        "kind": "win_rate",
        "short": "Take-profit share",
        "label": "Take-profit exits as a share of take-profit and stop exits",
        "definition": (
            "Take-profit exits divided by take-profit exits plus stop exits. "
            "Expiries are not in the numerator or the denominator. "
            "Zero is a measured share when there are counted exits that are all stops. "
            "It is not a share of every position opened."
        ),
    },
    "min_drawdown": {
        "column": "max_drawdown",
        "higher_is_better": False,
        "direction": "ascending",
        "unit": "fraction",
        "kind": "drawdown",
        "short": "Realised linear drawdown",
        "label": "Deepest drop of realised linear equity",
        "definition": (
            "The deepest drop of a linear equity path that starts at 1 and adds each weight-scaled net exit, "
            "floored at 0. The stored value is a positive fraction, capped at 1, and ranking minimises it. "
            "It is realised label-payoff equity, not a compounded mark-to-market portfolio drawdown. "
            "Open positions are not marked."
        ),
    },
}


class LabelOptimizerConfigError(ValueError):
    """A request that must not be started or silently rewritten."""


def round_trip_cost(fee_per_side: float) -> float:
    return 2.0 * float(fee_per_side) + SPREAD_RATE


def _linspace(lo: float, hi: float, steps: int) -> np.ndarray:
    return np.ascontiguousarray(np.linspace(float(lo), float(hi), int(steps)), dtype=np.float64)


def _distinct(values: np.ndarray) -> bool:
    rounded = np.round(values.astype(np.float64), decimals=AXIS_DECIMALS)
    return int(np.unique(rounded).size) == int(values.size)


def _finite_number(value: Any, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise LabelOptimizerConfigError(f"{name} must be a finite number.")
    number = float(value)
    if not np.isfinite(number):
        raise LabelOptimizerConfigError(f"{name} must be a finite number.")
    return number


def _int_in(value: Any, name: str, lo: int, hi: int) -> int:
    number = _finite_number(value, name)
    if not number.is_integer():
        raise LabelOptimizerConfigError(f"{name} must be a whole number.")
    whole = int(number)
    if whole < lo or whole > hi:
        raise LabelOptimizerConfigError(f"{name} must be between {lo} and {hi}.")
    return whole


@dataclass(frozen=True)
class EffectiveSearch:
    """What a run executes. `applied` is false only for a reconstructed legacy search."""

    applied: bool
    configuration_record: str
    objective_key: str
    column: str
    higher_is_better: bool
    direction: str
    unit: str
    kind: str
    short: str
    label: str
    definition: str
    fee_per_side: float
    spread: float
    round_trip: float
    min_trades: int
    apply_min_trades: bool
    timeframe: str
    tp_values: np.ndarray
    sl_values: np.ndarray
    horizon_values: np.ndarray
    requested: dict[str, Any]

    @property
    def combinations(self) -> int:
        return int(self.tp_values.size * self.sl_values.size * self.horizon_values.size)

    @property
    def engine_version(self) -> Optional[str]:
        return ENGINE_VERSION if self.applied else None

    def objective_public(self) -> dict[str, Any]:
        return {
            "key": self.column,
            "menu_key": self.objective_key,
            "label": self.label,
            "short": self.short,
            "direction": self.direction,
            "unit": self.unit,
            "kind": self.kind,
            "definition": self.definition,
            "tie_break": TIE_BREAK,
        }

    def annotate(self, frame: pd.DataFrame) -> pd.DataFrame:
        """Mark every simulated row. Does not drop rows and does not rewrite scores."""
        out = frame.copy()
        values = out[self.column].to_numpy(dtype=float)
        finite = np.isfinite(values)
        if self.apply_min_trades:
            enough = out["trades"].to_numpy(dtype=np.int64) >= int(self.min_trades)
        else:
            enough = np.ones(len(out), dtype=bool)
        status = np.full(len(out), "eligible", dtype=object)
        status[~finite] = "non_finite"
        status[finite & ~enough] = "below_min_trades"
        out["objective_value"] = values
        out["eligible"] = finite & enough
        out["eligibility"] = status
        return out

    def counts(self, frame: pd.DataFrame) -> dict[str, int]:
        values = frame[self.column].to_numpy(dtype=float) if self.column in frame.columns else np.array([])
        finite = int(np.isfinite(values).sum()) if values.size else 0
        if "eligible" in frame.columns:
            eligible = int(frame["eligible"].sum())
        elif self.apply_min_trades:
            eligible = int((np.isfinite(values) & (frame["trades"].to_numpy() >= self.min_trades)).sum())
        else:
            eligible = finite
        return {
            "requested": self.combinations if self.applied else int(self.requested.get("requested_combinations") or self.combinations),
            "simulated": int(len(frame)),
            "finite": finite,
            "eligible": eligible,
        }

    def ranking_record(self) -> dict[str, Any]:
        return {
            "objective_key": self.objective_key,
            "column": self.column,
            "direction": self.direction,
            "higher_is_better": self.higher_is_better,
            "tie_break": TIE_BREAK,
            "eligibility": {
                "applied": self.apply_min_trades,
                "min_trades": self.min_trades if self.apply_min_trades else None,
                "counted": TRADE_COUNT,
                "rule": (
                    "A cell is eligible when its objective is finite and its counted trades meet the minimum."
                    if self.apply_min_trades
                    else "No minimum-trade filter was applied. A cell was ranked when its objective was finite."
                ),
            },
        }


def _objective(key: str) -> dict[str, Any]:
    if key not in OBJECTIVES:
        raise LabelOptimizerConfigError(
            "Objective must be max_cagr, max_sharpe, max_winrate, or min_drawdown."
        )
    return OBJECTIVES[key]


def _axis_pair(min_pct: Any, max_pct: Any, steps: Any, name: str) -> np.ndarray:
    lo = _finite_number(min_pct, f"{name} minimum")
    hi = _finite_number(max_pct, f"{name} maximum")
    count = _int_in(steps, f"{name} steps", STEP_MIN, STEP_MAX)
    if not 0 < lo < hi <= TP_SL_MAX_PCT:
        raise LabelOptimizerConfigError(
            f"{name} bounds must be positive, at most {TP_SL_MAX_PCT:g}%, and the minimum must be below the maximum."
        )
    values = _linspace(lo / 100.0, hi / 100.0, count)
    if not _distinct(values):
        raise LabelOptimizerConfigError(
            f"These {name} bounds and the step count produce duplicate levels. "
            "Widen the range or use fewer steps. The range is not reduced automatically."
        )
    return values


def validate_request(raw: Mapping[str, Any]) -> EffectiveSearch:
    """Authoritative check. Raises instead of clamping."""
    timeframe = raw.get("timeframe")
    if timeframe != "1d":
        raise LabelOptimizerConfigError(
            "Only daily bars are supported. Weekly and monthly optimisation is not available, "
            "and a weekly or monthly selection is not run on daily bars."
        )
    try:
        start = date.fromisoformat(str(raw.get("start"))[:10])
        end = date.fromisoformat(str(raw.get("end"))[:10])
    except (TypeError, ValueError):
        raise LabelOptimizerConfigError("Start and end must be YYYY-MM-DD dates.")
    if start >= end:
        raise LabelOptimizerConfigError("Start date must be before end date.")

    symbol = str(raw.get("symbol") or "").strip().upper()
    if not symbol:
        raise LabelOptimizerConfigError("A symbol is required.")

    tp = _axis_pair(raw.get("tp_min_pct"), raw.get("tp_max_pct"), raw.get("grid_tp_steps"), "Take-profit")
    sl = _axis_pair(raw.get("sl_min_pct"), raw.get("sl_max_pct"), raw.get("grid_sl_steps"), "Stop-loss")
    h_min = _int_in(raw.get("horizon_min"), "Horizon minimum", HORIZON_MIN_ALLOWED, HORIZON_MAX_ALLOWED)
    h_max = _int_in(raw.get("horizon_max"), "Horizon maximum", HORIZON_MIN_ALLOWED, HORIZON_MAX_ALLOWED)
    if h_min > h_max:
        raise LabelOptimizerConfigError("Horizon minimum cannot exceed horizon maximum.")
    horizons = np.ascontiguousarray(np.arange(h_min, h_max + 1), dtype=np.int64)
    combinations = int(tp.size * sl.size * horizons.size)
    if combinations > MAX_COMBINATIONS:
        raise LabelOptimizerConfigError(
            f"This search has {combinations:,} combinations. The maximum is {MAX_COMBINATIONS:,}. "
            "Reduce the step counts or the horizon range. Resolution and ranges are not reduced automatically."
        )

    fee_pct = _finite_number(raw.get("fee_rate_pct"), "Fee rate")
    if fee_pct < 0 or fee_pct > FEE_MAX_PCT:
        raise LabelOptimizerConfigError(f"Fee rate must be between 0 and {FEE_MAX_PCT:g} percent per side.")
    fee = fee_pct / 100.0
    min_trades = _int_in(raw.get("min_trades"), "Minimum trades", MIN_TRADES_MIN, MIN_TRADES_MAX)
    meta = _objective(str(raw.get("objective") or ""))

    requested = {
        "symbol": symbol,
        "start": start.isoformat(),
        "end": end.isoformat(),
        "timeframe": "1d",
        "tp_min_pct": float(raw["tp_min_pct"]),
        "tp_max_pct": float(raw["tp_max_pct"]),
        "sl_min_pct": float(raw["sl_min_pct"]),
        "sl_max_pct": float(raw["sl_max_pct"]),
        "grid_tp_steps": int(tp.size),
        "grid_sl_steps": int(sl.size),
        "horizon_min": h_min,
        "horizon_max": h_max,
        "min_trades": min_trades,
        "fee_rate_pct": fee_pct,
        "objective": meta and str(raw.get("objective")),
        "selection_end": raw.get("selection_end") or None,
        "requested_combinations": combinations,
    }
    return _build(True, "recorded", str(raw.get("objective")), meta, fee, min_trades, True, tp, sl, horizons, requested)


def legacy_search(requested: Optional[Mapping[str, Any]] = None) -> EffectiveSearch:
    """The fixed daily CAGR search, with no minimum-trade filter. Not a new experiment."""
    meta = OBJECTIVES["max_cagr"]
    tp = _linspace(LEGACY_TP_MIN, LEGACY_TP_MAX, LEGACY_TP_STEPS)
    sl = _linspace(LEGACY_SL_MIN, LEGACY_SL_MAX, LEGACY_SL_STEPS)
    horizons = np.ascontiguousarray(np.arange(LEGACY_HORIZON_MIN, LEGACY_HORIZON_MAX + 1), dtype=np.int64)
    stored = dict(requested or {})
    stored.setdefault("requested_combinations", int(tp.size * sl.size * horizons.size))
    return _build(
        False, "reconstructed_legacy", "max_cagr", meta, LEGACY_FEE_PER_SIDE, LEGACY_MIN_TRADES,
        False, tp, sl, horizons, stored,
    )


def _build(applied, record, key, meta, fee, min_trades, apply_min, tp, sl, horizons, requested) -> EffectiveSearch:
    return EffectiveSearch(
        applied=applied,
        configuration_record=record,
        objective_key=key,
        column=meta["column"],
        higher_is_better=bool(meta["higher_is_better"]),
        direction=meta["direction"],
        unit=meta["unit"],
        kind=meta["kind"],
        short=meta["short"],
        label=meta["label"],
        definition=meta["definition"],
        fee_per_side=float(fee),
        spread=SPREAD_RATE,
        round_trip=round_trip_cost(fee),
        min_trades=int(min_trades),
        apply_min_trades=bool(apply_min),
        timeframe="1d",
        tp_values=tp,
        sl_values=sl,
        horizon_values=horizons,
        requested=requested,
    )


_COMPLETE = (
    "timeframe", "tp_min_pct", "tp_max_pct", "sl_min_pct", "sl_max_pct",
    "grid_tp_steps", "grid_sl_steps", "horizon_min", "horizon_max",
    "min_trades", "fee_rate_pct", "objective",
)


def resolve_saved_config(raw: Optional[Mapping[str, Any]]) -> EffectiveSearch:
    """A complete saved request is validated. An incomplete file stays on the legacy search."""
    cfg = dict(raw or {})
    if all(cfg.get(key) is not None for key in _COMPLETE):
        return validate_request(cfg)
    return legacy_search(cfg)


def resolve_research_end(index: pd.DatetimeIndex, selection_end: Optional[str]) -> dict[str, Any]:
    """Place the research cut. Never rank bars after a requested research end.

    A requested holdout that cannot be placed returns ``blocked`` or ``evaluation_unavailable``.
    It does not fall back to ranking the whole downloaded series.
    """
    n = len(index)
    if n == 0:
        return {"status": "blocked", "sel_end": None, "reason": "No daily bars were returned for this symbol and window."}
    if not selection_end:
        return {"status": "not_requested", "sel_end": n - 1, "reason": None}
    try:
        ts = pd.Timestamp(selection_end)
    except (TypeError, ValueError):
        return {
            "status": "blocked",
            "sel_end": None,
            "reason": "The requested research end is not a date. The downloaded bars were not ranked.",
        }
    if index.tz is not None and ts.tzinfo is None:
        ts = ts.tz_localize(index.tz)
    pos = int(index.searchsorted(ts, side="right")) - 1
    if pos < 1:
        return {
            "status": "blocked",
            "sel_end": None,
            "reason": (
                "The requested research end falls before the available daily bars, or leaves fewer than two research bars. "
                "Later bars were not ranked, and the run did not switch to a full-history search."
            ),
        }
    if pos >= n - 1:
        return {
            "status": "evaluation_unavailable",
            "sel_end": n - 1,
            "reason": (
                "No daily bar after the requested research end is available, so the reserved evaluation period was not constructed. "
                "Ranking used only bars on or before that date. The research end was not ignored."
            ),
        }
    return {"status": "reserved", "sel_end": pos, "reason": None}


def select_frame(frame: pd.DataFrame, spec: EffectiveSearch) -> pd.DataFrame:
    """Eligible rows in ranking order. Empty when nothing qualifies. Does not relax the threshold."""
    ranked = frame if "eligible" in frame.columns else spec.annotate(frame)
    eligible = ranked.loc[ranked["eligible"]]
    if eligible.empty:
        return eligible
    return eligible.sort_values(
        [spec.column, "tp_frac", "sl_frac", "horizon_days"],
        ascending=[not spec.higher_is_better, True, True, True],
        kind="mergesort",
    )


def json_ready(spec: EffectiveSearch, *, coverage: Mapping[str, Any], periods: Mapping[str, Any], counts: Mapping[str, Any], warnings: list[str]) -> dict[str, Any]:
    """Requested configuration beside the configuration that was executed."""
    return {
        "engine_version": spec.engine_version,
        "methodology_version": METHODOLOGY_VERSION,
        "configuration_record": spec.configuration_record,
        "requested": spec.requested,
        "effective": {
            "instrument": spec.requested.get("symbol"),
            "timeframe": "1d",
            "tp_values": [float(v) for v in spec.tp_values],
            "sl_values": [float(v) for v in spec.sl_values],
            "horizon_values": [int(v) for v in spec.horizon_values],
            "objective": spec.objective_public(),
            "ranking": spec.ranking_record(),
            "fee_per_side": spec.fee_per_side,
            "fee_per_side_pct": spec.fee_per_side * 100.0,
            "spread": spec.spread,
            "spread_pct": spec.spread * 100.0,
            "round_trip": spec.round_trip,
            "round_trip_pct": spec.round_trip * 100.0,
            "same_bar": SAME_BAR,
            "sizing": SIZING,
            "expiry": EXPIRY,
            "starting_equity": START_CAPITAL,
            "research_boundary": BOUNDARY,
            "counts": dict(counts),
            "coverage": dict(coverage),
            "periods": dict(periods),
            "warnings": warnings,
        },
    }
