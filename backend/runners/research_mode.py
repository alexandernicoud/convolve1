"""Scientific Research Mode — multi-criterion checkpoint retention on one training trajectory.

Retention modes
    standard             Ordinary primary checkpoint only (default).
    research_efficient   Best weights per requested criterion (+ predictions every epoch).
    research_full        Weights for every completed epoch (+ predictions every epoch).

Research weights are NPZ (weights-only). Full .keras files remain the primary model and
resume mechanism. Research artifacts live under ``<run_dir>/research/``.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

import numpy as np

from runners.checkpoint_selection import (
    ECONOMIC_SELECTION_METRICS,
    SELECTION_METRICS,
    is_better,
    select_best_epoch,
)

RETENTION_MODES = ("standard", "research_efficient", "research_full")
RESEARCH_WEIGHTS_FORMAT = "keras_weights_tensorflow"
RESEARCH_WEIGHTS_VERSION = "1"
INDEX_VERSION = 1
PREDICTIONS_VERSION = 1

# Approximate weights sizes (MB) for storage estimates — order-of-magnitude, not measured.
ARCH_WEIGHT_MB: Dict[str, float] = {
    "original_v1": 8.0,
    "resnet50v2": 98.0,
    "resnet101v2": 170.0,
    "efficientnetb0": 20.0,
    "efficientnetb3": 48.0,
    "mobilenetv2": 14.0,
    "densenet121": 33.0,
    "convnext_tiny": 110.0,
}
DEFAULT_WEIGHT_MB = 50.0
PRED_BYTES_PER_SAMPLE = 24  # epoch int + id hash ref + float64 prob (compressed estimate)


def is_research_mode(mode: Optional[str]) -> bool:
    return str(mode or "standard") in ("research_efficient", "research_full")


def normalize_criteria(primary: str, extra: Optional[Sequence[str]]) -> List[str]:
    """Primary first, then additional unique supported criteria (stable order)."""
    out: List[str] = []
    seen: Set[str] = set()
    for m in [primary, *(extra or [])]:
        mid = str(m)
        if mid not in SELECTION_METRICS or mid in seen:
            continue
        seen.add(mid)
        out.append(mid)
    if primary in SELECTION_METRICS and primary not in seen:
        out.insert(0, primary)
    elif primary in SELECTION_METRICS and out and out[0] != primary:
        out = [primary] + [c for c in out if c != primary]
    return out


def research_needs_economic(criteria: Sequence[str]) -> bool:
    return any(c in ECONOMIC_SELECTION_METRICS for c in criteria)


def research_needs_vtr(criteria: Sequence[str]) -> bool:
    return "val_vtr" in criteria


def research_needs_asv(criteria: Sequence[str]) -> bool:
    return "val_asv" in criteria or research_needs_vtr(criteria)


def estimate_storage_mb(
    *,
    architecture: str,
    max_epochs: int,
    n_criteria: int,
    retention: str,
    n_validation: int,
) -> Dict[str, Any]:
    weight_mb = float(ARCH_WEIGHT_MB.get(architecture, DEFAULT_WEIGHT_MB))
    pred_mb = (max_epochs * max(0, n_validation) * PRED_BYTES_PER_SAMPLE) / (1024 * 1024)
    if retention == "research_full":
        weights_mb = weight_mb * max_epochs
        note = "Full mode retains weights for every completed epoch (upper bound = configured epochs)."
    elif retention == "research_efficient":
        weights_mb = weight_mb * max(1, n_criteria)
        note = (
            "Efficient mode retains at most one weights artifact per distinct best epoch across "
            f"{n_criteria} criteria (upper bound ≈ {n_criteria} × weights size)."
        )
    else:
        weights_mb = 0.0
        pred_mb = 0.0
        note = "Standard mode does not retain research weights or per-epoch prediction files."
    total = weights_mb + pred_mb
    return {
        "retention": retention,
        "architecture": architecture,
        "estimated_weights_mb_each": round(weight_mb, 1),
        "estimated_weights_mb_total": round(weights_mb, 1),
        "estimated_predictions_mb": round(pred_mb, 2),
        "estimated_total_mb": round(total, 1),
        "max_epochs": max_epochs,
        "n_criteria": n_criteria,
        "n_validation": n_validation,
        "note": note,
        "disclaimer": "Actual storage depends on completed epochs, architecture and shared epoch references.",
    }


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def _atomic_write_json(path: Path, payload: Any) -> None:
    _atomic_write_bytes(path, json.dumps(payload, indent=2, sort_keys=True, default=str).encode("utf-8"))


def research_root(run_dir: Path) -> Path:
    return Path(run_dir) / "research"


def weights_path(run_dir: Path, epoch: int) -> Path:
    return research_root(run_dir) / "weights" / f"epoch-{int(epoch):04d}.weights.npz"


def predictions_path(run_dir: Path, epoch: int) -> Path:
    return research_root(run_dir) / "predictions" / f"epoch-{int(epoch):04d}.json.gz"


def index_path(run_dir: Path) -> Path:
    return research_root(run_dir) / "checkpoint_index.json"


def sha256_file(path: Path) -> Optional[str]:
    if not path.is_file():
        return None
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def save_research_weights(
    path: Path,
    weights: Sequence[np.ndarray],
    *,
    meta: Dict[str, Any],
) -> Dict[str, Any]:
    """Write weights-only NPZ with sidecar meta JSON. Incomplete writes are not indexed."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.npz")
    np.savez_compressed(tmp, *[np.asarray(w) for w in weights])
    os.replace(tmp, path)
    checksum = sha256_file(path)
    info = {
        **meta,
        "weight_format": RESEARCH_WEIGHTS_FORMAT,
        "weight_format_version": RESEARCH_WEIGHTS_VERSION,
        "path": str(path.name),
        "bytes": path.stat().st_size if path.is_file() else None,
        "sha256": checksum,
        "status": "available",
        "saved_at": time.time(),
    }
    _atomic_write_json(path.with_suffix(path.suffix + ".meta.json"), info)
    return info


