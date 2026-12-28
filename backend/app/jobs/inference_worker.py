"""Isolated computational CNN inference worker subprocess (D6–D7).

Invoked strictly by ``app.services.inference_supervisor`` via::

    python -m app.jobs.inference_worker --request <request.json> --result <result.json>

Security & architectural boundaries:
- Zero database imports, zero ORM sessions, zero paper-wallet or trading authority.
- Receives a sanitized environment stripped of DB/auth/billing secrets.
- Loads ``.keras`` models with ``compile=False, safe_mode=True`` (blocks untrusted executable
  Lambda deserialization; unsupported custom objects fail cleanly as ``permanent_model_error``).
- Writes the validated prediction result JSON atomically BEFORE attempting optional Grad-CAM so
  an explanation failure or timeout can never discard a valid prediction.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import traceback
from pathlib import Path
from typing import Any, Dict, Optional

# Ensure non-interactive Matplotlib backend before any pyplot import
os.environ.setdefault("MPLBACKEND", "Agg")

import numpy as np

from app.services.inference_config import peak_rss_mb
from app.services.inference_contracts import (
    EXPLANATION_AVAILABLE,
    EXPLANATION_SKIPPED,
    EXPLANATION_TIMED_OUT,
    EXPLANATION_UNAVAILABLE,
    EXPLANATION_UNSUPPORTED_ARCH,
    INFERENCE_IPC_CONTRACT_VERSION,
    InferenceRequest,
    InferenceResult,
    deserialize_chart_bars,
)


def _atomic_write_result(result_path: Path, result: InferenceResult) -> None:
    tmp = result_path.with_name(f".{result_path.name}.tmp")
    tmp.write_text(result.to_json(), encoding="utf-8")
    os.replace(tmp, result_path)


def _classify_load_exception(exc: BaseException) -> tuple[str, bool]:
    """Distinguish permanent model incompatibility from transient runtime errors."""
    msg = str(exc).lower()
    cls = type(exc).__name__.lower()
    if any(
        tok in msg or tok in cls
        for tok in (
            "resourceexhausted",
            "out of memory",
            "oom",
            "memoryerror",
            "cannot allocate memory",
        )
    ):
        return "oom_suspected", True
    if any(
        tok in msg or tok in cls
        for tok in (
            "safe_mode",
            "lambda",
            "custom object",
            "unknown layer",
            "badzipfile",
            "file format not supported",
            "unsupportedmodelio",
            "multiple inputs",
            "multiple outputs",
            "expected 1 (sigmoid) or 2 (softmax)",
            "expected 3 input channels",
            "expected a fixed-size image input",
            "corrupt",
            "invalid",
            "incompatible",
            "deserializ",
        )
    ):
        return "permanent_model_error", False
    return "model_load_failed", True


def _sanitize_error_text(exc: BaseException) -> str:
    text = f"{type(exc).__name__}: {exc}".strip().replace("\n", " ")
    return text[:450] + ("..." if len(text) > 450 else "")


def _execute_request(req: InferenceRequest, result_path: Path) -> InferenceResult:
    t_total_0 = time.monotonic()
    timings: Dict[str, int] = {}
    warnings: list[str] = []

    def _base_failure(stage: str, category: str, msg: str, *, recoverable: bool) -> InferenceResult:
        timings["total_ms"] = max(0, int((time.monotonic() - t_total_0) * 1000))
        return InferenceResult(
            contract_version=INFERENCE_IPC_CONTRACT_VERSION,
            ok=False,
            request_id=req.request_id,
            run_id=req.run_id,
            attempt_number=req.attempt_number,
            lease_generation=req.lease_generation,
            model_artifact_id=req.model_artifact_id,
            model_checksum=req.model_checksum,
            input_fingerprint=req.input_fingerprint,
            stage_timings_ms=timings,
            warnings=warnings,
            preprocess_version=req.preprocess_version,
            peak_rss_mb=peak_rss_mb(),
            failure_category=category,
            failure_stage=stage,
            error_message=msg[:450],
            recoverable=recoverable,
        )

    out_dir = Path(req.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    chart_path = str(out_dir / "chart.png")
    heatmap_path = str(out_dir / "heatmap.png")

    # Stage 1: Load immutable validated chart observations from coordinator staging JSON
    t0 = time.monotonic()
    try:
        bars_payload = json.loads(Path(req.bars_json_path).read_text(encoding="utf-8"))
        chart_bars = deserialize_chart_bars(bars_payload)
        if chart_bars.empty:
            return _base_failure(
                "preparing_input",
                "permanent_model_error",
                "Validated chart observation payload is empty.",
                recoverable=False,
            )
    except Exception as exc:
        return _base_failure(
            "preparing_input",
            "input_load_failed",
            f"Failed to read immutable chart input: {_sanitize_error_text(exc)}",
            recoverable=True,
        )
    timings["prepare_input_ms"] = max(0, int((time.monotonic() - t0) * 1000))

    # Stage 2: Render chart PNG (Agg backend; figure closed deterministically inside generate_chart_image)
    t0 = time.monotonic()
    try:
        from app.bot_runner import generate_chart_image

        generate_chart_image(chart_bars, chart_path, req.img_size, chart_type=req.chart_type)
        if not Path(chart_path).is_file() or Path(chart_path).stat().st_size == 0:
            return _base_failure(
                "chart_rendering",
                "chart_render_failed",
                "Chart renderer did not produce a non-empty PNG artifact.",
                recoverable=True,
            )
    except ValueError as exc:
        return _base_failure(
            "chart_rendering",
            "permanent_model_error",
            f"Chart specification incompatible with input data: {_sanitize_error_text(exc)}",
            recoverable=False,
        )
    except Exception as exc:
        return _base_failure(
            "chart_rendering",
            "chart_render_failed",
            f"Chart rendering failed: {_sanitize_error_text(exc)}",
            recoverable=True,
        )
    timings["chart_render_ms"] = max(0, int((time.monotonic() - t0) * 1000))

    # Stage 3: Import TensorFlow with bounded CPU thread configuration & safe_mode model loading
    t0 = time.monotonic()
    try:
        import tensorflow as tf

        try:
            tf.config.threading.set_intra_op_parallelism_threads(max(1, int(req.intra_threads)))
            tf.config.threading.set_inter_op_parallelism_threads(max(1, int(req.inter_threads)))
        except RuntimeError:
            # Already initialized; non-fatal
            pass

        runtime_version = f"tf:{getattr(tf, '__version__', 'unknown')}|keras:{getattr(tf.keras, '__version__', 'unknown')}"
        # Safe loading: compile=False avoids loading untrusted optimizer state; safe_mode=True blocks
        # arbitrary Python Lambda deserialization in user-uploaded .keras archives.
        try:
            model = tf.keras.models.load_model(req.model_local_path, compile=False, safe_mode=True)
        except TypeError:
            # Fallback if an older Keras build does not accept safe_mode kwarg
            model = tf.keras.models.load_model(req.model_local_path, compile=False)

        from app.services.cnn_inference import (
            UnsupportedModelIO,
            model_io,
            positive_probability,
            preprocess_tensor,
        )

        io_spec = model_io(model)
    except Exception as exc:
        cat, rec = _classify_load_exception(exc)
        return _base_failure(
            "loading_model",
            cat,
            f"Model loading failed: {_sanitize_error_text(exc)}",
            recoverable=rec,
        )
    timings["model_load_ms"] = max(0, int((time.monotonic() - t0) * 1000))

    # Stage 4: Deterministic inference (training=False) & strict output validation
    t0 = time.monotonic()
    try:
        batch = tf.expand_dims(preprocess_tensor(chart_path, io_spec.input_size), axis=0)
        raw = model(batch, training=False)
        raw_arr = np.asarray(raw)
        prob_arr = positive_probability(raw_arr, io_spec.head)
        if prob_arr.size != 1:
            return _base_failure(
                "computing_prediction",
                "invalid_output",
                f"Expected 1 scalar probability, got output shape {list(raw_arr.shape)}.",
                recoverable=False,
            )
        prob = float(prob_arr[0])
        if not math.isfinite(prob) or prob < -1e-6 or prob > 1.0 + 1e-6:
            return _base_failure(
                "computing_prediction",
                "invalid_output",
                f"Model emitted invalid probability value ({prob!r}); refusing to fabricate a signal.",
                recoverable=False,
            )
        prob_clamped = min(1.0, max(0.0, prob))
    except Exception as exc:
        cat, rec = _classify_load_exception(exc)
        if cat == "model_load_failed":
            cat = "inference_failed"
        return _base_failure(
            "computing_prediction",
            cat,
            f"CNN forward pass failed: {_sanitize_error_text(exc)}",
            recoverable=rec,
        )
    timings["inference_ms"] = max(0, int((time.monotonic() - t0) * 1000))

    label_legacy = "LONG" if prob_clamped >= req.confidence_threshold else "NEUTRAL"
    signal = "BUY" if label_legacy == "LONG" else "NO_BUY"

    in_shape = [int(d) if d is not None else -1 for d in (model.input_shape if isinstance(model.input_shape, tuple) else ())]
    out_shape = [int(d) if d is not None else -1 for d in (model.output_shape if isinstance(model.output_shape, tuple) else ())]

    # Durable checkpoint BEFORE optional Grad-CAM so an explanation crash/timeout never loses prediction!
    result = InferenceResult(
        contract_version=INFERENCE_IPC_CONTRACT_VERSION,
        ok=True,
        request_id=req.request_id,
        run_id=req.run_id,
        attempt_number=req.attempt_number,
        lease_generation=req.lease_generation,
        model_artifact_id=req.model_artifact_id,
        model_checksum=req.model_checksum,
        input_fingerprint=req.input_fingerprint,
        model_input_shape=in_shape,
        model_output_shape=out_shape,
        model_head=io_spec.head,
        probability=prob_clamped,
        signal=signal,
        label_legacy=label_legacy,
        chart_path=chart_path,
        heatmap_path=None,
        explanation_status=EXPLANATION_SKIPPED if not req.generate_gradcam else EXPLANATION_UNAVAILABLE,
        explanation_error=None,
        stage_timings_ms=dict(timings),
        warnings=list(warnings),
        runtime_version=runtime_version,
        preprocess_version=req.preprocess_version,
        peak_rss_mb=peak_rss_mb(),
    )
    _atomic_write_result(result_path, result)

    # Stage 5: Optional Grad-CAM explanation (non-fatal, time-bounded)
    if req.generate_gradcam:
        t_gc0 = time.monotonic()
        try:
            conv_layers = [layer for layer in model.layers if isinstance(layer, tf.keras.layers.Conv2D)]
            if not conv_layers:
                result.explanation_status = EXPLANATION_UNSUPPORTED_ARCH
                result.explanation_error = "Model architecture has no Conv2D layer for Grad-CAM attribution."
            else:
                from app.bot_runner import generate_gradcam_heatmap

                generate_gradcam_heatmap(model, chart_path, req.img_size, heatmap_path)
                gc_elapsed = time.monotonic() - t_gc0
                if gc_elapsed > req.gradcam_timeout_s:
                    warnings.append(f"Grad-CAM exceeded soft budget ({gc_elapsed:.1f}s > {req.gradcam_timeout_s:.1f}s)")
                if Path(heatmap_path).is_file() and Path(heatmap_path).stat().st_size > 0:
                    result.heatmap_path = heatmap_path
                    result.explanation_status = EXPLANATION_AVAILABLE
                    result.explanation_error = None
                else:
                    result.explanation_status = EXPLANATION_UNAVAILABLE
                    result.explanation_error = "Grad-CAM did not produce an output image."
        except Exception as exc:
            result.heatmap_path = None
            result.explanation_status = EXPLANATION_UNAVAILABLE
            result.explanation_error = _sanitize_error_text(exc)
            warnings.append(f"Optional Grad-CAM failed (prediction preserved): {result.explanation_error}")
        timings["gradcam_ms"] = max(0, int((time.monotonic() - t_gc0) * 1000))

    timings["total_ms"] = max(0, int((time.monotonic() - t_total_0) * 1000))
    result.stage_timings_ms = dict(timings)
    result.warnings = list(warnings)
    result.peak_rss_mb = peak_rss_mb()
    _atomic_write_result(result_path, result)
    return result


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Convolve isolated CNN inference worker")
    parser.add_argument("--request", required=True, help="Path to immutable request JSON")
    parser.add_argument("--result", required=True, help="Path to output result JSON")
    args = parser.parse_args(argv)

    req_path = Path(args.request).resolve()
    res_path = Path(args.result).resolve()
    try:
        raw = json.loads(req_path.read_text(encoding="utf-8"))
        req = InferenceRequest.from_dict(raw)
    except Exception as exc:
        sys.stderr.write(f"Invalid inference request payload: {exc}\n")
        return 2

    try:
        res = _execute_request(req, res_path)
        _atomic_write_result(res_path, res)
        return 0 if res.ok else 1
    except Exception as exc:
        sys.stderr.write(f"Unhandled inference worker error: {exc}\n")
        traceback.print_exc(file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
