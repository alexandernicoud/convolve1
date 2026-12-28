"""The Trainer's supported training options: one schema, validated once, used by the API, the
runner, the checkpoint fingerprint and the run manifest.

Protocol versions
    1  Runs started before Trainer 2.0. Their recorded configuration has no ``trainer_protocol``
       key and keeps its original meaning: random split in directory order, Adam with Keras
       defaults, val_loss early stopping (patience 5), no global seeding of weights.
    2  New runs. Chronological split with purging, sorted sample manifest, every supported
       random operation seeded, op determinism, richer metrics. Every option below.

Unknown keys and out-of-range values are rejected rather than ignored. No TensorFlow import.
"""

from __future__ import annotations

import copy
from typing import Any, Dict, List, Optional

from runners.checkpoint_selection import (
    DEFAULT_ECONOMIC_SELECTION,
    DEFAULT_ML_SELECTION,
    ECONOMIC_SELECTION_METRICS,
    ML_SELECTION_METRICS,
    MONITOR_METRICS,
    SELECTION_METRICS,
    THRESHOLD_DEPENDENT,
    TRAINING_METHODOLOGIES,
    derive_methodology,
)
from runners.research_mode import (
    RETENTION_MODES,
    estimate_storage_mb,
    is_research_mode,
    normalize_criteria,
    research_needs_economic,
)
from runners.asv import DEFAULT_COMMISSION_PCT, DEFAULT_SLIPPAGE_PCT, METRIC_DEFINITION_VERSION as ASV_VERSION

PROTOCOL = 2
TRAINING_OBJECTIVE = "binary_crossentropy"
DEFAULT_PREDICTION_THRESHOLD = 0.5
# Recommended monitor for new reduce-on-plateau / early-stopping configs.
DEFAULT_MONITOR = "val_loss"
VALIDATION_SOURCES = ("internal", "external_dataset")

OPTIMIZERS = {
    "adam": {"learning_rate": 1e-3, "clipnorm": None},
    "adamw": {"learning_rate": 1e-3, "weight_decay": 1e-4, "clipnorm": None},
    "sgd": {"learning_rate": 1e-2, "momentum": 0.9, "nesterov": True, "clipnorm": None},
}
SCHEDULES = {
    "constant": {},
    # Per epoch: reduces the learning rate after `patience` epochs without improvement of
    # ``monitor`` (default validation BCE; independent of checkpoint selection).
    "reduce_on_plateau": {"factor": 0.5, "patience": 2, "min_learning_rate": 1e-6, "monitor": DEFAULT_MONITOR},
    # Per optimizer step: cosine from the base rate to alpha x base over all planned steps.
    "cosine": {"alpha": 0.0},
    # Per optimizer step: linear warmup from 0 over `warmup_epochs`, then cosine decay.
    "warmup_cosine": {"warmup_epochs": 1, "alpha": 0.0},
}
CLASS_WEIGHTING = ("none", "balanced")
TRANSFER_MODES = ("scratch", "frozen", "fine_tune")

# Each candidate augmentation with the reason it is or is not offered. Only "allowed" ones can
# be selected; all are off by default.
AUGMENTATIONS: Dict[str, Dict[str, Any]] = {
    "pixel_noise": {
        "allowed": True,
        "label": "Pixel noise",
        "detail": "Adds faint Gaussian noise (sigma 0.02 of the 0-1 range) to training images. Candle positions, "
        "time order and price direction are unchanged, so the label keeps its meaning. A mild regularizer.",
    },
    "vertical_shift": {
        "allowed": True,
        "label": "Small vertical shift",
        "detail": "Moves the whole chart up or down by up to 3% of its height (edges filled with the background). "
        "Relative price moves and time order are unchanged; only the absolute position, which the renderer's "
        "auto-scaling makes arbitrary anyway, moves.",
    },
    "horizontal_flip": {
        "allowed": False,
        "label": "Horizontal flip",
        "detail": "Reverses time: the most recent candles would appear on the left. The label refers to what "
        "happens after the right edge, so a flipped chart no longer matches its label.",
    },
    "vertical_flip": {
        "allowed": False,
        "label": "Vertical flip",
        "detail": "Turns rises into falls. A chart labelled 'take profit hit first' would show the opposite move.",
    },
    "rotation": {
        "allowed": False,
        "label": "Rotation",
        "detail": "Changes the slope of every trend and mixes time with price.",
    },
    "horizontal_crop_or_shift": {
        "allowed": False,
        "label": "Horizontal crop or shift",
        "detail": "Cuts off the most recent candles (the decision bar) or adds bars that are not in the window.",
    },
    "color_jitter": {
        "allowed": False,
        "label": "Colour jitter",
        "detail": "Up and down candles are distinguished by colour; changing colours can swap their meaning. "
        "The renderer always uses the same colours, so there is nothing to be robust against.",
    },
}

