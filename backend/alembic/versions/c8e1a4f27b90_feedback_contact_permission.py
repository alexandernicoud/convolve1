"""optional feedback contact permission

Revision ID: c8e1a4f27b90
Revises: b6e2d9f4a1c7
Create Date: 2026-12-14

Adds one row per questionnaire only when that response was offered the contact choice.
Existing ``feedback_responses`` rows are not updated and gain no permission.

The table is closed to the Supabase browser roles, same as ``feedback_responses``.
Apply with Alembic on a backed-up database. Do not run this against production from the app.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

from app.migration_compat import has_table


revision: str = "c8e1a4f27b90"
down_revision: Union[str, Sequence[str], None] = "b6e2d9f4a1c7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

BROWSER_ROLES = ("anon", "authenticated")


def upgrade() -> None:
    if has_table("feedback_contact_permissions"):
        bind = op.get_bind()
        if bind.dialect.name != "postgresql":
            return
    else:
        op.create_table(
            "feedback_contact_permissions",
            sa.Column("user_id", sa.Uuid(), nullable=False),
            sa.Column("permitted", sa.Boolean(), nullable=False),
            sa.Column("permitted_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("disclosure_version", sa.String(), nullable=False),
            sa.ForeignKeyConstraint(["user_id"], ["feedback_responses.user_id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("user_id"),
        )
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    roles = bind.execute(
        sa.text("SELECT rolname FROM pg_roles WHERE rolname = ANY(:names)"), {"names": list(BROWSER_ROLES)}
    ).scalars().all()
    op.execute('ALTER TABLE public."feedback_contact_permissions" ENABLE ROW LEVEL SECURITY')
    if roles:
        op.execute(
            'REVOKE ALL ON TABLE public."feedback_contact_permissions" FROM '
            + ", ".join(sorted(roles))
        )


def downgrade() -> None:
    op.drop_table("feedback_contact_permissions")
