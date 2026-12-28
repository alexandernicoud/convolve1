"""D6-D7: Isolated CNN inference request identity, model checksums, input fingerprints & worker diagnostics.

Revision ID: d6d7c4f8a219
Revises: d5b9e3a4c712
Create Date: 2026-12-22 08:15:00.000000
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "d6d7c4f8a219"
down_revision = "d5b9e3a4c712"
branch_labels = None
depends_on = None


def _has_column(inspector: sa.Inspector, table: str, col: str) -> bool:
    if not inspector.has_table(table):
        return False
    return any(c["name"] == col for c in inspector.get_columns(table))


def _add_col_if_missing(inspector: sa.Inspector, table: str, column: sa.Column) -> None:
    if not _has_column(inspector, table, column.name):
        op.add_column(table, column)


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    # Bots: immutable artifact SHA-256 identity (NULL for legacy bots until materialized)
    _add_col_if_missing(insp, "bots", sa.Column("model_checksum", sa.String(), nullable=True))

    # BotRuns: isolated inference request ID, checksum, input fingerprint, explanation & worker diagnostics
    for col in (
        sa.Column("inference_request_id", sa.String(), nullable=True),
        sa.Column("model_checksum", sa.String(), nullable=True),
        sa.Column("input_fingerprint", sa.String(), nullable=True),
        sa.Column("explanation_status", sa.String(), nullable=True),
        sa.Column("worker_exit_class", sa.String(), nullable=True),
        sa.Column("runtime_diagnostics_json", sa.Text(), nullable=True),
    ):
        _add_col_if_missing(insp, "bot_runs", col)

    # BotExecutionAttempts: per-attempt computational diagnostics (NULL for legacy attempts)
    for col in (
        sa.Column("inference_request_id", sa.String(), nullable=True),
        sa.Column("input_fingerprint", sa.String(), nullable=True),
        sa.Column("model_checksum", sa.String(), nullable=True),
        sa.Column("worker_exit_class", sa.String(), nullable=True),
        sa.Column("explanation_status", sa.String(), nullable=True),
        sa.Column("peak_rss_mb", sa.Float(), nullable=True),
        sa.Column("stage_timings_json", sa.Text(), nullable=True),
    ):
        _add_col_if_missing(insp, "bot_execution_attempts", col)


def downgrade() -> None:
    for col in (
        "stage_timings_json",
        "peak_rss_mb",
        "explanation_status",
        "worker_exit_class",
        "model_checksum",
        "input_fingerprint",
        "inference_request_id",
    ):
        op.drop_column("bot_execution_attempts", col)

    for col in (
        "runtime_diagnostics_json",
        "worker_exit_class",
        "explanation_status",
        "input_fingerprint",
        "model_checksum",
        "inference_request_id",
    ):
        op.drop_column("bot_runs", col)

    op.drop_column("bots", "model_checksum")
