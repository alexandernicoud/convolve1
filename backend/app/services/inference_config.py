"""Centralized computational resource & isolation policy for scheduled CNN inference (D6–D7).

All defaults are intentionally conservative for Convolve's documented runtime envelope
(local macOS development and Cloud Run Job ``convolve-run-due-bots`` with 2 vCPU / 4 GiB RAM,
1800s job timeout) and mutually coherent with D5's lease TTL (10m) and renewal window (25m).
"""

from __future__ import annotations

import os
import resource
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Dict, Optional

from app.config import APP_PROFILE, BOT_DATA_DIR, MODEL_CACHE_DIR


def _env_int(name: str, default: int, *, minimum: int = 1) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        return max(minimum, int(raw.strip()))
    except ValueError:
        return default


def _env_float(name: str, default: float, *, minimum: float = 0.1) -> float:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        return max(minimum, float(raw.strip()))
    except ValueError:
        return default


@dataclass(frozen=True)
class InferenceResourcePolicy:
    """Authoritative computational limits for isolated paper-bot CNN inference."""

    # Concurrency & worker lifecycle: default 1 isolated worker per instance on 4 GiB containers
    # so concurrent TensorFlow runtimes cannot trigger container-level OOM kills.
    max_concurrent_workers: int
    worker_max_jobs: int
    worker_idle_timeout_s: float

    # CPU threading applied inside child BEFORE TensorFlow imports
    tf_intra_op_threads: int
    tf_inter_op_threads: int

    # Hard wall-clock deadlines (strictly bounded within D5 LEASE_TTL=600s / MAX_RENEWAL=1500s)
    materialize_timeout_s: float
    model_load_timeout_s: float
    inference_wall_timeout_s: float
    gradcam_timeout_s: float
    shutdown_grace_s: float

    # Soft admission budget (observed RSS, NOT unsafe RLIMIT_AS virtual memory limits)
    memory_budget_mb: int

    # Bounded caches & temp staging retention
    model_cache_max_bytes: int
    model_cache_max_age_hours: int
    temp_artifact_max_age_hours: int

    # Paths & profile
    app_profile: str
    model_cache_dir: str
    temp_staging_dir: str

    def as_dict(self) -> Dict[str, Any]:
        return asdict(self)


def get_inference_policy() -> InferenceResourcePolicy:
    return InferenceResourcePolicy(
        max_concurrent_workers=_env_int("BOT_INFERENCE_MAX_WORKERS", 1, minimum=1),
        # Process-per-task baseline guarantees full OS memory reclamation after each TF run.
        worker_max_jobs=_env_int("BOT_INFERENCE_WORKER_MAX_JOBS", 1, minimum=1),
        worker_idle_timeout_s=_env_float("BOT_INFERENCE_WORKER_IDLE_S", 60.0, minimum=5.0),
        tf_intra_op_threads=_env_int("BOT_INFERENCE_INTRA_THREADS", _env_int("TF_NUM_INTRAOP_THREADS", 2)),
        tf_inter_op_threads=_env_int("BOT_INFERENCE_INTER_THREADS", 1),
        materialize_timeout_s=_env_float("BOT_INFERENCE_MATERIALIZE_TIMEOUT_S", 90.0, minimum=10.0),
        model_load_timeout_s=_env_float("BOT_INFERENCE_LOAD_TIMEOUT_S", 120.0, minimum=15.0),
        inference_wall_timeout_s=_env_float("BOT_INFERENCE_WALL_TIMEOUT_S", 240.0, minimum=30.0),
        gradcam_timeout_s=_env_float("BOT_INFERENCE_GRADCAM_TIMEOUT_S", 45.0, minimum=5.0),
        shutdown_grace_s=_env_float("BOT_INFERENCE_SHUTDOWN_GRACE_S", 5.0, minimum=1.0),
        memory_budget_mb=_env_int("BOT_INFERENCE_MEMORY_BUDGET_MB", 3072, minimum=512),
        model_cache_max_bytes=_env_int("BOT_MODEL_CACHE_MAX_MB", 1536, minimum=128) * 1024 * 1024,
        model_cache_max_age_hours=_env_int("BOT_MODEL_CACHE_MAX_AGE_HOURS", 168, minimum=1),
        temp_artifact_max_age_hours=_env_int("BOT_TEMP_ARTIFACT_MAX_AGE_HOURS", 24, minimum=1),
        app_profile=APP_PROFILE,
        model_cache_dir=str(Path(MODEL_CACHE_DIR)),
        temp_staging_dir=str(Path(BOT_DATA_DIR) / "tmp_inference"),
    )


def current_process_rss_mb() -> Optional[float]:
    """Best-effort observed resident set size (MB) of the current process; None if unavailable."""
    try:
        # Linux /proc gives accurate current RSS (VmRSS)
        status_path = Path("/proc/self/status")
        if status_path.is_file():
            for line in status_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2:
                        return round(float(parts[1]) / 1024.0, 2)
    except OSError:
        pass
    try:
        ru = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        if ru <= 0:
            return None
        # macOS reports ru_maxrss in bytes; Linux reports kilobytes
        if sys.platform == "darwin":
            return round(float(ru) / (1024.0 * 1024.0), 2)
        return round(float(ru) / 1024.0, 2)
    except Exception:
        return None


def peak_rss_mb() -> Optional[float]:
    """Observed peak RSS (MB) of the current process; normalized across macOS and Linux."""
    try:
        ru = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        if ru <= 0:
            return None
        if sys.platform == "darwin":
            return round(float(ru) / (1024.0 * 1024.0), 2)
        return round(float(ru) / 1024.0, 2)
    except Exception:
        return None
