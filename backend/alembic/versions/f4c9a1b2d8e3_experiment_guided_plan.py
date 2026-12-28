"""experiment_guided_plan — T0-C3B persistent guided research plan on experiment folders

Revision ID: f4c9a1b2d8e3
Revises: a1b2c3d4e5f6
Create Date: 2026-12-20

Future Postgres/Supabase migration. Local SQLite obtains this column via
``_sqlite_add_column`` in ``init_db()``. Do not apply to production until
the owner schedules a migration window.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "f4c9a1b2d8e3"
down_revision = "a1b2c3d4e5f6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("experiment_folders"):
        return
    if any(col["name"] == "guided_plan_json" for col in insp.get_columns("experiment_folders")):
        return
    op.add_column("experiment_folders", sa.Column("guided_plan_json", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("experiment_folders", "guided_plan_json")
