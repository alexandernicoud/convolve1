import uuid
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.orm import declarative_base, relationship


Base = declarative_base()


class Bot(Base):
    __tablename__ = "bots"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, nullable=True, index=True)
    name = Column(String, nullable=True)
    symbol = Column(String, nullable=False)
    model_path = Column(Text, nullable=False)
    model_filename = Column(String, nullable=True)
    confidence_threshold = Column(Float, nullable=False, default=0.5)
    img_size = Column(Integer, nullable=False, default=224)
    tp_pct = Column(Float, nullable=True)
    sl_pct = Column(Float, nullable=True)
    runtime_days = Column(Integer, nullable=True)
    run_time = Column(String, nullable=True)
    timezone = Column(String, nullable=True)
    is_active = Column(Boolean, nullable=False, default=True)
    # active | paused | closed | archived | expired — source of truth for scheduling UX
    lifecycle_state = Column(String, nullable=False, default="active", index=True)
    # Bar timeframe ("1d" | "1wk" | "1mo"; NULL = "1d") and the chart window the model was trained on.
    timeframe = Column(String, nullable=True)
    chart_span_unit = Column(String, nullable=True)  # "days" | "weeks" | "months" | "years"
    chart_span_count = Column(Integer, nullable=True)
    # D2: Explicit chart input & market-data provenance (NULL on legacy bots — never invented).
    chart_type = Column(String, nullable=True)  # "candlestick" | "line"
    chart_span_source = Column(String, nullable=True)  # "provenance" | "manual"
    exchange = Column(String, nullable=True)
    exchange_calendar = Column(String, nullable=True)
    exchange_timezone = Column(String, nullable=True)
    price_adjustment = Column(String, nullable=True)
    market_data_provider = Column(String, nullable=True)
    last_execution_state = Column(String, nullable=True)
    # D3: Versioned multiple-position execution policy (NULL on legacy v1 bots — never retroactively rewritten).
    engine_version = Column(String, nullable=True)  # "paper_next_open_v1" | "paper_multi_lot_v2"
    position_policy = Column(String, nullable=True)  # "single_position_per_symbol" | "multiple_positions_per_symbol"
    sizing_basis = Column(String, nullable=True)  # "prev_close_equity" | "realized_cash"
    max_concurrent_positions = Column(Integer, nullable=True)
    max_gross_exposure_pct = Column(Float, nullable=True)
    max_positions_per_symbol = Column(Integer, nullable=True)
    # D4: Authoritative currency, capital flows (keeping starting_capital immutable), closure return & idempotency.
    currency = Column(String(8), nullable=True)
    additional_capital_contributed = Column(Float, nullable=True, default=0.0)
    capital_returned = Column(Float, nullable=True, default=0.0)
    final_capital_returned_at = Column(DateTime(timezone=True), nullable=True)
    funding_source = Column(String, nullable=True)  # "paper_wallet" | "legacy_pre_d4"
    creation_idempotency_key = Column(String, nullable=True, index=True)
    # D5: Deterministic scheduling, operational observability & lifecycle transition metadata.
    operational_state = Column(String, nullable=True)
    last_settlement_at = Column(DateTime(timezone=True), nullable=True)
    last_settlement_session_id = Column(String, nullable=True)
    last_inference_at = Column(DateTime(timezone=True), nullable=True)
    last_inference_session_id = Column(String, nullable=True)
    last_observed_session_id = Column(String, nullable=True)
    missed_decisions_count = Column(Integer, nullable=True, default=0)
    lifecycle_changed_at = Column(DateTime(timezone=True), nullable=True)
    # D6-D7: Immutable model artifact SHA-256 identity (populated on deploy/materialization).
    model_checksum = Column(String, nullable=True)
    # Most recent scheduled instant this bot has handled, and the last time the job tried it.
    last_slot_at = Column(DateTime(timezone=True), nullable=True)
    last_attempt_at = Column(DateTime(timezone=True), nullable=True)
    # Trading / sizing (defaults align with typical backtester deploy)
    starting_capital = Column(Float, nullable=False, default=10000.0)
    # Horizon in bars of `timeframe` (column name predates bar semantics).
    horizon_days = Column(Integer, nullable=False, default=5)
    position_size_pct = Column(Float, nullable=False, default=10.0)
    commission_pct = Column(Float, nullable=False, default=0.1)
    slippage_pct = Column(Float, nullable=False, default=0.05)
    last_run_at = Column(DateTime(timezone=True), nullable=True)
    last_signal = Column(String, nullable=True)
    last_confidence = Column(Float, nullable=True)
    last_chart_date = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(Text, nullable=True)
    # Provenance recorded when the bot was created. NULL on bots that predate it: unknown, never inferred.
    provenance = Column(String, nullable=True)  # "library" | "upload"
    source_model_id = Column(String, nullable=True, index=True)
    source_training_run_id = Column(String, nullable=True, index=True)
    source_backtest_run_id = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    runs = relationship("BotRun", back_populates="bot", cascade="all, delete-orphan")
    trades = relationship("BotTrade", back_populates="bot", cascade="all, delete-orphan")
    equity_snapshots = relationship("BotEquitySnapshot", back_populates="bot", cascade="all, delete-orphan")


