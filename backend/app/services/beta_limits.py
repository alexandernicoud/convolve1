"""Authoritative per-run and beta workload checks (BETA-01).

Delegates to ``app.services.beta_policy`` so every research submission endpoint enforces the
live, server-authoritative policy (admission, global switches, DB-backed concurrency, and
actual workload size caps) BEFORE allocating files, subprocesses, GPU workers, or credits.
"""

from __future__ import annotations

from datetime import date
from typing import Any, Dict, Optional

from app import config
from app.db import SessionLocal
from app.services import beta_policy


def _symbols_count(raw: str) -> int:
    return len([s for s in str(raw or "").split(",") if s.strip()])


def estimate_generator_images(
    symbols: str,
    charts_per_label: int,
    *,
    num_classes: int = 2,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    timeframe: str = "1d",
) -> int:
    """Compute a conservative server-side estimate of aggregated generated images across all symbols.

    If ``charts_per_label`` is positive, maximum output is ``symbols * charts_per_label * num_classes``.
    If ``charts_per_label`` is 0 (uncapped), estimate upper bound from date range & timeframe so an
    uncapped setting can never bypass ``max_generated_images``.
    """
    n_sym = max(1, _symbols_count(symbols))
    cpl = int(charts_per_label or 0)
    if cpl > 0:
        return n_sym * cpl * max(1, int(num_classes))
    # Uncapped per-label request: bound by trading bars in the requested date range.
    bars_per_year = {"1d": 252, "1wk": 52, "1mo": 12, "1h": 1600}.get(str(timeframe or "1d").lower(), 252)
    days = 365 * 5
    if start_date and end_date:
        try:
            days = max(1, (date.fromisoformat(str(end_date)[:10]) - date.fromisoformat(str(start_date)[:10])).days)
        except ValueError:
            pass
    est_bars = max(1, int((days / 365.25) * bars_per_year))
    return n_sym * est_bars


def estimate_testdata_images(
    symbols: str,
    period_length_units: Optional[int],
    timeframe: str = "1d",
    *,
    request: Optional[Dict[str, Any]] = None,
) -> int:
    """Estimated eligible test-dataset images, using the same methodology as pricing."""
    from app.services.testdata_estimate import estimate_testdata

    payload = dict(request or {})
    payload.setdefault("symbols", symbols)
    payload.setdefault("period_length_units", period_length_units)
    payload.setdefault("timeframe", timeframe)
    return int(estimate_testdata(payload)["estimated_images"])


def check_generator(
    symbols: str,
    charts_per_label: int,
    image_dimension: int,
    user_id: Optional[str] = None,
    *,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    timeframe: str = "1d",
) -> None:
    est_images = estimate_generator_images(
        symbols,
        charts_per_label,
        start_date=start_date,
        end_date=end_date,
        timeframe=timeframe,
    )
    db = SessionLocal()
    try:
        beta_policy.enforce_research_submission(
            db,
            user_id,
            tool="generator",
            generated_images=est_images,
            symbols_count=_symbols_count(symbols),
            image_dimension=int(image_dimension) if image_dimension else None,
            charts_per_label=int(charts_per_label) if charts_per_label else None,
        )
    finally:
        db.close()


def check_testdata(
    symbols: str,
    img_dim: int,
    user_id: Optional[str] = None,
    *,
    period_length_units: Optional[int] = None,
    timeframe: str = "1d",
    request: Optional[Dict[str, Any]] = None,
) -> None:
    est_images = estimate_testdata_images(
        symbols, period_length_units, timeframe=timeframe, request=request
    )
    db = SessionLocal()
    try:
        beta_policy.enforce_research_submission(
            db,
            user_id,
            tool="testdata",
            generated_images=est_images,
            symbols_count=_symbols_count(symbols),
            image_dimension=int(img_dim) if img_dim else None,
        )
    finally:
        db.close()


