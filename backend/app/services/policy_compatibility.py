"""Canonical Backtester-to-Deploy execution-policy compatibility assessment (D3).

Compares a recorded Backtester run's exact persisted execution policy against a proposed
paper-trading deployment configuration across 20 explicit dimensions without collapsing
individual discrepancies into a misleading ``compatible=true`` boolean.
"""

from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass
from typing import Any, Dict, List, Optional

from app.config import AUTH_REQUIRED
from app.ownership import assert_run_owner
from app.paths import find_backtest_dir, validate_id
from app.services import review_meta
from app.services.market_data.contracts import SUPPORTED_TIMEFRAMES, PriceAdjustmentPolicy

POLICY_SINGLE = "single_position_per_symbol"
POLICY_MULTIPLE = "multiple_positions_per_symbol"
SUPPORTED_POLICIES = (POLICY_SINGLE, POLICY_MULTIPLE)

STATUS_EXACT = "exact_match"
STATUS_DIFFERENT = "supported_different"
STATUS_UNSUPPORTED = "unsupported"
STATUS_UNKNOWN = "unknown"


@dataclass(frozen=True)
class CompatibilityDimension:
    key: str
    label: str
    status: str  # exact_match | supported_different | unsupported | unknown
    backtest_value: Optional[str]
    deploy_value: Optional[str]
    detail: str

    def as_dict(self) -> Dict[str, Any]:
        return asdict(self)


def _num_close(a: Optional[float], b: Optional[float], tol: float = 1e-6) -> bool:
    if a is None or b is None:
        return False
    return abs(float(a) - float(b)) <= tol


def _float_or_none(v: Any) -> Optional[float]:
    if v is None:
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _int_or_none(v: Any) -> Optional[int]:
    if v is None:
        return None
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def read_backtest_policy_record(owner_id: Optional[str], backtest_run_id: str) -> Optional[Dict[str, Any]]:
    """Load persisted run_info.json for an owned backtest run (read-only)."""
    rid = validate_id(backtest_run_id, kind="run")
    if AUTH_REQUIRED and owner_id:
        assert_run_owner(rid, str(owner_id))
    bdir = find_backtest_dir(rid, owner_id)
    if bdir is None:
        return None
    try:
        info = json.loads((bdir / "run_info.json").read_text(encoding="utf-8"))
        return info if isinstance(info, dict) else None
    except (OSError, ValueError):
        return None


