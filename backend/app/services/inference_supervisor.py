"""Coordinator-side isolated subprocess supervisor & admission controller (D6–D7).

Spawns ``app.jobs.inference_worker`` in a fresh session/process group (``start_new_session=True``)
with a strictly sanitized environment (no DB credentials, auth secrets, or billing keys), monitors
hard wall-clock deadlines and D5 lease heartbeats, terminates the entire worker process group on
timeout/cancellation/lease-loss, validates candidate outputs before returning them to the
coordinator, and cleans up temporary staging directories.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Optional

import pandas as pd

from app.services.cnn_inference import INFERENCE_CONTRACT_VERSION, PREPROCESS_ID
from app.services.inference_config import current_process_rss_mb, get_inference_policy
from app.services.inference_contracts import (
    EXIT_CANCELLED,
    EXIT_CAPACITY_DEFERRED,
    EXIT_FENCED_OUT,
    EXIT_INVALID_OUTPUT,
    EXIT_MATERIALIZATION_ERROR,
    EXIT_OK,
    EXIT_OOM_SUSPECTED,
    EXIT_PERMANENT_MODEL_ERROR,
    EXIT_PROCESS_CRASHED,
    EXIT_TIMEOUT,
    EXPLANATION_TIMED_OUT,
    EXPLANATION_UNAVAILABLE,
    INFERENCE_IPC_CONTRACT_VERSION,
    InferenceRequest,
    InferenceResult,
    ResultValidationError,
    compute_input_fingerprint,
    serialize_chart_bars,
    validate_inference_result,
)
from app.services.model_cache import (
    ModelArtifactError,
    materialize_bot_model,
    pin_artifact_path,
    unpin_artifact_path,
)

logger = logging.getLogger(__name__)

# Bounded inference concurrency semaphore (initialized lazily from policy)
_sem_lock = threading.Lock()
_worker_semaphore: Optional[threading.BoundedSemaphore] = None
_active_workers_count = 0

# Explicit allowlist of safe environment variables passed to isolated worker subprocesses.
# DB credentials (DATABASE_URL), Supabase/JWT secrets, Stripe keys, cloud service credentials,
# and provider keys are strictly excluded.
_SAFE_ENV_KEYS = (
    "PATH",
    "HOME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "PYTHONPATH",
    "VIRTUAL_ENV",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LD_LIBRARY_PATH",
    "DYLD_LIBRARY_PATH",
)

_MAX_LOG_BYTES = 16 * 1024  # Cap captured stderr diagnostics


def _get_semaphore() -> threading.BoundedSemaphore:
    global _worker_semaphore
    with _sem_lock:
        if _worker_semaphore is None:
            policy = get_inference_policy()
            _worker_semaphore = threading.BoundedSemaphore(policy.max_concurrent_workers)
        return _worker_semaphore


def worker_capacity_snapshot() -> Dict[str, Any]:
    policy = get_inference_policy()
    with _sem_lock:
        active = _active_workers_count
    return {
        "max_concurrent_workers": policy.max_concurrent_workers,
        "active_workers": active,
        "available_slots": max(0, policy.max_concurrent_workers - active),
        "memory_budget_mb": policy.memory_budget_mb,
        "coordinator_rss_mb": current_process_rss_mb(),
        "app_profile": policy.app_profile,
        "environment_mode": "cloud_managed" if policy.app_profile == "cloud" else "local_machine_dependent",
    }


def build_sanitized_worker_env(
    *,
    stage_dir: Path,
    intra_threads: int,
    inter_threads: int,
) -> Dict[str, str]:
    """Build a minimal subprocess environment stripped of all DB, auth, billing, and cloud secrets."""
    env: Dict[str, str] = {}
    for k in _SAFE_ENV_KEYS:
        v = os.environ.get(k)
        if v is not None:
            env[k] = v

    backend_dir = str(Path(__file__).resolve().parents[2])
    existing_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{backend_dir}:{existing_pp}" if existing_pp else backend_dir

    # Isolated Matplotlib cache & non-interactive Agg backend
    mpl_dir = stage_dir / ".mpl"
    mpl_dir.mkdir(parents=True, exist_ok=True)
    env["MPLCONFIGDIR"] = str(mpl_dir)
    env["MPLBACKEND"] = "Agg"

    # Bounded CPU threading before TensorFlow / BLAS initialize
    t_intra = str(max(1, int(intra_threads)))
    t_inter = str(max(1, int(inter_threads)))
    env["TF_NUM_INTRAOP_THREADS"] = t_intra
    env["TF_NUM_INTEROP_THREADS"] = t_inter
    env["OMP_NUM_THREADS"] = t_intra
    env["OPENBLAS_NUM_THREADS"] = t_intra
    env["MKL_NUM_THREADS"] = t_intra
    env["NUMEXPR_NUM_THREADS"] = t_intra
    env["TF_CPP_MIN_LOG_LEVEL"] = "2"
    env["CUDA_VISIBLE_DEVICES"] = ""  # CPU-only deterministic baseline
    env["PYTHONUNBUFFERED"] = "1"
    return env


def _terminate_process_group(proc: subprocess.Popen, grace_s: float) -> None:
    """Terminate the worker and any native/library descendants via its dedicated process group."""
    if proc.poll() is not None:
        return
    try:
        pgid = os.getpgid(proc.pid)
        os.killpg(pgid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError, OSError):
        try:
            proc.terminate()
        except OSError:
            return

    deadline = time.monotonic() + max(0.5, grace_s)
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return
        time.sleep(0.1)

    if proc.poll() is None:
        try:
            pgid = os.getpgid(proc.pid)
            os.killpg(pgid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError, OSError):
            try:
                proc.kill()
            except OSError:
                pass
        try:
            proc.wait(timeout=3.0)
        except subprocess.TimeoutExpired:
            pass


def _read_tail(path: Path, max_bytes: int = _MAX_LOG_BYTES) -> str:
    try:
        if not path.is_file():
            return ""
        size = path.stat().st_size
        with path.open("rb") as f:
            if size > max_bytes:
                f.seek(size - max_bytes)
            data = f.read(max_bytes)
        return data.decode("utf-8", errors="replace").strip()
    except OSError:
        return ""


def _looks_like_oom(returncode: int, log_tail: str) -> bool:
    low = log_tail.lower()
    if any(tok in low for tok in ("resourceexhaustederror", "out of memory", "memoryerror", "cannot allocate memory", "oom-killer")):
        return True
    # SIGKILL (-9 / 137) without explicit coordinator timeout/cancellation is *suspected* OOM only when signal 9 fired
    return returncode in (-signal.SIGKILL, 128 + signal.SIGKILL)


def cleanup_stale_temp_artifacts() -> int:
    """Bounded cleanup of abandoned request staging directories older than temp_artifact_max_age_hours."""
    policy = get_inference_policy()
    root = Path(policy.temp_staging_dir)
    if not root.is_dir():
        return 0
    cutoff = time.time() - policy.temp_artifact_max_age_hours * 3600
    removed = 0
    for child in root.iterdir():
        try:
            if child.stat().st_mtime < cutoff:
                if child.is_dir():
                    shutil.rmtree(child, ignore_errors=True)
                else:
                    child.unlink(missing_ok=True)
                removed += 1
        except OSError:
            continue
    return removed


@dataclass
class SupervisedInferenceOutcome:
    ok: bool
    exit_class: str
    request_id: str
    model_checksum: Optional[str]
    input_fingerprint: str
    cache_hit: bool
    materialization_ms: int
    result: Optional[InferenceResult]
    # Authoritative copies placed in run_artifact_dir only when validated & ok
    chart_path: Optional[str] = None
    heatmap_path: Optional[str] = None
    explanation_status: str = EXPLANATION_UNAVAILABLE
    error_message: Optional[str] = None
    recoverable: bool = True
    stage_timings_ms: Optional[Dict[str, int]] = None
    peak_rss_mb: Optional[float] = None
    runtime_version: Optional[str] = None


def run_isolated_inference(
    *,
    bot_id: str,
    run_id: str,
    attempt_number: int,
    worker_id: str,
    lease_generation: int,
    stored_model_path: str,
    expected_model_checksum: Optional[str],
    symbol: str,
    timeframe: str,
    decision_session_id: str,
    decision_bar_at: datetime,
    chart_bars: pd.DataFrame,
    chart_type: str,
    img_size: int,
    price_adjustment: str,
    confidence_threshold: float,
    output_publish_dir: Path,
    on_heartbeat: Optional[Callable[[], bool]] = None,
    on_cancel_check: Optional[Callable[[], bool]] = None,
    on_stage_update: Optional[Callable[[str], None]] = None,
    heartbeat_interval_s: float = 45.0,
    generate_gradcam: bool = True,
) -> SupervisedInferenceOutcome:
    """Materialize model, admit capacity, spawn isolated worker, supervise lease & timeout, validate result."""
    policy = get_inference_policy()
    request_id = f"inf_{uuid.uuid4().hex[:16]}"
    preprocess_ver = f"{PREPROCESS_ID}|v{INFERENCE_CONTRACT_VERSION}"
    input_fp = compute_input_fingerprint(
        chart_bars,
        symbol=symbol,
        timeframe=timeframe,
        decision_session_id=decision_session_id,
        chart_type=chart_type,
        img_size=img_size,
        price_adjustment=price_adjustment,
        preprocess_version=preprocess_ver,
    )

    # Soft resource admission check: non-blocking semaphore prevents worker pile-up!
    sem = _get_semaphore()
    if not sem.acquire(blocking=False):
        return SupervisedInferenceOutcome(
            ok=False,
            exit_class=EXIT_CAPACITY_DEFERRED,
            request_id=request_id,
            model_checksum=expected_model_checksum,
            input_fingerprint=input_fp,
            cache_hit=False,
            materialization_ms=0,
            result=None,
            error_message=(
                f"Inference capacity limit reached ({policy.max_concurrent_workers} active worker(s)); "
                "bot queued for next eligible slot."
            ),
            recoverable=True,
        )

    global _active_workers_count
    with _sem_lock:
        _active_workers_count += 1

    stage_dir = Path(policy.temp_staging_dir) / request_id
    pinned_path: Optional[str] = None
    try:
        # Step 1: Materialize & checksum-verify model artifact
        if on_stage_update:
            on_stage_update("materializing_model")
        try:
            mat = materialize_bot_model(
                bot_id=bot_id,
                stored_model_path=stored_model_path,
                expected_checksum=expected_model_checksum,
            )
        except ModelArtifactError as exc:
            return SupervisedInferenceOutcome(
                ok=False,
                exit_class=EXIT_PERMANENT_MODEL_ERROR if not exc.recoverable else EXIT_MATERIALIZATION_ERROR,
                request_id=request_id,
                model_checksum=expected_model_checksum,
                input_fingerprint=input_fp,
                cache_hit=False,
                materialization_ms=0,
                result=None,
                error_message=str(exc),
                recoverable=exc.recoverable,
            )

        pin_artifact_path(mat.local_path)
        pinned_path = mat.local_path

        # Step 2: Prepare immutable staging payload
        if on_stage_update:
            on_stage_update("preparing_input")
        stage_dir.mkdir(parents=True, exist_ok=True)
        bars_json_path = stage_dir / "bars.json"
        req_json_path = stage_dir / "request.json"
        res_json_path = stage_dir / "result.json"
        log_path = stage_dir / "worker.log"
        worker_out_dir = stage_dir / "out"
        worker_out_dir.mkdir(parents=True, exist_ok=True)

        bars_json_path.write_text(json.dumps(serialize_chart_bars(chart_bars)), encoding="utf-8")

        req = InferenceRequest(
            contract_version=INFERENCE_IPC_CONTRACT_VERSION,
            request_id=request_id,
            bot_id=bot_id,
            run_id=run_id,
            attempt_number=attempt_number,
            worker_id=worker_id,
            lease_generation=lease_generation,
            model_artifact_id=mat.artifact_id,
            model_local_path=mat.local_path,
            model_checksum=mat.checksum,
            symbol=symbol,
            timeframe=timeframe,
            decision_session_id=decision_session_id,
            decision_bar_at_iso=decision_bar_at.isoformat(),
            chart_type=chart_type,
            img_size=img_size,
            price_adjustment=price_adjustment,
            input_fingerprint=input_fp,
            bars_json_path=str(bars_json_path),
            output_dir=str(worker_out_dir),
            preprocess_version=preprocess_ver,
            confidence_threshold=float(confidence_threshold),
            generate_gradcam=generate_gradcam,
            gradcam_timeout_s=policy.gradcam_timeout_s,
            intra_threads=policy.tf_intra_op_threads,
            inter_threads=policy.tf_inter_op_threads,
        )
        req_json_path.write_text(req.to_json(), encoding="utf-8")

        # Step 3: Spawn fresh isolated subprocess with sanitized environment & own process group
        if on_stage_update:
            on_stage_update("computing_prediction")
        env = build_sanitized_worker_env(
            stage_dir=stage_dir,
            intra_threads=policy.tf_intra_op_threads,
            inter_threads=policy.tf_inter_op_threads,
        )
        t_spawn = time.monotonic()
        hard_deadline = t_spawn + policy.inference_wall_timeout_s
        next_hb = t_spawn + max(5.0, heartbeat_interval_s)
        next_cancel_check = t_spawn + 2.0

        timed_out = False
        fenced_out = False
        cancelled = False

        with log_path.open("wb") as log_fh:
            proc = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "app.jobs.inference_worker",
                    "--request",
                    str(req_json_path),
                    "--result",
                    str(res_json_path),
                ],
                stdout=log_fh,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL,
                env=env,
                start_new_session=True,
                close_fds=True,
            )

            while proc.poll() is None:
                now_m = time.monotonic()
                if now_m >= hard_deadline:
                    timed_out = True
                    logger.warning(
                        "Inference worker pid=%s exceeded hard deadline (%.0fs) for bot %s; terminating process group",
                        proc.pid,
                        policy.inference_wall_timeout_s,
                        bot_id,
                    )
                    _terminate_process_group(proc, policy.shutdown_grace_s)
                    break

                if on_heartbeat is not None and now_m >= next_hb:
                    next_hb = now_m + max(5.0, heartbeat_interval_s)
                    if not on_heartbeat():
                        fenced_out = True
                        logger.warning(
                            "Lease ownership lost during inference for bot %s run %s; terminating worker pid=%s",
                            bot_id,
                            run_id,
                            proc.pid,
                        )
                        _terminate_process_group(proc, policy.shutdown_grace_s)
                        break

                if on_cancel_check is not None and now_m >= next_cancel_check:
                    next_cancel_check = now_m + 3.0
                    if on_cancel_check():
                        cancelled = True
                        logger.info(
                            "Bot %s lifecycle cancelled/paused during inference; terminating worker pid=%s",
                            bot_id,
                            proc.pid,
                        )
                        _terminate_process_group(proc, policy.shutdown_grace_s)
                        break

                time.sleep(0.25)

            returncode = proc.returncode if proc.returncode is not None else -1

        wall_ms = max(0, int((time.monotonic() - t_spawn) * 1000))
        log_tail = _read_tail(log_path)

        if fenced_out:
            return SupervisedInferenceOutcome(
                ok=False,
                exit_class=EXIT_FENCED_OUT,
                request_id=request_id,
                model_checksum=mat.checksum,
                input_fingerprint=input_fp,
                cache_hit=mat.cache_hit,
                materialization_ms=mat.materialization_ms,
                result=None,
                error_message="Execution lease ownership transferred to another worker during inference.",
                recoverable=False,
                stage_timings_ms={"materialization_ms": mat.materialization_ms, "worker_wall_ms": wall_ms},
            )

        if cancelled:
            return SupervisedInferenceOutcome(
                ok=False,
                exit_class=EXIT_CANCELLED,
                request_id=request_id,
                model_checksum=mat.checksum,
                input_fingerprint=input_fp,
                cache_hit=mat.cache_hit,
                materialization_ms=mat.materialization_ms,
                result=None,
                error_message="Bot lifecycle changed (paused/closed) during inference; computation stopped.",
                recoverable=False,
                stage_timings_ms={"materialization_ms": mat.materialization_ms, "worker_wall_ms": wall_ms},
            )

        # Even on timeout or post-prediction crash, check whether the durable pre-Grad-CAM prediction checkpoint exists!
        parsed_res: Optional[InferenceResult] = None
        if res_json_path.is_file() and res_json_path.stat().st_size > 0:
            try:
                parsed_res = InferenceResult.from_dict(json.loads(res_json_path.read_text(encoding="utf-8")))
            except Exception as exc:
                return SupervisedInferenceOutcome(
                    ok=False,
                    exit_class=EXIT_INVALID_OUTPUT,
                    request_id=request_id,
                    model_checksum=mat.checksum,
                    input_fingerprint=input_fp,
                    cache_hit=mat.cache_hit,
                    materialization_ms=mat.materialization_ms,
                    result=None,
                    error_message=f"Worker returned malformed result payload: {exc}",
                    recoverable=True,
                    stage_timings_ms={"materialization_ms": mat.materialization_ms, "worker_wall_ms": wall_ms},
                )

        if timed_out:
            # If the worker already checkpointed a valid prediction and only Grad-CAM timed out, preserve the prediction!
            if parsed_res is not None and parsed_res.ok:
                try:
                    validate_inference_result(req, parsed_res)
                    parsed_res.explanation_status = EXPLANATION_TIMED_OUT
                    parsed_res.explanation_error = "Optional Grad-CAM exceeded inference wall-clock deadline; prediction preserved."
                    parsed_res.heatmap_path = None
                except ResultValidationError:
                    parsed_res = None
            if parsed_res is None or not parsed_res.ok:
                return SupervisedInferenceOutcome(
                    ok=False,
                    exit_class=EXIT_TIMEOUT,
                    request_id=request_id,
                    model_checksum=mat.checksum,
                    input_fingerprint=input_fp,
                    cache_hit=mat.cache_hit,
                    materialization_ms=mat.materialization_ms,
                    result=None,
                    error_message=f"Isolated inference worker exceeded {int(policy.inference_wall_timeout_s)}s wall-clock deadline and was terminated.",
                    recoverable=True,
                    stage_timings_ms={"materialization_ms": mat.materialization_ms, "worker_wall_ms": wall_ms},
                )

        if parsed_res is None:
            is_oom = _looks_like_oom(returncode, log_tail)
            return SupervisedInferenceOutcome(
                ok=False,
                exit_class=EXIT_OOM_SUSPECTED if is_oom else EXIT_PROCESS_CRASHED,
                request_id=request_id,
                model_checksum=mat.checksum,
                input_fingerprint=input_fp,
                cache_hit=mat.cache_hit,
                materialization_ms=mat.materialization_ms,
                result=None,
                error_message=(
                    f"Inference worker was killed (exit={returncode}); memory exhaustion suspected."
                    if is_oom
                    else f"Inference worker exited unexpectedly (exit={returncode}) without producing a result."
                ),
                recoverable=True,
                stage_timings_ms={"materialization_ms": mat.materialization_ms, "worker_wall_ms": wall_ms},
            )

        # Step 4: Strict coordinator-side validation of candidate worker output
        if on_stage_update:
            on_stage_update("validating_result")
        try:
            validate_inference_result(req, parsed_res)
        except ResultValidationError as exc:
            return SupervisedInferenceOutcome(
                ok=False,
                exit_class=EXIT_INVALID_OUTPUT,
                request_id=request_id,
                model_checksum=mat.checksum,
                input_fingerprint=input_fp,
                cache_hit=mat.cache_hit,
                materialization_ms=mat.materialization_ms,
                result=parsed_res,
                error_message=f"Worker result failed coordinator validation: {exc}",
                recoverable=False,
                stage_timings_ms={
                    "materialization_ms": mat.materialization_ms,
                    "worker_wall_ms": wall_ms,
                    **parsed_res.stage_timings_ms,
                },
                peak_rss_mb=parsed_res.peak_rss_mb,
                runtime_version=parsed_res.runtime_version,
            )

        merged_timings = {
            "materialization_ms": mat.materialization_ms,
            "worker_wall_ms": wall_ms,
            **parsed_res.stage_timings_ms,
        }

        if not parsed_res.ok:
            fcat = parsed_res.failure_category or EXIT_PROCESS_CRASHED
            if fcat == "oom_suspected":
                exit_cls = EXIT_OOM_SUSPECTED
            elif not parsed_res.recoverable or fcat in ("permanent_model_error", "invalid_output"):
                exit_cls = EXIT_PERMANENT_MODEL_ERROR if fcat != "invalid_output" else EXIT_INVALID_OUTPUT
            else:
                exit_cls = EXIT_PROCESS_CRASHED
            return SupervisedInferenceOutcome(
                ok=False,
                exit_class=exit_cls,
                request_id=request_id,
                model_checksum=mat.checksum,
                input_fingerprint=input_fp,
                cache_hit=mat.cache_hit,
                materialization_ms=mat.materialization_ms,
                result=parsed_res,
                error_message=parsed_res.error_message or "Inference worker reported failure.",
                recoverable=parsed_res.recoverable,
                stage_timings_ms=merged_timings,
                peak_rss_mb=parsed_res.peak_rss_mb,
                runtime_version=parsed_res.runtime_version,
            )

        # Step 5: Publish validated chart & optional heatmap into coordinator-owned run directory
        output_publish_dir.mkdir(parents=True, exist_ok=True)
        published_chart: Optional[str] = None
        published_heatmap: Optional[str] = None

        if parsed_res.chart_path and Path(parsed_res.chart_path).is_file():
            dst_chart = output_publish_dir / "chart.png"
            shutil.copy2(parsed_res.chart_path, dst_chart)
            published_chart = str(dst_chart)

        if parsed_res.heatmap_path and Path(parsed_res.heatmap_path).is_file():
            dst_heat = output_publish_dir / "heatmap.png"
            shutil.copy2(parsed_res.heatmap_path, dst_heat)
            published_heatmap = str(dst_heat)

        return SupervisedInferenceOutcome(
            ok=True,
            exit_class=EXIT_OK,
            request_id=request_id,
            model_checksum=mat.checksum,
            input_fingerprint=input_fp,
            cache_hit=mat.cache_hit,
            materialization_ms=mat.materialization_ms,
            result=parsed_res,
            chart_path=published_chart,
            heatmap_path=published_heatmap,
            explanation_status=parsed_res.explanation_status,
            error_message=None,
            recoverable=False,
            stage_timings_ms=merged_timings,
            peak_rss_mb=parsed_res.peak_rss_mb,
            runtime_version=parsed_res.runtime_version,
        )
    finally:
        if pinned_path is not None:
            unpin_artifact_path(pinned_path)
        shutil.rmtree(stage_dir, ignore_errors=True)
        cleanup_stale_temp_artifacts()
        with _sem_lock:
            _active_workers_count = max(0, _active_workers_count - 1)
        sem.release()
