"""
Database engine and sessions.

- **SQLite (local default):** `init_db()` runs `create_all` plus legacy `_sqlite_migrate` for
  older dev DB files. This path is convenience-only; it is not used for production.

- **Postgres / Supabase:** Schema is owned by **Alembic** (`alembic upgrade head`).
  `init_db()` only verifies connectivity and warns if migrations were not applied.

Configure `DATABASE_URL` in the environment (see `app.config` and `docs/DEPLOYMENT.md`).
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import sessionmaker

from app.config import APP_PROFILE, DATABASE_URL, IN_TEST
from app.test_database import assert_isolated_test_database
from app.models import Base

logger = logging.getLogger(__name__)


def get_connect_args(url: str | None = None) -> dict[str, Any]:
    """DB-API connect args. SQLite needs check_same_thread=False for FastAPI."""
    u = url or DATABASE_URL
    if str(u).startswith("sqlite"):
        # Research workers (RESEARCH_EXECUTION=local_process) write from other processes.
        return {"check_same_thread": False, "timeout": 30}
    return {}


def is_sqlite_url(url: str | None = None) -> bool:
    return str(url or DATABASE_URL).startswith("sqlite")


def _engine_kwargs(url: str | None = None) -> dict[str, Any]:
    u = url or DATABASE_URL
    kwargs: dict[str, Any] = {
        "pool_pre_ping": True,
        "connect_args": get_connect_args(u),
    }
    if not is_sqlite_url(u):
        # Sensible defaults for long-lived API / job workers (tune per deployment).
        kwargs["pool_size"] = 5
        kwargs["max_overflow"] = 10
    return kwargs


# Local-dev fallback target when the configured (Postgres/Supabase) DB is
# unreachable at startup. Intentionally identical to the SQLite default used
# elsewhere in dev so an existing local app.db keeps working.
_SQLITE_DEV_FALLBACK_URL = "sqlite:///./app.db"


def _create_engine_with_dev_fallback() -> tuple[str, Engine]:
    """
    Build the SQLAlchemy engine for ``DATABASE_URL``.

    In local/dev (``APP_PROFILE != "cloud"``), if ``LOCAL_USE_REMOTE_DB`` is on and
    the configured non-SQLite database refuses an opening connection (e.g. Supabase
    is offline), fall back to a local SQLite file so the backend still boots.
    Prefer leaving ``LOCAL_USE_REMOTE_DB`` off so ``APP_PROFILE=local`` always uses
    ``sqlite:///./app.db`` (see ``app.config``) and registry state stays predictable.
    In cloud mode connection failures propagate — no SQLite fallback.

    Returns the (possibly rewritten) URL alongside the live engine.
    """
    primary_url = DATABASE_URL
    if IN_TEST:
        assert_isolated_test_database(primary_url)
    eng = create_engine(primary_url, **_engine_kwargs(primary_url))

    # SQLite is local-by-construction; nothing to test or fall back from.
    # Test mode never falls back onto the developer database.
    if is_sqlite_url(primary_url) or IN_TEST:
        return primary_url, eng

    try:
        with eng.connect() as conn:
            conn.execute(text("SELECT 1"))
        return primary_url, eng
    except Exception as exc:  # noqa: BLE001 — any driver/network failure should trigger fallback in dev.
        if APP_PROFILE == "cloud":
            logger.error(
                "Cloud database unreachable on startup; not falling back to SQLite. Error: %s",
                exc,
            )
            raise
        logger.warning(
            "Primary database unreachable; falling back to local SQLite for dev (%s). Error: %s",
            _SQLITE_DEV_FALLBACK_URL,
            exc,
        )
        try:
            eng.dispose()
        except Exception:  # noqa: BLE001 — disposing a half-initialised engine must not mask the real error.
            pass
        fallback_engine = create_engine(
            _SQLITE_DEV_FALLBACK_URL, **_engine_kwargs(_SQLITE_DEV_FALLBACK_URL)
        )
        return _SQLITE_DEV_FALLBACK_URL, fallback_engine


DATABASE_URL, engine = _create_engine_with_dev_fallback()
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def is_sqlite_duplicate_column_error(exc: BaseException) -> bool:
    """
    True when SQLite rejected ADD COLUMN because the column already exists.

    Works for sqlite3.OperationalError and sqlalchemy.exc.OperationalError (and
    typical __cause__ / .orig chains from SQLAlchemy).
    """
    parts: list[str] = [str(exc)]
    orig = getattr(exc, "orig", None)
    if orig is not None:
        parts.append(str(orig))
    if exc.__cause__ is not None:
        parts.append(str(exc.__cause__))
    if exc.__context__ is not None and exc.__context__ is not exc.__cause__:
        parts.append(str(exc.__context__))
    msg = " ".join(parts).lower()
    return "duplicate column" in msg


def _sqlite_add_column(conn, table: str, col: str, typ: str) -> None:
    """ALTER TABLE ... ADD COLUMN; ignore duplicate-column only; re-raise other failures."""
    try:
        conn.execute(text(f'ALTER TABLE "{table}" ADD COLUMN "{col}" {typ}'))
    except Exception as e:
        if is_sqlite_duplicate_column_error(e):
            logger.debug(
                "SQLite ADD COLUMN skipped (column already exists): %s.%s — %s",
                table,
                col,
                e,
            )
            return
        logger.error("SQLite ADD COLUMN failed for %s.%s: %s", table, col, e)
        raise


def _sqlite_migrate(engine: Engine) -> None:
    """Legacy incremental ALTERs for old SQLite files. Not used for Postgres."""
    if engine.dialect.name != "sqlite":
        return

    columns = [
        ("bots", "model_filename", "TEXT"),
        ("bots", "run_time", "TEXT"),
        ("bots", "timezone", "TEXT"),
        ("bots", "last_run_at", "TIMESTAMP"),
        ("bots", "last_signal", "TEXT"),
        ("bots", "last_confidence", "FLOAT"),
        ("bots", "last_chart_date", "TIMESTAMP"),
        ("bots", "last_error", "TEXT"),
        ("bot_runs", "run_started_at", "TIMESTAMP"),
        ("bot_runs", "run_finished_at", "TIMESTAMP"),
        ("bot_runs", "signal", "TEXT"),
        ("bot_runs", "chart_date", "TIMESTAMP"),
        ("bot_runs", "created_at", "TIMESTAMP"),
        ("bot_runs", "run_metadata_json", "TEXT"),
        ("bots", "starting_capital", "FLOAT"),
        ("bots", "horizon_days", "INTEGER"),
        ("bots", "position_size_pct", "FLOAT"),
        ("bots", "commission_pct", "FLOAT"),
        ("bots", "slippage_pct", "FLOAT"),
        ("bots", "lifecycle_state", "TEXT"),
        ("bots", "provenance", "TEXT"),
        ("bots", "source_model_id", "TEXT"),
        ("bots", "source_training_run_id", "TEXT"),
        ("bots", "source_backtest_run_id", "TEXT"),
        ("pipeline_runs", "progress", "FLOAT"),
        ("pipeline_runs", "stage", "TEXT"),
        ("pipeline_runs", "message", "TEXT"),
        ("pipeline_runs", "error_summary", "TEXT"),
        ("pipeline_runs", "artifact_ref", "TEXT"),
        ("pipeline_runs", "worker_id", "TEXT"),
        ("pipeline_runs", "finished_at", "TIMESTAMP"),
        ("profiles", "terms_version", "TEXT"),
        ("profiles", "privacy_version", "TEXT"),
        ("profiles", "terms_accepted_at", "TIMESTAMP"),
        ("credit_ledger", "tool", "TEXT"),
        ("credit_ledger", "note", "TEXT"),
        ("bots", "timeframe", "TEXT"),
        ("bots", "chart_span_unit", "TEXT"),
        ("bots", "chart_span_count", "INTEGER"),
        ("bots", "last_slot_at", "TIMESTAMP"),
        ("bots", "last_attempt_at", "TIMESTAMP"),
        ("bot_runs", "execution_key", "TEXT"),
        ("bot_runs", "trigger", "TEXT"),
        ("bot_runs", "attempts", "INTEGER"),
        ("bot_runs", "decision_bar_at", "TIMESTAMP"),
        ("bot_runs", "entry_state", "TEXT"),
        ("bot_trades", "decision_bar_at", "TIMESTAMP"),
        ("bot_trades", "outcome_flags", "TEXT"),
        ("bot_trades", "bars_held", "INTEGER"),
        ("user_plans", "provider", "TEXT"),
        ("user_plans", "provider_customer_id", "TEXT"),
        ("user_plans", "provider_subscription_id", "TEXT"),
        ("user_plans", "cancel_at_period_end", "BOOLEAN NOT NULL DEFAULT 0"),
        ("user_plans", "canceled_at", "TIMESTAMP"),
        ("user_plans", "ended_at", "TIMESTAMP"),
        ("user_plans", "billing_country", "TEXT"),
        ("user_plans", "pending_plan_id", "TEXT"),
        ("profiles", "onboarding_json", "TEXT"),
        ("referrals", "referrer_credits", "INTEGER NOT NULL DEFAULT 0"),
        ("referrals", "referee_tier", "TEXT"),
        ("referrals", "payment_id", "CHAR(32)"),
        ("referrals", "reversed_at", "TIMESTAMP"),
        # E1: nested experiment folders (additive; existing rows remain roots).
        ("experiment_folders", "parent_id", "TEXT"),
        # D2: market-data provenance, exchange calendar, chart spec & execution-state diagnostics.
        ("bots", "chart_type", "TEXT"),
        ("bots", "chart_span_source", "TEXT"),
        ("bots", "exchange", "TEXT"),
        ("bots", "exchange_calendar", "TEXT"),
        ("bots", "exchange_timezone", "TEXT"),
        ("bots", "price_adjustment", "TEXT"),
        ("bots", "market_data_provider", "TEXT"),
        ("bots", "last_execution_state", "TEXT"),
        ("bot_runs", "decision_session_id", "TEXT"),
        ("bot_runs", "execution_state", "TEXT"),
        # D3: multi-position execution policy, lot-level accounting, pending reservations & snapshots.
        ("bots", "engine_version", "TEXT"),
        ("bots", "position_policy", "TEXT"),
        ("bots", "sizing_basis", "TEXT"),
        ("bots", "max_concurrent_positions", "INTEGER"),
        ("bots", "max_gross_exposure_pct", "FLOAT"),
        ("bots", "max_positions_per_symbol", "INTEGER"),
        ("bot_runs", "reserved_notional", "FLOAT"),
        ("bot_runs", "reserved_commission", "FLOAT"),
        ("bot_runs", "intended_entry_session", "TEXT"),
        ("bot_runs", "entry_rejection_reason", "TEXT"),
        ("bot_trades", "quantity", "FLOAT"),
        ("bot_trades", "raw_entry_price", "FLOAT"),
        ("bot_trades", "entry_commission", "FLOAT"),
        ("bot_trades", "raw_exit_price", "FLOAT"),
        ("bot_trades", "exit_commission", "FLOAT"),
        ("bot_trades", "requested_notional", "FLOAT"),
        ("bot_trades", "decision_session_id", "TEXT"),
        ("bot_trades", "last_settled_session_id", "TEXT"),
        ("bot_trades", "policy_version", "TEXT"),
        ("bot_trades", "price_adjustment", "TEXT"),
        ("bot_trades", "entry_filled_at", "TIMESTAMP"),
        ("bot_trades", "exit_settled_at", "TIMESTAMP"),
        ("bot_trades", "model_artifact_ref", "TEXT"),
        ("bot_equity_snapshots", "cash_balance", "FLOAT"),
        ("bot_equity_snapshots", "reserved_cash", "FLOAT"),
        ("bot_equity_snapshots", "open_market_value", "FLOAT"),
        ("bot_equity_snapshots", "gross_exposure_pct", "FLOAT"),
        ("bot_equity_snapshots", "open_positions_count", "INTEGER"),
        ("bot_equity_snapshots", "pending_entries_count", "INTEGER"),
        # D4: server-side paper wallet currency, bot capital flows & creation idempotency.
        ("bots", "currency", "TEXT"),
        ("bots", "additional_capital_contributed", "FLOAT"),
        ("bots", "capital_returned", "FLOAT"),
        ("bots", "final_capital_returned_at", "TIMESTAMP"),
        ("bots", "funding_source", "TEXT"),
        ("bots", "creation_idempotency_key", "TEXT"),
        # D5: deterministic scheduling, lease ownership, fencing & observability.
        ("bots", "operational_state", "TEXT"),
        ("bots", "last_settlement_at", "TIMESTAMP"),
        ("bots", "last_settlement_session_id", "TEXT"),
        ("bots", "last_inference_at", "TIMESTAMP"),
        ("bots", "last_inference_session_id", "TEXT"),
        ("bots", "last_observed_session_id", "TEXT"),
        ("bots", "missed_decisions_count", "INTEGER"),
        ("bots", "lifecycle_changed_at", "TIMESTAMP"),
        ("bot_runs", "worker_id", "TEXT"),
        ("bot_runs", "lease_generation", "INTEGER"),
        ("bot_runs", "lease_expires_at", "TIMESTAMP"),
        ("bot_runs", "heartbeat_at", "TIMESTAMP"),
        ("bot_runs", "execution_stage", "TEXT"),
        ("bot_runs", "failure_class", "TEXT"),
        ("bot_runs", "next_retry_at", "TIMESTAMP"),
        ("bot_runs", "duration_ms", "INTEGER"),
        # D6-D7: isolated inference worker diagnostics, artifact checksums & input fingerprints.
        ("bots", "model_checksum", "TEXT"),
        ("bot_runs", "inference_request_id", "TEXT"),
        ("bot_runs", "model_checksum", "TEXT"),
        ("bot_runs", "input_fingerprint", "TEXT"),
        ("bot_runs", "explanation_status", "TEXT"),
        ("bot_runs", "worker_exit_class", "TEXT"),
        ("bot_runs", "runtime_diagnostics_json", "TEXT"),
        ("bot_execution_attempts", "inference_request_id", "TEXT"),
        ("bot_execution_attempts", "input_fingerprint", "TEXT"),
        ("bot_execution_attempts", "model_checksum", "TEXT"),
        ("bot_execution_attempts", "worker_exit_class", "TEXT"),
        ("bot_execution_attempts", "explanation_status", "TEXT"),
        ("bot_execution_attempts", "peak_rss_mb", "REAL"),
        ("bot_execution_attempts", "stage_timings_json", "TEXT"),
        # T0-C3B: optional guided research plan payload (additive; existing rows remain independent).
        ("experiment_folders", "guided_plan_json", "TEXT"),
        ("beta_policy_config", "pause_new_scheduled_entries", "BOOLEAN NOT NULL DEFAULT 0"),
        ("beta_policy_config", "operating_mode", "TEXT NOT NULL DEFAULT 'commercial'"),
        ("beta_policy_config", "pause_new_purchases", "BOOLEAN NOT NULL DEFAULT 0"),
        ("beta_policy_config", "max_runs_per_day", "INTEGER NOT NULL DEFAULT 5"),
        ("beta_policy_config", "max_charts_per_label", "INTEGER NOT NULL DEFAULT 500"),
        ("beta_policy_config", "max_symbols", "INTEGER NOT NULL DEFAULT 5"),
        ("beta_policy_config", "max_image_dimension", "INTEGER NOT NULL DEFAULT 224"),
        ("beta_policy_config", "max_upload_images", "INTEGER NOT NULL DEFAULT 3000"),
        ("profiles", "assistant_disclosure_accepted_at", "TIMESTAMP"),
        ("profiles", "beta_status", "TEXT"),
        ("profiles", "beta_admitted_at", "TIMESTAMP"),
        ("profiles", "beta_admitted_by", "TEXT"),
        ("profiles", "beta_suspended_at", "TIMESTAMP"),
        ("profiles", "beta_note", "TEXT"),
    ]

    with engine.begin() as conn:
        for table, col, typ in columns:
            _sqlite_add_column(conn, table, col, typ)

        # Older files predate these constraints; a unique index enforces the same rule.
        for name, table, cols in (
            ("uq_bot_runs_bot_execution_key", "bot_runs", "bot_id, execution_key"),
            ("uq_bot_trades_prediction_run", "bot_trades", "prediction_run_id"),
        ):
            try:
                conn.execute(text(f'CREATE UNIQUE INDEX IF NOT EXISTS "{name}" ON "{table}" ({cols})'))
            except Exception as e:
                logger.error("SQLite unique index %s not created (duplicate rows?): %s", name, e)

        try:
            conn.execute(
                text("UPDATE bot_runs SET run_started_at = run_at WHERE run_started_at IS NULL")
            )
        except Exception as e:
            logger.warning("SQLite backfill run_started_at: %s", e)
        try:
            conn.execute(
                text("UPDATE bot_runs SET signal = label WHERE signal IS NULL AND label IS NOT NULL")
            )
        except Exception as e:
            logger.warning("SQLite backfill signal: %s", e)
        try:
            conn.execute(
                text("UPDATE bot_runs SET created_at = run_at WHERE created_at IS NULL")
            )
        except Exception as e:
            logger.warning("SQLite backfill created_at: %s", e)

        for sql, label in (
            (
                "UPDATE bots SET starting_capital = 10000 WHERE starting_capital IS NULL",
                "starting_capital",
            ),
            ("UPDATE bots SET horizon_days = 5 WHERE horizon_days IS NULL", "horizon_days"),
            (
                "UPDATE bots SET position_size_pct = 10 WHERE position_size_pct IS NULL",
                "position_size_pct",
            ),
            (
                "UPDATE bots SET commission_pct = 0.1 WHERE commission_pct IS NULL",
                "commission_pct",
            ),
            (
                "UPDATE bots SET slippage_pct = 0.05 WHERE slippage_pct IS NULL",
                "slippage_pct",
            ),
        ):
            try:
                conn.execute(text(sql))
            except Exception as e:
                logger.warning("SQLite backfill %s: %s", label, e)

        try:
            conn.execute(text("UPDATE bots SET lifecycle_state = 'active' WHERE lifecycle_state IS NULL"))
            conn.execute(
                text(
                    "UPDATE bots SET lifecycle_state = 'paused' "
                    "WHERE lifecycle_state = 'active' AND is_active = 0"
                )
            )
        except Exception as e:
            logger.warning("SQLite backfill lifecycle_state: %s", e)


def _warn_sqlite_bots_user_id_nullable(engine: Engine) -> None:
    """ORM allows nullable user_id; warn if the on-disk SQLite column is still NOT NULL."""
    if engine.dialect.name != "sqlite":
        return
    insp = inspect(engine)
    try:
        tables = insp.get_table_names()
    except Exception as e:
        logger.warning("Could not inspect database tables: %s", e)
        return
    if "bots" not in tables:
        return
    try:
        cols = insp.get_columns("bots")
    except Exception as e:
        logger.warning("Could not inspect bots table: %s", e)
        return
    for c in cols:
        if c["name"] == "user_id" and c.get("nullable") is False:
            logger.warning(
                "Schema note: SQLite column bots.user_id is NOT NULL but the ORM allows NULL. "
                "INSERT/UPDATE with user_id=NULL will fail until you recreate this database file "
                "(e.g. delete the sqlite file used by DATABASE_URL) or run a manual table rebuild. "
                "New installs are unaffected."
            )
            return


def _warn_if_postgres_missing_migrations(engine: Engine) -> None:
    """Lightweight check: core tables should exist after `alembic upgrade head`."""
    if engine.dialect.name == "sqlite":
        return
    insp = inspect(engine)
    try:
        tables = set(insp.get_table_names())
    except Exception as e:
        logger.warning("Could not inspect database tables: %s", e)
        return
    if "alembic_version" in tables and "bots" in tables:
        return
    if "bots" not in tables:
        logger.warning(
            "Postgres/Supabase database has no 'bots' table. "
            "Apply migrations from backend/:  alembic upgrade head"
        )


def _log_active_database() -> None:
    """Emit a single, unambiguous line stating which DB the backend is connected to."""
    url = engine.url
    dialect = engine.dialect.name
    if dialect == "sqlite":
        logger.info("Database backend: SQLite (path=%s)", url.database)
        return

    host = url.host or "?"
    port = url.port or "?"
    database = url.database or "?"
    user = url.username or "?"
    is_supabase = "supabase" in (host or "").lower()
    logger.info(
        "Database backend: %s%s — host=%s port=%s database=%s user=%s",
        dialect,
        " (Supabase)" if is_supabase else "",
        host,
        port,
        database,
        user,
    )


def init_db() -> None:
    """
    SQLite: create tables if missing and run legacy ALTER backfills for old files.

    Postgres: do not auto-create schema; run Alembic migrations separately.
    """
    if IN_TEST:
        assert_isolated_test_database(str(engine.url))
    _log_active_database()
    if engine.dialect.name == "sqlite":
        Base.metadata.create_all(bind=engine)
        _sqlite_migrate(engine)
        _warn_sqlite_bots_user_id_nullable(engine)
        return

    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))
    _warn_if_postgres_missing_migrations(engine)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