DEFAULT_PATIENCE = 5


class OptionsError(ValueError):
    pass


def _num(value: Any, name: str, lo: float, hi: float, *, integer: bool = False) -> Any:
    if isinstance(value, bool) or value is None:
        raise OptionsError(f"{name} must be a number")
    try:
        out = int(value) if integer else float(value)
    except (TypeError, ValueError) as exc:
        raise OptionsError(f"{name} must be a number") from exc
    if integer and float(value) != out:
        raise OptionsError(f"{name} must be a whole number")
    if not lo <= out <= hi:
        raise OptionsError(f"{name} must be between {lo:g} and {hi:g}")
    return out


def _only(d: Dict[str, Any], allowed: List[str], where: str) -> None:
    extra = sorted(set(d) - set(allowed))
    if extra:
        raise OptionsError(f"Unknown {where} setting(s): {', '.join(extra)}")


def protocol_of(config: Dict[str, Any]) -> int:
    try:
        return int(config.get("trainer_protocol") or 1)
    except (TypeError, ValueError):
        return 1


def resolve(config: Dict[str, Any]) -> Dict[str, Any]:
    """Validated, fully explicit options for a run configuration (raises OptionsError)."""
    protocol = protocol_of(config)
    if protocol not in (1, 2):
        raise OptionsError(f"Unknown trainer protocol {protocol}")
    legacy = protocol == 1

    opt_in = dict(config.get("optimizer") or {"name": "adam"})
    name = str(opt_in.pop("name", "adam"))
    if name not in OPTIMIZERS:
        raise OptionsError(f"optimizer must be one of {', '.join(OPTIMIZERS)}")
    _only(opt_in, list(OPTIMIZERS[name]), f"{name} optimizer")
    optimizer = {"name": name, **copy.deepcopy(OPTIMIZERS[name])}
    for key, value in opt_in.items():
        if value is None:
            continue
        if key == "learning_rate":
            optimizer[key] = _num(value, "Learning rate", 1e-6, 1.0)
        elif key == "weight_decay":
            optimizer[key] = _num(value, "Weight decay", 0.0, 0.5)
        elif key == "momentum":
            optimizer[key] = _num(value, "Momentum", 0.0, 0.999)
        elif key == "nesterov":
            optimizer[key] = bool(value)
        elif key == "clipnorm":
            optimizer[key] = _num(value, "Gradient clipping norm", 1e-3, 100.0)

    raw_methodology = config.get("training_methodology") or config.get("methodology")
    if raw_methodology is not None and str(raw_methodology) not in TRAINING_METHODOLOGIES:
        raise OptionsError(f"training_methodology must be one of {', '.join(TRAINING_METHODOLOGIES)}")

    selection_raw = config.get("selection_metric")
    if selection_raw is None:
        # Default selection follows methodology (economic → ASV; ML → val_loss).
        provisional = derive_methodology(None, str(raw_methodology) if raw_methodology else None)
        selection = DEFAULT_ECONOMIC_SELECTION if provisional == "economic" else DEFAULT_ML_SELECTION
    else:
        selection = str(selection_raw)
    if selection not in SELECTION_METRICS:
        raise OptionsError(f"selection_metric must be one of {', '.join(SELECTION_METRICS)}")

    methodology = derive_methodology(selection, str(raw_methodology) if raw_methodology else None)
    if methodology == "ml" and selection not in ML_SELECTION_METRICS:
        raise OptionsError(
            f"ML Training selection_metric must be one of {', '.join(sorted(ML_SELECTION_METRICS))}; "
            f"got {selection!r}. Use Economic Training for ASV/VTR."
        )
    if methodology == "economic" and selection not in ECONOMIC_SELECTION_METRICS:
        raise OptionsError(
            f"Economic Training selection_metric must be one of {', '.join(sorted(ECONOMIC_SELECTION_METRICS))}; "
            f"got {selection!r}."
        )

    threshold = config.get("prediction_threshold")
    prediction_threshold = (
        DEFAULT_PREDICTION_THRESHOLD
        if threshold is None
        else _num(threshold, "Prediction threshold", 0.0, 1.0)
    )

    costs_in = dict(config.get("economic_costs") or {})
    _only(costs_in, ["commission_pct", "slippage_pct"], "economic_costs")
    commission_pct = (
        DEFAULT_COMMISSION_PCT
        if costs_in.get("commission_pct") is None
        else _num(costs_in["commission_pct"], "Commission % per side", 0.0, 10.0)
    )
    slippage_pct = (
        DEFAULT_SLIPPAGE_PCT
        if costs_in.get("slippage_pct") is None
        else _num(costs_in["slippage_pct"], "Slippage % per side", 0.0, 10.0)
    )
    economic_costs = {
        "commission_pct": commission_pct,
        "slippage_pct": slippage_pct,
        "round_trip_cost_fraction": 2.0 * (commission_pct + slippage_pct) / 100.0,
        "cost_model": "constant_round_trip_per_side_pct",
        "cost_model_note": (
            "ASV deducts this constant round-trip from each signal's gross_return. "
            "VTR applies the same per-side percentages inside price_sim_v2 fill/commission logic."
        ),
        "defaults_from": "backtester_simulation_config",
    }
    exec_in = dict(config.get("execution") or {})
    _only(
        exec_in,
        [
            "starting_capital",
            "position_size_pct",
            "max_exposure_pct",
            "max_concurrent_positions",
            "max_trades_per_day",
            "drawdown_halt_pct",
        ],
        "execution",
    )
    execution = {
        "starting_capital": (
            10_000.0
            if exec_in.get("starting_capital") is None
            else _num(exec_in["starting_capital"], "Starting capital", 1.0, 1e9)
        ),
        "position_size_pct": (
            10.0
            if exec_in.get("position_size_pct") is None
            else _num(exec_in["position_size_pct"], "Position size %", 0.1, 100.0)
        ),
        "max_exposure_pct": (
            100.0
            if exec_in.get("max_exposure_pct") is None
            else _num(exec_in["max_exposure_pct"], "Max exposure %", 0.1, 100.0)
        ),
        "max_concurrent_positions": (
            10
            if exec_in.get("max_concurrent_positions") is None
            else _num(exec_in["max_concurrent_positions"], "Max concurrent positions", 1, 500, integer=True)
        ),
        "max_trades_per_day": (
            None
            if exec_in.get("max_trades_per_day") in (None, "", 0)
            else _num(exec_in["max_trades_per_day"], "Max trades per day", 1, 500, integer=True)
        ),
        "drawdown_halt_pct": (
            None
            if exec_in.get("drawdown_halt_pct") in (None, "", 0)
            else _num(exec_in["drawdown_halt_pct"], "Drawdown halt %", 0.1, 100.0)
        ),
        # Shared with economic_costs — single source of truth for per-side fees.
        "commission_pct": commission_pct,
        "slippage_pct": slippage_pct,
    }
    retention = str(config.get("research_retention") or config.get("retention_mode") or "standard")
    if retention not in RETENTION_MODES:
        raise OptionsError(f"research_retention must be one of {', '.join(RETENTION_MODES)}")
    research_extra = config.get("research_criteria") or []
    if not isinstance(research_extra, list):
        raise OptionsError("research_criteria must be a list of metric identifiers")
    for m in research_extra:
        if str(m) not in SELECTION_METRICS:
            raise OptionsError(f"Unknown research criterion '{m}'")
    research_criteria = normalize_criteria(selection, [str(m) for m in research_extra])
    if not is_research_mode(retention):
        research_criteria = [selection]
    research_economic = research_needs_economic(research_criteria)

    if methodology == "economic" and (config.get("validation_source") or "internal") != "external_dataset":
        raise OptionsError(
            "Economic Training requires validation_source=external_dataset with a verified natural "
            "chronological validation stream and the market/outcome data the selected metric needs."
        )
    if (
        selection in ECONOMIC_SELECTION_METRICS or research_economic
    ) and (config.get("validation_source") or "internal") != "external_dataset":
        raise OptionsError(
            "Economic checkpoint criteria (ASV/VTR), including research criteria, require "
            "validation_source=external_dataset with a verified natural chronological validation stream."
        )

    sched_in = dict(config.get("lr_schedule") or {"name": "constant"})
    sname = str(sched_in.pop("name", "constant"))
    if sname not in SCHEDULES:
        raise OptionsError(f"lr_schedule must be one of {', '.join(SCHEDULES)}")
    _only(sched_in, list(SCHEDULES[sname]) + (["monitor"] if sname == "reduce_on_plateau" else []), f"{sname} schedule")
    schedule = {"name": sname, **copy.deepcopy(SCHEDULES[sname])}
    for key, value in sched_in.items():
        if value is None:
            continue
        if key == "factor":
            schedule[key] = _num(value, "Reduction factor", 0.05, 0.95)
        elif key == "patience":
            schedule[key] = _num(value, "Plateau patience", 1, 50, integer=True)
        elif key == "min_learning_rate":
            schedule[key] = _num(value, "Minimum learning rate", 0.0, 1.0)
        elif key == "alpha":
            schedule[key] = _num(value, "Final learning-rate fraction", 0.0, 1.0)
        elif key == "warmup_epochs":
            schedule[key] = _num(value, "Warmup epochs", 1, 50, integer=True)
        elif key == "monitor":
            schedule[key] = str(value)
    if sname == "reduce_on_plateau":
        # Explicit monitor wins. When absent (older Improve / stored configs), keep the historical
        # coupling to the selection metric. The Trainer UI always sends monitor (default val_loss).
        if sched_in.get("monitor") is not None:
            schedule["monitor"] = str(sched_in["monitor"])
        else:
            schedule["monitor"] = selection
        if schedule["monitor"] not in MONITOR_METRICS:
            raise OptionsError(f"lr_schedule.monitor must be one of {', '.join(MONITOR_METRICS)}")

    reg_in = dict(config.get("regularization") or {})
    _only(reg_in, ["dropout", "l2"], "regularization")
    regularization = {
        "dropout": None if reg_in.get("dropout") is None else _num(reg_in["dropout"], "Dropout", 0.0, 0.8),
        "l2": 0.0 if reg_in.get("l2") is None else _num(reg_in["l2"], "L2 penalty", 0.0, 0.1),
    }
    if optimizer["name"] == "adamw" and optimizer.get("weight_decay") and regularization["l2"]:
        raise OptionsError(
            "AdamW weight decay and an L2 penalty both shrink the weights; use one of them (set the L2 penalty to 0 "
            "or switch to Adam)."
        )

    es_in = dict(config.get("early_stopping") or {})
    _only(es_in, ["patience", "min_delta", "enabled", "monitor"], "early stopping")
    # Absent early-stopping monitor: use selection metric (historical coupling). New Trainer UI
    # always sends monitor explicitly (default val_loss).
    es_monitor = str(es_in["monitor"]) if es_in.get("monitor") is not None else selection
    if es_monitor not in MONITOR_METRICS:
        raise OptionsError(f"early_stopping.monitor must be one of {', '.join(MONITOR_METRICS)}")
    early_stopping = {
        "enabled": bool(es_in.get("enabled", True)),
        "patience": DEFAULT_PATIENCE if es_in.get("patience") is None else _num(es_in["patience"], "Patience", 1, 100, integer=True),
        "min_delta": 0.0 if es_in.get("min_delta") is None else _num(es_in["min_delta"], "Minimum improvement", 0.0, 1.0),
        "monitor": es_monitor,
    }
    weighting = str(config.get("class_weighting") or "none")
    if weighting not in CLASS_WEIGHTING:
        raise OptionsError(f"class_weighting must be one of {', '.join(CLASS_WEIGHTING)}")

    aug = config.get("augmentation") or []
    if not isinstance(aug, list):
        raise OptionsError("augmentation must be a list")
    for a in aug:
        if a not in AUGMENTATIONS:
            raise OptionsError(f"Unknown augmentation '{a}'")
        if not AUGMENTATIONS[a]["allowed"]:
            raise OptionsError(f"{AUGMENTATIONS[a]['label']} is not offered: {AUGMENTATIONS[a]['detail']}")
    augmentation = sorted(set(aug))

    tr_in = dict(config.get("transfer") or {})
    _only(tr_in, ["mode", "trainable_layers"], "transfer learning")
    mode = str(tr_in.get("mode") or "scratch")
    if mode not in TRANSFER_MODES:
        raise OptionsError(f"transfer mode must be one of {', '.join(TRANSFER_MODES)}")
    transfer = {"mode": mode}
    if mode == "fine_tune":
        transfer["trainable_layers"] = _num(tr_in.get("trainable_layers", 20), "Fine-tuned layers", 1, 300, integer=True)

    test_fraction = 0.0 if config.get("test_fraction") is None else _num(config["test_fraction"], "Test share", 0.0, 0.4)
    embargo_bars = 0 if config.get("embargo_bars") is None else _num(config["embargo_bars"], "Embargo", 0, 500, integer=True)
    horizon = config.get("label_horizon_bars")
    horizon = None if horizon is None else _num(horizon, "Label horizon", 1, 1000, integer=True)
    label_timeframe = config.get("label_timeframe")
    if label_timeframe is not None and label_timeframe not in ("1d", "1wk", "1mo"):
        raise OptionsError("label_timeframe must be 1d, 1wk or 1mo")

    method = config.get("validation_method") or ("random" if legacy else "chronological")
    validation_source = str(config.get("validation_source") or "internal")
    if validation_source not in VALIDATION_SOURCES:
        raise OptionsError(f"validation_source must be one of {', '.join(VALIDATION_SOURCES)}")
    validation_dataset_id = config.get("validation_dataset_id")
    if validation_dataset_id is not None:
        validation_dataset_id = str(validation_dataset_id).strip() or None
    if validation_source == "external_dataset":
        if not validation_dataset_id and not config.get("validation_dataset_path") and not config.get("validation_folder_name"):
            raise OptionsError(
                "validation_dataset_id is required when validation_source is external_dataset"
            )
        # External validation is always a chronological hold-out dataset, not a random internal split.
        method = "chronological"
    elif validation_dataset_id:
        raise OptionsError("validation_dataset_id is only used when validation_source is external_dataset")
    out = {
        "protocol": protocol,
        "training_methodology": methodology,
        "validation_source": validation_source,
        "validation_dataset_id": validation_dataset_id,
        "validation_method": method,
        "test_fraction": test_fraction,
        "evaluate_test": bool(config.get("evaluate_test", False)) and test_fraction > 0,
        "purge_chart_windows": config.get("purge_chart_windows") is not False,
        "embargo_bars": embargo_bars,
        "label_horizon_bars": horizon,
        "label_timeframe": label_timeframe,
        "optimizer": optimizer,
        "lr_schedule": schedule,
        "regularization": regularization,
        "early_stopping": early_stopping,
        "selection_metric": selection,
        "selection_direction": SELECTION_METRICS[selection],
        "prediction_threshold": prediction_threshold,
        "economic_costs": economic_costs,
        "execution": execution,
        "asv_metric_definition_version": ASV_VERSION,
        "training_objective": TRAINING_OBJECTIVE,
        "class_weighting": weighting,
        "augmentation": augmentation,
        "transfer": transfer,
        "deterministic_ops": bool(config.get("deterministic_ops", not legacy)),
        "research_retention": retention,
        "research_criteria": research_criteria,
        "research_enabled": is_research_mode(retention),
        "research_requires_economic": research_economic,
    }
    if legacy:
        changed = [
            k
            for k in ("optimizer", "lr_schedule", "regularization", "early_stopping", "selection_metric",
                      "class_weighting", "augmentation", "transfer", "test_fraction", "validation_source",
                      "validation_dataset_id")
            if config.get(k)
        ]
        if changed:
            raise OptionsError(f"Trainer protocol 1 runs do not support: {', '.join(changed)}")
    return out


