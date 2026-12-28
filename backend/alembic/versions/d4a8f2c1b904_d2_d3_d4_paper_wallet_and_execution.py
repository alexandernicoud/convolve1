"""d2_d3_d4_paper_wallet_and_execution — Consolidated additive PostgreSQL migration for D2, D3, and D4.

Revision ID: d4a8f2c1b904
Revises: f4c9a1b2d8e3
Create Date: 2026-12-21

Covers:
- D2: market-data provenance, exchange calendar, chart input spec & execution states on bots/bot_runs.
- D3: versioned multi-position execution policy, lot-level accounting, pending reservations & snapshot breakdown.
- D4: authoritative server-side paper_wallet_accounts & append-only paper_wallet_ledger tables + bot capital flows.

Local SQLite obtains these tables/columns automatically via ``Base.metadata.create_all`` and
``_sqlite_migrate`` in ``init_db()``. Do not apply to production until scheduled by the owner.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from app.migration_compat import add_column_if_missing, create_index_if_missing, has_table

revision = "d4a8f2c1b904"
down_revision = "f4c9a1b2d8e3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # --- D2 additive columns ---
    add_column_if_missing("bots", sa.Column("chart_type", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("chart_span_source", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("exchange", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("exchange_calendar", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("exchange_timezone", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("price_adjustment", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("market_data_provider", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("last_execution_state", sa.String(), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("decision_session_id", sa.String(), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("execution_state", sa.String(), nullable=True))

    # --- D3 additive columns ---
    add_column_if_missing("bots", sa.Column("engine_version", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("position_policy", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("sizing_basis", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("max_concurrent_positions", sa.Integer(), nullable=True))
    add_column_if_missing("bots", sa.Column("max_gross_exposure_pct", sa.Float(), nullable=True))
    add_column_if_missing("bots", sa.Column("max_positions_per_symbol", sa.Integer(), nullable=True))

    add_column_if_missing("bot_runs", sa.Column("reserved_notional", sa.Float(), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("reserved_commission", sa.Float(), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("intended_entry_session", sa.String(), nullable=True))
    add_column_if_missing("bot_runs", sa.Column("entry_rejection_reason", sa.String(), nullable=True))

    add_column_if_missing("bot_trades", sa.Column("quantity", sa.Float(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("raw_entry_price", sa.Float(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("entry_commission", sa.Float(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("raw_exit_price", sa.Float(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("exit_commission", sa.Float(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("requested_notional", sa.Float(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("decision_session_id", sa.String(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("last_settled_session_id", sa.String(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("policy_version", sa.String(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("price_adjustment", sa.String(), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("entry_filled_at", sa.DateTime(timezone=True), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("exit_settled_at", sa.DateTime(timezone=True), nullable=True))
    add_column_if_missing("bot_trades", sa.Column("model_artifact_ref", sa.Text(), nullable=True))

    add_column_if_missing("bot_equity_snapshots", sa.Column("cash_balance", sa.Float(), nullable=True))
    add_column_if_missing("bot_equity_snapshots", sa.Column("reserved_cash", sa.Float(), nullable=True))
    add_column_if_missing("bot_equity_snapshots", sa.Column("open_market_value", sa.Float(), nullable=True))
    add_column_if_missing("bot_equity_snapshots", sa.Column("gross_exposure_pct", sa.Float(), nullable=True))
    add_column_if_missing("bot_equity_snapshots", sa.Column("open_positions_count", sa.Integer(), nullable=True))
    add_column_if_missing("bot_equity_snapshots", sa.Column("pending_entries_count", sa.Integer(), nullable=True))

    # --- D4 additive columns on bots ---
    add_column_if_missing("bots", sa.Column("currency", sa.String(length=8), nullable=True))
    add_column_if_missing("bots", sa.Column("additional_capital_contributed", sa.Float(), nullable=True))
    add_column_if_missing("bots", sa.Column("capital_returned", sa.Float(), nullable=True))
    add_column_if_missing("bots", sa.Column("final_capital_returned_at", sa.DateTime(timezone=True), nullable=True))
    add_column_if_missing("bots", sa.Column("funding_source", sa.String(), nullable=True))
    add_column_if_missing("bots", sa.Column("creation_idempotency_key", sa.String(), nullable=True))
    create_index_if_missing("ix_bots_creation_idempotency_key", "bots", ["creation_idempotency_key"])

    # --- D4 server-side paper wallet tables ---
    if not has_table("paper_wallet_accounts"):
        op.create_table(
            "paper_wallet_accounts",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("currency", sa.String(length=8), nullable=False, server_default="USD"),
            sa.Column("unallocated_cash_minor", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("initialized_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("initialization_source", sa.String(), nullable=True),
            sa.Column("performance_start_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.UniqueConstraint("user_id", "currency", name="uq_paper_wallet_user_currency"),
            sa.CheckConstraint("unallocated_cash_minor >= 0", name="ck_paper_wallet_nonnegative"),
        )
    create_index_if_missing("ix_paper_wallet_accounts_user_id", "paper_wallet_accounts", ["user_id"])

    if not has_table("paper_wallet_ledger"):
        op.create_table(
            "paper_wallet_ledger",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("wallet_id", sa.String(), sa.ForeignKey("paper_wallet_accounts.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("event_type", sa.String(), nullable=False),
            sa.Column("currency", sa.String(length=8), nullable=False),
            sa.Column("amount_minor", sa.BigInteger(), nullable=False),
            sa.Column("wallet_delta_minor", sa.BigInteger(), nullable=False),
            sa.Column("bot_delta_minor", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("source_compartment", sa.String(), nullable=False),
            sa.Column("destination_compartment", sa.String(), nullable=False),
            sa.Column("bot_id", sa.String(), sa.ForeignKey("bots.id", ondelete="SET NULL"), nullable=True),
            sa.Column("effective_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("processed_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("idempotency_key", sa.Text(), nullable=False),
            sa.Column("request_fingerprint", sa.String(), nullable=True),
            sa.Column("operation_ref", sa.String(), nullable=True),
            sa.Column("corrects_entry_id", sa.String(), nullable=True),
            sa.Column("reason", sa.Text(), nullable=True),
            sa.Column("metadata_json", sa.Text(), nullable=True),
            sa.UniqueConstraint("user_id", "idempotency_key", name="uq_paper_wallet_ledger_user_idempotency"),
            sa.CheckConstraint("amount_minor > 0", name="ck_paper_wallet_ledger_amount_positive"),
        )
    create_index_if_missing("ix_paper_wallet_ledger_wallet_id", "paper_wallet_ledger", ["wallet_id"])
    create_index_if_missing("ix_paper_wallet_ledger_user_id", "paper_wallet_ledger", ["user_id"])
    create_index_if_missing("ix_paper_wallet_ledger_event_type", "paper_wallet_ledger", ["event_type"])
    create_index_if_missing("ix_paper_wallet_ledger_bot_id", "paper_wallet_ledger", ["bot_id"])
    create_index_if_missing("ix_paper_wallet_ledger_effective_at", "paper_wallet_ledger", ["effective_at"])


def downgrade() -> None:
    op.drop_table("paper_wallet_ledger")
    op.drop_table("paper_wallet_accounts")

    op.drop_index("ix_bots_creation_idempotency_key", table_name="bots")
    for col in (
        "creation_idempotency_key", "funding_source", "final_capital_returned_at",
        "capital_returned", "additional_capital_contributed", "currency",
        "max_positions_per_symbol", "max_gross_exposure_pct", "max_concurrent_positions",
        "sizing_basis", "position_policy", "engine_version",
        "last_execution_state", "market_data_provider", "price_adjustment",
        "exchange_timezone", "exchange_calendar", "exchange", "chart_span_source", "chart_type",
    ):
        op.drop_column("bots", col)

    for col in (
        "entry_rejection_reason", "intended_entry_session", "reserved_commission",
        "reserved_notional", "execution_state", "decision_session_id",
    ):
        op.drop_column("bot_runs", col)

    for col in (
        "model_artifact_ref", "exit_settled_at", "entry_filled_at", "price_adjustment",
        "policy_version", "last_settled_session_id", "decision_session_id", "requested_notional",
        "exit_commission", "raw_exit_price", "entry_commission", "raw_entry_price", "quantity",
    ):
        op.drop_column("bot_trades", col)

    for col in (
        "pending_entries_count", "open_positions_count", "gross_exposure_pct",
        "open_market_value", "reserved_cash", "cash_balance",
    ):
        op.drop_column("bot_equity_snapshots", col)
