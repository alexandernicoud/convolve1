"""model_class_labels — T0-C2B user-defined model classification

Revision ID: a1b2c3d4e5f6
Revises: f3d9b2c71a40
Create Date: 2026-12-15

Future Postgres/Supabase migration. Local SQLite obtains these tables via
``Base.metadata.create_all`` in ``init_db()``. Do not apply to production until
the owner schedules a migration window.

"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from app.migration_compat import create_index_if_missing, has_table

revision = "a1b2c3d4e5f6"
down_revision = "f3d9b2c71a40"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if not has_table("model_class_labels"):
        op.create_table(
            "model_class_labels",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False),
            sa.Column("name", sa.String(), nullable=False),
            sa.Column("name_key", sa.String(), nullable=False),
            sa.Column("color", sa.String(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.UniqueConstraint("user_id", "name_key", name="uq_model_class_labels_user_name"),
        )
    create_index_if_missing("ix_model_class_labels_user_id", "model_class_labels", ["user_id"])

    if not has_table("model_class_assignments"):
        op.create_table(
            "model_class_assignments",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False),
            sa.Column("model_id", sa.String(), nullable=False),
            sa.Column("label_id", sa.String(), sa.ForeignKey("model_class_labels.id", ondelete="CASCADE"), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.UniqueConstraint("user_id", "model_id", "label_id", name="uq_model_class_assign_user_model_label"),
        )
    create_index_if_missing("ix_model_class_assignments_user_id", "model_class_assignments", ["user_id"])
    create_index_if_missing("ix_model_class_assignments_model_id", "model_class_assignments", ["model_id"])
    create_index_if_missing("ix_model_class_assignments_label_id", "model_class_assignments", ["label_id"])


def downgrade() -> None:
    op.drop_table("model_class_assignments")
    op.drop_table("model_class_labels")
