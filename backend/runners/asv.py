"""Annualised Signal Value (ASV) — economic checkpoint-selection metric (asv_v1).

ASV is evaluation-only. Training continues to minimise binary cross-entropy.

Definition (asv_v1)
    For each validation observation with predicted P(label=1) ≥ threshold, take the sample's
    historical ``outcome.gross_return`` (decimal), subtract a constant round-trip transaction
    cost, and sum those net returns. Divide by the validation observation duration in years.

    ASV = ASF × NSE
    where ASF = n_positive / duration_years, NSE = sum(net) / n_positive (undefined if n=0).

Costs
    Simplified constant round-trip approximation (not the Backtester's fill-level simulation):
        round_trip_frac = 2 × (commission_pct + slippage_pct) / 100
    matching Backtester defaults of commission and slippage *per side*, without double-counting.
    Documented distinctly from portfolio execution costs.

Annualisation
    Inclusive calendar span between the earliest and latest validation *decision* timestamps,
    divided by 365.25 (Gregorian mean year). Shared across symbols — the denominator is not
    multiplied by the number of symbols. Training period is never used.

Zero positive predictions with a valid duration → ASV = 0, ASF = 0, NSE undefined.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from runners import sample_manifest as sm

METRIC_DEFINITION_VERSION = "asv_v1"
ANNUALISATION_CONVENTION = "inclusive_calendar_span_days / 365.25"
MEAN_YEAR_DAYS = 365.25
# Backtester defaults (SimulationConfig): percentages per side.
DEFAULT_COMMISSION_PCT = 0.1
DEFAULT_SLIPPAGE_PCT = 0.05
SHORT_PERIOD_YEARS = 0.25  # warn below ~3 calendar months
COST_MODEL = "constant_round_trip_per_side_pct"


class AsvError(ValueError):
    pass


def round_trip_cost_fraction(commission_pct: float, slippage_pct: float) -> float:
    """Decimal return deducted per positive signal (entry + exit, both sides)."""
    if commission_pct < 0 or slippage_pct < 0:
        raise AsvError("Commission and slippage percentages must be ≥ 0")
    return 2.0 * (float(commission_pct) + float(slippage_pct)) / 100.0


def _parse_ts(value: Any) -> Optional[datetime]:
    if value is None:
        return None
    text = sm._date(value) if not isinstance(value, datetime) else None  # noqa: SLF001
    if isinstance(value, datetime):
        dt = value
    else:
        raw = str(value).strip()
        if not raw:
            return None
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            day = text or raw[:10]
            try:
                dt = datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=timezone.utc)
            except ValueError:
                return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def observation_duration_years(decision_timestamps: Sequence[Optional[datetime]]) -> Tuple[Optional[float], Dict[str, Any]]:
    """Inclusive calendar span in years; None when the period is invalid."""
    dated = [t for t in decision_timestamps if t is not None]
    meta: Dict[str, Any] = {
        "annualisation_convention": ANNUALISATION_CONVENTION,
        "mean_year_days": MEAN_YEAR_DAYS,
        "n_dated": len(dated),
        "n_missing_timestamps": len(decision_timestamps) - len(dated),
    }
    if len(dated) < 1:
        meta["reason"] = "No validation decision timestamps."
        return None, meta
    first, last = min(dated), max(dated)
    meta["first_decision"] = first.date().isoformat()
    meta["last_decision"] = last.date().isoformat()
    span_days = (last.date() - first.date()).days + 1  # inclusive
    meta["inclusive_calendar_days"] = span_days
    if span_days <= 0:
        meta["reason"] = "Validation observation period has non-positive duration."
        return None, meta
    years = span_days / MEAN_YEAR_DAYS
    meta["duration_years"] = years
    if years < SHORT_PERIOD_YEARS:
        meta["short_period_warning"] = (
            f"Validation observation period is only {span_days} inclusive calendar day(s) "
            f"({years:.3f} years); annualised figures are unstable."
        )
    return years, meta


@dataclass
class OutcomePanel:
    """Aligned validation outcomes in the same order as validation paths / probabilities."""

    sample_ids: List[str]
    gross_returns: np.ndarray  # float64, NaN where missing
    exit_reasons: List[Optional[str]]
    decision_timestamps: List[Optional[datetime]]
    symbols: List[Optional[str]]
    source: str
    warnings: List[str]
    duration_years: Optional[float]
    duration_meta: Dict[str, Any]
    coverage: Dict[str, Any]

    @property
    def n(self) -> int:
        return len(self.sample_ids)

    def eligible(self) -> Tuple[bool, str]:
        if self.n == 0:
            return False, "Validation set is empty."
        if self.duration_years is None or not (self.duration_years > 0):
            return False, self.duration_meta.get("reason") or "Invalid validation observation period."
        missing = int(np.isnan(self.gross_returns).sum())
        if missing:
            return False, f"{missing} validation sample(s) lack reliable outcome.gross_return."
        return True, "ASV-eligible outcome panel."


def load_outcome_panel(
    sample_ids: Sequence[str],
    images_dir: str,
) -> OutcomePanel:
    """Load provenance outcomes aligned exactly to ``sample_ids`` (validation path basenames)."""
    rows = sm.load_provenance_samples(images_dir)
    by_id: Dict[str, Dict[str, Any]] = {}
    dupes: List[str] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        sid = str(row.get("image_id") or "")
        if not sid:
            continue
        if sid in by_id:
            dupes.append(sid)
            continue
        by_id[sid] = row
    warnings: List[str] = []
    if dupes:
        raise AsvError(
            f"Duplicated sample-to-outcome mappings in provenance for {len(set(dupes))} id(s); "
            "ASV refuses ambiguous alignments."
        )
    if not by_id:
        raise AsvError("No samples.jsonl provenance for the validation dataset; ASV is unavailable.")

    gross = np.full(len(sample_ids), np.nan, dtype=np.float64)
    exits: List[Optional[str]] = []
    decisions: List[Optional[datetime]] = []
    symbols: List[Optional[str]] = []
    missing_ids: List[str] = []
    for i, sid in enumerate(sample_ids):
        row = by_id.get(str(sid))
        if row is None:
            missing_ids.append(str(sid))
            exits.append(None)
            decisions.append(None)
            symbols.append(None)
            continue
        oc = row.get("outcome") if isinstance(row.get("outcome"), dict) else {}
        gr = oc.get("gross_return")
        if gr is None:
            gr = row.get("gross_return")
        try:
            if gr is not None:
                gross[i] = float(gr)
                if not math.isfinite(gross[i]):
                    gross[i] = np.nan
        except (TypeError, ValueError):
            gross[i] = np.nan
        exits.append(oc.get("exit_reason") or row.get("exit_reason"))
        decisions.append(_parse_ts(row.get("decision_ts") or row.get("observation_end") or oc.get("decision_ts")))
        symbols.append(str(row.get("symbol")) if row.get("symbol") else None)

    if missing_ids:
        raise AsvError(
            f"{len(missing_ids)} validation sample id(s) have no provenance outcome record "
            f"(e.g. {missing_ids[0]})."
        )

    years, duration_meta = observation_duration_years(decisions)
    if duration_meta.get("short_period_warning"):
        warnings.append(duration_meta["short_period_warning"])

    coverage = _symbol_coverage(symbols, decisions, years)
    warnings.extend(coverage.get("warnings") or [])

    return OutcomePanel(
        sample_ids=list(sample_ids),
        gross_returns=gross,
        exit_reasons=exits,
        decision_timestamps=decisions,
        symbols=symbols,
        source="provenance.samples.jsonl:outcome.gross_return",
        warnings=warnings,
        duration_years=years,
        duration_meta=duration_meta,
        coverage=coverage,
    )


def _symbol_coverage(
    symbols: Sequence[Optional[str]],
    decisions: Sequence[Optional[datetime]],
    common_years: Optional[float],
) -> Dict[str, Any]:
    by_sym: Dict[str, List[datetime]] = {}
    for sym, ts in zip(symbols, decisions):
        if not sym or ts is None:
            continue
        by_sym.setdefault(sym, []).append(ts)
    warnings: List[str] = []
    per: Dict[str, Any] = {}
    for sym, stamps in sorted(by_sym.items()):
        y, meta = observation_duration_years(stamps)
        per[sym] = {
            "n": len(stamps),
            "first": meta.get("first_decision"),
            "last": meta.get("last_decision"),
            "duration_years": y,
        }
        if common_years and y is not None and y < 0.5 * common_years:
            warnings.append(
                f"Symbol {sym} covers only {y:.3f} years vs common validation period {common_years:.3f} years."
            )
    if len(by_sym) > 1 and warnings:
        warnings.insert(0, "Validation symbols have materially unequal chronological coverage.")
    return {"symbols": per, "warnings": warnings, "n_symbols": len(by_sym)}


def evaluate_signals(
    probabilities: np.ndarray,
    panel: OutcomePanel,
    *,
    threshold: float,
    commission_pct: float = DEFAULT_COMMISSION_PCT,
    slippage_pct: float = DEFAULT_SLIPPAGE_PCT,
) -> Dict[str, Any]:
    """Vectorised ASV and supporting metrics for one probability vector."""
    ok, reason = panel.eligible()
    if not ok:
        return {
            "status": "unavailable",
            "reason": reason,
            "metric_definition_version": METRIC_DEFINITION_VERSION,
            "val_asv": None,
        }
    probs = np.asarray(probabilities, dtype=np.float64).ravel()
    if probs.shape[0] != panel.n:
        return {
            "status": "unavailable",
            "reason": f"Probability count {probs.shape[0]} does not match validation panel {panel.n}.",
            "metric_definition_version": METRIC_DEFINITION_VERSION,
            "val_asv": None,
        }
    if np.any(~np.isfinite(probs)):
        return {
            "status": "unavailable",
            "reason": "Non-finite validation probabilities; ASV not computed.",
            "metric_definition_version": METRIC_DEFINITION_VERSION,
            "val_asv": None,
        }

    thr = float(threshold)
    rt = round_trip_cost_fraction(commission_pct, slippage_pct)
    years = float(panel.duration_years)  # type: ignore[arg-type]
    positive = probs >= thr
    n_pos = int(positive.sum())
    gross_selected = panel.gross_returns[positive]
    net_selected = gross_selected - rt
    gross_sum = float(gross_selected.sum()) if n_pos else 0.0
    net_sum = float(net_selected.sum()) if n_pos else 0.0
    cost_sum = float(n_pos * rt)
    asv = net_sum / years
    asf = n_pos / years
    nse = (net_sum / n_pos) if n_pos else None

    econ_pos = int((net_selected > 0).sum()) if n_pos else 0
    econ_neg = int((net_selected < 0).sum()) if n_pos else 0
    econ_flat = int((net_selected == 0).sum()) if n_pos else 0

    reasons = [panel.exit_reasons[i] for i, flag in enumerate(positive) if flag]
    tp_n = sum(1 for r in reasons if r == "tp")
    sl_n = sum(1 for r in reasons if r == "sl")
    to_n = sum(1 for r in reasons if r == "timeout")
    other_n = n_pos - tp_n - sl_n - to_n

    return {
        "status": "ok",
        "metric_definition_version": METRIC_DEFINITION_VERSION,
        "annualisation_convention": ANNUALISATION_CONVENTION,
        "cost_model": COST_MODEL,
        "cost_model_note": (
            "Constant round-trip cost = 2 × (commission_pct + slippage_pct) / 100 deducted from "
            "each signal's gross_return. This is not the Backtester's fill-level execution model."
        ),
        "commission_pct_per_side": float(commission_pct),
        "slippage_pct_per_side": float(slippage_pct),
        "round_trip_cost_fraction": rt,
        "prediction_threshold": thr,
        "validation_duration_years": years,
        "validation_observation": {
            "first_decision": panel.duration_meta.get("first_decision"),
            "last_decision": panel.duration_meta.get("last_decision"),
            "inclusive_calendar_days": panel.duration_meta.get("inclusive_calendar_days"),
        },
        "outcome_data_source": panel.source,
        "n_validation": panel.n,
        "val_asv": asv,
        "val_asv_gross": gross_sum / years,
        "val_signal_return_gross": gross_sum,
        "val_signal_return_net": net_sum,
        "val_signal_costs": cost_sum,
        "val_positive_signals": n_pos,
        "val_econ_positive_signals": econ_pos,
        "val_econ_negative_signals": econ_neg,
        "val_econ_breakeven_signals": econ_flat,
        "val_signal_tp": tp_n,
        "val_signal_sl": sl_n,
        "val_signal_timeout": to_n,
        "val_signal_other_exit": other_n,
        "val_asf": asf,
        "val_nse": nse,
        "warnings": list(panel.warnings),
        "symbol_coverage": panel.coverage,
    }


def unconditional_baseline(
    panel: OutcomePanel,
    *,
    commission_pct: float = DEFAULT_COMMISSION_PCT,
    slippage_pct: float = DEFAULT_SLIPPAGE_PCT,
) -> Dict[str, Any]:
    """ASV if every validation observation received a positive signal."""
    probs = np.ones(panel.n, dtype=np.float64)
    out = evaluate_signals(probs, panel, threshold=0.0, commission_pct=commission_pct, slippage_pct=slippage_pct)
    if out.get("status") != "ok":
        return out
    return {
        **out,
        "baseline": "unconditional_all_positive",
        "unconditional_asv": out["val_asv"],
        "unconditional_asf": out["val_asf"],
        "unconditional_nse": out["val_nse"],
        "unconditional_signal_return_net": out["val_signal_return_net"],
    }


def epoch_log_fields(result: Dict[str, Any]) -> Dict[str, Any]:
    """Flatten ASV result into per-epoch history keys (None when unavailable)."""
    if result.get("status") != "ok":
        return {
            "val_asv": None,
            "val_asv_gross": None,
            "val_signal_return_gross": None,
            "val_signal_return_net": None,
            "val_signal_costs": None,
            "val_positive_signals": None,
            "val_econ_positive_signals": None,
            "val_econ_negative_signals": None,
            "val_econ_breakeven_signals": None,
            "val_signal_tp": None,
            "val_signal_sl": None,
            "val_signal_timeout": None,
            "val_asf": None,
            "val_nse": None,
            "val_incremental_asv": None,
        }
    return {
        "val_asv": result["val_asv"],
        "val_asv_gross": result["val_asv_gross"],
        "val_signal_return_gross": result["val_signal_return_gross"],
        "val_signal_return_net": result["val_signal_return_net"],
        "val_signal_costs": result["val_signal_costs"],
        "val_positive_signals": result["val_positive_signals"],
        "val_econ_positive_signals": result["val_econ_positive_signals"],
        "val_econ_negative_signals": result["val_econ_negative_signals"],
        "val_econ_breakeven_signals": result["val_econ_breakeven_signals"],
        "val_signal_tp": result["val_signal_tp"],
        "val_signal_sl": result["val_signal_sl"],
        "val_signal_timeout": result["val_signal_timeout"],
        "val_asf": result["val_asf"],
        "val_nse": result["val_nse"],
        "val_incremental_asv": result.get("val_incremental_asv"),
    }


def attach_incremental(model_result: Dict[str, Any], baseline: Dict[str, Any]) -> Dict[str, Any]:
    if model_result.get("status") != "ok" or baseline.get("status") != "ok":
        model_result = {**model_result, "val_incremental_asv": None, "unconditional_asv": baseline.get("unconditional_asv")}
        return model_result
    inc = float(model_result["val_asv"]) - float(baseline["unconditional_asv"])
    return {
        **model_result,
        "unconditional_asv": baseline["unconditional_asv"],
        "val_incremental_asv": inc,
        "incremental_asv_note": (
            "Incremental ASV = model ASV − unconditional ASV. Diagnostic only; not a significance "
            "test and not portfolio profitability."
        ),
    }


def resolve_costs(config: Optional[Dict[str, Any]]) -> Dict[str, float]:
    raw = dict(config or {})
    c = DEFAULT_COMMISSION_PCT if raw.get("commission_pct") is None else float(raw["commission_pct"])
    s = DEFAULT_SLIPPAGE_PCT if raw.get("slippage_pct") is None else float(raw["slippage_pct"])
    if not (0 <= c <= 10 and 0 <= s <= 10):
        raise AsvError("commission_pct and slippage_pct must be between 0 and 10 (percent per side)")
    return {
        "commission_pct": c,
        "slippage_pct": s,
        "round_trip_cost_fraction": round_trip_cost_fraction(c, s),
    }
