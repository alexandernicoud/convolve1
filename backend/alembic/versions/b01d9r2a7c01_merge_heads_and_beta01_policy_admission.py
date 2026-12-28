"""BETA-01 + D9-R: Merge Alembic heads (a1a2b4c6d801, e3b7c2d8a014) and add beta admission, policy & audit tables.

Resolves the two-head topology introduced after ``f3d9b2c71a40`` without rewriting or discarding
any historical revision:
  - Branch 1: ``a1a2b4c6d801`` (A1-A2 assistant tables, descending from D9 ``d9a4c2e8f103``)
  - Branch 2: ``e3b7c2d8a014`` (Experiment saved comparisons)

Additive schema changes (PostgreSQL and SQLite compatible):
  - ``profiles``: ``beta_status``, ``beta_admitted_at``, ``beta_admitted_by``,
    ``beta_suspended_at``, ``beta_note`` (all nullable — never rewrites or auto-grants credits
    to historical accounts during migration).
  - ``beta_policy_config``: singleton server-authoritative beta policy & global operational switches.
  - ``admin_audit_log``: immutable audit trail for administrative beta, credit & switch changes.

Does NOT automatically subscribe existing users to external notification channels and does NOT
grant credits to historical accounts.
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "b01d9r2a7c01"
down_revision = ("a1a2b4c6d801", "e3b7c2d8a014")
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
    if _table_exists("profiles"):
        if not _column_exists("profiles", "beta_status"):
            op.add_column("profiles", sa.Column("beta_status", sa.String(length=24), nullable=True))
        if not _column_exists("profiles", "beta_admitted_at"):
            op.add_column("profiles", sa.Column("beta_admitted_at", sa.DateTime(timezone=True), nullable=True))
        if not _column_exists("profiles", "beta_admitted_by"):
            op.add_column("profiles", sa.Column("beta_admitted_by", sa.String(length=64), nullable=True))
        if not _column_exists("profiles", "beta_suspended_at"):
            op.add_column("profiles", sa.Column("beta_suspended_at", sa.DateTime(timezone=True), nullable=True))
        if not _column_exists("profiles", "beta_note"):
            op.add_column("profiles", sa.Column("beta_note", sa.Text(), nullable=True))

    if not _table_exists("beta_policy_config"):
        op.create_table(
            "beta_policy_config",
            sa.Column("id", sa.String(length=32), primary_key=True),
            sa.Column("closed_beta_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("initial_beta_credits", sa.Integer(), nullable=False, server_default="100"),
            sa.Column("auto_replenish_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("max_generated_images", sa.Integer(), nullable=False, server_default="3000"),
            sa.Column("max_training_val_images", sa.Integer(), nullable=False, server_default="5000"),
            sa.Column("max_training_epochs", sa.Integer(), nullable=False, server_default="30"),
            sa.Column("max_concurrent_jobs_per_user", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("max_active_bots_per_user", sa.Integer(), nullable=False, server_default="3"),
            sa.Column("max_admitted_participants", sa.Integer(), nullable=False, server_default="30"),
            sa.Column("low_credit_threshold", sa.Integer(), nullable=False, server_default="15"),
            sa.Column("pause_new_research", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("pause_new_deployments", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("disabled_tools_json", sa.Text(), nullable=False, server_default="[]"),
            sa.Column("global_max_concurrent_jobs", sa.Integer(), nullable=False, server_default="4"),
            sa.Column("global_max_queued_jobs", sa.Integer(), nullable=False, server_default="20"),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_by", sa.String(length=64), nullable=True),
        )

    if not _table_exists("admin_audit_log"):
        op.create_table(
            "admin_audit_log",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("action", sa.String(length=64), nullable=False),
            sa.Column("actor_user_id", sa.String(length=64), nullable=False),
            sa.Column("target_user_id", sa.String(length=64), nullable=True),
            sa.Column("detail_json", sa.Text(), nullable=False, server_default="{}"),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_admin_audit_log_created", "admin_audit_log", ["created_at"])
        op.create_index("ix_admin_audit_log_action_created", "admin_audit_log", ["action", "created_at"])
        op.create_index("ix_admin_audit_log_target_created", "admin_audit_log", ["target_user_id", "created_at"])


def downgrade() -> None:
    if _table_exists("admin_audit_log"):
        op.drop_index("ix_admin_audit_log_target_created", table_name="admin_audit_log")
        op.drop_index("ix_admin_audit_log_action_created", table_name="admin_audit_log")
        op.drop_index("ix_admin_audit_log_created", table_name="admin_audit_log")
        op.drop_table("admin_audit_log")

    if _table_exists("beta_policy_config"):
        op.drop_table("beta_policy_config")

    if _table_exists("profiles"):
        for col in ("beta_note", "beta_suspended_at", "beta_admitted_by", "beta_admitted_at", "beta_status"):
            if _column_exists("profiles", col):
                op.drop_column("profiles", col)