def load_research_weights(path: Path) -> List[np.ndarray]:
    with np.load(path) as data:
        keys = sorted(data.files, key=lambda k: int(k.split("_")[1]) if "_" in k else k)
        return [data[k] for k in keys]


def save_epoch_predictions(
    path: Path,
    *,
    epoch: int,
    sample_ids: Sequence[str],
    probabilities: np.ndarray,
    labels: Optional[Sequence[Any]] = None,
    manifest_sha256: Optional[str] = None,
) -> Dict[str, Any]:
    probs = np.asarray(probabilities, dtype=np.float64).ravel()
    if probs.shape[0] != len(sample_ids):
        raise ValueError(
            f"Prediction count {probs.shape[0]} does not match validation sample ids {len(sample_ids)}"
        )
    if np.any(~np.isfinite(probs)):
        raise ValueError("Non-finite validation probabilities; refusing to persist research predictions.")
    payload: Dict[str, Any] = {
        "version": PREDICTIONS_VERSION,
        "epoch": int(epoch),
        "n": len(sample_ids),
        "sample_ids": list(sample_ids),
        "probabilities": probs.tolist(),
        "manifest_sha256": manifest_sha256,
        "precision": "float64",
        "saved_at": time.time(),
    }
    if labels is not None:
        payload["labels"] = [None if v is None else int(v) for v in labels]
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    with gzip.open(tmp, "wb") as f:
        f.write(raw)
    os.replace(tmp, path)
    return {
        "epoch": int(epoch),
        "path": str(path.name),
        "bytes": path.stat().st_size,
        "n": len(sample_ids),
        "sha256": sha256_file(path),
        "status": "available",
    }


def load_epoch_predictions(path: Path) -> Dict[str, Any]:
    with gzip.open(path, "rb") as f:
        return json.loads(f.read().decode("utf-8"))


