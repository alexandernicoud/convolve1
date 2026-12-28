"""A2 — Authoritative, ownership-enforced, read-only research context retrieval.

Every artifact reference sent by the frontend is treated as an untrusted pointer.
Before ANY data is returned (or sent to an external AI provider), ownership is verified
against the authenticated user via existing database tables and ownership contracts.
Cross-account references raise ``ContextAccessError`` (HTTP 403) immediately.
"""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from app.models import (
    AssetLabel,
    Bot,
    BotOperationalIncident,
    BotRun,
    ExperimentFolder,
    ExperimentMember,
    PipelineRun,
    UserDataset,
    UserModel,
)
from app.ownership import bot_scope_clause
from app.paths import canonical_user_id, datasets_root, is_user_uuid, runs_root, validate_id
from app.services.assistant_knowledge import get_live_platform_capabilities

CONTEXT_SCHEMA_VERSION = "assistant.context.v1"

ALLOWED_DRAFT_SCALAR_KEYS = frozenset({
    "symbol", "symbols", "timeframe", "img_size", "image_dimension", "chart_type",
    "timespan_count", "timespan_unit", "tp_pct", "sl_pct", "horizon_bars", "horizon_days",
    "balance_mode", "architecture", "epochs", "batch_size", "learning_rate", "val_split",
    "validation_method", "selection_metric", "confidence_threshold", "position_policy",
    "position_size_pct", "max_concurrent_positions", "max_gross_exposure_pct",
    "commission_pct", "slippage_pct", "starting_capital", "currency", "block_reason",
    "warnings", "readiness_status", "focus_tab", "reporting_period",
})


class ContextAccessError(Exception):
    """Raised when a user references an artifact owned by another account."""


@dataclass
class ResolvedContext:
    label: str
    provenance: Dict[str, Any]
    data: Dict[str, Any]
    nav_links: List[Dict[str, str]] = field(default_factory=list)
    missing_notes: List[str] = field(default_factory=list)


# --------------------------------------------------------------------------- Helpers


def _uid_uuid(user_id: str) -> Optional[uuid.UUID]:
    try:
        return uuid.UUID(str(user_id))
    except Exception:
        return None


def _parse_json(raw: Optional[str]) -> Dict[str, Any]:
    if not raw:
        return {}
    try:
        val = json.loads(raw)
        return val if isinstance(val, dict) else {}
    except Exception:
        return {}


def _read_json_file(path: Path) -> Optional[Dict[str, Any]]:
    try:
        if path.is_file() and path.stat().st_size <= 4 * 1024 * 1024:
            val = json.loads(path.read_text(encoding="utf-8"))
            return val if isinstance(val, dict) else None
    except Exception:
        return None
    return None


def _safe_str(val: Any, max_len: int = 180) -> Optional[str]:
    if val is None:
        return None
    s = str(val).replace("\r", " ").replace("\n", " ").strip()
    return s[:max_len] if s else None


def _locate_run_dir(user_id: str, run_id: str, tool: Optional[str] = None) -> Optional[Path]:
    """Safely locate an ALREADY OWNERSHIP-VERIFIED run's output directory."""
    try:
        clean_id = validate_id(run_id, kind="run")
    except Exception:
        return None
    root = runs_root()
    candidates: List[Path] = []
    if is_user_uuid(user_id):
        uid = canonical_user_id(user_id)
        candidates.append(root / uid / clean_id)
        candidates.append(root / uid / "backtests" / clean_id)
    candidates.append(root / clean_id)
    candidates.append(root / "backtests" / clean_id)
    for cand in candidates:
        if cand.is_dir():
            return cand
    return None


def _require_owned_run(db: Session, user_id: str, run_id: str) -> Optional[PipelineRun]:
    """Return the PipelineRun if owned by user_id; raise ContextAccessError if owned by another user."""
    uid = _uid_uuid(user_id)
    row = db.get(PipelineRun, str(run_id))
    if row is None:
        return None
    if uid is None or str(row.user_id) != str(uid):
        raise ContextAccessError("Referenced research run belongs to another account.")
    return row


