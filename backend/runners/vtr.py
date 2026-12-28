"""Validation Trading Return (VTR) — capital-constrained portfolio checkpoint metric (vtr_v1).

VTR reuses ``backtest_engine.simulation.simulate`` and ``metrics.trading_metrics``. It is
evaluation-only; training still minimises BCE.

Definition (vtr_v1)
    total_return = final_equity / initial_equity − 1
    VTR = (final_equity / initial_equity)^(1 / Y) − 1

    Y = inclusive calendar days from the first to the last *portfolio equity* observation date
    on the simulated curve, divided by 365.25. Idle days with no trades remain in the span.
    This differs from ASV, which annualises over the validation *decision* timestamp span only.

Open positions at the end of the observation period are marked at the last available close and
reported as open (never force-closed as exits) — identical to ``price_sim_v2``.

Intentional differences from a full Backtester run
    - No leakage audit / training-side purge (validation already purged at split time).
    - No model reload or chart regeneration; probabilities come from the training validation pass.
    - Threshold is the Trainer prediction threshold (fixed), not a validation-locked search.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import pandas as pd

from runners.asv import MEAN_YEAR_DAYS, SHORT_PERIOD_YEARS, observation_duration_years

METRIC_DEFINITION_VERSION = "vtr_v1"
ANNUALISATION_CONVENTION = (
    "inclusive_calendar_span of the fixed portfolio observation window / 365.25; "
    "VTR = (final/initial)^(1/Y) - 1. The window is invariant across epochs "
    "(independent of which signals trade)."
)
ENGINE_METHODOLOGY = "price_sim_v2"


class VtrError(ValueError):
    pass


def _metric_value(m: Any) -> Optional[float]:
    if isinstance(m, dict):
        v = m.get("value")
        if v is None:
            return None
        try:
            f = float(v)
        except (TypeError, ValueError):
            return None
        return f if math.isfinite(f) else None
    if m is None:
        return None
    try:
        f = float(m)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


@dataclass
class VtrContext:
    """Static market data + sample alignment for per-epoch VTR (loaded once per run)."""

    sample_ids: List[str]
    symbols: List[str]
    decision_timestamps: List[pd.Timestamp]
    labels: List[Optional[int]]
    bars: Dict[str, pd.DataFrame]
    outcomes: Dict[str, Any]
    spec: Any
    sim_cfg: Any
    dataset_dir: str
    timeframe: str
    # Fixed portfolio observation window — same for every epoch and the unconditional baseline.
    observation_start: Optional[pd.Timestamp] = None
    observation_end: Optional[pd.Timestamp] = None
    observation_years: Optional[float] = None
    observation_meta: Dict[str, Any] = field(default_factory=dict)
    warnings: List[str] = field(default_factory=list)
    natural_stream: Dict[str, Any] = field(default_factory=dict)
    economic_readiness: Dict[str, Any] = field(default_factory=dict)
    decision_period_meta: Dict[str, Any] = field(default_factory=dict)

    @property
    def n(self) -> int:
        return len(self.sample_ids)


def load_vtr_context(
    sample_ids: Sequence[str],
    dataset_dir: str | Path,
    *,
    starting_capital: float = 10_000.0,
    position_size_pct: float = 10.0,
    max_exposure_pct: float = 100.0,
    max_concurrent_positions: int = 10,
    max_trades_per_day: Optional[int] = None,
    commission_pct: float = 0.1,
    slippage_pct: float = 0.05,
    drawdown_halt_pct: Optional[float] = None,
) -> VtrContext:
    """Load bars, OutcomeSpec and pre-resolved outcomes aligned to ``sample_ids``."""
    from app.services import dataset_provenance as dp
    from app.services import trade_outcomes as to
    from app.services.backtest_engine.simulation import SimConfig

    root = Path(dataset_dir)
    if (root / "images").is_dir():
        images = root / "images"
        ds_root = root
    elif root.name == "images":
        images = root
        ds_root = root.parent
    else:
        images = root
        ds_root = root

    meta = dp.load_provenance(ds_root) or dp.load_provenance(images)
    if not meta:
        raise VtrError("Validation dataset has no provenance; VTR requires stored OHLCV and outcomes.")

    from runners import validation_dataset as vds

    natural = vds.verify_natural_stream(ds_root)
    econ = vds.economic_readiness(ds_root, natural)
    if not natural.get("verified"):
        raise VtrError(natural.get("reason") or "Validation stream is not a verified natural chronological stream.")
    if not (econ.get("vtr") or {}).get("compatible"):
        raise VtrError((econ.get("vtr") or {}).get("reason") or "Validation dataset is not VTR-compatible.")

    oc = meta.get("outcome") if isinstance(meta.get("outcome"), dict) else {}
    try:
        spec = to.OutcomeSpec(
            horizon_bars=int(oc["horizon_bars"]),
            tp_frac=float(oc["tp_frac"]),
            sl_frac=float(oc["sl_frac"]),
            timeframe=str(oc.get("timeframe") or meta.get("timeframe") or "1d"),
        )
    except Exception as exc:  # noqa: BLE001
        raise VtrError(f"Cannot build outcome specification from provenance: {exc}") from exc

    rows = {str(s["image_id"]): s for s in (dp.load_samples(ds_root) or dp.load_samples(images) or []) if s.get("image_id")}
    if not rows:
        raise VtrError("No samples.jsonl records for VTR alignment.")

    warnings: List[str] = []
    symbols_out: List[str] = []
    decisions: List[pd.Timestamp] = []
    labels: List[Optional[int]] = []
    for sid in sample_ids:
        row = rows.get(str(sid))
        if row is None:
            raise VtrError(f"Validation sample {sid!r} has no provenance record for VTR.")
        sym = str(row.get("symbol") or "")
        if not sym:
            raise VtrError(f"Validation sample {sid!r} has no symbol.")
        dts = row.get("decision_ts") or row.get("observation_end")
        if not dts:
            raise VtrError(f"Validation sample {sid!r} has no decision timestamp.")
        ts = pd.Timestamp(dts)
        symbols_out.append(sym)
        decisions.append(ts)
        labels.append(int(row["label"]) if row.get("label") is not None else None)

    bars: Dict[str, pd.DataFrame] = {}
    for sym in sorted(set(symbols_out) | set(dp.iter_symbols(meta))):
        df = dp.load_ohlcv(ds_root, sym)
        if df is not None:
            bars[sym] = df
    missing = sorted({s for s in symbols_out if s not in bars})
    if missing:
        raise VtrError(f"Stored market data missing for: {', '.join(missing)}")
    extra_missing = dp.missing_market_data(ds_root)
    if extra_missing:
        warnings.append(f"Provenance declares missing market files for: {', '.join(extra_missing)}")

    outcomes: Dict[str, Any] = {}
    label_mismatch = 0
    for sid, sym, ts, lab in zip(sample_ids, symbols_out, decisions, labels):
        out = to.resolve_outcome(bars[sym], ts, spec)
        outcomes[str(sid)] = out
        if lab is not None and to.label_for_method(out, to.LABEL_METHOD_V2) != lab:
            label_mismatch += 1
    if label_mismatch:
        raise VtrError(
            f"{label_mismatch} stored label(s) do not reproduce from stored bars; VTR refuses inconsistent data."
        )

    sim_cfg = SimConfig(
        starting_capital=float(starting_capital),
        position_size_pct=float(position_size_pct),
        max_exposure_pct=float(max_exposure_pct),
        max_concurrent_positions=int(max_concurrent_positions),
        max_trades_per_day=int(max_trades_per_day) if max_trades_per_day else None,
        commission_pct=float(commission_pct),
        slippage_pct=float(slippage_pct),
        drawdown_halt_pct=float(drawdown_halt_pct) if drawdown_halt_pct else None,
    )
    sim_cfg.validate()

    years, decision_meta = observation_duration_years(
        [t.to_pydatetime() if hasattr(t, "to_pydatetime") else t for t in decisions]
    )
    if decision_meta.get("short_period_warning"):
        warnings.append(decision_meta["short_period_warning"])
    if years is None:
        warnings.append(decision_meta.get("reason") or "Decision period for diagnostics is incomplete.")

    obs_start, obs_end, obs_years, obs_meta = _fixed_observation_window(decisions, outcomes, bars)
    if obs_meta.get("short_period_warning"):
        warnings.append(obs_meta["short_period_warning"])
    if obs_years is None:
        warnings.append(obs_meta.get("reason") or "Fixed portfolio observation period is undefined.")

    return VtrContext(
        sample_ids=[str(s) for s in sample_ids],
        symbols=symbols_out,
        decision_timestamps=decisions,
        labels=labels,
        bars=bars,
        outcomes=outcomes,
        spec=spec,
        sim_cfg=sim_cfg,
        dataset_dir=str(ds_root),
        timeframe=spec.timeframe,
        observation_start=obs_start,
        observation_end=obs_end,
        observation_years=obs_years,
        observation_meta=obs_meta,
        warnings=warnings,
        natural_stream=natural,
        economic_readiness=econ,
        decision_period_meta=decision_meta,
    )


def _day(ts: pd.Timestamp) -> pd.Timestamp:
    return pd.Timestamp(pd.Timestamp(ts).date())


def _fixed_observation_window(
    decisions: Sequence[pd.Timestamp],
    outcomes: Dict[str, Any],
    bars: Dict[str, pd.DataFrame],
) -> Tuple[Optional[pd.Timestamp], Optional[pd.Timestamp], Optional[float], Dict[str, Any]]:
    """Epoch-invariant portfolio observation span from validation decisions + outcome exits.

    Start = first decision day. End = latest outcome exit day among all validation samples
    (falling back to the last decision day when an outcome has no exit). Market bars beyond
    that end are not required. Independent of which signals an epoch actually trades.
    """
    meta: Dict[str, Any] = {
        "annualisation_convention": ANNUALISATION_CONVENTION,
        "mean_year_days": MEAN_YEAR_DAYS,
        "asv_difference": (
            "ASV annualises over the inclusive span of validation decision timestamps. "
            "VTR annualises over a fixed portfolio observation window from the first decision "
            "through the latest permitted outcome exit across all validation samples — the same "
            "window for every epoch and the unconditional baseline."
        ),
        "invariant": True,
    }
    if not decisions:
        meta["reason"] = "No validation decision timestamps for the portfolio observation window."
        return None, None, None, meta

    start = min(_day(t) for t in decisions)
    end = max(_day(t) for t in decisions)
    for out in outcomes.values():
        exit_ts = getattr(out, "exit_ts", None)
        if exit_ts is not None:
            end = max(end, _day(exit_ts))
            continue
        entry_ts = getattr(out, "entry_ts", None)
        if entry_ts is not None:
            end = max(end, _day(entry_ts))
    # Cap at the last available close so marked equity stays within stored market data.
    last_bars: List[pd.Timestamp] = []
    for df in bars.values():
        if df is not None and len(df):
            last_bars.append(_day(df.index.max()))
    if last_bars:
        end = min(end, max(last_bars))

    span_days = (end.normalize() - start.normalize()).days + 1
    meta["first_equity_date"] = start.date().isoformat()
    meta["last_equity_date"] = end.date().isoformat()
    meta["inclusive_calendar_days"] = int(span_days)
    if span_days <= 0:
        meta["reason"] = "Portfolio equity observation period has non-positive duration."
        return start, end, None, meta
    years = span_days / MEAN_YEAR_DAYS
    meta["duration_years"] = years
    if years < SHORT_PERIOD_YEARS:
        meta["short_period_warning"] = (
            f"Portfolio observation period is only {span_days} inclusive calendar day(s) "
            f"({years:.3f} years); annualised VTR is unstable."
        )
    return start, end, years, meta


def _align_equity_to_window(
    equity: pd.DataFrame,
    *,
    start: pd.Timestamp,
    end: pd.Timestamp,
    initial: float,
) -> pd.DataFrame:
    """Pad / truncate the simulated equity curve to the fixed observation window.

    Days before the first simulated row stay at initial capital; days after the last simulated
    row carry forward the last marked equity (cash + open marks) — matching end-of-period
    marked-equity conventions without redesigning ``simulate``.
    """
    if equity is None or len(equity) == 0:
        return pd.DataFrame(
            [
                {
                    "date": start,
                    "cash": initial,
                    "positions_value": 0.0,
                    "equity": initial,
                    "gross_exposure": 0.0,
                    "drawdown": 0.0,
                },
                {
                    "date": end,
                    "cash": initial,
                    "positions_value": 0.0,
                    "equity": initial,
                    "gross_exposure": 0.0,
                    "drawdown": 0.0,
                },
            ]
        )

    df = equity.copy()
    df["date"] = pd.to_datetime(df["date"]).map(_day)
    df = df.sort_values("date").drop_duplicates("date", keep="last")
    # Truncate past the fixed end (e.g. sim that walked open positions to max market bar).
    df = df[df["date"] <= end]
    if len(df) == 0 or df["date"].iloc[0] > start:
        head = {
            "date": start,
            "cash": initial,
            "positions_value": 0.0,
            "equity": initial,
            "gross_exposure": 0.0,
            "drawdown": 0.0,
        }
        for col in df.columns:
            if col not in head:
                head[col] = None
        df = pd.concat([pd.DataFrame([head]), df], ignore_index=True)
    last = df.iloc[-1]
    if pd.Timestamp(last["date"]) < end:
        tail = last.to_dict()
        tail["date"] = end
        # Carry forward marked equity; exposure/drawdown stay as last mark.
        df = pd.concat([df, pd.DataFrame([tail])], ignore_index=True)
    return df.reset_index(drop=True)


def _annualised_vtr(initial: float, final: float, years: float) -> Optional[float]:
    if not (initial > 0 and final > 0 and years > 0):
        return None
    if not (math.isfinite(initial) and math.isfinite(final) and math.isfinite(years)):
        return None
    return float((final / initial) ** (1.0 / years) - 1.0)


def evaluate_portfolio(
    probabilities: np.ndarray,
    ctx: VtrContext,
    *,
    threshold: float,
) -> Dict[str, Any]:
    """Run one VTR simulation for a probability vector aligned to ``ctx.sample_ids``."""
    from app.services.backtest_engine import metrics as tm
    from app.services.backtest_engine.simulation import Signal, simulate

    probs = np.asarray(probabilities, dtype=np.float64).ravel()
    if probs.shape[0] != ctx.n:
        return {
            "status": "unavailable",
            "reason": f"Probability count {probs.shape[0]} does not match validation panel {ctx.n}.",
            "metric_definition_version": METRIC_DEFINITION_VERSION,
            "val_vtr": None,
        }
    if np.any(~np.isfinite(probs)):
        return {
            "status": "unavailable",
            "reason": "Non-finite validation probabilities; VTR not computed.",
            "metric_definition_version": METRIC_DEFINITION_VERSION,
            "val_vtr": None,
        }

    thr = float(threshold)
    signals = [
        Signal(ctx.sample_ids[i], ctx.symbols[i], ctx.decision_timestamps[i], float(probs[i]), ctx.labels[i])
        for i in range(ctx.n)
    ]
    n_generated = int(np.sum(probs >= thr))
    obs_start = ctx.observation_start or (min(ctx.decision_timestamps) if ctx.decision_timestamps else None)
    res = simulate(
        signals,
        ctx.bars,
        ctx.spec,
        ctx.sim_cfg,
        threshold=thr,
        start_date=obs_start,
        outcomes=ctx.outcomes,
    )
    initial = float(ctx.sim_cfg.starting_capital)
    years = ctx.observation_years
    year_meta = dict(ctx.observation_meta or {})
    warnings = list(ctx.warnings)

    if ctx.observation_start is None or ctx.observation_end is None or years is None:
        return {
            "status": "unavailable",
            "reason": year_meta.get("reason") or "Fixed portfolio observation period is undefined.",
            "metric_definition_version": METRIC_DEFINITION_VERSION,
            "val_vtr": None,
            "execution_engine": ENGINE_METHODOLOGY,
            "portfolio_observation": year_meta,
        }

    equity = _align_equity_to_window(
        res.equity,
        start=ctx.observation_start,
        end=ctx.observation_end,
        initial=initial,
    )
    final = float(equity["equity"].iloc[-1])
    if not math.isfinite(final) or not math.isfinite(initial) or initial <= 0:
        return {
            "status": "unavailable",
            "reason": "Invalid initial or final equity.",
            "metric_definition_version": METRIC_DEFINITION_VERSION,
            "val_vtr": None,
        }

    if year_meta.get("short_period_warning"):
        warnings.append(year_meta["short_period_warning"])

    total_return = final / initial - 1.0
    vtr = _annualised_vtr(initial, final, years)

    supporting = tm.trading_metrics(equity, res.trades, initial, ctx.timeframe)
    closed = [t for t in res.trades if t.get("status") == "closed"]
    wins = sum(1 for t in closed if (t.get("net_pnl") or 0) > 0)
    losses = sum(1 for t in closed if (t.get("net_pnl") or 0) < 0)
    flat = sum(1 for t in closed if (t.get("net_pnl") or 0) == 0)
    expired = sum(1 for t in closed if t.get("exit_reason") == "timeout")
    n_executed = len(res.trades)
    n_skipped_constraints = sum(
        1
        for s in res.skipped
        if s.get("reason")
        in {
            "max_concurrent_positions",
            "insufficient_cash",
            "exposure_cap",
            "max_trades_per_day",
            "symbol_position_open",
            "drawdown_halt",
        }
    )

    pf = _metric_value(supporting.get("profit_factor"))
    if n_executed == 0:
        pf = None  # never treat zero-trade as infinite skill
        warnings.append("Zero executed trades; profit factor and trade expectancy are undefined.")

    return {
        "status": "ok",
        "metric_definition_version": METRIC_DEFINITION_VERSION,
        "annualisation_convention": ANNUALISATION_CONVENTION,
        "execution_engine": ENGINE_METHODOLOGY,
        "execution_engine_version": "2.0.0",
        "sim_config": ctx.sim_cfg.as_dict(),
        "prediction_threshold": thr,
        "portfolio_observation": year_meta,
        "validation_duration_years": years,
        "decision_observation": ctx.decision_period_meta,
        "equity_observation_invariant": True,
        "val_vtr": vtr,
        "val_vtr_total_return": total_return,
        "val_vtr_initial_equity": initial,
        "val_vtr_final_equity": final,
        "val_vtr_executed_trades": n_executed,
        "val_vtr_winning_trades": wins,
        "val_vtr_losing_trades": losses,
        "val_vtr_breakeven_trades": flat,
        "val_vtr_expired_trades": expired,
        "val_vtr_open_at_end": int(supporting.get("open_at_end") or 0),
        "val_vtr_avg_trade_return": _metric_value(supporting.get("expectancy_return")),
        "val_vtr_profit_factor": pf,
        "val_vtr_max_drawdown": _metric_value(supporting.get("max_drawdown")),
        "val_vtr_sharpe": _metric_value(supporting.get("sharpe")),
        "val_vtr_avg_exposure": _metric_value(supporting.get("avg_exposure")),
        "val_vtr_signals_generated": n_generated,
        "val_vtr_signals_skipped": n_skipped_constraints,
        "val_vtr_open_position_note": (
            "Positions still open at the end of the equity curve are marked at the last close "
            "and counted as open; they are not force-closed as exits (price_sim_v2)."
        ),
        "trading_metrics": supporting,
        "equity_dates": [pd.Timestamp(d).date().isoformat() for d in equity["date"]],
        "warnings": warnings,
        "n_validation": ctx.n,
    }


def unconditional_baseline(ctx: VtrContext, *, threshold: float = 0.0) -> Dict[str, Any]:
    """Every eligible validation observation receives a positive signal (prob=1)."""
    probs = np.ones(ctx.n, dtype=np.float64)
    out = evaluate_portfolio(probs, ctx, threshold=threshold)
    if out.get("status") != "ok":
        return out
    return {
        **out,
        "baseline": "unconditional_all_positive",
        "unconditional_vtr": out["val_vtr"],
        "unconditional_vtr_total_return": out["val_vtr_total_return"],
        "unconditional_vtr_executed_trades": out["val_vtr_executed_trades"],
    }


def buy_and_hold_benchmark(ctx: VtrContext, equity_dates: Sequence[str]) -> Dict[str, Any]:
    """Separate buy-and-hold benchmark (not the unconditional TP/SL strategy)."""
    from app.services.backtest_engine import benchmarks as bm

    dates = list(equity_dates)
    if not dates and ctx.observation_start is not None and ctx.observation_end is not None:
        dates = [
            ctx.observation_start.date().isoformat(),
            ctx.observation_end.date().isoformat(),
        ]
    if not dates:
        return {"status": "unavailable", "reason": "No equity calendar for buy-and-hold."}
    cfg = ctx.sim_cfg
    raw = bm.compute_benchmarks(
        ctx.bars,
        sorted(set(ctx.symbols)),
        dates,
        cfg.starting_capital,
        cfg.commission_pct,
        cfg.slippage_pct,
        None,
        ctx.timeframe,
    )
    out: Dict[str, Any] = {"status": "ok", "benchmarks": {}, "unavailable": raw.get("unavailable") or {}}
    years = ctx.observation_years
    for key, block in (raw.get("benchmarks") or {}).items():
        tr = _metric_value(block.get("total_return"))
        ann = None
        if tr is not None and years and years > 0 and cfg.starting_capital > 0:
            final = cfg.starting_capital * (1.0 + tr)
            ann = _annualised_vtr(cfg.starting_capital, final, years)
        out["benchmarks"][key] = {
            "label": block.get("label"),
            "total_return": tr,
            "annualised_return": ann,
            "max_drawdown": _metric_value(block.get("max_drawdown")),
            "sharpe": _metric_value(block.get("sharpe")),
        }
    return out


def attach_incremental(model_result: Dict[str, Any], baseline: Dict[str, Any]) -> Dict[str, Any]:
    if model_result.get("status") != "ok" or baseline.get("status") != "ok":
        return {
            **model_result,
            "val_incremental_vtr": None,
            "unconditional_vtr": baseline.get("unconditional_vtr"),
            "unconditional_vtr_total_return": baseline.get("unconditional_vtr_total_return"),
        }
    inc = None
    if model_result.get("val_vtr") is not None and baseline.get("unconditional_vtr") is not None:
        inc = float(model_result["val_vtr"]) - float(baseline["unconditional_vtr"])
    return {
        **model_result,
        "unconditional_vtr": baseline["unconditional_vtr"],
        "unconditional_vtr_total_return": baseline.get("unconditional_vtr_total_return"),
        "val_incremental_vtr": inc,
        "incremental_vtr_note": (
            "Incremental VTR = model VTR − unconditional VTR. Diagnostic only; not a significance "
            "test and not independent out-of-sample performance."
        ),
    }


def epoch_log_fields(result: Dict[str, Any]) -> Dict[str, Any]:
    if result.get("status") != "ok":
        return {
            "val_vtr": None,
            "val_vtr_total_return": None,
            "val_vtr_initial_equity": None,
            "val_vtr_final_equity": None,
            "val_vtr_executed_trades": None,
            "val_vtr_winning_trades": None,
            "val_vtr_losing_trades": None,
            "val_vtr_breakeven_trades": None,
            "val_vtr_expired_trades": None,
            "val_vtr_avg_trade_return": None,
            "val_vtr_profit_factor": None,
            "val_vtr_max_drawdown": None,
            "val_vtr_sharpe": None,
            "val_vtr_avg_exposure": None,
            "val_vtr_signals_generated": None,
            "val_vtr_signals_skipped": None,
            "val_incremental_vtr": None,
        }
    return {
        "val_vtr": result.get("val_vtr"),
        "val_vtr_total_return": result.get("val_vtr_total_return"),
        "val_vtr_initial_equity": result.get("val_vtr_initial_equity"),
        "val_vtr_final_equity": result.get("val_vtr_final_equity"),
        "val_vtr_executed_trades": result.get("val_vtr_executed_trades"),
        "val_vtr_winning_trades": result.get("val_vtr_winning_trades"),
        "val_vtr_losing_trades": result.get("val_vtr_losing_trades"),
        "val_vtr_breakeven_trades": result.get("val_vtr_breakeven_trades"),
        "val_vtr_expired_trades": result.get("val_vtr_expired_trades"),
        "val_vtr_avg_trade_return": result.get("val_vtr_avg_trade_return"),
        "val_vtr_profit_factor": result.get("val_vtr_profit_factor"),
        "val_vtr_max_drawdown": result.get("val_vtr_max_drawdown"),
        "val_vtr_sharpe": result.get("val_vtr_sharpe"),
        "val_vtr_avg_exposure": result.get("val_vtr_avg_exposure"),
        "val_vtr_signals_generated": result.get("val_vtr_signals_generated"),
        "val_vtr_signals_skipped": result.get("val_vtr_signals_skipped"),
        "val_incremental_vtr": result.get("val_incremental_vtr"),
    }