@dataclass
class CriterionTracker:
    metric: str
    direction: str
    primary: bool = False
    best: Optional[float] = None
    best_epoch: Optional[int] = None  # 1-based
    selection: Dict[str, Any] = field(default_factory=dict)

    def consider(self, epoch_1based: int, logs: Dict[str, Any]) -> bool:
        raw = logs.get(self.metric)
        if raw is None:
            return False
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return False
        if not math.isfinite(value):
            return False
        if self.best is None or is_better(value, self.best, self.direction, 0.0):
            self.best = value
            self.best_epoch = int(epoch_1based)
            note: Dict[str, Any] = {
                "status": "selected",
                "metric": self.metric,
                "direction": self.direction,
                "epoch": int(epoch_1based),
                "value": value,
                "primary": self.primary,
                "tie_break": "earliest_epoch",
                "reason": f"Best {self.metric} ({self.direction}) at epoch {epoch_1based}",
            }
            if self.metric == "val_asv":
                n_pos = logs.get("val_positive_signals")
                try:
                    n_pos_i = int(n_pos) if n_pos is not None else None
                except (TypeError, ValueError):
                    n_pos_i = None
                if n_pos_i == 0:
                    note["zero_signal_checkpoint"] = True
                note["val_positive_signals"] = n_pos_i
                note["economic_value"] = "positive" if value > 0 else ("negative" if value < 0 else "zero")
            if self.metric == "val_vtr":
                n_tr = logs.get("val_vtr_executed_trades")
                try:
                    n_tr_i = int(n_tr) if n_tr is not None else None
                except (TypeError, ValueError):
                    n_tr_i = None
                if n_tr_i == 0:
                    note["zero_trade_checkpoint"] = True
                note["val_vtr_executed_trades"] = n_tr_i
                note["economic_value"] = "positive" if value > 0 else ("negative" if value < 0 else "zero")
            self.selection = note
            return True
        return False

    def finalize_empty(self) -> None:
        if self.selection.get("status") == "selected":
            return
        self.selection = {
            "status": "no_eligible_checkpoint",
            "metric": self.metric,
            "direction": self.direction,
            "epoch": None,
            "value": None,
            "primary": self.primary,
            "reason": f"No epoch produced a defined {self.metric} value.",
        }


