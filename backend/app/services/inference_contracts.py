"""Typed, versioned, JSON-validated request & result contracts for isolated CNN inference (D6–D7).

Strictly forbids Python pickle / arbitrary object deserialization across the process boundary.
All worker outputs are candidate computational results until validated by ``validate_inference_result``
and committed inside the coordinator's fenced transaction.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional

import pandas as pd

from app.services.cnn_inference import INFERENCE_CONTRACT_VERSION, PREPROCESS_ID

INFERENCE_IPC_CONTRACT_VERSION = "d6_inference_v1"

# Standardized explanation statuses
EXPLANATION_AVAILABLE = "available"
EXPLANATION_UNAVAILABLE = "unavailable"
EXPLANATION_UNSUPPORTED_ARCH = "unsupported_architecture"
EXPLANATION_TIMED_OUT = "timed_out"
EXPLANATION_SKIPPED = "skipped"

# Standardized worker exit / failure classifications
EXIT_OK = "ok"
EXIT_TIMEOUT = "timeout"
EXIT_OOM_SUSPECTED = "oom_suspected"
EXIT_PROCESS_CRASHED = "process_crashed"
EXIT_PERMANENT_MODEL_ERROR = "permanent_model_error"
EXIT_INVALID_OUTPUT = "invalid_output"
EXIT_CANCELLED = "cancelled"
EXIT_FENCED_OUT = "fenced_out"
EXIT_MATERIALIZATION_ERROR = "materialization_error"
EXIT_CAPACITY_DEFERRED = "capacity_deferred"


class ResultValidationError(ValueError):
    """Raised by the coordinator when a worker result fails identity or numerical validation."""


def compute_input_fingerprint(
    chart_bars: pd.DataFrame,
    *,
    symbol: str,
    timeframe: str,
    decision_session_id: str,
    chart_type: str,
    img_size: int,
    price_adjustment: str,
    preprocess_version: str = f"{PREPROCESS_ID}|v{INFERENCE_CONTRACT_VERSION}",
) -> str:
    """Deterministic SHA-256 over the exact numerical OHLC observations and image-affecting spec.

    Ensures a retry or audit can detect whether historical market data changed between attempts.
    """
    h = hashlib.sha256()
    spec = {
        "v": INFERENCE_IPC_CONTRACT_VERSION,
        "symbol": (symbol or "").upper(),
        "timeframe": timeframe,
        "decision_session_id": decision_session_id,
        "chart_type": (chart_type or "candlestick").lower(),
        "img_size": int(img_size or 224),
        "price_adjustment": str(price_adjustment),
        "preprocess_version": preprocess_version,
        "bar_count": int(len(chart_bars)),
    }
    h.update(json.dumps(spec, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    cols = [c for c in ("Open", "High", "Low", "Close") if c in chart_bars.columns]
    for idx, row in chart_bars.iterrows():
        ts = pd.Timestamp(idx).isoformat()
        vals = []
        for c in cols:
            v = float(row[c])
            vals.append(f"{v:.8f}" if math.isfinite(v) else "NAN")
        h.update(f"\n{ts}|{'|'.join(vals)}".encode("utf-8"))
    return h.hexdigest()


def serialize_chart_bars(chart_bars: pd.DataFrame) -> Dict[str, Any]:
    """Bounded JSON representation of validated chart OHLC observations (no pickle)."""
    cols = [c for c in ("Open", "High", "Low", "Close", "Volume") if c in chart_bars.columns]
    rows: List[Dict[str, Any]] = []
    for idx, row in chart_bars.iterrows():
        entry: Dict[str, Any] = {"ts": pd.Timestamp(idx).isoformat()}
        for c in cols:
            val = row[c]
            entry[c] = None if pd.isna(val) else float(val)
        rows.append(entry)
    return {"columns": cols, "rows": rows}


def deserialize_chart_bars(payload: Dict[str, Any]) -> pd.DataFrame:
    """Reconstruct exact OHLC DataFrame inside the isolated worker from JSON."""
    rows = payload.get("rows") or []
    cols = payload.get("columns") or ["Open", "High", "Low", "Close"]
    if not rows:
        return pd.DataFrame(columns=cols)
    timestamps = [pd.Timestamp(r["ts"]) for r in rows]
    data = {c: [r.get(c) for r in rows] for c in cols}
    df = pd.DataFrame(data, index=pd.DatetimeIndex(timestamps))
    return df


@dataclass(frozen=True)
class InferenceRequest:
    contract_version: str
    request_id: str
    bot_id: str
    run_id: str
    attempt_number: int
    worker_id: str
    lease_generation: int
    model_artifact_id: str
    model_local_path: str
    model_checksum: str
    symbol: str
    timeframe: str
    decision_session_id: str
    decision_bar_at_iso: str
    chart_type: str
    img_size: int
    price_adjustment: str
    input_fingerprint: str
    bars_json_path: str
    output_dir: str
    preprocess_version: str
    confidence_threshold: float
    generate_gradcam: bool = True
    gradcam_timeout_s: float = 45.0
    intra_threads: int = 2
    inter_threads: int = 1

    def to_json(self) -> str:
        return json.dumps(asdict(self), sort_keys=True)

    @classmethod
    def from_dict(cls, raw: Dict[str, Any]) -> "InferenceRequest":
        if raw.get("contract_version") != INFERENCE_IPC_CONTRACT_VERSION:
            raise ValueError(f"Unsupported request contract_version: {raw.get('contract_version')!r}")
        return cls(
            contract_version=str(raw["contract_version"]),
            request_id=str(raw["request_id"]),
            bot_id=str(raw["bot_id"]),
            run_id=str(raw["run_id"]),
            attempt_number=int(raw["attempt_number"]),
            worker_id=str(raw["worker_id"]),
            lease_generation=int(raw["lease_generation"]),
            model_artifact_id=str(raw["model_artifact_id"]),
            model_local_path=str(raw["model_local_path"]),
            model_checksum=str(raw["model_checksum"]),
            symbol=str(raw["symbol"]),
            timeframe=str(raw["timeframe"]),
            decision_session_id=str(raw["decision_session_id"]),
            decision_bar_at_iso=str(raw["decision_bar_at_iso"]),
            chart_type=str(raw["chart_type"]),
            img_size=int(raw["img_size"]),
            price_adjustment=str(raw["price_adjustment"]),
            input_fingerprint=str(raw["input_fingerprint"]),
            bars_json_path=str(raw["bars_json_path"]),
            output_dir=str(raw["output_dir"]),
            preprocess_version=str(raw["preprocess_version"]),
            confidence_threshold=float(raw["confidence_threshold"]),
            generate_gradcam=bool(raw.get("generate_gradcam", True)),
            gradcam_timeout_s=float(raw.get("gradcam_timeout_s", 45.0)),
            intra_threads=int(raw.get("intra_threads", 2)),
            inter_threads=int(raw.get("inter_threads", 1)),
        )


@dataclass
class InferenceResult:
    contract_version: str
    ok: bool
    request_id: str
    run_id: str
    attempt_number: int
    lease_generation: int
    model_artifact_id: str
    model_checksum: str
    input_fingerprint: str
    # Computational outputs (valid only when ok=True)
    model_input_shape: Optional[List[int]] = None
    model_output_shape: Optional[List[int]] = None
    model_head: Optional[str] = None
    probability: Optional[float] = None
    signal: Optional[str] = None
    label_legacy: Optional[str] = None
    chart_path: Optional[str] = None
    heatmap_path: Optional[str] = None
    explanation_status: str = EXPLANATION_UNAVAILABLE
    explanation_error: Optional[str] = None
    # Diagnostics
    stage_timings_ms: Dict[str, int] = field(default_factory=dict)
    warnings: List[str] = field(default_factory=list)
    runtime_version: Optional[str] = None
    preprocess_version: Optional[str] = None
    peak_rss_mb: Optional[float] = None
    # Failure metadata (populated when ok=False)
    failure_category: Optional[str] = None
    failure_stage: Optional[str] = None
    error_message: Optional[str] = None
    recoverable: bool = True

    def to_json(self) -> str:
        return json.dumps(asdict(self), sort_keys=True)

    @classmethod
    def from_dict(cls, raw: Dict[str, Any]) -> "InferenceResult":
        if raw.get("contract_version") != INFERENCE_IPC_CONTRACT_VERSION:
            raise ResultValidationError(f"Unsupported result contract_version: {raw.get('contract_version')!r}")
        return cls(
            contract_version=str(raw["contract_version"]),
            ok=bool(raw.get("ok", False)),
            request_id=str(raw.get("request_id") or ""),
            run_id=str(raw.get("run_id") or ""),
            attempt_number=int(raw.get("attempt_number") or 0),
            lease_generation=int(raw.get("lease_generation") or 0),
            model_artifact_id=str(raw.get("model_artifact_id") or ""),
            model_checksum=str(raw.get("model_checksum") or ""),
            input_fingerprint=str(raw.get("input_fingerprint") or ""),
            model_input_shape=raw.get("model_input_shape"),
            model_output_shape=raw.get("model_output_shape"),
            model_head=raw.get("model_head"),
            probability=float(raw["probability"]) if raw.get("probability") is not None else None,
            signal=raw.get("signal"),
            label_legacy=raw.get("label_legacy"),
            chart_path=raw.get("chart_path"),
            heatmap_path=raw.get("heatmap_path"),
            explanation_status=str(raw.get("explanation_status") or EXPLANATION_UNAVAILABLE),
            explanation_error=raw.get("explanation_error"),
            stage_timings_ms=dict(raw.get("stage_timings_ms") or {}),
            warnings=list(raw.get("warnings") or []),
            runtime_version=raw.get("runtime_version"),
            preprocess_version=raw.get("preprocess_version"),
            peak_rss_mb=float(raw["peak_rss_mb"]) if raw.get("peak_rss_mb") is not None else None,
            failure_category=raw.get("failure_category"),
            failure_stage=raw.get("failure_stage"),
            error_message=raw.get("error_message"),
            recoverable=bool(raw.get("recoverable", True)),
        )


def validate_inference_result(req: InferenceRequest, res: InferenceResult) -> None:
    """Strict coordinator-side validation before accepting any computational result.

    Raises ``ResultValidationError`` if identity, checksum, fingerprint, output shape,
    or numerical probability bounds fail. Never silently coerces invalid values to NO_BUY.
    """
    if res.contract_version != INFERENCE_IPC_CONTRACT_VERSION:
        raise ResultValidationError(f"Contract mismatch: {res.contract_version!r}")
    if res.request_id != req.request_id:
        raise ResultValidationError(f"Request ID mismatch: expected {req.request_id}, got {res.request_id}")
    if res.run_id != req.run_id:
        raise ResultValidationError(f"Run ID mismatch: expected {req.run_id}, got {res.run_id}")
    if res.lease_generation != req.lease_generation:
        raise ResultValidationError(
            f"Lease generation mismatch: expected {req.lease_generation}, got {res.lease_generation}"
        )
    if res.model_checksum != req.model_checksum:
        raise ResultValidationError("Model checksum mismatch between request and worker result")
    if res.input_fingerprint != req.input_fingerprint:
        raise ResultValidationError("Input-data fingerprint mismatch between request and worker result")

    if not res.ok:
        return

    if res.probability is None or not isinstance(res.probability, (int, float)):
        raise ResultValidationError("Successful inference result missing numerical probability")
    prob = float(res.probability)
    if not math.isfinite(prob):
        raise ResultValidationError(f"Model produced non-finite probability: {prob!r}")
    if prob < -1e-6 or prob > 1.0 + 1e-6:
        raise ResultValidationError(f"Model probability out of valid [0, 1] bounds: {prob!r}")
    if res.model_head not in ("sigmoid", "softmax2"):
        raise ResultValidationError(f"Unsupported model output head: {res.model_head!r}")
    if res.signal not in ("BUY", "NO_BUY"):
        raise ResultValidationError(f"Invalid signal token from worker: {res.signal!r}")
    if res.label_legacy not in ("LONG", "NEUTRAL"):
        raise ResultValidationError(f"Invalid legacy label from worker: {res.label_legacy!r}")
    # Cross-check threshold consistency with coordinator's request threshold
    expected_signal = "BUY" if prob >= req.confidence_threshold else "NO_BUY"
    if res.signal != expected_signal:
        raise ResultValidationError(
            f"Signal '{res.signal}' inconsistent with probability {prob:.6f} and threshold {req.confidence_threshold:.6f}"
        )
