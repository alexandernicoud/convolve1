"""D10: Additive beta operational controls for settlement-safe scheduled-entry pause.

Revision ID: d10c4e8a1b205
Revises: b01d9r2a7c01
Create Date: 2026-12-27 12:00:00.000000

Does not rewrite historical revisions. Does not insert a BetaPolicyConfig row.
Does not enable closed beta, grant credits, or alter existing bot/wallet records.

Changes:
  - ``beta_policy_config.pause_new_scheduled_entries`` (default false): emergency
    control that blocks new scheduled inference/entry decisions while leaving
    settlement, closure, and capital reconciliation permitted.
  - ``beta_policy_config.closed_beta_enabled`` server default becomes false so a
    later implicit insert cannot activate closed beta from the column default.
    Existing rows are left unchanged.
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "d10c4e8a1b205"
down_revision = "b01d9r2a7c01"
branch_labels = None
depends_on = None


def _table_exists(name: str) -> bool:
    bind = op.get_bind()
    return sa.inspect(bind).has_table(name)


def _column_exists(table: str, column: str) -> bool:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table(table):
        return False
    return any(col["name"] == column for col in insp.get_columns(table))


def upgrade() -> None:
    if not _table_exists("beta_policy_config"):
        return
    if not _column_exists("beta_policy_config", "pause_new_scheduled_entries"):
        op.add_column(
            "beta_policy_config",
            sa.Column(
                "pause_new_scheduled_entries",
                sa.Boolean(),
                nullable=False,
                server_default=sa.false(),
            ),
        )
    # Change the default only. Do not UPDATE existing rows.
    with op.batch_alter_table("beta_policy_config") as batch:
        batch.alter_column(
            "closed_beta_enabled",
            existing_type=sa.Boolean(),
            server_default=sa.false(),
            existing_nullable=False,
        )


def downgrade() -> None:
    if not _table_exists("beta_policy_config"):
        return
    if _column_exists("beta_policy_config", "pause_new_scheduled_entries"):
        op.drop_column("beta_policy_config", "pause_new_scheduled_entries")
    with op.batch_alter_table("beta_policy_config") as batch:
        batch.alter_column(
            "closed_beta_enabled",
            existing_type=sa.Boolean(),
            server_default=sa.true(),
            existing_nullable=False,
        )