class ResearchCheckpointStore:
    """Per-run research artifact manager (index + weights + predictions)."""

    def __init__(
        self,
        run_dir: Path,
        *,
        run_id: str,
        retention: str,
        criteria: Sequence[str],
        primary: str,
        architecture_meta: Dict[str, Any],
        manifest_sha256: Optional[str] = None,
        resume_history: Optional[Sequence[Dict[str, Any]]] = None,
    ):
        self.run_dir = Path(run_dir)
        self.run_id = run_id
        self.retention = retention if retention in RETENTION_MODES else "standard"
        self.criteria = list(criteria)
        self.primary = primary
        self.architecture_meta = dict(architecture_meta)
        self.manifest_sha256 = manifest_sha256
        self.trackers = [
            CriterionTracker(m, SELECTION_METRICS[m], primary=(m == primary)) for m in self.criteria
        ]
        existing = load_index(self.run_dir) if is_research_mode(self.retention) else None
        if isinstance(existing, dict) and existing.get("run_id") == run_id:
            # Resume: keep durable index entries; rehydrate trackers from history / selections.
            # Do not wipe retained NPZ weights, predictions, or prior criterion selections.
            self.index = existing
            self.index["retention"] = self.retention
            self.index["primary_metric"] = primary
            self.index["criteria"] = list(self.criteria)
            self.index["architecture"] = self.architecture_meta
            if manifest_sha256:
                self.index["manifest_sha256"] = manifest_sha256
            self.index.setdefault("checkpoints", {})
            self.index.setdefault("predictions", {})
            prior_sel = existing.get("selections") if isinstance(existing.get("selections"), dict) else {}
            for tr in self.trackers:
                prev = prior_sel.get(tr.metric) if isinstance(prior_sel.get(tr.metric), dict) else None
                if prev and prev.get("status") == "selected" and prev.get("epoch") is not None:
                    try:
                        tr.best_epoch = int(prev["epoch"])
                        tr.best = float(prev["value"]) if prev.get("value") is not None else None
                        tr.selection = dict(prev)
                    except (TypeError, ValueError):
                        pass
            if resume_history:
                for row in resume_history:
                    ep = row.get("epoch")
                    if ep is None:
                        continue
                    for tr in self.trackers:
                        tr.consider(int(ep), row)
            self.index["selections"] = {tr.metric: dict(tr.selection) for tr in self.trackers}
            self.index["continuation_mode"] = "approximate"
            self.index["continuation_note"] = (
                "Research artifacts were rehydrated from disk after an interruption. "
                "Resumed and uninterrupted trajectories are not claimed to be identical."
            )
            self.index["updated_at"] = time.time()
        else:
            self.index = {
                "version": INDEX_VERSION,
                "run_id": run_id,
                "retention": self.retention,
                "primary_metric": primary,
                "criteria": list(self.criteria),
                "architecture": self.architecture_meta,
                "manifest_sha256": manifest_sha256,
                "checkpoints": {},  # epoch_str -> artifact record
                "predictions": {},
                "created_at": time.time(),
                "updated_at": time.time(),
            }
        if is_research_mode(self.retention):
            research_root(self.run_dir).mkdir(parents=True, exist_ok=True)
            self._persist_index()

    @property
    def enabled(self) -> bool:
        return is_research_mode(self.retention)

    def on_epoch_end(
        self,
        epoch_1based: int,
        logs: Dict[str, Any],
        *,
        model: Any,
        sample_ids: Sequence[str],
        probabilities: Optional[np.ndarray],
        labels: Optional[Sequence[Any]] = None,
    ) -> None:
        if not self.enabled:
            return
        improved_any = False
        for tr in self.trackers:
            if tr.consider(epoch_1based, logs or {}):
                improved_any = True

        pred_info = None
        if probabilities is not None and sample_ids:
            try:
                pred_info = save_epoch_predictions(
                    predictions_path(self.run_dir, epoch_1based),
                    epoch=epoch_1based,
                    sample_ids=sample_ids,
                    probabilities=probabilities,
                    labels=labels,
                    manifest_sha256=self.manifest_sha256,
                )
                self.index["predictions"][str(epoch_1based)] = pred_info
            except Exception as exc:  # noqa: BLE001
                self.index["predictions"][str(epoch_1based)] = {
                    "epoch": epoch_1based,
                    "status": "failed",
                    "reason": str(exc),
                }

        retain_weights = self.retention == "research_full" or (
            self.retention == "research_efficient" and improved_any
        )
        if retain_weights and model is not None:
            meta = {
                **self.architecture_meta,
                "run_id": self.run_id,
                "epoch": epoch_1based,
                "metrics": {
                    k: logs.get(k)
                    for k in (
                        "val_loss",
                        "val_accuracy",
                        "val_balanced_accuracy",
                        "val_precision",
                        "val_f1",
                        "val_auc",
                        "val_pr_auc",
                        "val_asv",
                        "val_vtr",
                        "val_positive_signals",
                        "val_vtr_executed_trades",
                        "val_positive_predictions",
                    )
                    if logs.get(k) is not None
                },
            }
            try:
                info = save_research_weights(
                    weights_path(self.run_dir, epoch_1based),
                    model.get_weights(),
                    meta=meta,
                )
                self.index["checkpoints"][str(epoch_1based)] = {
                    **info,
                    "referenced_by": self._criteria_for_epoch(epoch_1based),
                }
            except Exception as exc:  # noqa: BLE001
                # Incomplete writes are never marked available.
                self.index["checkpoints"][str(epoch_1based)] = {
                    "epoch": epoch_1based,
                    "status": "failed",
                    "reason": str(exc),
                }

        if self.retention == "research_efficient":
            self._prune_unreferenced()

        # Refresh references for all retained best epochs.
        for tr in self.trackers:
            if tr.best_epoch is not None and str(tr.best_epoch) in self.index["checkpoints"]:
                self.index["checkpoints"][str(tr.best_epoch)]["referenced_by"] = self._criteria_for_epoch(
                    tr.best_epoch
                )

        self.index["selections"] = {tr.metric: dict(tr.selection) for tr in self.trackers}
        self.index["updated_at"] = time.time()
        self._persist_index()

    def finalize(self) -> Dict[str, Any]:
        for tr in self.trackers:
            tr.finalize_empty()
        if self.enabled:
            self.index["selections"] = {tr.metric: dict(tr.selection) for tr in self.trackers}
            self.index["updated_at"] = time.time()
            self._persist_index()
        return self.summary()

    def summary(self) -> Dict[str, Any]:
        return {
            "enabled": self.enabled,
            "retention": self.retention,
            "primary_metric": self.primary,
            "criteria": list(self.criteria),
            "selections": {tr.metric: dict(tr.selection) for tr in self.trackers},
            "checkpoints": {
                k: {
                    "epoch": int(k),
                    "status": v.get("status"),
                    "bytes": v.get("bytes"),
                    "sha256": v.get("sha256"),
                    "referenced_by": v.get("referenced_by") or [],
                    "weight_format": v.get("weight_format"),
                    "weight_format_version": v.get("weight_format_version"),
                }
                for k, v in (self.index.get("checkpoints") or {}).items()
                if isinstance(v, dict)
            },
            "predictions_epochs": sorted(int(k) for k in (self.index.get("predictions") or {}) if str(k).isdigit()),
            "n_weight_artifacts": len(self.index.get("checkpoints") or {}),
            "architecture": self.architecture_meta,
            "manifest_sha256": self.manifest_sha256,
            "index_version": INDEX_VERSION,
        }

    def _criteria_for_epoch(self, epoch: int) -> List[str]:
        return [tr.metric for tr in self.trackers if tr.best_epoch == epoch]

    def _prune_unreferenced(self) -> None:
        keep = {tr.best_epoch for tr in self.trackers if tr.best_epoch is not None}
        for key, rec in list((self.index.get("checkpoints") or {}).items()):
            try:
                ep = int(key)
            except (TypeError, ValueError):
                continue
            if ep in keep:
                continue
            # Drop superseded efficient weights not required for resume (research-only).
            wpath = weights_path(self.run_dir, ep)
            meta = wpath.with_suffix(wpath.suffix + ".meta.json")
            wpath.unlink(missing_ok=True)
            meta.unlink(missing_ok=True)
            self.index["checkpoints"].pop(key, None)

    def _persist_index(self) -> None:
        _atomic_write_json(index_path(self.run_dir), self.index)


