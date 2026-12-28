"""L0: additive closed-beta computational restriction columns.

Revision ID: l0a1b2c3d4e506
Revises: d10r8b02c3e014
Create Date: 2026-12-27 21:40:00.000000

Does not insert a policy row, admit users, grant credits, switch operating mode,
or rewrite existing balances. Production application of this revision requires
explicit owner approval.
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

from app.migration_compat import add_column_if_missing, has_table

revision = "l0a1b2c3d4e506"
down_revision = "d10r8b02c3e014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if not has_table("beta_policy_config"):
        return
    add_column_if_missing(
        "beta_policy_config",
        sa.Column("max_runs_per_day", sa.Integer(), nullable=False, server_default="5"),
    )
    add_column_if_missing(
        "beta_policy_config",
        sa.Column("max_charts_per_label", sa.Integer(), nullable=False, server_default="500"),
    )
    add_column_if_missing(
        "beta_policy_config",
        sa.Column("max_symbols", sa.Integer(), nullable=False, server_default="5"),
    )
    add_column_if_missing(
        "beta_policy_config",
        sa.Column("max_image_dimension", sa.Integer(), nullable=False, server_default="224"),
    )
    add_column_if_missing(
        "beta_policy_config",
        sa.Column("max_upload_images", sa.Integer(), nullable=False, server_default="3000"),
    )


def downgrade() -> None:
    if not has_table("beta_policy_config"):
        return
    for name in (
        "max_upload_images",
        "max_image_dimension",
        "max_symbols",
        "max_charts_per_label",
        "max_runs_per_day",
    ):
        op.drop_column("beta_policy_config", name)
