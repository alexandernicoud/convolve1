"""A1-A2: Context-aware AI research assistant conversations, messages, usage accounting & disclosure consent.

Additive migration following D9 head ``d9a4c2e8f103``. Compatible with PostgreSQL and SQLite.
Does NOT modify existing research, trading, or credit ledger tables.
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "a1a2b4c6d801"
down_revision = "d9a4c2e8f103"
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
    if _table_exists("profiles") and not _column_exists("profiles", "assistant_disclosure_accepted_at"):
        op.add_column(
            "profiles",
            sa.Column("assistant_disclosure_accepted_at", sa.DateTime(timezone=True), nullable=True),
        )

    if not _table_exists("assistant_conversations"):
        op.create_table(
            "assistant_conversations",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("title", sa.String(length=160), nullable=False, server_default="New conversation"),
            sa.Column("initial_route", sa.String(length=160), nullable=True),
            sa.Column("last_context_label", sa.String(length=160), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_assistant_conversations_user_id", "assistant_conversations", ["user_id"])
        op.create_index(
            "ix_assistant_conversations_user_updated",
            "assistant_conversations",
            ["user_id", "updated_at"],
        )

    if not _table_exists("assistant_messages"):
        op.create_table(
            "assistant_messages",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column(
                "conversation_id",
                sa.String(),
                sa.ForeignKey("assistant_conversations.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("role", sa.String(length=16), nullable=False),
            sa.Column("content", sa.Text(), nullable=False, server_default=""),
            sa.Column("status", sa.String(length=24), nullable=False, server_default="completed"),
            sa.Column("context_ref_json", sa.Text(), nullable=True),
            sa.Column("nav_links_json", sa.Text(), nullable=True),
            sa.Column("provider_name", sa.String(length=48), nullable=True),
            sa.Column("model_name", sa.String(length=96), nullable=True),
            sa.Column("input_tokens", sa.Integer(), nullable=True),
            sa.Column("output_tokens", sa.Integer(), nullable=True),
            sa.Column("error_code", sa.String(length=64), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        )
        op.create_index("ix_assistant_messages_conversation_id", "assistant_messages", ["conversation_id"])
        op.create_index("ix_assistant_messages_user_id", "assistant_messages", ["user_id"])
        op.create_index(
            "ix_assistant_messages_conv_created",
            "assistant_messages",
            ["conversation_id", "created_at"],
        )
        op.create_index(
            "ix_assistant_messages_user_created",
            "assistant_messages",
            ["user_id", "created_at"],
        )

    if not _table_exists("assistant_usage_reservations"):
        op.create_table(
            "assistant_usage_reservations",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("conversation_id", sa.String(), nullable=True),
            sa.Column("message_id", sa.String(), nullable=True),
            sa.Column("state", sa.String(length=24), nullable=False, server_default="reserved"),
            sa.Column("provider_name", sa.String(length=48), nullable=True),
            sa.Column("model_name", sa.String(length=96), nullable=True),
            sa.Column("reserved_input_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("reserved_output_tokens", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("reserved_cost_micros_usd", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("actual_input_tokens", sa.Integer(), nullable=True),
            sa.Column("actual_output_tokens", sa.Integer(), nullable=True),
            sa.Column("actual_cost_micros_usd", sa.BigInteger(), nullable=True),
            sa.Column("rejection_reason", sa.String(length=64), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("settled_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_assistant_usage_user_id", "assistant_usage_reservations", ["user_id"])
        op.create_index("ix_assistant_usage_state", "assistant_usage_reservations", ["state"])
        op.create_index(
            "ix_assistant_usage_user_created",
            "assistant_usage_reservations",
            ["user_id", "created_at"],
        )
        op.create_index(
            "ix_assistant_usage_user_state",
            "assistant_usage_reservations",
            ["user_id", "state"],
        )
        op.create_index(
            "ix_assistant_usage_created_state",
            "assistant_usage_reservations",
            ["created_at", "state"],
        )


def downgrade() -> None:
    if _table_exists("assistant_usage_reservations"):
        op.drop_table("assistant_usage_reservations")
    if _table_exists("assistant_messages"):
        op.drop_table("assistant_messages")
    if _table_exists("assistant_conversations"):
        op.drop_table("assistant_conversations")
    if _table_exists("profiles") and _column_exists("profiles", "assistant_disclosure_accepted_at"):
        op.drop_column("profiles", "assistant_disclosure_accepted_at")
