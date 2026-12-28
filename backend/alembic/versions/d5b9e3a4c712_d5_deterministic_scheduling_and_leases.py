"""d5_deterministic_scheduling_and_leases — Additive PostgreSQL migration for D5.

Revision ID: d5b9e3a4c712
Revises: d4a8f2c1b904
Create Date: 2026-12-21

Adds:
- Operational observability & distinct timestamp columns on ``bots``.
- Distributed lease ownership, fencing generation, stage, retry classification & backoff columns on ``bot_runs``.
- Account-scoped ``bot_execution_attempts`` operational history table.

Local SQLite receives these structures via ``init_db()`` / ``_sqlite_migrate``.
Do not apply to production until scheduled by the owner.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from app.migration_compat import add_column_if_missing, create_index_if_missing, has_table

revision = "d5b9e3a4c712"
down_revision = "d4a8f2c1b904"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # --- bots operational observability columns ---
    add_column_if_missing("bots", sa.Column("operational_state", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("last_settlement_at", sa.DateTime(timezone=True), nullable=True))
    add_column_if_missing("bots", sa.Column("last_settlement_session_id", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("last_inference_at", sa.DateTime(timezone=True), nullable=True))
    add_column_if_missing("bots", sa.Column("last_inference_session_id", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("last_observed_session_id", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("missed_decisions_count", sa.Integer(), nullable=True))
    add_column_if_missing("bots", sa.Column("lifecycle_changed_at", sa.DateTime(timezone=True), nullable=True))

    # --- bot_runs lease ownership, fencing token & retry classification ---
    add_column_if_missing("bot_runs", sa.Column("worker_id", sa.String(), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("lease_generation", sa.Integer(), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("execution_stage", sa.String(), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("failure_class", sa.String(), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("next_retry_at", sa.DateTime(timezone=True), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("duration_ms", sa.Integer(), nullable=True))
    create_index_if_missing("ix_bot_runs_lease_expires_at", "bot_runs", ["lease_expires_at"])

    # --- bot_execution_attempts operational history ---
    if not has_table("bot_execution_attempts"):
        op.create_table(
            "bot_execution_attempts",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("bot_id", sa.String(), sa.ForeignKey("bots.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(), nullable=True),
            sa.Column("bot_run_id", sa.String(), sa.ForeignKey("bot_runs.id", ondelete="SET NULL"), nullable=True),
            sa.Column("trigger", sa.String(), nullable=False, server_default="schedule"),
            sa.Column("worker_id", sa.String(), nullable=True),
            sa.Column("attempt_number", sa.Integer(), nullable=True),
            sa.Column("lease_generation", sa.Integer(), nullable=True),
            sa.Column("scheduled_slot_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("duration_ms", sa.Integer(), nullable=True),
            sa.Column("decision_session_id", sa.String(), nullable=True),
            sa.Column("execution_stage", sa.String(), nullable=True),
            sa.Column("outcome_class", sa.String(), nullable=False),
            sa.Column("outcome_code", sa.String(), nullable=False),
            sa.Column("prediction_status", sa.String(), nullable=True),
            sa.Column("settlement_summary_json", sa.Text(), nullable=True),
            sa.Column("pending_entry_result", sa.String(), nullable=True),
            sa.Column("reason", sa.Text(), nullable=True),
        )
    create_index_if_missing("ix_bot_execution_attempts_bot_id", "bot_execution_attempts", ["bot_id"])
    create_index_if_missing("ix_bot_execution_attempts_user_id", "bot_execution_attempts", ["user_id"])
    create_index_if_missing("ix_bot_execution_attempts_bot_run_id", "bot_execution_attempts", ["bot_run_id"])
    create_index_if_missing("ix_bot_execution_attempts_started_at", "bot_execution_attempts", ["started_at"])
    create_index_if_missing("ix_bot_execution_attempts_outcome_class", "bot_execution_attempts", ["outcome_class"])


def downgrade() -> None:
    op.drop_table("bot_execution_attempts")
    op.drop_index("ix_bot_runs_lease_expires_at", table_name="bot_runs")
    for col in (
        "duration_ms", "next_retry_at", "failure_class", "execution_stage",
        "heartbeat_at", "lease_expires_at", "lease_generation", "worker_id",
    ):
        op.drop_column("bot_runs", col)
    for col in (
        "lifecycle_changed_at", "missed_decisions_count", "last_observed_session_id",
        "last_inference_session_id", "last_inference_at", "last_settlement_session_id",
        "last_settlement_at", "operational_state",
    ):
        op.drop_column("bots", col)
