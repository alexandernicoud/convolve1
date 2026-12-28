"""experiment saved comparisons (E3)

Revision ID: e3b7c2d8a014
Revises: e1a9c3d4f012
Create Date: 2026-12-15

Additive table for saved experiment comparisons. Stores selection references only;
does not copy datasets, model weights or backtest artifacts. Deleting a comparison
never deletes underlying research.

Apply with Alembic on a backed-up database. Do not run against production from the app.
Local SQLite uses create_all for new tables.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e3b7c2d8a014"
down_revision: Union[str, Sequence[str], None] = "e1a9c3d4f012"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    if sa.inspect(op.get_bind()).has_table("experiment_saved_comparisons"):
        return
    op.create_table(
        "experiment_saved_comparisons",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("owner_key", sa.String(), nullable=False),
        sa.Column("experiment_id", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("payload_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.ForeignKeyConstraint(["experiment_id"], ["experiment_folders.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_experiment_saved_comparisons_owner_key", "experiment_saved_comparisons", ["owner_key"])
    op.create_index("ix_experiment_saved_comparisons_experiment_id", "experiment_saved_comparisons", ["experiment_id"])


def downgrade() -> None:
    op.drop_index("ix_experiment_saved_comparisons_experiment_id", table_name="experiment_saved_comparisons")
    op.drop_index("ix_experiment_saved_comparisons_owner_key", table_name="experiment_saved_comparisons")
    op.drop_table("experiment_saved_comparisons")