def check_optimizer(start: str, end: str, user_id: Optional[str] = None) -> None:
    years: Optional[float] = None
    try:
        days = (date.fromisoformat(str(end)[:10]) - date.fromisoformat(str(start)[:10])).days
        years = max(0.0, days / 365.25)
    except ValueError:
        years = None
    db = SessionLocal()
    try:
        beta_policy.enforce_research_submission(
            db,
            user_id,
            tool="labeling-optimizer",
            optimizer_years=years,
        )
    finally:
        db.close()


def check_trainer(
    user_id: Optional[str],
    *,
    training_images: int,
    validation_images: int = 0,
    epochs: int,
    image_dimension: Optional[int] = None,
    tool: str = "trainer",
) -> None:
    combined_images = max(0, int(training_images)) + max(0, int(validation_images))
    db = SessionLocal()
    try:
        beta_policy.enforce_research_submission(
            db,
            user_id,
            tool=tool,
            training_val_images=combined_images,
            epochs=int(epochs),
            image_dimension=int(image_dimension) if image_dimension else None,
        )
    finally:
        db.close()


def check_tool_submission(user_id: Optional[str], *, tool: str) -> None:
    """Enforce admission, global operational switches, and DB-backed concurrency for any tool."""
    db = SessionLocal()
    try:
        beta_policy.enforce_research_submission(db, user_id, tool=tool)
    finally:
        db.close()


def check_upload_access(user_id: Optional[str]) -> None:
    """Closed-beta admission for dataset and model uploads, without daily compute slots."""
    db = SessionLocal()
    try:
        beta_policy.enforce_upload_access(db, user_id)
    finally:
        db.close()


def check_backtester(
    user_id: Optional[str],
    *,
    dataset_images: int,
    symbols_count: Optional[int] = None,
) -> None:
    """Backtests are bounded by the same generated-image ceiling advertised for test sets."""
    db = SessionLocal()
    try:
        beta_policy.enforce_research_submission(
            db,
            user_id,
            tool="backtester",
            generated_images=max(0, int(dataset_images)),
            symbols_count=symbols_count,
        )
    finally:
        db.close()


def public_limits() -> Dict[str, Any]:
    """Server-authoritative beta limits exposed to pricing, credits, and tool UI."""
    db = SessionLocal()
    try:
        policy = beta_policy.get_policy(db)
    finally:
        db.close()

    from app.services.operating_mode import effective_from_policy

    effective = effective_from_policy(policy)
    return {
        "free_beta": bool(config.FREE_BETA and not policy.admission_required()),
        "closed_beta_enabled": policy.admission_required(),
        "operating_mode": effective.operating_mode,
        "charging_enabled": effective.credits_enforced,
        "checkout_enabled": effective.checkout_enabled,
        "initial_beta_credits": policy.initial_beta_credits,
        "auto_replenish_enabled": policy.auto_replenish_enabled,
        "max_generated_images": policy.max_generated_images,
        "max_training_val_images": policy.max_training_val_images,
        "max_epochs": policy.max_training_epochs,
        "max_training_images": policy.max_training_val_images,
        "max_concurrent_jobs_per_user": policy.max_concurrent_jobs_per_user,
        "max_active_bots_per_user": policy.max_active_bots_per_user,
        "max_symbols": policy.max_symbols or config.BETA_MAX_SYMBOLS,
        "max_charts_per_label": policy.max_charts_per_label or config.BETA_MAX_CHARTS_PER_LABEL,
        "max_image_dimension": policy.max_image_dimension or config.BETA_MAX_IMAGE_DIMENSION,
        "max_optimizer_years": config.BETA_MAX_OPTIMIZER_YEARS,
        "max_active_runs": policy.max_concurrent_jobs_per_user,
        "max_queued_runs": config.RESEARCH_MAX_QUEUED_JOBS_PER_USER,
        "max_runs_per_day": policy.max_runs_per_day,
        "max_upload_images": policy.max_upload_images,
        "max_active_inprocess_runs": policy.max_concurrent_jobs_per_user,
        "max_active_training_jobs": policy.max_concurrent_jobs_per_user,
        "pause_new_research": policy.pause_new_research,
        "pause_new_deployments": policy.pause_new_deployments,
        "pause_new_scheduled_entries": policy.pause_new_scheduled_entries,
        "disabled_tools": list(policy.disabled_tools),
    }