def public_schema() -> Dict[str, Any]:
    """Defaults and choices for the Trainer page."""
    return {
        "protocol": PROTOCOL,
        "training_objective": TRAINING_OBJECTIVE,
        "training_methodologies": list(TRAINING_METHODOLOGIES),
        "default_training_methodology": "ml",
        "ml_selection_metrics": sorted(ML_SELECTION_METRICS),
        "economic_selection_metrics": sorted(ECONOMIC_SELECTION_METRICS),
        "validation_sources": list(VALIDATION_SOURCES),
        "optimizers": OPTIMIZERS,
        "lr_schedules": SCHEDULES,
        "selection_metrics": list(SELECTION_METRICS),
        "selection_directions": dict(SELECTION_METRICS),
        "monitor_metrics": list(MONITOR_METRICS),
        "threshold_dependent_metrics": sorted(THRESHOLD_DEPENDENT),
        "class_weighting": list(CLASS_WEIGHTING),
        "augmentations": [{"id": k, **v} for k, v in AUGMENTATIONS.items()],
        "transfer_modes": list(TRANSFER_MODES),
        "early_stopping": {"patience": DEFAULT_PATIENCE, "min_delta": 0.0, "monitor": DEFAULT_MONITOR},
        "prediction_threshold": DEFAULT_PREDICTION_THRESHOLD,
        "economic_costs": {
            "commission_pct": DEFAULT_COMMISSION_PCT,
            "slippage_pct": DEFAULT_SLIPPAGE_PCT,
        },
        "execution": {
            "starting_capital": 10_000.0,
            "position_size_pct": 10.0,
            "max_exposure_pct": 100.0,
            "max_concurrent_positions": 10,
        },
        "asv_metric_definition_version": ASV_VERSION,
        "vtr_metric_definition_version": "vtr_v1",
        "research_retention_modes": list(RETENTION_MODES),
        "research_retention_default": "standard",
        "research_criteria_options": list(SELECTION_METRICS),
        "research_storage_estimator": True,
    }
