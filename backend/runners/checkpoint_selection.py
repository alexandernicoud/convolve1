"""Centralised checkpoint selection for Trainer protocol 2.

Training still minimises binary cross-entropy. This module only decides which epoch's
weights are retained, independently of early stopping and of the learning-rate schedule.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence

import numpy as np
import tensorflow as tf

# Metric id -> direction. Threshold-dependent metrics use the configured prediction threshold
# when Keras / EpochScores compute the underlying confusion counts.
SELECTION_METRICS: Dict[str, str] = {
    "val_loss": "min",
    "val_accuracy": "max",
    "val_balanced_accuracy": "max",
    "val_precision": "max",
    "val_f1": "max",
    "val_auc": "max",
    "val_pr_auc": "max",
    # Economic (Phase 3/4). Require eligible natural validation; threshold-dependent.
    "val_asv": "max",
    "val_vtr": "max",
}

# Early stopping may monitor any selection metric, including ASV/VTR. Reduce-on-plateau may too,
# but the Trainer does not auto-couple economic selection to the LR schedule.
MONITOR_METRICS: Dict[str, str] = dict(SELECTION_METRICS)

# Metrics that need economic eligibility before selection.
ECONOMIC_SELECTION_METRICS = frozenset({"val_asv", "val_vtr"})

# Product methodology bifurcation (Phase 5). Checkpoint selection still uses SELECTION_METRICS.
TRAINING_METHODOLOGIES = ("ml", "economic")
ML_SELECTION_METRICS = frozenset(
    {
        "val_loss",
        "val_accuracy",
        "val_balanced_accuracy",
        "val_precision",
        "val_f1",
        "val_auc",
        "val_pr_auc",
    }
)
DEFAULT_ML_SELECTION = "val_loss"
DEFAULT_ECONOMIC_SELECTION = "val_asv"


def derive_methodology(selection_metric: Optional[str], explicit: Optional[str] = None) -> str:
    """Resolve training methodology. Explicit wins; otherwise derive from selection metric."""
    if explicit in TRAINING_METHODOLOGIES:
        return str(explicit)
    if selection_metric in ECONOMIC_SELECTION_METRICS:
        return "economic"
    return "ml"

THRESHOLD_DEPENDENT = frozenset(
    {
        "val_accuracy",
        "val_balanced_accuracy",
        "val_precision",
        "val_f1",
        "val_recall",
        "accuracy",
        "balanced_accuracy",
        "precision",
        "f1",
        "recall",
        "tp",
        "tn",
        "fp",
        "fn",
        "val_tp",
        "val_tn",
        "val_fp",
        "val_fn",
        "val_positive_predictions",
        "val_positive_rate",
        "val_asv",
        "val_asf",
        "val_nse",
        "val_positive_signals",
        "val_econ_positive_signals",
        "val_econ_negative_signals",
        "val_signal_tp",
        "val_signal_sl",
        "val_signal_timeout",
        "val_vtr",
        "val_vtr_total_return",
        "val_vtr_executed_trades",
        "val_vtr_signals_generated",
        "val_incremental_vtr",
    }
)


@dataclass(frozen=True)
class MetricSpec:
    metric_id: str
    direction: str  # "min" | "max"
    threshold_dependent: bool

    @property
    def mode(self) -> str:
        return self.direction


def metric_spec(metric_id: str) -> MetricSpec:
    if metric_id not in SELECTION_METRICS:
        raise KeyError(metric_id)
    return MetricSpec(
        metric_id=metric_id,
        direction=SELECTION_METRICS[metric_id],
        threshold_dependent=metric_id in THRESHOLD_DEPENDENT,
    )


def is_better(candidate: float, best: float, direction: str, min_delta: float = 0.0) -> bool:
    if direction == "min":
        return candidate < best - float(min_delta)
    return candidate > best + float(min_delta)


def select_best_epoch(
    history: Sequence[Dict[str, Any]],
    metric_id: str,
    *,
    min_delta: float = 0.0,
) -> Dict[str, Any]:
    """Pick the best eligible epoch for ``metric_id``.

    Undefined / non-finite metric values are skipped (never treated as wins).
    Ties keep the earliest epoch (deterministic, matches Keras EarlyStopping's strict compare).
    Never falls back to another metric.
    """
    if metric_id not in SELECTION_METRICS:
        return {
            "status": "unknown_metric",
            "metric": metric_id,
            "epoch": None,
            "value": None,
            "direction": None,
            "reason": f"Unknown selection metric '{metric_id}'",
        }
    direction = SELECTION_METRICS[metric_id]
    best_epoch: Optional[int] = None
    best_value: Optional[float] = None
    considered = 0
    for row in history:
        raw = row.get(metric_id)
        if raw is None:
            continue
        try:
            value = float(raw)
        except (TypeError, ValueError):
            continue
        if not np.isfinite(value):
            continue
        considered += 1
        if best_value is None or is_better(value, best_value, direction, min_delta):
            best_value = value
            best_epoch = int(row["epoch"])
    if best_epoch is None:
        return {
            "status": "no_eligible_checkpoint",
            "metric": metric_id,
            "direction": direction,
            "epoch": None,
            "value": None,
            "epochs_considered": considered,
            "reason": (
                f"No epoch produced a defined {metric_id} value "
                f"(for example precision is undefined when there are no positive predictions)."
            ),
        }
    return {
        "status": "selected",
        "metric": metric_id,
        "direction": direction,
        "epoch": best_epoch,
        "value": best_value,
        "epochs_considered": considered,
        "min_delta": float(min_delta),
        "tie_break": "earliest_epoch",
        "reason": f"Best {metric_id} ({direction}) at epoch {best_epoch}",
    }


class SelectionWeights(tf.keras.callbacks.Callback):
    """Retain weights for the configured selection metric; restore them when training ends.

    Early stopping and ReduceLROnPlateau must not restore weights when this callback is used.
    """

    def __init__(self, metric: str, *, min_delta: float = 0.0):
        super().__init__()
        if metric not in SELECTION_METRICS:
            raise ValueError(f"selection metric must be one of {', '.join(SELECTION_METRICS)}")
        self.metric = metric
        self.direction = SELECTION_METRICS[metric]
        self.min_delta = float(min_delta)
        self.best: Optional[float] = None
        self.best_epoch: Optional[int] = None  # 0-based, Keras convention
        self.best_weights: Optional[List[np.ndarray]] = None
        self.restored = False
        self.selection_result: Dict[str, Any] = {
            "status": "no_eligible_checkpoint",
            "metric": metric,
            "direction": self.direction,
            "epoch": None,
            "value": None,
            "reason": "Training produced no eligible checkpoint for the selection metric.",
        }

    def on_epoch_end(self, epoch, logs=None):
        logs = logs or {}
        raw = logs.get(self.metric)
        if raw is None:
            return
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return
        if not np.isfinite(value):
            return
        if self.best is None or is_better(value, self.best, self.direction, self.min_delta):
            self.best = value
            self.best_epoch = int(epoch)
            self.best_weights = self.model.get_weights()
            n_pos = logs.get("val_positive_signals")
            try:
                n_pos_i = int(n_pos) if n_pos is not None else None
            except (TypeError, ValueError):
                n_pos_i = None
            note: Dict[str, Any] = {
                "status": "selected",
                "metric": self.metric,
                "direction": self.direction,
                "epoch": int(epoch) + 1,
                "value": value,
                "min_delta": self.min_delta,
                "tie_break": "earliest_epoch",
                "reason": f"Best {self.metric} ({self.direction}) at epoch {int(epoch) + 1}",
            }
            if self.metric == "val_asv":
                if value > 0:
                    note["economic_value"] = "positive"
                    note["economic_note"] = "Highest ASV checkpoint has positive annualised signal value."
                elif value < 0:
                    note["economic_value"] = "negative"
                    note["economic_note"] = (
                        "Highest ASV checkpoint still has negative annualised signal value; "
                        "every eligible epoch was ≤ this value."
                    )
                else:
                    note["economic_value"] = "zero"
                    note["economic_note"] = (
                        "Selected checkpoint has ASV = 0 "
                        + (
                            "(no positive trading signals)."
                            if n_pos_i == 0
                            else "(break-even aggregate net signal return)."
                        )
                    )
                if n_pos_i == 0:
                    note["zero_signal_checkpoint"] = True
                note["val_positive_signals"] = n_pos_i
            elif self.metric == "val_vtr":
                n_trades = logs.get("val_vtr_executed_trades")
                try:
                    n_trades_i = int(n_trades) if n_trades is not None else None
                except (TypeError, ValueError):
                    n_trades_i = None
                if value > 0:
                    note["economic_value"] = "positive"
                    note["economic_note"] = "Highest VTR checkpoint has positive annualised portfolio return."
                elif value < 0:
                    note["economic_value"] = "negative"
                    note["economic_note"] = (
                        "Highest VTR checkpoint still has negative annualised portfolio return; "
                        "every eligible epoch was ≤ this value."
                    )
                else:
                    note["economic_value"] = "zero"
                    note["economic_note"] = (
                        "Selected checkpoint has VTR = 0 "
                        + (
                            "(no executable trades)."
                            if n_trades_i == 0
                            else "(break-even simulated portfolio return)."
                        )
                    )
                if n_trades_i == 0:
                    note["zero_trade_checkpoint"] = True
                    note["economic_note"] = (
                        (note.get("economic_note") or "")
                        + " Warning: this checkpoint generated no executable validation trades."
                    )
                note["val_vtr_executed_trades"] = n_trades_i
            self.selection_result = note

    def on_train_end(self, logs=None):
        if self.best_weights is not None:
            self.model.set_weights(self.best_weights)
            self.restored = True
        elif self.selection_result.get("status") == "no_eligible_checkpoint":
            # Leave last-epoch weights in place for recovery, but mark them as non-selected.
            self.restored = False
            self.selection_result = {
                **self.selection_result,
                "fallback_weights": True,
                "fallback_reason": (
                    "Last-epoch weights were retained for recovery only. "
                    "They are not a successfully selected checkpoint for the configured metric."
                ),
            }