class BotRun(Base):
    __tablename__ = "bot_runs"
    __table_args__ = (UniqueConstraint("bot_id", "execution_key", name="uq_bot_runs_bot_execution_key"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    bot_id = Column(String, ForeignKey("bots.id", ondelete="CASCADE"), nullable=False, index=True)
    # "<timeframe>:<decision bar date>"; one execution per bot and completed bar. NULL on legacy rows.
    execution_key = Column(String, nullable=True)
    trigger = Column(String, nullable=True)  # schedule | manual | deploy
    attempts = Column(Integer, nullable=True)
    decision_bar_at = Column(DateTime(timezone=True), nullable=True)
    # D2: Exchange-local decision session identifier (YYYY-MM-DD) & machine-readable execution state.
    decision_session_id = Column(String, nullable=True)
    execution_state = Column(String, nullable=True)
    # BUY handling: pending (enters at the next bar's open) | filled | skipped_position_open | rejected | cancelled
    entry_state = Column(String, nullable=True)
    # D3: Pending-entry reservation & exact BT-05 skip/rejection diagnostics.
    reserved_notional = Column(Float, nullable=True)
    reserved_commission = Column(Float, nullable=True)
    intended_entry_session = Column(String, nullable=True)
    entry_rejection_reason = Column(String, nullable=True)
    # D5: Distributed lease ownership, fencing generation, stage & retry classification.
    worker_id = Column(String, nullable=True)
    lease_generation = Column(Integer, nullable=True, default=1)
    lease_expires_at = Column(DateTime(timezone=True), nullable=True)
    heartbeat_at = Column(DateTime(timezone=True), nullable=True)
    execution_stage = Column(String, nullable=True)
    failure_class = Column(String, nullable=True)
    next_retry_at = Column(DateTime(timezone=True), nullable=True)
    duration_ms = Column(Integer, nullable=True)
    # D6-D7: Isolated worker request identity, model checksum, input fingerprint, explanation & diagnostics.
    inference_request_id = Column(String, nullable=True)
    model_checksum = Column(String, nullable=True)
    input_fingerprint = Column(String, nullable=True)
    explanation_status = Column(String, nullable=True)
    worker_exit_class = Column(String, nullable=True)
    runtime_diagnostics_json = Column(Text, nullable=True)
    run_at = Column(DateTime(timezone=True), nullable=False)
    run_started_at = Column(DateTime(timezone=True), nullable=True)
    run_finished_at = Column(DateTime(timezone=True), nullable=True)
    label = Column(String, nullable=True)
    signal = Column(String, nullable=True)
    confidence = Column(Float, nullable=True)
    chart_path = Column(Text, nullable=True)
    heatmap_path = Column(Text, nullable=True)
    chart_date = Column(DateTime(timezone=True), nullable=True)
    equity = Column(Float, nullable=True)
    pnl = Column(Float, nullable=True)
    status = Column(String, nullable=False)
    error_message = Column(Text, nullable=True)
    run_metadata_json = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    bot = relationship("Bot", back_populates="runs")


class BotTrade(Base):
    """A position opened from a BUY prediction; closed by TP/SL/horizon or expiry."""

    __tablename__ = "bot_trades"
    __table_args__ = (UniqueConstraint("prediction_run_id", name="uq_bot_trades_prediction_run"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    bot_id = Column(String, ForeignKey("bots.id", ondelete="CASCADE"), nullable=False, index=True)
    prediction_run_id = Column(String, ForeignKey("bot_runs.id", ondelete="SET NULL"), nullable=True, index=True)
    decision_bar_at = Column(DateTime(timezone=True), nullable=True)
    outcome_flags = Column(Text, nullable=True)
    entry_date = Column(Date, nullable=False)
    entry_price = Column(Float, nullable=False)
    position_notional = Column(Float, nullable=False)
    tp_price = Column(Float, nullable=True)
    sl_price = Column(Float, nullable=True)
    horizon_days = Column(Integer, nullable=False)
    expiry_date = Column(Date, nullable=False)
    status = Column(String, nullable=False, index=True)
    exit_date = Column(Date, nullable=True)
    exit_price = Column(Float, nullable=True)
    exit_reason = Column(String, nullable=True)
    exit_run_id = Column(String, ForeignKey("bot_runs.id", ondelete="SET NULL"), nullable=True)
    bars_held = Column(Integer, nullable=True)
    pnl_amount = Column(Float, nullable=True)
    pnl_pct = Column(Float, nullable=True)
    # D3: Independent lot-level accounting, provenance, price basis & idempotent settlement cursor.
    quantity = Column(Float, nullable=True)
    raw_entry_price = Column(Float, nullable=True)
    entry_commission = Column(Float, nullable=True)
    raw_exit_price = Column(Float, nullable=True)
    exit_commission = Column(Float, nullable=True)
    requested_notional = Column(Float, nullable=True)
    decision_session_id = Column(String, nullable=True)
    last_settled_session_id = Column(String, nullable=True)
    policy_version = Column(String, nullable=True)
    price_adjustment = Column(String, nullable=True)
    entry_filled_at = Column(DateTime(timezone=True), nullable=True)
    exit_settled_at = Column(DateTime(timezone=True), nullable=True)
    model_artifact_ref = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    bot = relationship("Bot", back_populates="trades")
    prediction_run = relationship("BotRun", foreign_keys=[prediction_run_id])


class BotEquitySnapshot(Base):
    """Point-in-time equity after a run (or trade-only update) for charting."""

    __tablename__ = "bot_equity_snapshots"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    bot_id = Column(String, ForeignKey("bots.id", ondelete="CASCADE"), nullable=False, index=True)
    as_of = Column(DateTime(timezone=True), nullable=False, index=True)
    total_equity = Column(Float, nullable=False)
    realized_pnl = Column(Float, nullable=False, default=0.0)
    unrealized_pnl = Column(Float, nullable=True)
    # D3: Reconciled portfolio accounting breakdown (nullable for legacy snapshots).
    cash_balance = Column(Float, nullable=True)
    reserved_cash = Column(Float, nullable=True)
    open_market_value = Column(Float, nullable=True)
    gross_exposure_pct = Column(Float, nullable=True)
    open_positions_count = Column(Integer, nullable=True)
    pending_entries_count = Column(Integer, nullable=True)
    bot_run_id = Column(String, ForeignKey("bot_runs.id", ondelete="SET NULL"), nullable=True)

    bot = relationship("Bot", back_populates="equity_snapshots")


class PaperWalletAccount(Base):
    """Authoritative server-side simulated paper-trading wallet compartment per (user_id, currency).

    Uses integer fixed-precision minor units (1 unit = 0.0001 major currency unit, i.e. scale 10,000)
    so capital conservation is exact and free of floating-point accumulation drift.
    Virtual paper funds only — completely independent from Convolve subscriptions and real money.
    """

    __tablename__ = "paper_wallet_accounts"
    __table_args__ = (
        UniqueConstraint("user_id", "currency", name="uq_paper_wallet_user_currency"),
        CheckConstraint("unallocated_cash_minor >= 0", name="ck_paper_wallet_nonnegative"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, nullable=False, index=True)
    currency = Column(String(8), nullable=False, default="USD")
    unallocated_cash_minor = Column(BigInteger, nullable=False, default=0)
    initialized_at = Column(DateTime(timezone=True), nullable=True)
    initialization_source = Column(String, nullable=True)  # explicit_funding | legacy_migration_zero
    performance_start_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    ledger_entries = relationship("PaperWalletLedgerEntry", back_populates="wallet", cascade="all, delete-orphan")


class PaperWalletLedgerEntry(Base):
    """Append-only balanced accounting ledger for simulated paper-wallet capital movements.

    Never overwritten; corrections append a ``compensation_reversal`` referencing ``corrects_entry_id``.
    For internal wallet<->bot transfers: ``wallet_delta_minor == -bot_delta_minor``.
    """

    __tablename__ = "paper_wallet_ledger"
    __table_args__ = (
        UniqueConstraint("user_id", "idempotency_key", name="uq_paper_wallet_ledger_user_idempotency"),
        CheckConstraint("amount_minor > 0", name="ck_paper_wallet_ledger_amount_positive"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    wallet_id = Column(String, ForeignKey("paper_wallet_accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(String, nullable=False, index=True)
    # initial_funding | external_funding | external_withdrawal | bot_initial_allocation |
    # bot_capital_addition | bot_capital_return | bot_final_return | migration_opening_balance | compensation_reversal
    event_type = Column(String, nullable=False, index=True)
    currency = Column(String(8), nullable=False)
    amount_minor = Column(BigInteger, nullable=False)
    wallet_delta_minor = Column(BigInteger, nullable=False)
    bot_delta_minor = Column(BigInteger, nullable=False, default=0)
    source_compartment = Column(String, nullable=False)
    destination_compartment = Column(String, nullable=False)
    bot_id = Column(String, ForeignKey("bots.id", ondelete="SET NULL"), nullable=True, index=True)
    effective_at = Column(DateTime(timezone=True), nullable=False, index=True)
    processed_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    idempotency_key = Column(Text, nullable=False)
    request_fingerprint = Column(String, nullable=True)
    operation_ref = Column(String, nullable=True)
    corrects_entry_id = Column(String, nullable=True)
    reason = Column(Text, nullable=True)
    metadata_json = Column(Text, nullable=True)

    wallet = relationship("PaperWalletAccount", back_populates="ledger_entries")


class BotExecutionAttempt(Base):
    """Account-scoped operational execution attempt history, separate from economic trade & prediction ledgers (D5).

    Records why a bot did or did not act on a scheduled or manual trigger without exposing raw stack traces.
    """

    __tablename__ = "bot_execution_attempts"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    bot_id = Column(String, ForeignKey("bots.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(String, nullable=True, index=True)
    bot_run_id = Column(String, ForeignKey("bot_runs.id", ondelete="SET NULL"), nullable=True, index=True)
    trigger = Column(String, nullable=False, default="schedule")  # schedule | manual | recovery | settlement_only | lifecycle_close
    worker_id = Column(String, nullable=True)
    attempt_number = Column(Integer, nullable=True, default=1)
    lease_generation = Column(Integer, nullable=True)
    scheduled_slot_at = Column(DateTime(timezone=True), nullable=True)
    started_at = Column(DateTime(timezone=True), nullable=False, index=True)
    finished_at = Column(DateTime(timezone=True), nullable=True)
    duration_ms = Column(Integer, nullable=True)
    decision_session_id = Column(String, nullable=True)
    execution_stage = Column(String, nullable=True)
    # scientific_outcome | normal_waiting | recoverable_operational | permanent_configuration | settlement_only | skipped_claimed
    outcome_class = Column(String, nullable=False, index=True)
    outcome_code = Column(String, nullable=False)
    prediction_status = Column(String, nullable=True)
    settlement_summary_json = Column(Text, nullable=True)
    pending_entry_result = Column(String, nullable=True)
    reason = Column(Text, nullable=True)
    # D6-D7: Computational isolation diagnostics (nullable for legacy attempts).
    inference_request_id = Column(String, nullable=True)
    input_fingerprint = Column(String, nullable=True)
    model_checksum = Column(String, nullable=True)
    worker_exit_class = Column(String, nullable=True)
    explanation_status = Column(String, nullable=True)
    peak_rss_mb = Column(Float, nullable=True)
    stage_timings_json = Column(Text, nullable=True)


class Profile(Base):
    """App user row. id is the Supabase Auth UUID (auth.users.id)."""

    __tablename__ = "profiles"

    id = Column(Uuid(as_uuid=True), primary_key=True)
    email = Column(String, nullable=True)
    display_name = Column(String, nullable=True)
    # Versions of the Terms / Privacy Policy the user accepted, and when (server clock).
    terms_version = Column(String, nullable=True)
    privacy_version = Column(String, nullable=True)
    terms_accepted_at = Column(DateTime(timezone=True), nullable=True)
    # First-use disclosure for external AI assistant processing (A1-A2); NULL = not yet acknowledged.
    assistant_disclosure_accepted_at = Column(DateTime(timezone=True), nullable=True)
    # Closed-beta admission state (BETA-01): NULL (pre-migration legacy) | "pending" | "admitted" | "suspended".
    # Administrators are identified authoritatively via ADMIN_USER_IDS / ADMIN_EMAILS.
    beta_status = Column(String(24), nullable=True)
    beta_admitted_at = Column(DateTime(timezone=True), nullable=True)
    beta_admitted_by = Column(String(64), nullable=True)
    beta_suspended_at = Column(DateTime(timezone=True), nullable=True)
    beta_note = Column(Text, nullable=True)
    # Guided-tour progress as JSON (see app.services.onboarding); NULL = never started.
    onboarding_json = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    credit_account = relationship("CreditAccount", back_populates="profile", uselist=False)
    ledger_entries = relationship("CreditLedgerEntry", back_populates="profile")
    pipeline_runs = relationship("PipelineRun", back_populates="profile")
    datasets = relationship("UserDataset", back_populates="profile")
    models = relationship("UserModel", back_populates="profile")


class CreditAccount(Base):
    __tablename__ = "credit_accounts"
    __table_args__ = (CheckConstraint("balance >= 0", name="ck_credit_accounts_balance_nonnegative"),)

    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), primary_key=True)
    balance = Column(Integer, nullable=False, default=0)
    version = Column(Integer, nullable=False, default=1)

    profile = relationship("Profile", back_populates="credit_account")


class CreditLedgerEntry(Base):
    """Append-only. ``reason`` is grant | allocation | charge | refund | adjustment |
    subscription (monthly credits) | purchase (top-up) | expiry | credit_refund (purchased
    credits cashed out) | credit_refund_reversal (a failed cash refund put back) | chargeback."""

    __tablename__ = "credit_ledger"
    __table_args__ = (UniqueConstraint("idempotency_key", name="uq_credit_ledger_idempotency_key"),)

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    delta = Column(Integer, nullable=False)
    balance_after = Column(Integer, nullable=False)
    reason = Column(String, nullable=False)
    idempotency_key = Column(Text, nullable=False)
    run_id = Column(String, nullable=True, index=True)
    tool = Column(String, nullable=True)
    note = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    profile = relationship("Profile", back_populates="ledger_entries")


class UserPlan(Base):
    """A user's subscription state. Card data never reaches Convolve; only provider references.

    ``status``: active | past_due | canceled (still inside a paid period) | expired | incomplete.
    """

    __tablename__ = "user_plans"

    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), primary_key=True)
    plan_id = Column(String, nullable=False)
    status = Column(String, nullable=False, default="active")
    source = Column(String, nullable=False, default="default")
    current_period_start = Column(DateTime(timezone=True), nullable=True)
    current_period_end = Column(DateTime(timezone=True), nullable=True)
    provider = Column(String, nullable=True)
    provider_customer_id = Column(String, nullable=True)
    provider_subscription_id = Column(String, nullable=True, index=True)
    cancel_at_period_end = Column(Boolean, nullable=False, default=False)
    canceled_at = Column(DateTime(timezone=True), nullable=True)
    ended_at = Column(DateTime(timezone=True), nullable=True)
    billing_country = Column(String(2), nullable=True)
    # A downgrade scheduled for the next renewal; the current tier stays until the period ends.
    pending_plan_id = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class BillingPayment(Base):
    """One successful (or attempted) charge at the payment provider: a renewal or a top-up."""

    __tablename__ = "billing_payments"
    __table_args__ = (
        UniqueConstraint("provider", "provider_payment_id", name="uq_billing_payments_provider_ref"),
        CheckConstraint("amount_minor >= 0", name="ck_billing_payments_amount_nonnegative"),
        CheckConstraint("refunded_minor >= 0 AND refunded_minor <= amount_minor", name="ck_billing_payments_refund_bounds"),
    )

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    provider = Column(String, nullable=False)
    provider_payment_id = Column(String, nullable=False)
    kind = Column(String, nullable=False)  # subscription | topup
    item_id = Column(String, nullable=False)  # tier id or credit pack id
    amount_minor = Column(Integer, nullable=False)
    currency = Column(String(3), nullable=False)
    refunded_minor = Column(Integer, nullable=False, default=0)
    # succeeded | failed | refunded | partially_refunded | disputed
    status = Column(String, nullable=False)
    country = Column(String(2), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class CreditLot(Base):
    """A block of credits from one source. Charges draw from lots; cash refunds are per lot.

    ``kind``: subscription (expires at ``expires_at``) | purchase (no routine expiry) | grant.
    Invariant: remaining + refunded <= total, so a credit can be refunded at most once.
    """

    __tablename__ = "credit_lots"
    __table_args__ = (
        CheckConstraint("credits_remaining >= 0", name="ck_credit_lots_remaining_nonnegative"),
        CheckConstraint("credits_refunded >= 0", name="ck_credit_lots_refunded_nonnegative"),
        CheckConstraint("credits_remaining + credits_refunded <= credits_total", name="ck_credit_lots_conservation"),
        UniqueConstraint("source_key", name="uq_credit_lots_source_key"),
    )

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    kind = Column(String, nullable=False)
    source_key = Column(Text, nullable=False)
    item_id = Column(String, nullable=True)
    credits_total = Column(Integer, nullable=False)
    credits_remaining = Column(Integer, nullable=False)
    credits_refunded = Column(Integer, nullable=False, default=0)
    payment_id = Column(Uuid(as_uuid=True), ForeignKey("billing_payments.id", ondelete="SET NULL"), nullable=True, index=True)
    amount_minor = Column(Integer, nullable=True)
    currency = Column(String(3), nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)
    expired_at = Column(DateTime(timezone=True), nullable=True)
    # Consumer acknowledged at checkout that delivery starts at once (withdrawal right waiver).
    withdrawal_waived = Column(Boolean, nullable=False, default=False)
    # "full" when an operator records that a mandatory full refund applies to this purchase.
    statutory_override = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class CreditLotMove(Base):
    """How one ledger entry changed one lot (charges, run refunds, expiries, cash refunds)."""

    __tablename__ = "credit_lot_moves"

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    lot_id = Column(Uuid(as_uuid=True), ForeignKey("credit_lots.id", ondelete="CASCADE"), nullable=False, index=True)
    ledger_key = Column(Text, nullable=False, index=True)
    run_id = Column(String, nullable=True, index=True)
    delta = Column(Integer, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class BillingRefund(Base):
    """A cash refund of unused purchased credits from one lot. ``status``: pending | succeeded | failed."""

    __tablename__ = "billing_refunds"
    __table_args__ = (
        UniqueConstraint("idempotency_key", name="uq_billing_refunds_idempotency_key"),
        CheckConstraint("amount_minor >= 0", name="ck_billing_refunds_amount_nonnegative"),
    )

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    request_id = Column(String, nullable=False, index=True)
    payment_id = Column(Uuid(as_uuid=True), ForeignKey("billing_payments.id", ondelete="SET NULL"), nullable=True, index=True)
    lot_id = Column(Uuid(as_uuid=True), ForeignKey("credit_lots.id", ondelete="SET NULL"), nullable=True, index=True)
    credits = Column(Integer, nullable=False)
    unused_value_minor = Column(Integer, nullable=False)
    rate_bps = Column(Integer, nullable=False)
    amount_minor = Column(Integer, nullable=False)
    currency = Column(String(3), nullable=False)
    basis = Column(String, nullable=False)  # voluntary | statutory_withdrawal | statutory_override
    status = Column(String, nullable=False, default="pending")
    provider = Column(String, nullable=False)
    provider_refund_id = Column(String, nullable=True)
    idempotency_key = Column(Text, nullable=False)
    attempts = Column(Integer, nullable=False, default=0)
    failure_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class BillingEvent(Base):
    """Processed provider webhook events, so a redelivered event is applied once."""

    __tablename__ = "billing_events"
    __table_args__ = (UniqueConstraint("provider", "event_id", name="uq_billing_events_provider_event"),)

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    provider = Column(String, nullable=False)
    event_id = Column(String, nullable=False)
    type = Column(String, nullable=False)
    user_id = Column(Uuid(as_uuid=True), nullable=True, index=True)
    outcome = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class FeedbackResponse(Base):
    """One completed feedback questionnaire per account; its bonus credit lot shares the transaction."""

    __tablename__ = "feedback_responses"

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, unique=True)
    survey_version = Column(String, nullable=False)
    answers_json = Column(Text, nullable=False)
    credits_granted = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class FoundingDiscount(Base):
    """Founding beta member offer: one discounted first subscription invoice per account.

    Eligibility comes from profiles.created_at and the configured beta window; this row only
    tracks the offer's use. ``redeemed_at`` is set once, when the discounted first subscription
    payment arrives, and never cleared, so the offer cannot be used twice.
    """

    __tablename__ = "founding_discounts"

    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), primary_key=True)
    percent = Column(Integer, nullable=False)
    checkout_session_id = Column(String, nullable=True)
    offered_at = Column(DateTime(timezone=True), nullable=True)
    subscription_ref = Column(String, nullable=True)
    payment_ref = Column(String, nullable=True)
    redeemed_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class ReferralCode(Base):
    """An ambassador's personal invite code (one per account, created on request)."""

    __tablename__ = "referral_codes"

    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), primary_key=True)
    code = Column(String(16), nullable=False, unique=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class Referral(Base):
    """One invited account. ``status``: pending (signed up) | rewarded (first paid subscription) |
    reversed (that payment was refunded in full or disputed; unused rewards withdrawn).

    ``referrer_reward``: credits (promotional credits, Starter) | free_month (complimentary Research
    month) | invoice_credit (credit on the ambassador's next invoices) | limit_reached | unavailable.
    Rewards are granted at most once per referee, for the payment in ``payment_id``.
    """

    __tablename__ = "referrals"

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    referrer_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    referee_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, unique=True)
    code = Column(String(16), nullable=False)
    status = Column(String, nullable=False, default="pending")
    referee_credits = Column(Integer, nullable=False, default=0)
    referrer_reward = Column(String, nullable=True)
    referrer_credits = Column(Integer, nullable=False, default=0)
    referee_tier = Column(String, nullable=True)
    payment_id = Column(Uuid(as_uuid=True), ForeignKey("billing_payments.id", ondelete="SET NULL"), nullable=True,
                        index=True)
    rewarded_at = Column(DateTime(timezone=True), nullable=True)
    reversed_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class CitationClaim(Base):
    """A request for the citation bonus. ``status``: pending | approved | rejected.

    The proof file is small (capped on upload) and kept in the row so it survives stateless hosts.
    """

    __tablename__ = "citation_claims"

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    url = Column(String(500), nullable=True)
    note = Column(Text, nullable=True)
    file_name = Column(String(200), nullable=True)
    content_type = Column(String(100), nullable=True)
    file_bytes = Column(LargeBinary, nullable=True)
    status = Column(String, nullable=False, default="pending")
    review_note = Column(Text, nullable=True)
    reviewed_by = Column(Uuid(as_uuid=True), nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
    credits_granted = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class ContactMessage(Base):
    """Contact-form submission. ``ip_hash`` is a keyed hash, used only for rate limiting."""

    __tablename__ = "contact_messages"

    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name = Column(String(200), nullable=False)
    email = Column(String(320), nullable=False)
    topic = Column(String(64), nullable=True)
    message = Column(Text, nullable=False)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="SET NULL"), nullable=True, index=True)
    ip_hash = Column(String(64), nullable=True, index=True)
    notified_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)


class DeletedAccount(Base):
    """Tombstone: a user ID whose account was deleted. Outlives the profile row on purpose."""

    __tablename__ = "deleted_accounts"

    user_id = Column(Uuid(as_uuid=True), primary_key=True)
    deleted_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class PipelineRun(Base):
    """Ownership record for Generator / trainer / backtest / analysis / optimizer runs."""

    __tablename__ = "pipeline_runs"

    id = Column(String, primary_key=True)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    tool = Column(String, nullable=False, index=True)
    status = Column(String, nullable=False, default="running")
    progress = Column(Float, nullable=False, default=0.0)
    stage = Column(String, nullable=True)
    message = Column(Text, nullable=True)
    error_summary = Column(Text, nullable=True)
    artifact_ref = Column(Text, nullable=True)
    worker_id = Column(String, nullable=True)
    route = Column(String, nullable=True)
    parent_run_id = Column(String, nullable=True)
    extra_json = Column(Text, nullable=True)
    finished_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    profile = relationship("Profile", back_populates="pipeline_runs")


class UserDataset(Base):
    """Ownership metadata for generated and uploaded datasets. Disk layout may be namespaced."""

    __tablename__ = "user_datasets"

    id = Column(String, primary_key=True)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    source = Column(String, nullable=True)
    kind = Column(String, nullable=True)
    path = Column(Text, nullable=True)
    extra_json = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)

    profile = relationship("Profile", back_populates="datasets")


class UserModel(Base):
    """Ownership metadata for uploaded (and optionally trained) models."""

    __tablename__ = "user_models"

    id = Column(String, primary_key=True)
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    source = Column(String, nullable=True)
    storage_key = Column(Text, nullable=True)
    path = Column(Text, nullable=True)
    extra_json = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)

    profile = relationship("Profile", back_populates="models")


