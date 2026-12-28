"""experiment folder parent_id (E1 hierarchy)

Revision ID: e1a9c3d4f012
Revises: c8e1a4f27b90
Create Date: 2026-12-15

Creates ``experiment_folders`` and ``experiment_members`` when they are absent.
Earlier revisions never created these tables; local SQLite previously obtained
them only from ``create_all``. A clean Alembic upgrade must not depend on that
convenience path.

Additive nullable parent_id on experiment_folders for nested research workspaces.
Existing folders remain valid roots (parent_id NULL). Does not copy or delete research.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

from app.migration_compat import create_index_if_missing


revision: str = "e1a9c3d4f012"
down_revision: Union[str, Sequence[str], None] = "c8e1a4f27b90"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _table_exists(name: str) -> bool:
    return sa.inspect(op.get_bind()).has_table(name)


def _column_exists(table: str, column: str) -> bool:
    insp = sa.inspect(op.get_bind())
    if not insp.has_table(table):
        return False
    return any(col["name"] == column for col in insp.get_columns(table))


def upgrade() -> None:
    if not _table_exists("experiment_folders"):
        op.create_table(
            "experiment_folders",
            sa.Column("id", sa.String(), nullable=False),
            sa.Column("owner_key", sa.String(), nullable=False),
            sa.Column("parent_id", sa.String(), nullable=True),
            sa.Column("name", sa.String(), nullable=False),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("archived", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.ForeignKeyConstraint(["parent_id"], ["experiment_folders.id"], ondelete="SET NULL"),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_experiment_folders_owner_key", "experiment_folders", ["owner_key"])
        op.create_index("ix_experiment_folders_parent_id", "experiment_folders", ["parent_id"])
    elif not _column_exists("experiment_folders", "parent_id"):
        op.add_column("experiment_folders", sa.Column("parent_id", sa.String(), nullable=True))
        create_index_if_missing("ix_experiment_folders_parent_id", "experiment_folders", ["parent_id"])
        op.create_foreign_key(
            "fk_experiment_folders_parent_id",
            "experiment_folders",
            "experiment_folders",
            ["parent_id"],
            ["id"],
            ondelete="SET NULL",
        )
    else:
        create_index_if_missing("ix_experiment_folders_parent_id", "experiment_folders", ["parent_id"])

    if not _table_exists("experiment_members"):
        op.create_table(
            "experiment_members",
            sa.Column("id", sa.String(), nullable=False),
            sa.Column("experiment_id", sa.String(), nullable=False),
            sa.Column("kind", sa.String(), nullable=False),
            sa.Column("asset_id", sa.String(), nullable=False),
            sa.Column("added_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.ForeignKeyConstraint(["experiment_id"], ["experiment_folders.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("experiment_id", "kind", "asset_id", name="uq_experiment_members_exp_kind_asset"),
        )
        op.create_index("ix_experiment_members_experiment_id", "experiment_members", ["experiment_id"])
        op.create_index("ix_experiment_members_asset_id", "experiment_members", ["asset_id"])


def downgrade() -> None:
    if _table_exists("experiment_members"):
        op.drop_index("ix_experiment_members_asset_id", table_name="experiment_members")
        op.drop_index("ix_experiment_members_experiment_id", table_name="experiment_members")
        op.drop_table("experiment_members")
    if _column_exists("experiment_folders", "parent_id"):
        op.drop_constraint("fk_experiment_folders_parent_id", "experiment_folders", type_="foreignkey")
        op.drop_index("ix_experiment_folders_parent_id", table_name="experiment_folders")
        op.drop_column("experiment_folders", "parent_id")