def read_backtest_results_record(
    owner_id: Optional[str],
    backtest_run_id: str,
    info: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """Load persisted backtest_results.json using the same locations as Review."""
    rid = validate_id(backtest_run_id, kind="run")
    if AUTH_REQUIRED and owner_id:
        assert_run_owner(rid, str(owner_id))
    bdir = find_backtest_dir(rid, owner_id)
    if bdir is None:
        return None
    results = review_meta.read_json_dict_cached(str(bdir / "output" / "backtest_results.json"))
    if results is None and isinstance(info, dict) and info.get("output_dir"):
        results = review_meta.read_json_dict_cached(
            os.path.join(str(info["output_dir"]), "backtest_results.json")
        )
    return results if isinstance(results, dict) else None


def assess_backtest_compatibility(
    owner_id: Optional[str],
    *,
    backtest_run_id: str,
    deploy_config: Dict[str, Any],
) -> Dict[str, Any]:
    """Compare recorded Backtester policy metadata against proposed Deploy paper-trading config."""
    info = read_backtest_policy_record(owner_id, backtest_run_id)
    if info is None:
        return {
            "backtest_run_id": backtest_run_id,
            "available": False,
            "overall_status": STATUS_UNKNOWN,
            "summary": "Selected backtest metadata could not be read.",
            "dimensions": [],
            "inheritable_params": {},
            "unsupported_features": [],
            "blocks_deployment": False,
            "requires_acknowledgement": True,
        }

    cfg = info.get("config") if isinstance(info.get("config"), dict) else {}
    summary = info.get("summary") if isinstance(info.get("summary"), dict) else {}
    methodology = info.get("methodology") if isinstance(info.get("methodology"), dict) else {}
    sim_cfg = summary.get("config") if isinstance(summary.get("config"), dict) else {}
    results = read_backtest_results_record(owner_id, backtest_run_id, info)
    recorded = review_meta.backtest_summary(info, results)
    assumptions = recorded.get("assumptions") if isinstance(recorded.get("assumptions"), dict) else {}
    recorded_meth = recorded.get("methodology") if isinstance(recorded.get("methodology"), dict) else {}
    results_cfg = results.get("config") if isinstance(results, dict) and isinstance(results.get("config"), dict) else {}
    results_thr = results.get("threshold") if isinstance(results, dict) and isinstance(results.get("threshold"), dict) else {}

    def _bt(key: str, default: Any = None) -> Any:
        # Prefer the same recorded assumptions Review already exposes. run_info.config
        # can retain stale defaults (for example threshold 0.50 / TP 2) after the
        # completed price_sim_v2 run recorded different execution values.
        for src in (assumptions, results_cfg, recorded_meth, sim_cfg, cfg, summary, methodology):
            if key in src and src[key] is not None:
                return src[key]
        if key in ("confidence_threshold", "threshold") and isinstance(results_thr.get("value"), (int, float)):
            return results_thr.get("value")
        return default

    dims: List[CompatibilityDimension] = []
    unsupported_features: List[str] = []

    # 1. Position policy
    bt_policy = _bt("position_policy")
    dep_policy = str(deploy_config.get("position_policy") or POLICY_SINGLE)
    if not bt_policy:
        dims.append(CompatibilityDimension(
            "position_policy", "Position policy", STATUS_UNKNOWN, "Not recorded", dep_policy,
            "Backtest did not record an explicit position policy.",
        ))
    elif bt_policy not in SUPPORTED_POLICIES:
        unsupported_features.append(f"Position policy '{bt_policy}'")
        dims.append(CompatibilityDimension(
            "position_policy", "Position policy", STATUS_UNSUPPORTED, str(bt_policy), dep_policy,
            f"Deploy does not support execution policy '{bt_policy}'.",
        ))
    elif bt_policy == dep_policy:
        dims.append(CompatibilityDimension(
            "position_policy", "Position policy", STATUS_EXACT, str(bt_policy), dep_policy,
            "Both use the same position-management policy.",
        ))
    else:
        dims.append(CompatibilityDimension(
            "position_policy", "Position policy", STATUS_DIFFERENT, str(bt_policy), dep_policy,
            f"Backtest ran '{bt_policy}'; Deploy is configured for '{dep_policy}'.",
        ))

    # 2. Sizing basis
    meth_id = str(_bt("id") or _bt("methodology_id") or "")
    bt_sizing = "prev_close_equity" if meth_id == "price_sim_v2" or sim_cfg else None
    dep_sizing = "prev_close_equity"
    dims.append(CompatibilityDimension(
        "sizing_basis", "Position-sizing basis",
        STATUS_EXACT if bt_sizing == dep_sizing else STATUS_UNKNOWN,
        "Previous-close portfolio equity (no silent resizing)" if bt_sizing else "Not recorded",
        "Previous-close portfolio equity (no silent resizing)",
        "Deploy v2 sizes each new lot from previous-close total portfolio equity, matching Backtester price_sim_v2."
        if bt_sizing == dep_sizing else "Backtest sizing basis was not explicitly recorded.",
    ))

    # 3. Starting capital
    bt_cap = _float_or_none(_bt("starting_capital"))
    dep_cap = _float_or_none(deploy_config.get("starting_capital"))
    dims.append(CompatibilityDimension(
        "starting_capital", "Starting capital",
        STATUS_UNKNOWN if bt_cap is None else (STATUS_EXACT if _num_close(bt_cap, dep_cap, 1e-2) else STATUS_DIFFERENT),
        f"${bt_cap:,.2f}" if bt_cap is not None else "Not recorded",
        f"${dep_cap:,.2f}" if dep_cap is not None else "Not set",
        "Matches backtest starting capital." if _num_close(bt_cap, dep_cap, 1e-2)
        else "Operating with a different simulated starting capital than the informing backtest.",
    ))

    # 4. Position size %
    bt_size = _float_or_none(_bt("position_size_pct"))
    dep_size = _float_or_none(deploy_config.get("position_size_pct"))
    dims.append(CompatibilityDimension(
        "position_size_pct", "Position size allocation",
        STATUS_UNKNOWN if bt_size is None else (STATUS_EXACT if _num_close(bt_size, dep_size, 1e-3) else STATUS_DIFFERENT),
        f"{bt_size:g}%" if bt_size is not None else "Not recorded",
        f"{dep_size:g}%" if dep_size is not None else "Not set",
        "Exact match on per-entry allocation percentage." if _num_close(bt_size, dep_size, 1e-3)
        else "Per-entry allocation % differs from the backtest.",
    ))

    # 5. Max concurrent positions
    bt_max_conc = _int_or_none(_bt("max_concurrent_positions"))
    dep_max_conc = _int_or_none(deploy_config.get("max_concurrent_positions")) or (1 if dep_policy == POLICY_SINGLE else 10)
    dims.append(CompatibilityDimension(
        "max_concurrent_positions", "Max concurrent positions",
        STATUS_UNKNOWN if bt_max_conc is None else (STATUS_EXACT if bt_max_conc == dep_max_conc else STATUS_DIFFERENT),
        str(bt_max_conc) if bt_max_conc is not None else "Not recorded",
        str(dep_max_conc),
        "Matches concurrent-position cap." if bt_max_conc == dep_max_conc
        else "Concurrent-position cap differs from the backtest.",
    ))

    # 6. Max gross exposure %
    bt_exp = _float_or_none(_bt("max_exposure_pct") or _bt("max_gross_exposure_pct"))
    dep_exp = _float_or_none(deploy_config.get("max_gross_exposure_pct")) or 100.0
    dims.append(CompatibilityDimension(
        "max_gross_exposure_pct", "Max gross exposure",
        STATUS_UNKNOWN if bt_exp is None else (STATUS_EXACT if _num_close(bt_exp, dep_exp, 1e-3) else STATUS_DIFFERENT),
        f"{bt_exp:g}%" if bt_exp is not None else "Not recorded",
        f"{dep_exp:g}%",
        "Matches maximum gross exposure cap." if _num_close(bt_exp, dep_exp, 1e-3)
        else "Gross exposure cap differs from the backtest.",
    ))

    # 7. Per-symbol position limit
    bt_sym_cap = _int_or_none(_bt("max_positions_per_symbol"))
    dep_sym_cap = _int_or_none(deploy_config.get("max_positions_per_symbol"))
    if dep_policy == POLICY_SINGLE:
        dep_sym_eff: Optional[int] = 1
    else:
        dep_sym_eff = dep_sym_cap
    if bt_policy == POLICY_SINGLE and bt_sym_cap is None:
        bt_sym_eff: Optional[int] = 1
    else:
        bt_sym_eff = bt_sym_cap
    dims.append(CompatibilityDimension(
        "max_positions_per_symbol", "Per-symbol position limit",
        STATUS_EXACT if bt_sym_eff == dep_sym_eff else STATUS_DIFFERENT,
        str(bt_sym_eff) if bt_sym_eff is not None else "Unbounded (up to max concurrent)",
        str(dep_sym_eff) if dep_sym_eff is not None else "Unbounded (up to max concurrent)",
        "Matches per-symbol lot cap." if bt_sym_eff == dep_sym_eff
        else "Per-symbol lot cap differs from the backtest.",
    ))

    # 8. Cash & leverage restrictions
    dims.append(CompatibilityDimension(
        "cash_and_leverage", "Cash & leverage restriction", STATUS_EXACT,
        "Cash-backed long-only (<= 100% exposure, no margin)",
        "Cash-backed long-only (<= 100% exposure, no margin)",
        "Both engines enforce long-only cash-backed operation without margin borrowing.",
    ))

    # 9. Confidence threshold
    bt_thr = _float_or_none(_bt("confidence_threshold") or _bt("threshold"))
    dep_thr = _float_or_none(deploy_config.get("confidence_threshold"))
    dims.append(CompatibilityDimension(
        "confidence_threshold", "Confidence threshold",
        STATUS_UNKNOWN if bt_thr is None else (STATUS_EXACT if _num_close(bt_thr, dep_thr, 1e-4) else STATUS_DIFFERENT),
        f"{bt_thr:.4f}" if bt_thr is not None else "Not recorded",
        f"{dep_thr:.4f}" if dep_thr is not None else "Not set",
        "Matches informing backtest signal threshold." if _num_close(bt_thr, dep_thr, 1e-4)
        else "Signal threshold differs from the informing backtest.",
    ))

    # 10 & 11. Decision & Entry timing
    is_legacy_v1_bt = meth_id == "label_payoff_v1"
    if is_legacy_v1_bt:
        unsupported_features.append("Legacy label_payoff_v1 backtest methodology")
    dims.append(CompatibilityDimension(
        "decision_timing", "Decision timing",
        STATUS_UNSUPPORTED if is_legacy_v1_bt else STATUS_EXACT,
        "Legacy label payoff" if is_legacy_v1_bt else "Close of completed decision candle",
        "Close of completed decision candle",
        "Legacy label-payoff backtests do not simulate real chronological bar execution."
        if is_legacy_v1_bt else "Both evaluate signals strictly after the decision candle closes.",
    ))
    dims.append(CompatibilityDimension(
        "entry_timing", "Entry timing",
        STATUS_UNSUPPORTED if is_legacy_v1_bt else STATUS_EXACT,
        "Legacy label payoff" if is_legacy_v1_bt else "Next completed bar open x (1 + slippage)",
        "Next completed bar open x (1 + slippage)",
        "Deploy fills entries at the next completed session open with adverse slippage."
        if not is_legacy_v1_bt else "Legacy label-payoff methodology does not match next-open bar fills.",
    ))

    # 12. Exit methodology (TP/SL)
    bt_tp = _float_or_none(_bt("tp_pct"))
    bt_sl = _float_or_none(_bt("sl_pct"))
    if bt_tp is None and _float_or_none(_bt("take_profit_fraction")) is not None:
        bt_tp = float(_bt("take_profit_fraction")) * 100.0
    if bt_sl is None and _float_or_none(_bt("stop_loss_fraction")) is not None:
        bt_sl = float(_bt("stop_loss_fraction")) * 100.0
    dep_tp = _float_or_none(deploy_config.get("tp_pct"))
    dep_sl = _float_or_none(deploy_config.get("sl_pct"))
    tp_sl_match = _num_close(bt_tp, dep_tp, 1e-2) and _num_close(bt_sl, dep_sl, 1e-2)
    dims.append(CompatibilityDimension(
        "exit_methodology", "TP / SL exit rules",
        STATUS_UNKNOWN if (bt_tp is None or bt_sl is None) else (STATUS_EXACT if tp_sl_match else STATUS_DIFFERENT),
        f"TP +{bt_tp:g}% / SL -{bt_sl:g}%" if (bt_tp is not None and bt_sl is not None) else "Not recorded",
        f"TP +{dep_tp:g}% / SL -{dep_sl:g}%" if (dep_tp is not None and dep_sl is not None) else "Not set",
        "Independent per-lot TP/SL levels anchored to raw entry open." if tp_sl_match
        else "TP or SL percentages differ from the informing backtest.",
    ))

    # 13. Maximum holding period
    bt_hor = _int_or_none(_bt("horizon_bars") or _bt("horizon_days"))
    dep_hor = _int_or_none(deploy_config.get("horizon_days"))
    dims.append(CompatibilityDimension(
        "horizon_bars", "Maximum holding horizon",
        STATUS_UNKNOWN if bt_hor is None else (STATUS_EXACT if bt_hor == dep_hor else STATUS_DIFFERENT),
        f"{bt_hor} bars" if bt_hor is not None else "Not recorded",
        f"{dep_hor} bars" if dep_hor is not None else "Not set",
        "Matches holding horizon in completed bars (entry bar = bar 1)." if bt_hor == dep_hor
        else "Holding horizon differs from the informing backtest.",
    ))

    # 14 & 15. Commission & Slippage
    bt_comm = _float_or_none(_bt("commission_pct"))
    dep_comm = _float_or_none(deploy_config.get("commission_pct"))
    dims.append(CompatibilityDimension(
        "commission_pct", "Commission per side",
        STATUS_UNKNOWN if bt_comm is None else (STATUS_EXACT if _num_close(bt_comm, dep_comm, 1e-4) else STATUS_DIFFERENT),
        f"{bt_comm:g}%" if bt_comm is not None else "Not recorded",
        f"{dep_comm:g}%" if dep_comm is not None else "Not set",
        "Matches per-side commission model." if _num_close(bt_comm, dep_comm, 1e-4)
        else "Commission % differs from the backtest.",
    ))
    bt_slip = _float_or_none(_bt("slippage_pct"))
    dep_slip = _float_or_none(deploy_config.get("slippage_pct"))
    dims.append(CompatibilityDimension(
        "slippage_pct", "Slippage per side",
        STATUS_UNKNOWN if bt_slip is None else (STATUS_EXACT if _num_close(bt_slip, dep_slip, 1e-4) else STATUS_DIFFERENT),
        f"{bt_slip:g}%" if bt_slip is not None else "Not recorded",
        f"{dep_slip:g}%" if dep_slip is not None else "Not set",
        "Matches per-side adverse slippage." if _num_close(bt_slip, dep_slip, 1e-4)
        else "Slippage % differs from the backtest.",
    ))

    # 16, 17, 18. Same-bar ambiguity, Gap handling, Allocation sequencing (shared trade_outcomes + BT-05 chronology)
    dims.append(CompatibilityDimension(
        "same_bar_ambiguity", "Same-bar TP/SL ambiguity", STATUS_EXACT,
        "Conservative SL-first (next_open_tp_sl_v1)", "Conservative SL-first (next_open_tp_sl_v1)",
        "Both delegate to shared trade_outcomes.resolve_outcome with SL-first precedence.",
    ))
    dims.append(CompatibilityDimension(
        "gap_handling", "Opening-gap handling", STATUS_EXACT,
        "Gap <= SL fills at Open; Gap >= TP fills at TP", "Gap <= SL fills at Open; Gap >= TP fills at TP",
        "Identical gap fill rules via trade_outcomes.next_open_tp_sl_v1.",
    ))
    dims.append(CompatibilityDimension(
        "allocation_sequencing", "Chronological sequencing", STATUS_EXACT,
        "Bar-T open entries (using T-1 close equity & pre-exit cash) before Bar-T exits",
        "Bar-T open entries (using T-1 close equity & pre-exit cash) before Bar-T exits",
        "Deploy v2 replays unprocessed completed bars in deterministic chronological order matching price_sim_v2.",
    ))

    # 19. Price-adjustment convention
    bt_adj = str(_bt("price_adjustment") or PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST.value)
    dep_adj = str(deploy_config.get("price_adjustment") or PriceAdjustmentPolicy.YFINANCE_AUTO_ADJUST.value)
    dims.append(CompatibilityDimension(
        "price_adjustment", "Price-adjustment convention",
        STATUS_EXACT if bt_adj == dep_adj else STATUS_DIFFERENT,
        bt_adj, dep_adj,
        "Same adjusted OHLC price basis for chart construction and execution."
        if bt_adj == dep_adj else "Price-adjustment convention differs between backtest and deployment.",
    ))

    # 20. Supported assets, timeframe & Backtester-only circuit breakers
    bt_syms = str(_bt("symbols") or _bt("symbol") or "").strip().upper()
    bt_sym_list = [s for s in bt_syms.replace(",", " ").replace(";", " ").split() if s]
    dep_sym = str(deploy_config.get("symbol") or "").strip().upper()
    bt_tf = str(_bt("timeframe") or "1d")
    dep_tf = str(deploy_config.get("timeframe") or "1d")
    multi_asset_bt = len(bt_sym_list) > 1
    if multi_asset_bt:
        unsupported_features.append(f"Multi-asset portfolio execution ({len(bt_sym_list)} symbols in one bot)")
    drawdown_halt = _bt("drawdown_halt_pct")
    if drawdown_halt is None:
        drawdown_halt = _bt("max_drawdown_pct")
    if drawdown_halt is not None:
        unsupported_features.append(f"Drawdown halt ({drawdown_halt}%) is not enforced in Deploy v2 yet")
    if _bt("max_trades_per_day") is not None:
        unsupported_features.append(f"Max trades/day cap ({_bt('max_trades_per_day')}) is not enforced separately in Deploy v2")

    asset_status = (
        STATUS_UNSUPPORTED
        if (multi_asset_bt or dep_tf not in SUPPORTED_TIMEFRAMES)
        else STATUS_EXACT
        if (bt_sym_list == [dep_sym] and bt_tf == dep_tf)
        else STATUS_DIFFERENT
    )
    dims.append(CompatibilityDimension(
        "asset_and_timeframe", "Asset scope & timeframe", asset_status,
        f"{', '.join(bt_sym_list) or 'Not recorded'} ({bt_tf})",
        f"{dep_sym or 'Not set'} ({dep_tf})",
        "Backtest evaluated multiple symbols simultaneously; Deploy runs one asset symbol per bot."
        if multi_asset_bt else "Matches single-asset symbol and timeframe."
        if asset_status == STATUS_EXACT else "Symbol or timeframe differs from the informing backtest.",
    ))

    if any(d.status == STATUS_UNSUPPORTED for d in dims) or unsupported_features:
        overall = STATUS_UNSUPPORTED
    elif any(d.status == STATUS_DIFFERENT for d in dims):
        overall = STATUS_DIFFERENT
    elif any(d.status == STATUS_UNKNOWN for d in dims):
        overall = STATUS_UNKNOWN
    else:
        overall = STATUS_EXACT

    inheritable: Dict[str, Any] = {}
    if bt_policy in SUPPORTED_POLICIES:
        inheritable["position_policy"] = bt_policy
    if bt_cap is not None and bt_cap > 0:
        inheritable["starting_capital"] = bt_cap
    if bt_size is not None and 0 < bt_size <= 100:
        inheritable["position_size_pct"] = bt_size
    if bt_max_conc is not None and bt_max_conc >= 1:
        inheritable["max_concurrent_positions"] = bt_max_conc
    if bt_exp is not None and 0 < bt_exp <= 100:
        inheritable["max_gross_exposure_pct"] = bt_exp
    if bt_sym_cap is not None and bt_sym_cap >= 1:
        inheritable["max_positions_per_symbol"] = bt_sym_cap
    if bt_thr is not None and 0 < bt_thr < 1:
        inheritable["confidence_threshold"] = bt_thr
    if bt_comm is not None and 0 <= bt_comm <= 5:
        inheritable["commission_pct"] = bt_comm
    if bt_slip is not None and 0 <= bt_slip <= 5:
        inheritable["slippage_pct"] = bt_slip
    if bt_tp is not None and bt_tp > 0:
        inheritable["tp_pct"] = bt_tp
    if bt_sl is not None and 0 < bt_sl < 100:
        inheritable["sl_pct"] = bt_sl
    if bt_hor is not None and 1 <= bt_hor <= 260:
        inheritable["horizon_days"] = bt_hor

    counts = {
        STATUS_EXACT: sum(1 for d in dims if d.status == STATUS_EXACT),
        STATUS_DIFFERENT: sum(1 for d in dims if d.status == STATUS_DIFFERENT),
        STATUS_UNSUPPORTED: sum(1 for d in dims if d.status == STATUS_UNSUPPORTED),
        STATUS_UNKNOWN: sum(1 for d in dims if d.status == STATUS_UNKNOWN),
    }

    return {
        "backtest_run_id": backtest_run_id,
        "available": True,
        "overall_status": overall,
        "counts": counts,
        "unsupported_features": unsupported_features,
        "dimensions": [d.as_dict() for d in dims],
        "inheritable_params": inheritable,
        "blocks_deployment": _blocks_deployment(unsupported_features, dims),
        "requires_acknowledgement": _requires_acknowledgement(overall, unsupported_features, dims),
    }


def _blocks_deployment(unsupported_features: List[str], dims: List[CompatibilityDimension]) -> bool:
    """Technically unsupported informing configurations cannot be deployed as equivalent."""
    if any("Legacy label_payoff_v1" in feat for feat in unsupported_features):
        return True
    if any(feat.startswith("Position policy ") for feat in unsupported_features):
        return True
    if any("Multi-asset portfolio" in feat for feat in unsupported_features):
        return True
    return any(d.status == STATUS_UNSUPPORTED and d.key in ("decision_timing", "entry_timing", "asset_and_timeframe") for d in dims)


def _requires_acknowledgement(
    overall: str,
    unsupported_features: List[str],
    dims: List[CompatibilityDimension],
) -> bool:
    if _blocks_deployment(unsupported_features, dims):
        return False
    if unsupported_features:
        return True
    return overall in (STATUS_DIFFERENT, STATUS_UNKNOWN, STATUS_UNSUPPORTED)