class AssetLabel(Base):
    """User organization overlay (name, tags, favorite, archive, notes) for one research asset.

    Never changes the artifact itself. ``kind`` is model | dataset | run.
    """

    __tablename__ = "asset_labels"
    __table_args__ = (UniqueConstraint("user_id", "kind", "asset_id", name="uq_asset_labels_user_kind_asset"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    kind = Column(String, nullable=False)
    asset_id = Column(String, nullable=False)
    display_name = Column(String, nullable=True)
    tags_json = Column(Text, nullable=True)
    favorite = Column(Boolean, nullable=False, default=False)
    archived = Column(Boolean, nullable=False, default=False)
    notes = Column(Text, nullable=True)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class ExperimentFolder(Base):
    """User-created research workspace. Organises runs/datasets/models without copying artifacts.

    ``owner_key`` is the canonical user UUID, or ``local`` when auth is off so offline
    MacBook usage still persists experiments in SQLite.

    ``parent_id`` is optional (E1). Root folders have ``parent_id`` NULL. Nested folders
    share the same owner; membership never duplicates underlying research artifacts.
    """

    __tablename__ = "experiment_folders"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    owner_key = Column(String, nullable=False, index=True)
    parent_id = Column(
        String,
        ForeignKey("experiment_folders.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    name = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    notes = Column(Text, nullable=True)
    guided_plan_json = Column(Text, nullable=True)
    archived = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    members = relationship("ExperimentMember", back_populates="experiment", cascade="all, delete-orphan")
    parent = relationship("ExperimentFolder", remote_side=[id], backref="children")


class ExperimentMember(Base):
    """Membership of one immutable asset in an experiment folder. Removing a member does not delete the asset."""

    __tablename__ = "experiment_members"
    __table_args__ = (
        UniqueConstraint("experiment_id", "kind", "asset_id", name="uq_experiment_members_exp_kind_asset"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    experiment_id = Column(
        String, ForeignKey("experiment_folders.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind = Column(String, nullable=False)  # model | dataset | run
    asset_id = Column(String, nullable=False, index=True)
    added_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    experiment = relationship("ExperimentFolder", back_populates="members")


class ExperimentSavedComparison(Base):
    """Saved experiment comparison selection (E3). References research; does not copy artifacts.

    ``payload_json`` stores selected logical model ids, evaluation ids, folder scopes and
    presentation options. Deleting a comparison never deletes underlying research.
    """

    __tablename__ = "experiment_saved_comparisons"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    owner_key = Column(String, nullable=False, index=True)
    experiment_id = Column(
        String, ForeignKey("experiment_folders.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    payload_json = Column(Text, nullable=False, default="{}")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    experiment = relationship("ExperimentFolder")


class ModelClassLabel(Base):
    """Reusable account-scoped model classification label (T0-C2B).

    Distinct from ``asset_labels`` (display name / favorite / freeform tags).
    Deleting a label removes assignments only — never the underlying model.
    """

    __tablename__ = "model_class_labels"
    __table_args__ = (UniqueConstraint("user_id", "name_key", name="uq_model_class_labels_user_name"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String, nullable=False)
    name_key = Column(String, nullable=False)
    color = Column(String, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class ModelClassAssignment(Base):
    """Assignment of one classification label to one logical model id."""

    __tablename__ = "model_class_assignments"
    __table_args__ = (
        UniqueConstraint("user_id", "model_id", "label_id", name="uq_model_class_assign_user_model_label"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Uuid(as_uuid=True), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    model_id = Column(String, nullable=False, index=True)
    label_id = Column(
        String, ForeignKey("model_class_labels.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


# --------------------------------------------------------------------------- D9 Notifications


class NotificationEvent(Base):
    """Durable, deduplicated transactional outbox event for paper-bot & Fleet alerts (D9).

    ``bot_id`` is intentionally not a cascading FK so notification provenance survives
    bot archiving and remains subject to explicit account-deletion policies.
    """

    __tablename__ = "notification_events"
    __table_args__ = (
        UniqueConstraint("user_id", "dedup_key", name="uq_notification_events_user_dedup"),
        Index("ix_notification_events_user_inapp_occurred", "user_id", "in_app_enabled", "occurred_at"),
        Index("ix_notification_events_user_inapp_unread", "user_id", "in_app_enabled", "is_read"),
        Index("ix_notification_events_bot_occurred", "bot_id", "occurred_at"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, nullable=False, index=True)
    bot_id = Column(String, nullable=True, index=True)
    event_type = Column(String(80), nullable=False, index=True)
    category = Column(String(48), nullable=False, index=True)
    severity = Column(String(24), nullable=False, default="info")
    source_entity_type = Column(String(48), nullable=False)
    source_entity_id = Column(String(128), nullable=False)
    dedup_key = Column(String(255), nullable=False)
    occurred_at = Column(DateTime(timezone=True), nullable=False, index=True)
    payload_version = Column(Integer, nullable=False, default=1)
    title = Column(String(200), nullable=False)
    summary = Column(String(500), nullable=False)
    action_path = Column(String(300), nullable=True)
    payload_json = Column(Text, nullable=False, default="{}")
    in_app_enabled = Column(Boolean, nullable=False, default=True)
    is_read = Column(Boolean, nullable=False, default=False)
    read_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class NotificationDelivery(Base):
    """Per-channel delivery record and bounded retry state for a NotificationEvent (D9).

    States: ``pending`` | ``claiming`` | ``delivered`` | ``suppressed`` | ``previewed`` |
    ``failed_retrying`` | ``failed_permanent`` | ``uncertain``.
    """

    __tablename__ = "notification_deliveries"
    __table_args__ = (
        UniqueConstraint("event_id", "channel", name="uq_notification_deliveries_event_channel"),
        Index("ix_notification_deliveries_dispatch", "state", "channel", "next_attempt_at"),
        Index("ix_notification_deliveries_user_channel_delivered", "user_id", "channel", "delivered_at"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    event_id = Column(
        String, ForeignKey("notification_events.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id = Column(String, nullable=False, index=True)
    channel = Column(String(24), nullable=False)
    state = Column(String(32), nullable=False, default="pending", index=True)
    attempt_count = Column(Integer, nullable=False, default=0)
    max_attempts = Column(Integer, nullable=False, default=4)
    next_attempt_at = Column(DateTime(timezone=True), nullable=True)
    claimed_by = Column(String(128), nullable=True)
    lease_expires_at = Column(DateTime(timezone=True), nullable=True)
    last_failure_category = Column(String(64), nullable=True)
    last_failure_detail = Column(String(300), nullable=True)
    delivered_at = Column(DateTime(timezone=True), nullable=True)
    provider_name = Column(String(48), nullable=True)
    provider_ref = Column(String(200), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class NotificationPreference(Base):
    """Server-authoritative account-level (``bot_id IS NULL``) and per-bot notification preferences (D9)."""

    __tablename__ = "notification_preferences"
    __table_args__ = (
        UniqueConstraint("user_id", "bot_id", name="uq_notification_preferences_user_bot"),
        Index("ix_notification_preferences_user_bot", "user_id", "bot_id"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, nullable=False, index=True)
    bot_id = Column(String, nullable=True, index=True)
    inherit_account_defaults = Column(Boolean, nullable=False, default=True)
    external_paused = Column(Boolean, nullable=False, default=False)
    include_monetary_in_external = Column(Boolean, nullable=False, default=False)
    categories_json = Column(Text, nullable=False, default="{}")
    email_opted_in_at = Column(DateTime(timezone=True), nullable=True)
    sms_opted_in_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class BotOperationalIncident(Base):
    """Deduplicated operational incident lifecycle for suppressing repetitive alerts & emitting recovery (D9)."""

    __tablename__ = "bot_operational_incidents"
    __table_args__ = (
        Index("ix_bot_op_incidents_bot_cat_state", "bot_id", "incident_category", "state"),
        Index("ix_bot_op_incidents_user_state", "user_id", "state"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, nullable=False, index=True)
    bot_id = Column(String, nullable=False, index=True)
    incident_category = Column(String(64), nullable=False)
    state = Column(String(24), nullable=False, default="open")
    severity = Column(String(24), nullable=False, default="warning")
    occurrence_count = Column(Integer, nullable=False, default=1)
    first_occurred_at = Column(DateTime(timezone=True), nullable=False)
    last_occurred_at = Column(DateTime(timezone=True), nullable=False)
    last_notified_at = Column(DateTime(timezone=True), nullable=True)
    resolved_at = Column(DateTime(timezone=True), nullable=True)
    latest_detail = Column(String(300), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


# --------------------------------------------------------------------------- A1-A2 AI Research Assistant


class AssistantConversation(Base):
    """Persistent authenticated research assistant conversation (A1-A2)."""

    __tablename__ = "assistant_conversations"
    __table_args__ = (
        Index("ix_assistant_conversations_user_updated", "user_id", "updated_at"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, nullable=False, index=True)
    title = Column(String(160), nullable=False, default="New conversation")
    initial_route = Column(String(160), nullable=True)
    last_context_label = Column(String(160), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    messages = relationship(
        "AssistantMessage",
        back_populates="conversation",
        cascade="all, delete-orphan",
        order_by="AssistantMessage.created_at",
    )


class AssistantMessage(Base):
    """Individual user or assistant turn with minimal context provenance (never raw prompt dumps)."""

    __tablename__ = "assistant_messages"
    __table_args__ = (
        Index("ix_assistant_messages_conv_created", "conversation_id", "created_at"),
        Index("ix_assistant_messages_user_created", "user_id", "created_at"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    conversation_id = Column(
        String,
        ForeignKey("assistant_conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(String, nullable=False, index=True)
    role = Column(String(16), nullable=False)  # "user" | "assistant"
    content = Column(Text, nullable=False, default="")
    # "completed" | "streaming" | "interrupted" | "cancelled" | "error"
    status = Column(String(24), nullable=False, default="completed")
    # Minimal typed context provenance (route, tool, artifact IDs, human label)
    context_ref_json = Column(Text, nullable=True)
    # Validated internal Convolve navigation suggestions
    nav_links_json = Column(Text, nullable=True)
    provider_name = Column(String(48), nullable=True)
    model_name = Column(String(96), nullable=True)
    input_tokens = Column(Integer, nullable=True)
    output_tokens = Column(Integer, nullable=True)
    error_code = Column(String(64), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    conversation = relationship("AssistantConversation", back_populates="messages")


class AssistantUsageReservation(Base):
    """Server-authoritative atomic admission, concurrency guard, and estimated cost reconciliation (A1-A2).

    Separate from the commercial research-credit system. Cost figures are stored in micro-USD
    (1 USD = 1_000_000 micros) and explicitly represent estimated provider spend, not confirmed billing.
    """

    __tablename__ = "assistant_usage_reservations"
    __table_args__ = (
        Index("ix_assistant_usage_user_created", "user_id", "created_at"),
        Index("ix_assistant_usage_user_state", "user_id", "state"),
        Index("ix_assistant_usage_created_state", "created_at", "state"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(String, nullable=False, index=True)
    conversation_id = Column(String, nullable=True, index=True)
    message_id = Column(String, nullable=True)
    # "reserved" | "completed" | "cancelled" | "failed" | "timeout" | "uncertain" | "rejected"
    state = Column(String(24), nullable=False, default="reserved", index=True)
    provider_name = Column(String(48), nullable=True)
    model_name = Column(String(96), nullable=True)
    reserved_input_tokens = Column(Integer, nullable=False, default=0)
    reserved_output_tokens = Column(Integer, nullable=False, default=0)
    reserved_cost_micros_usd = Column(BigInteger, nullable=False, default=0)
    actual_input_tokens = Column(Integer, nullable=True)
    actual_output_tokens = Column(Integer, nullable=True)
    actual_cost_micros_usd = Column(BigInteger, nullable=True)
    rejection_reason = Column(String(64), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    settled_at = Column(DateTime(timezone=True), nullable=True)


class BetaPolicyConfig(Base):
    """Server-authoritative closed-beta policy and global operational controls (BETA-01).

    Singleton row keyed by ``id = "default"``. Mutable only via authorized Admin Console endpoints;
    every change produces an immutable ``AdminAuditLog`` entry.
    """

    __tablename__ = "beta_policy_config"

    id = Column(String(32), primary_key=True, default="default")
    # When True, non-admin accounts must have beta_status == "admitted" to run expensive
    # research tools or deploy new paper bots. Default False: applying the BETA-01
    # migration must not activate closed beta until the owner enables CLOSED_BETA_MODE
    # and the persisted policy agrees.
    closed_beta_enabled = Column(Boolean, nullable=False, default=False)
    # Authoritative administrator-controlled platform mode: closed_beta | commercial.
    operating_mode = Column(String(24), nullable=False, default="commercial")
    # Independent emergency switch: disable new purchases without changing operating mode.
    pause_new_purchases = Column(Boolean, nullable=False, default=False)
    # One-time credit grant awarded atomically on first beta admission.
    initial_beta_credits = Column(Integer, nullable=False, default=100)
    # Automatic credit replenishment remains disabled for closed beta.
    auto_replenish_enabled = Column(Boolean, nullable=False, default=False)
    # Per-user / per-run workload limits.
    max_generated_images = Column(Integer, nullable=False, default=3000)
    max_training_val_images = Column(Integer, nullable=False, default=5000)
    max_training_epochs = Column(Integer, nullable=False, default=30)
    max_concurrent_jobs_per_user = Column(Integer, nullable=False, default=1)
    max_active_bots_per_user = Column(Integer, nullable=False, default=3)
    # External beta participant admission cap (non-admin admitted users).
    max_admitted_participants = Column(Integer, nullable=False, default=30)
    # Low-credit warning notification threshold (credits remaining).
    low_credit_threshold = Column(Integer, nullable=False, default=15)
    # Global computational cost protection switches (apply even to admins when enabled).
    pause_new_research = Column(Boolean, nullable=False, default=False)
    pause_new_deployments = Column(Boolean, nullable=False, default=False)
    # Blocks new scheduled inference / entry decisions. Settlement, closure, and
    # capital reconciliation of existing positions remain permitted.
    pause_new_scheduled_entries = Column(Boolean, nullable=False, default=False)
    # JSON list of temporarily disabled tool slugs (e.g. ["trainer", "generator"]).
    disabled_tools_json = Column(Text, nullable=False, default="[]")
    # Global concurrency & queue safety bounds (across all queued + running jobs).
    global_max_concurrent_jobs = Column(Integer, nullable=False, default=4)
    global_max_queued_jobs = Column(Integer, nullable=False, default=20)
    # L0 closed-beta computational restrictions (admin-configurable).
    max_runs_per_day = Column(Integer, nullable=False, default=5)
    max_charts_per_label = Column(Integer, nullable=False, default=500)
    max_symbols = Column(Integer, nullable=False, default=5)
    max_image_dimension = Column(Integer, nullable=False, default=224)
    max_upload_images = Column(Integer, nullable=False, default=3000)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )
    updated_by = Column(String(64), nullable=True)


class AdminAuditLog(Base):
    """Immutable audit log of administrative actions (BETA-01).

    Records beta admissions, suspensions, reinstatements, manual credit grants/corrections,
    policy edits, and global operational switch changes. Never stores provider secrets or
    private conversation content.
    """

    __tablename__ = "admin_audit_log"
    __table_args__ = (
        Index("ix_admin_audit_log_created", "created_at"),
        Index("ix_admin_audit_log_action_created", "action", "created_at"),
        Index("ix_admin_audit_log_target_created", "target_user_id", "created_at"),
    )

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    action = Column(String(64), nullable=False)
    actor_user_id = Column(String(64), nullable=False)
    target_user_id = Column(String(64), nullable=True)
    detail_json = Column(Text, nullable=False, default="{}")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