def _require_owned_dataset(db: Session, user_id: str, dataset_id: str) -> Optional[UserDataset]:
    uid = _uid_uuid(user_id)
    row = db.get(UserDataset, str(dataset_id))
    if row is None:
        return None
    if uid is None or str(row.user_id) != str(uid):
        raise ContextAccessError("Referenced dataset belongs to another account.")
    return row


def _require_owned_model(db: Session, user_id: str, model_id: str) -> Optional[UserModel]:
    uid = _uid_uuid(user_id)
    row = db.get(UserModel, str(model_id))
    if row is None:
        return None
    if uid is None or str(row.user_id) != str(uid):
        raise ContextAccessError("Referenced model belongs to another account.")
    return row


def _require_owned_bot(db: Session, user_id: str, bot_id: str) -> Optional[Bot]:
    row = db.get(Bot, str(bot_id))
    if row is None:
        return None
    owned = db.query(Bot).filter(Bot.id == str(bot_id), bot_scope_clause(Bot, user_id)).first()
    if owned is None:
        raise ContextAccessError("Referenced bot belongs to another account.")
    return owned


def _require_owned_experiment(db: Session, user_id: str, experiment_id: str) -> Optional[ExperimentFolder]:
    row = db.get(ExperimentFolder, str(experiment_id))
    if row is None:
        return None
    expected_keys = {str(user_id)}
    if is_user_uuid(user_id):
        expected_keys.add(canonical_user_id(user_id))
    if str(row.owner_key) not in expected_keys:
        raise ContextAccessError("Referenced experiment belongs to another account.")
    return row