def load_index(run_dir: Path) -> Optional[Dict[str, Any]]:
    path = index_path(run_dir)
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def retrospective_best(history: Sequence[Dict[str, Any]], metric: str) -> Dict[str, Any]:
    return select_best_epoch(history, metric)


def available_weight_epochs(run_dir: Path) -> Set[int]:
    idx = load_index(run_dir) or {}
    out: Set[int] = set()
    for k, v in (idx.get("checkpoints") or {}).items():
        if isinstance(v, dict) and v.get("status") == "available":
            try:
                out.add(int(k))
            except (TypeError, ValueError):
                pass
    return out


def materialize_checkpoint(
    run_dir: Path,
    epoch: int,
    *,
    build_model_fn,
    output_path: Path,
    lineage: Dict[str, Any],
) -> Dict[str, Any]:
    """Rebuild architecture, load research weights, save as ordinary .keras model."""
    wpath = weights_path(run_dir, epoch)
    if not wpath.is_file():
        raise FileNotFoundError(
            f"Research weights for epoch {epoch} are unavailable under the current retention policy."
        )
    model = build_model_fn()
    weights = load_research_weights(wpath)
    model.set_weights(weights)
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = output_path.with_name(f".{output_path.name}.tmp.keras")
    model.save(str(tmp))
    os.replace(tmp, output_path)
    meta = {
        **lineage,
        "source_epoch": int(epoch),
        "weight_format": RESEARCH_WEIGHTS_FORMAT,
        "weight_format_version": RESEARCH_WEIGHTS_VERSION,
        "weights_sha256": sha256_file(wpath),
        "model_sha256": sha256_file(output_path),
        "materialized_at": time.time(),
        "retrained": False,
    }
    _atomic_write_json(output_path.with_suffix(output_path.suffix + ".research.json"), meta)
    return meta
