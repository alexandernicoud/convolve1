"""Resolve training / checkpoint-selection identity for saved models.

Infers methodology only from recorded summary/options/checkpoint fields.
Does not fabricate economic results for historical runs that never computed them.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

ECONOMIC_METRICS = frozenset({"val_asv", "val_vtr"})

SELECTION_LABELS = {
    "val_loss": "Validation BCE",
    "val_accuracy": "Validation accuracy",
    "val_balanced_accuracy": "Validation balanced accuracy",
    "val_precision": "Validation precision",
    "val_f1": "Validation F1",
    "val_auc": "Validation ROC-AUC",
    "val_pr_auc": "Validation PR-AUC",
    "val_asv": "Annualised Signal Value",
    "val_vtr": "Validation Trading Return",
}


def _opts(summary: Optional[Dict[str, Any]], meta: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    summary = summary or {}
    meta = meta or {}
    for src in (
        summary.get("options"),
        (summary.get("config") if isinstance(summary.get("config"), dict) else None),
        (meta.get("training_config") if isinstance(meta.get("training_config"), dict) else None),
    ):
        if isinstance(src, dict) and src:
            return src
    return {}


def selection_metric_id(summary: Optional[Dict[str, Any]], meta: Optional[Dict[str, Any]] = None) -> str:
    summary = summary or {}
    opts = _opts(summary, meta)
    cs = summary.get("checkpoint_selection") if isinstance(summary.get("checkpoint_selection"), dict) else {}
    stopping = summary.get("stopping") if isinstance(summary.get("stopping"), dict) else {}
    for candidate in (
        cs.get("metric"),
        stopping.get("selection_metric"),
        opts.get("selection_metric"),
        summary.get("best_epoch_monitor"),
    ):
        if isinstance(candidate, str) and candidate:
            return candidate
    return "val_loss"


def training_methodology(summary: Optional[Dict[str, Any]], meta: Optional[Dict[str, Any]] = None) -> str:
    summary = summary or {}
    opts = _opts(summary, meta)
    explicit = (
        summary.get("training_methodology")
        or opts.get("training_methodology")
        or opts.get("methodology")
    )
    if explicit in ("ml", "economic"):
        return explicit
    # Justified inference: economic selection metrics imply Economic Training for older runs.
    if selection_metric_id(summary, meta) in ECONOMIC_METRICS:
        return "economic"
    return "ml"


def research_retention(summary: Optional[Dict[str, Any]], meta: Optional[Dict[str, Any]] = None) -> str:
    summary = summary or {}
    opts = _opts(summary, meta)
    research = summary.get("research") if isinstance(summary.get("research"), dict) else {}
    retention = research.get("retention") or opts.get("research_retention") or "standard"
    return retention if retention in ("standard", "research_efficient", "research_full") else "standard"


def identity_block(
    summary: Optional[Dict[str, Any]],
    meta: Optional[Dict[str, Any]] = None,
    *,
    research_lineage: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Compact identity for Search Hub / metadata / manifests."""
    summary = summary or {}
    opts = _opts(summary, meta)
    cs = summary.get("checkpoint_selection") if isinstance(summary.get("checkpoint_selection"), dict) else {}
    metric = selection_metric_id(summary, meta)
    methodology = training_methodology(summary, meta)
    retention = research_retention(summary, meta)
    research = summary.get("research") if isinstance(summary.get("research"), dict) else {}

    # Research-derived models: displayed selection is the criterion used for this artifact.
    lineage = research_lineage or {}
    if lineage.get("selection_criterion"):
        metric = str(lineage["selection_criterion"])
    selected_epoch = lineage.get("source_checkpoint_epoch") or lineage.get("source_epoch")
    if selected_epoch is None:
        selected_epoch = cs.get("epoch") if cs.get("status") == "selected" else summary.get("best_epoch")
    selected_value = lineage.get("selection_metric_value")
    if selected_value is None and cs.get("status") == "selected":
        selected_value = cs.get("value")

    out: Dict[str, Any] = {
        "training_methodology": methodology,
        "training_objective": opts.get("training_objective") or "binary_crossentropy",
        "selection_metric": metric,
        "selection_metric_label": SELECTION_LABELS.get(metric, metric),
        "selection_direction": opts.get("selection_direction")
        or cs.get("direction")
        or ("min" if metric == "val_loss" else "max"),
        "selected_epoch": int(selected_epoch) if isinstance(selected_epoch, (int, float)) else None,
        "selected_metric_value": selected_value,
        "prediction_threshold": opts.get("prediction_threshold")
        or (
            (summary.get("stopping") or {}).get("prediction_threshold")
            if isinstance(summary.get("stopping"), dict)
            else None
        ),
        "validation_source": opts.get("validation_source") or "internal",
        "validation_dataset_id": opts.get("validation_dataset_id"),
        "research_retention": retention,
        "research_enabled": retention in ("research_efficient", "research_full")
        or bool(research.get("enabled")),
    }
    if lineage:
        out["research_derived"] = True
        out["research_lineage"] = {
            "parent_research_run_id": lineage.get("parent_research_run_id"),
            "source_checkpoint_epoch": lineage.get("source_checkpoint_epoch") or lineage.get("source_epoch"),
            "selection_criterion": lineage.get("selection_criterion") or metric,
            "selection_metric_value": lineage.get("selection_metric_value") or selected_value,
            "original_training_methodology": lineage.get("original_training_methodology") or methodology,
            "prediction_threshold": lineage.get("prediction_threshold") or out.get("prediction_threshold"),
        }
        # Displayed methodology for an economically selected research checkpoint is economic
        # when the criterion is ASV/VTR, while lineage preserves the parent methodology.
        if metric in ECONOMIC_METRICS:
            out["training_methodology"] = "economic"
            out["parent_training_methodology"] = lineage.get("original_training_methodology") or methodology
    arch = (summary.get("model") or {}).get("architecture") if isinstance(summary.get("model"), dict) else None
    if arch:
        out["architecture"] = arch
    elif isinstance(opts.get("architecture"), str):
        out["architecture"] = opts["architecture"]
    val_period = None
    setup = summary.get("training_setup") if isinstance(summary.get("training_setup"), dict) else {}
    if setup.get("val_period"):
        val_period = setup.get("val_period")
    elif isinstance(setup.get("split"), dict) and setup["split"].get("val_period"):
        val_period = setup["split"].get("val_period")
    if val_period is not None:
        out["validation_period"] = val_period
    if opts.get("economic_costs"):
        out["economic_costs"] = opts["economic_costs"]
    if opts.get("execution"):
        out["execution"] = opts["execution"]
    return {k: v for k, v in out.items() if v is not None}


def card_label(identity: Dict[str, Any]) -> str:
    """Compact Search Hub card label."""
    if identity.get("research_derived"):
        crit = identity.get("selection_metric_label") or identity.get("selection_metric") or "research"
        return f"Research · {crit}"
    methodology = identity.get("training_methodology") or "ml"
    metric = identity.get("selection_metric") or "val_loss"
    if methodology == "economic" or metric in ECONOMIC_METRICS:
        if metric == "val_vtr":
            return "Economic · VTR"
        if metric == "val_asv":
            return "Economic · ASV"
        return "Economic"
    label = identity.get("selection_metric_label") or metric
    return f"ML · {label}"


def parse_research_model_id(asset_id: str) -> Optional[Dict[str, Any]]:
    """``{parent_run_id}.e{NNNN}`` research-derived library id."""
    if ".e" not in asset_id:
        return None
    parent, _, suffix = asset_id.rpartition(".e")
    if not parent or not suffix.isdigit():
        return None
    return {"parent_run_id": parent, "epoch": int(suffix)}