def _sanitize_config_draft(raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Allowlist compact scalar draft values from the current configuration form."""
    if not isinstance(raw, dict):
        return {}
    out: Dict[str, Any] = {}
    for k, v in raw.items():
        if k not in ALLOWED_DRAFT_SCALAR_KEYS:
            continue
        if isinstance(v, (bool, int, float)):
            out[k] = v
        elif isinstance(v, str):
            out[k] = v.strip()[:240]
        elif isinstance(v, list):
            out[k] = [str(item).strip()[:160] for item in v[:8] if item is not None]
    return out


# --------------------------------------------------------------------------- Restricted Read-Only Tools (Section 26)


def get_dataset_summary(db: Session, user_id: str, dataset_id: str) -> Optional[Dict[str, Any]]:
    row = _require_owned_dataset(db, user_id, dataset_id)
    if row is None:
        return None
    extra = _parse_json(row.extra_json)
    summary_file: Dict[str, Any] = {}
    if row.path:
        p = Path(row.path)
        if p.is_dir():
            summary_file = _read_json_file(p / "summary.json") or {}
    label_counts = summary_file.get("label_counts") or extra.get("label_counts")
    return {
        "dataset_id": row.id,
        "name": _safe_str(extra.get("name") or extra.get("display_name") or row.id),
        "kind": row.kind,
        "source": row.source,
        "symbols": extra.get("symbols") or summary_file.get("symbols"),
        "timeframe": extra.get("timeframe") or summary_file.get("timeframe"),
        "period_start": extra.get("period_start") or summary_file.get("period_start"),
        "period_end": extra.get("period_end") or summary_file.get("period_end"),
        "total_images": extra.get("total_images") or summary_file.get("total_images"),
        "image_dimension": extra.get("image_dimension") or summary_file.get("image_dimension"),
        "timespan_count": extra.get("timespan_count") or summary_file.get("timespan_count"),
        "timespan_unit": extra.get("timespan_unit") or summary_file.get("timespan_unit"),
        "use_candles": extra.get("use_candles"),
        "use_sma": extra.get("use_sma"),
        "take_profit_fraction": extra.get("take_profit_fraction") or summary_file.get("take_profit_fraction"),
        "stop_loss_fraction": extra.get("stop_loss_fraction") or summary_file.get("stop_loss_fraction"),
        "horizon_bars": extra.get("horizon_bars") or summary_file.get("horizon_bars"),
        "balance_mode": extra.get("balance_mode") or summary_file.get("balance_mode"),
        "label_counts": label_counts,
        "generator_run_id": extra.get("generator_run_id"),
    }


def get_model_summary(db: Session, user_id: str, model_id: str) -> Optional[Dict[str, Any]]:
    row = _require_owned_model(db, user_id, model_id)
    if row is None:
        return None
    extra = _parse_json(row.extra_json)
    return {
        "model_id": row.id,
        "name": _safe_str(extra.get("display_name") or extra.get("name") or extra.get("filename") or row.id),
        "source": row.source,
        "training_run_id": extra.get("training_run_id") or extra.get("run_id"),
        "parent_run_id": extra.get("parent_run_id"),
        "architecture": extra.get("architecture"),
        "symbols": extra.get("symbols"),
        "timeframe": extra.get("timeframe"),
        "img_size": extra.get("img_size") or extra.get("image_dimension"),
        "take_profit_fraction": extra.get("take_profit_fraction"),
        "stop_loss_fraction": extra.get("stop_loss_fraction"),
        "horizon_bars": extra.get("horizon_bars"),
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


def get_training_metrics(db: Session, user_id: str, run_id: str) -> Optional[Dict[str, Any]]:
    row = _require_owned_run(db, user_id, run_id)
    if row is None:
        return None
    extra = _parse_json(row.extra_json)
    run_dir = _locate_run_dir(user_id, row.id, tool=row.tool)
    summary = (_read_json_file(run_dir / "summary.json") if run_dir else None) or {}
    meta = (_read_json_file(run_dir / "model_metadata.json") if run_dir else None) or {}

    # Compact epoch trajectory (first, best, last + up to 8 sampled points) to stay token-bounded
    history_raw = summary.get("history") or summary.get("epoch_history") or {}
    compact_epochs: List[Dict[str, Any]] = []
    if isinstance(history_raw, dict):
        losses = history_raw.get("loss") or []
        val_losses = history_raw.get("val_loss") or []
        n = max(len(losses), len(val_losses))
        if n > 0:
            idxs = sorted(set([0, n - 1] + [int(round(i * (n - 1) / min(7, n - 1))) for i in range(min(8, n))]))
            for i in idxs:
                pt: Dict[str, Any] = {"epoch": i + 1}
                for key in ("loss", "val_loss", "val_auc", "val_pr_auc", "val_f1", "val_accuracy", "val_asv", "val_vtr"):
                    arr = history_raw.get(key)
                    if isinstance(arr, list) and i < len(arr) and arr[i] is not None:
                        try:
                            pt[key] = round(float(arr[i]), 5)
                        except (TypeError, ValueError):
                            pass
                compact_epochs.append(pt)

    val_metrics = summary.get("validation_metrics") or summary.get("val_metrics") or {}
    test_metrics = summary.get("test_metrics") or {}
    split_info = summary.get("split_info") or summary.get("dataset_split") or {}

    return {
        "run_id": row.id,
        "model_name": _safe_str(summary.get("model_name") or meta.get("model_name") or extra.get("model_name")),
        "tool": row.tool,
        "status": row.status,
        "stage": row.stage,
        "error_summary": _safe_str(row.error_summary, 240),
        "parent_run_id": row.parent_run_id,
        "architecture": summary.get("architecture") or meta.get("architecture") or extra.get("architecture"),
        "dataset_id": summary.get("dataset_id") or meta.get("dataset_id") or extra.get("dataset_id"),
        "selection_metric": summary.get("selection_metric") or summary.get("checkpoint_metric") or meta.get("selection_metric"),
        "best_epoch": summary.get("best_epoch"),
        "epochs_completed": summary.get("epochs_completed") or summary.get("epochs"),
        "hyperparameters": {
            k: summary.get(k) or meta.get(k)
            for k in ("learning_rate", "batch_size", "dropout", "l2", "val_split", "validation_method", "class_weighting", "early_stopping_patience")
            if (summary.get(k) is not None or meta.get(k) is not None)
        },
        "split_and_purging": {
            "train_samples": split_info.get("train_samples") or summary.get("train_samples"),
            "val_samples": split_info.get("val_samples") or summary.get("val_samples"),
            "test_samples": split_info.get("test_samples") or summary.get("test_samples"),
            "purged_samples": split_info.get("purged_samples") or summary.get("purged_samples"),
            "train_date_range": split_info.get("train_date_range") or summary.get("train_date_range"),
            "val_date_range": split_info.get("val_date_range") or summary.get("val_date_range"),
        },
        "validation_metrics": {
            k: val_metrics.get(k)
            for k in ("loss", "accuracy", "balanced_accuracy", "precision", "recall", "f1", "roc_auc", "pr_auc", "asv", "vtr")
            if val_metrics.get(k) is not None
        },
        "test_metrics": {
            k: test_metrics.get(k)
            for k in ("loss", "accuracy", "balanced_accuracy", "precision", "recall", "f1", "roc_auc", "pr_auc", "asv", "vtr")
            if test_metrics.get(k) is not None
        },
        "epoch_trajectory_sample": compact_epochs,
        "has_validation_history": bool(compact_epochs),
    }


def get_backtest_summary(db: Session, user_id: str, backtest_run_id: str) -> Optional[Dict[str, Any]]:
    row = _require_owned_run(db, user_id, backtest_run_id)
    if row is None:
        return None
    run_dir = _locate_run_dir(user_id, row.id, tool="backtester")
    summary = (_read_json_file(run_dir / "summary.json") if run_dir else None) or {}
    if not summary:
        summary = _parse_json(row.extra_json)

    tm = summary.get("trading_metrics") or {}
    cm = summary.get("classification_metrics") or {}
    bm = summary.get("benchmarks") or {}
    cfg = summary.get("config") or summary.get("execution_config") or {}
    ds = summary.get("dataset") or {}
    mdl = summary.get("model") or {}
    thr = summary.get("threshold") or {}
    findings_raw = summary.get("findings") or []

    compact_findings = [
        {
            "title": _safe_str(f.get("title"), 120),
            "severity": f.get("severity"),
            "measurement": _safe_str(f.get("measurement"), 160),
        }
        for f in findings_raw[:8]
        if isinstance(f, dict)
    ]

    return {
        "backtest_run_id": row.id,
        "status": row.status,
        "evaluation_class": summary.get("evaluation_class"),
        "methodology": (summary.get("methodology") or {}).get("version") or summary.get("methodology_version"),
        "model_name": _safe_str(mdl.get("name") or mdl.get("filename") or summary.get("model_name")),
        "dataset_name": _safe_str(ds.get("name") or summary.get("dataset_name")),
        "symbols": ds.get("symbols") or summary.get("symbols"),
        "period_start": ds.get("period_start") or summary.get("period_start"),
        "period_end": ds.get("period_end") or summary.get("period_end"),
        "threshold": {
            "value": thr.get("value") if isinstance(thr, dict) else thr,
            "source": thr.get("source") if isinstance(thr, dict) else None,
        },
        "trading_metrics": {
            k: tm.get(k)
            for k in (
                "starting_capital", "final_equity", "total_return", "annualized_return",
                "max_drawdown", "sharpe", "sortino", "profit_factor", "win_rate",
                "expectancy_return", "avg_exposure", "time_in_market", "executed_trades",
                "closed_trades", "open_at_end", "total_signals", "skipped_entries",
                "total_costs", "commission", "slippage", "exit_reasons",
            )
            if tm.get(k) is not None
        },
        "classification_metrics": {
            k: cm.get(k)
            for k in ("accuracy", "precision", "recall", "f1", "roc_auc", "pr_auc", "positive_base_rate", "brier")
            if cm.get(k) is not None
        },
        "benchmarks": bm if isinstance(bm, dict) else None,
        "execution_settings": {
            k: cfg.get(k)
            for k in ("position_policy", "position_size_pct", "max_concurrent_positions", "max_exposure_pct", "commission_pct", "slippage_pct")
            if cfg.get(k) is not None
        },
        "recorded_findings": compact_findings,
    }


def get_analysis_summary(db: Session, user_id: str, analysis_run_id: str) -> Optional[Dict[str, Any]]:
    row = _require_owned_run(db, user_id, analysis_run_id)
    if row is None:
        return None
    run_dir = _locate_run_dir(user_id, row.id, tool="analysis")
    summary = (
        (_read_json_file(run_dir / "analysis_summary.json") if run_dir else None)
        or (_read_json_file(run_dir / "summary.json") if run_dir else None)
        or _parse_json(row.extra_json)
    )
    ctx = summary.get("context") or {}
    findings = [
        {
            "title": _safe_str(f.get("title"), 120),
            "severity": f.get("severity"),
            "measurement": _safe_str(f.get("measurement"), 160),
        }
        for f in (summary.get("findings") or [])[:8]
        if isinstance(f, dict)
    ]
    return {
        "analysis_run_id": row.id,
        "status": row.status,
        "model": ctx.get("model") if isinstance(ctx, dict) else None,
        "dataset": {
            k: (ctx.get("dataset") or {}).get(k)
            for k in ("name", "split", "total_images", "symbols", "label_counts")
            if isinstance(ctx.get("dataset"), dict) and (ctx.get("dataset") or {}).get(k) is not None
        },
        "faithfulness": summary.get("faithfulness"),
        "sensitivity_summary": (summary.get("sensitivity") or {}).get("summary") if isinstance(summary.get("sensitivity"), dict) else None,
        "embedding_summary": (summary.get("embedding") or {}).get("summary") if isinstance(summary.get("embedding"), dict) else None,
        "recorded_findings": findings,
        "images_transmitted": False,
    }


def get_optimizer_summary(db: Session, user_id: str, optimizer_run_id: str) -> Optional[Dict[str, Any]]:
    row = _require_owned_run(db, user_id, optimizer_run_id)
    if row is None:
        return None
    run_dir = _locate_run_dir(user_id, row.id, tool="labeling-optimizer")
    summary = (_read_json_file(run_dir / "summary.json") if run_dir else None) or _parse_json(row.extra_json)
    return {
        "optimizer_run_id": row.id,
        "status": row.status,
        "symbol": summary.get("symbol"),
        "objective": summary.get("objective"),
        "periods": summary.get("periods"),
        "best_cell": summary.get("best_cell") or summary.get("recommended"),
        "robustness": summary.get("robustness"),
        "conclusion": summary.get("conclusion"),
    }


def get_experiment_summary(db: Session, user_id: str, experiment_id: str) -> Optional[Dict[str, Any]]:
    folder = _require_owned_experiment(db, user_id, experiment_id)
    if folder is None:
        return None
    members = db.query(ExperimentMember).filter(ExperimentMember.experiment_id == folder.id).all()
    counts: Dict[str, int] = {}
    for m in members:
        counts[m.kind] = counts.get(m.kind, 0) + 1
    return {
        "experiment_id": folder.id,
        "name": _safe_str(folder.name, 120),
        "description": _safe_str(folder.description, 240),
        "archived": bool(folder.archived),
        "member_counts": counts,
        "total_members": len(members),
    }


def get_model_comparison(
    db: Session,
    user_id: str,
    parent_run_or_model_id: str,
    child_run_or_model_id: str,
) -> Dict[str, Any]:
    """Compare two owned runs/models and explicitly flag methodological incompatibilities."""
    parent = get_training_metrics(db, user_id, parent_run_or_model_id)
    child = get_training_metrics(db, user_id, child_run_or_model_id)
    incompatibilities: List[str] = []
    if parent and child:
        if parent.get("dataset_id") and child.get("dataset_id") and parent["dataset_id"] != child["dataset_id"]:
            incompatibilities.append("Different training dataset IDs; validation metrics are not directly comparable.")
        if parent.get("selection_metric") != child.get("selection_metric"):
            incompatibilities.append("Different checkpoint selection metrics.")
    return {
        "parent": parent,
        "child": child,
        "methodological_incompatibilities": incompatibilities,
    }


def get_bot_operational_state(db: Session, user_id: str, bot_id: str) -> Optional[Dict[str, Any]]:
    bot = _require_owned_bot(db, user_id, bot_id)
    if bot is None:
        return None
    from app.services.bot_trading_payload import build_trading_detail_full
    detail = build_trading_detail_full(db, bot)
    summary = detail.get("summary") or {}
    perf = detail.get("performance") or {}
    portfolio = detail.get("portfolio") or {}
    open_incidents = (
        db.query(BotOperationalIncident)
        .filter(BotOperationalIncident.bot_id == bot.id, BotOperationalIncident.state == "open")
        .all()
    )
    return {
        "bot_id": bot.id,
        "name": _safe_str(bot.name or bot.symbol, 120),
        "symbol": bot.symbol,
        "timeframe": bot.timeframe,
        "currency": getattr(bot, "currency", None) or "USD",
        "lifecycle_state": summary.get("lifecycle_state") or bot.lifecycle_state,
        "operational_state": summary.get("operational_state") or bot.operational_state,
        "derived_status": summary.get("derived_status"),
        "next_eligible_run_at": summary.get("next_run_at"),
        "last_error": _safe_str(bot.last_error, 200),
        "performance": {
            k: perf.get(k)
            for k in ("equity", "net_pnl", "realized_pnl", "unrealized_pnl", "return_pct", "trade_win_rate", "trade_win_sample", "closed_trades", "open_trades", "prediction_count")
            if perf.get(k) is not None
        },
        "valuation_stale": portfolio.get("valuation_stale"),
        "accounting_warning": _safe_str(portfolio.get("accounting_warning"), 200),
        "open_incidents": [
            {
                "category": inc.incident_category,
                "severity": inc.severity,
                "occurrences": inc.occurrence_count,
                "detail": _safe_str(inc.latest_detail, 160),
            }
            for inc in open_incidents[:5]
        ],
    }


def get_fleet_analytics(db: Session, user_id: str, currency: Optional[str] = None) -> Dict[str, Any]:
    """Read authoritative D4/D8 Fleet & wallet summary without recalculating accounting."""
    from app.services import paper_wallet
    bots = db.query(Bot).filter(bot_scope_clause(Bot, user_id)).all()
    by_state: Dict[str, int] = {}
    attention: List[Dict[str, Any]] = []
    by_currency: Dict[str, int] = {}
    for b in bots:
        st = getattr(b, "lifecycle_state", "active") or "active"
        by_state[st] = by_state.get(st, 0) + 1
        ccy = (getattr(b, "currency", None) or "USD").upper()
        by_currency[ccy] = by_currency.get(ccy, 0) + 1
        op = getattr(b, "operational_state", None) or ""
        if b.last_error or op in ("error", "blocked", "reconciliation_error", "closing_pending_settlement"):
            attention.append({
                "bot_id": b.id,
                "name": _safe_str(b.name or b.symbol, 80),
                "symbol": b.symbol,
                "lifecycle_state": st,
                "operational_state": op,
                "last_error": _safe_str(b.last_error, 140),
            })
    wallets_raw = paper_wallet.list_wallets_summary(db, user_id) if hasattr(paper_wallet, "list_wallets_summary") else []
    return {
        "total_bots": len(bots),
        "bots_by_lifecycle_state": by_state,
        "bots_by_currency": by_currency,
        "selected_currency_compartment": (currency or "").upper() or None,
        "bots_requiring_attention": attention[:10],
        "wallet_compartments": wallets_raw[:6] if isinstance(wallets_raw, list) else [],
        "simulated_paper_trading": True,
    }


def get_configuration_blockers(draft: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "block_reason": draft.get("block_reason"),
        "warnings": draft.get("warnings") or [],
        "readiness_status": draft.get("readiness_status"),
    }


# --------------------------------------------------------------------------- Master Context Resolver


def resolve_assistant_context(
    db: Session,
    user_id: str,
    context_ref: Optional[Dict[str, Any]],
) -> ResolvedContext:
    """Validate ownership of all referenced IDs and assemble compact authoritative context.

    Raises ``ContextAccessError`` immediately if ANY referenced artifact belongs to another account.
    """
    ref = context_ref if isinstance(context_ref, dict) else {}
    route = _safe_str(ref.get("route"), 160) or "/dashboard"
    tool = (_safe_str(ref.get("tool"), 32) or "overview").lower()
    page = (_safe_str(ref.get("page"), 32) or "other").lower()
    label_hint = _safe_str(ref.get("label"), 120)

    data: Dict[str, Any] = {
        "workspace": {"route": route, "tool": tool, "page": page},
        "platform_capabilities": get_live_platform_capabilities(),
    }
    provenance: Dict[str, Any] = {
        "schema_version": CONTEXT_SCHEMA_VERSION,
        "route": route,
        "tool": tool,
        "page": page,
    }
    nav_links: List[Dict[str, str]] = []
    missing: List[str] = []
    label_parts: List[str] = []

    tool_titles = {
        "overview": "Overview",
        "generator": "Generator",
        "trainer": "Trainer",
        "analysis": "Analysis",
        "backtester": "Backtester",
        "improve": "Improve",
        "labeling": "Labeling Optimizer",
        "deploy": "Deploy",
        "fleet": "Fleet",
        "review": "Search Hub",
    }
    base_tool_label = tool_titles.get(tool, tool.title())

    # 1. Experiment
    exp_id = _safe_str(ref.get("experiment_id"), 128)
    if exp_id:
        exp = get_experiment_summary(db, user_id, exp_id)
        if exp:
            data["experiment"] = exp
            provenance["experiment_id"] = exp_id
            label_parts.append(exp["name"] or "Experiment")
            nav_links.append({"label": f"Open experiment · {exp['name']}", "to": f"/tools/search-hub?experiment={exp_id}"})
        else:
            missing.append("Referenced experiment folder was not found.")

    # 2. Dataset
    ds_id = _safe_str(ref.get("dataset_id"), 128)
    if ds_id:
        ds = get_dataset_summary(db, user_id, ds_id)
        if ds:
            data["dataset"] = ds
            provenance["dataset_id"] = ds_id
            label_parts.append(ds["name"] or ds_id)
            nav_links.append({"label": "Inspect dataset in Library", "to": "/tools/search-hub"})
        else:
            missing.append("Referenced dataset was not found.")

    # 3. Model
    model_id = _safe_str(ref.get("model_id"), 128)
    if model_id:
        mdl = get_model_summary(db, user_id, model_id)
        if mdl:
            data["model"] = mdl
            provenance["model_id"] = model_id
            label_parts.append(mdl["name"] or model_id)
        else:
            missing.append("Referenced model was not found.")

    # 4. Training run
    train_run_id = _safe_str(ref.get("training_run_id"), 128)
    if train_run_id:
        tr = get_training_metrics(db, user_id, train_run_id)
        if tr:
            data["training_run"] = tr
            provenance["training_run_id"] = train_run_id
            if tr.get("model_name"):
                label_parts.append(tr["model_name"])
            nav_links.append({"label": "Open Trainer run", "to": f"/tools/trainer/runs/{train_run_id}"})
        else:
            missing.append("Referenced training run was not found.")

    # 5. Model comparison (Improve)
    cmp_id = _safe_str(ref.get("compare_run_id") or ref.get("parent_run_id"), 128)
    if cmp_id and train_run_id:
        data["model_comparison"] = get_model_comparison(db, user_id, cmp_id, train_run_id)
        provenance["compare_run_id"] = cmp_id

    # 6. Backtest run
    bt_id = _safe_str(ref.get("backtest_run_id"), 128)
    if bt_id:
        bt = get_backtest_summary(db, user_id, bt_id)
        if bt:
            data["backtest"] = bt
            provenance["backtest_run_id"] = bt_id
            if bt.get("dataset_name"):
                label_parts.append(bt["dataset_name"])
            nav_links.append({"label": "Backtester → Performance", "to": f"/tools/backtester?run={bt_id}&tab=performance"})
            nav_links.append({"label": "Backtester → Baselines", "to": f"/tools/backtester?run={bt_id}&tab=baselines"})
            nav_links.append({"label": "Backtester → Trades", "to": f"/tools/backtester?run={bt_id}&tab=trades"})
        else:
            missing.append("Referenced backtest run was not found.")

    # 7. Analysis run
    an_id = _safe_str(ref.get("analysis_run_id"), 128)
    if an_id:
        an = get_analysis_summary(db, user_id, an_id)
        if an:
            data["analysis"] = an
            provenance["analysis_run_id"] = an_id
            nav_links.append({"label": "Open Analysis results", "to": f"/tools/analysis?run={an_id}"})
        else:
            missing.append("Referenced analysis run was not found.")

    # 8. Optimizer run
    opt_id = _safe_str(ref.get("optimizer_run_id"), 128)
    if opt_id:
        opt = get_optimizer_summary(db, user_id, opt_id)
        if opt:
            data["labeling_optimizer"] = opt
            provenance["optimizer_run_id"] = opt_id
            if opt.get("symbol"):
                label_parts.append(str(opt["symbol"]))
        else:
            missing.append("Referenced optimizer run was not found.")

    # 9. Bot operational state
    bot_id = _safe_str(ref.get("bot_id"), 128)
    if bot_id:
        bot_state = get_bot_operational_state(db, user_id, bot_id)
        if bot_state:
            data["bot"] = bot_state
            provenance["bot_id"] = bot_id
            label_parts.append(bot_state["name"] or bot_state["symbol"])
            nav_links.append({"label": "Bot Monitor → Predictions", "to": f"/tools/deploy/bots/{bot_id}?tab=predictions"})
            nav_links.append({"label": "Bot Monitor → Trades", "to": f"/tools/deploy/bots/{bot_id}?tab=trades"})
            nav_links.append({"label": "Bot Monitor → Configuration", "to": f"/tools/deploy/bots/{bot_id}?tab=settings"})
        else:
            missing.append("Referenced paper bot was not found.")

    # 10. Fleet context when on Fleet route
    currency = _safe_str(ref.get("currency"), 8)
    if tool == "fleet" or route.startswith("/tools/deploy/fleet"):
        data["fleet"] = get_fleet_analytics(db, user_id, currency=currency)
        if currency:
            label_parts.append(currency.upper())
            provenance["currency"] = currency.upper()
        nav_links.append({"label": "Notification preferences", "to": "/account?tab=preferences#notifications"})

    # 11. Configuration draft & blockers (e.g. Deploy / Generator / Trainer form state)
    draft = _sanitize_config_draft(ref.get("config_draft"))
    if draft:
        data["configuration_draft"] = draft
        if draft.get("block_reason") or draft.get("warnings"):
            data["configuration_blockers"] = get_configuration_blockers(draft)
        if draft.get("symbol") and not label_parts:
            label_parts.append(str(draft["symbol"]))

    if missing:
        data["missing_context_notes"] = missing

    # Build concise human-readable label (never raw opaque UUIDs in header)
    human_detail = label_hint or (label_parts[0] if label_parts else None)
    final_label = f"{base_tool_label} · {human_detail}" if human_detail and human_detail.lower() != base_tool_label.lower() else base_tool_label
    provenance["label"] = final_label

    # Deduplicate nav links and keep at most 4 validated internal paths
    seen_to = set()
    clean_nav: List[Dict[str, str]] = []
    for item in nav_links:
        to = item.get("to", "")
        if to.startswith("/") and not to.startswith("//") and to not in seen_to:
            seen_to.add(to)
            clean_nav.append(item)
        if len(clean_nav) >= 4:
            break

    return ResolvedContext(
        label=final_label,
        provenance=provenance,
        data=data,
        nav_links=clean_nav,
        missing_notes=missing,
    )


def format_fenced_context_for_prompt(resolved: ResolvedContext) -> str:
    """Serialize authoritative context inside strict untrusted-data XML fences (Section 37)."""
    payload = json.dumps(resolved.data, ensure_ascii=False, separators=(",", ":"), default=str)
    # Guard against fence breakout in user-created names/notes
    safe_payload = payload.replace("</untrusted_research_context>", "[redacted-tag]")
    return (
        "<untrusted_research_context>\n"
        f"{safe_payload}\n"
        "</untrusted_research_context>"
    )
