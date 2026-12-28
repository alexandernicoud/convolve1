"""D10-R / BETA-02: persisted platform operating mode and purchase pause.

Revision ID: d10r8b02c3e014
Revises: d10c4e8a1b205
Create Date: 2026-12-27 17:30:00.000000

Adds administrator-controlled operating_mode and pause_new_purchases to the
existing beta policy singleton. Does not insert a policy row, admit users,
grant credits, or initialise wallets. Existing closed_beta_enabled values are
copied into operating_mode.
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

from app.migration_compat import add_column_if_missing, has_column, has_table

revision = "d10r8b02c3e014"
down_revision = "d10c4e8a1b205"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if not has_table("beta_policy_config"):
        return
    add_column_if_missing(
        "beta_policy_config",
        sa.Column("operating_mode", sa.String(length=24), nullable=False, server_default="commercial"),
    )
    add_column_if_missing(
        "beta_policy_config",
        sa.Column("pause_new_purchases", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    if has_column("beta_policy_config", "closed_beta_enabled") and has_column("beta_policy_config", "operating_mode"):
        op.execute(
            sa.text(
                "UPDATE beta_policy_config SET operating_mode = CASE "
                "WHEN closed_beta_enabled THEN 'closed_beta' ELSE 'commercial' END"
            )
        )


def downgrade() -> None:
    if not has_table("beta_policy_config"):
        return
    if has_column("beta_policy_config", "pause_new_purchases"):
        op.drop_column("beta_policy_config", "pause_new_purchases")
    if has_column("beta_policy_config", "operating_mode"):
        op.drop_column("beta_policy_config", "operating_mode")
