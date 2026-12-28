"""D9: Notification events outbox, delivery records, user/bot preferences & operational incidents.

Revision ID: d9a4c2e8f103
Revises: d6d7c4f8a219
Create Date: 2026-12-22 14:00:00.000000
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "d9a4c2e8f103"
down_revision = "d6d7c4f8a219"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if not insp.has_table("notification_events"):
        op.create_table(
            "notification_events",
            sa.Column("id", sa.String(), nullable=False),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("bot_id", sa.String(), nullable=True),
            sa.Column("event_type", sa.String(length=80), nullable=False),
            sa.Column("category", sa.String(length=48), nullable=False),
            sa.Column("severity", sa.String(length=24), nullable=False, server_default="info"),
            sa.Column("source_entity_type", sa.String(length=48), nullable=False),
            sa.Column("source_entity_id", sa.String(length=128), nullable=False),
            sa.Column("dedup_key", sa.String(length=255), nullable=False),
            sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("payload_version", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("title", sa.String(length=200), nullable=False),
            sa.Column("summary", sa.String(length=500), nullable=False),
            sa.Column("action_path", sa.String(length=300), nullable=True),
            sa.Column("payload_json", sa.Text(), nullable=False, server_default="{}"),
            sa.Column("in_app_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("is_read", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("user_id", "dedup_key", name="uq_notification_events_user_dedup"),
        )
        op.create_index("ix_notification_events_user_id", "notification_events", ["user_id"])
        op.create_index("ix_notification_events_bot_id", "notification_events", ["bot_id"])
        op.create_index("ix_notification_events_event_type", "notification_events", ["event_type"])
        op.create_index("ix_notification_events_category", "notification_events", ["category"])
        op.create_index("ix_notification_events_occurred_at", "notification_events", ["occurred_at"])
        op.create_index(
            "ix_notification_events_user_inapp_occurred",
            "notification_events",
            ["user_id", "in_app_enabled", "occurred_at"],
        )
        op.create_index(
            "ix_notification_events_user_inapp_unread",
            "notification_events",
            ["user_id", "in_app_enabled", "is_read"],
        )
        op.create_index(
            "ix_notification_events_bot_occurred",
            "notification_events",
            ["bot_id", "occurred_at"],
        )

    if not insp.has_table("notification_deliveries"):
        op.create_table(
            "notification_deliveries",
            sa.Column("id", sa.String(), nullable=False),
            sa.Column("event_id", sa.String(), nullable=False),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("channel", sa.String(length=24), nullable=False),
            sa.Column("state", sa.String(length=32), nullable=False, server_default="pending"),
            sa.Column("attempt_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("max_attempts", sa.Integer(), nullable=False, server_default="4"),
            sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("claimed_by", sa.String(length=128), nullable=True),
            sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("last_failure_category", sa.String(length=64), nullable=True),
            sa.Column("last_failure_detail", sa.String(length=300), nullable=True),
            sa.Column("delivered_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("provider_name", sa.String(length=48), nullable=True),
            sa.Column("provider_ref", sa.String(length=200), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.ForeignKeyConstraint(["event_id"], ["notification_events.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("event_id", "channel", name="uq_notification_deliveries_event_channel"),
        )
        op.create_index("ix_notification_deliveries_event_id", "notification_deliveries", ["event_id"])
        op.create_index("ix_notification_deliveries_user_id", "notification_deliveries", ["user_id"])
        op.create_index("ix_notification_deliveries_state", "notification_deliveries", ["state"])
        op.create_index(
            "ix_notification_deliveries_dispatch",
            "notification_deliveries",
            ["state", "channel", "next_attempt_at"],
        )
        op.create_index(
            "ix_notification_deliveries_user_channel_delivered",
            "notification_deliveries",
            ["user_id", "channel", "delivered_at"],
        )

    if not insp.has_table("notification_preferences"):
        op.create_table(
            "notification_preferences",
            sa.Column("id", sa.String(), nullable=False),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("bot_id", sa.String(), nullable=True),
            sa.Column("inherit_account_defaults", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("external_paused", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("include_monetary_in_external", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("categories_json", sa.Text(), nullable=False, server_default="{}"),
            sa.Column("email_opted_in_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("sms_opted_in_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("user_id", "bot_id", name="uq_notification_preferences_user_bot"),
        )
        op.create_index("ix_notification_preferences_user_id", "notification_preferences", ["user_id"])
        op.create_index("ix_notification_preferences_bot_id", "notification_preferences", ["bot_id"])
        op.create_index(
            "ix_notification_preferences_user_bot",
            "notification_preferences",
            ["user_id", "bot_id"],
        )

    if not insp.has_table("bot_operational_incidents"):
        op.create_table(
            "bot_operational_incidents",
            sa.Column("id", sa.String(), nullable=False),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("bot_id", sa.String(), nullable=False),
            sa.Column("incident_category", sa.String(length=64), nullable=False),
            sa.Column("state", sa.String(length=24), nullable=False, server_default="open"),
            sa.Column("severity", sa.String(length=24), nullable=False, server_default="warning"),
            sa.Column("occurrence_count", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("first_occurred_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("last_occurred_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("last_notified_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("latest_detail", sa.String(length=300), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_bot_operational_incidents_user_id", "bot_operational_incidents", ["user_id"])
        op.create_index("ix_bot_operational_incidents_bot_id", "bot_operational_incidents", ["bot_id"])
        op.create_index(
            "ix_bot_op_incidents_bot_cat_state",
            "bot_operational_incidents",
            ["bot_id", "incident_category", "state"],
        )
        op.create_index(
            "ix_bot_op_incidents_user_state",
            "bot_operational_incidents",
            ["user_id", "state"],
        )


def downgrade() -> None:
    op.drop_table("bot_operational_incidents")
    op.drop_table("notification_preferences")
    op.drop_table("notification_deliveries")
    op.drop_table("notification_events")
