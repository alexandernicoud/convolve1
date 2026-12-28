from datetime import date, datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field


class BotRunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bot_id: str
    run_at: datetime
    run_started_at: Optional[datetime] = None
    run_finished_at: Optional[datetime] = None
    label: Optional[str] = None
    signal: Optional[str] = None
    confidence: Optional[float] = None
    chart_path: Optional[str] = None
    heatmap_path: Optional[str] = None
    chart_date: Optional[datetime] = None
    equity: Optional[float] = None
    pnl: Optional[float] = None
    status: str
    error_message: Optional[str] = None
    created_at: Optional[datetime] = None
    execution_key: Optional[str] = None
    trigger: Optional[str] = None
    attempts: Optional[int] = None
    decision_bar_at: Optional[datetime] = None
    decision_session_id: Optional[str] = None
    execution_state: Optional[str] = None
    entry_state: Optional[str] = None
    reserved_notional: Optional[float] = None
    reserved_commission: Optional[float] = None
    intended_entry_session: Optional[str] = None
    entry_rejection_reason: Optional[str] = None
    # Manual runs only: created_success | created_error | skipped_already_ran | skipped_in_progress | fenced_out
    outcome: Optional[str] = None
    outcome_message: Optional[str] = None
    # D5: Distributed lease, stage & retry metadata
    worker_id: Optional[str] = None
    lease_generation: Optional[int] = None
    lease_expires_at: Optional[datetime] = None
    heartbeat_at: Optional[datetime] = None
    execution_stage: Optional[str] = None
    failure_class: Optional[str] = None
    next_retry_at: Optional[datetime] = None
    duration_ms: Optional[int] = None
    # D6-D7: Isolated worker diagnostics
    inference_request_id: Optional[str] = None
    model_checksum: Optional[str] = None
    input_fingerprint: Optional[str] = None
    explanation_status: Optional[str] = None
    worker_exit_class: Optional[str] = None
    runtime_diagnostics_json: Optional[str] = None
    run_metadata_json: Optional[str] = Field(
        default=None,
        description="JSON: execution key, assumptions, settlement events, model I/O, Grad-CAM status.",
    )


class BotTradeOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bot_id: str
    prediction_run_id: Optional[str] = None
    entry_date: date
    entry_price: float
    position_notional: float
    tp_price: Optional[float] = None
    sl_price: Optional[float] = None
    horizon_days: int
    expiry_date: date
    status: str
    exit_date: Optional[date] = None
    exit_price: Optional[float] = None
    exit_reason: Optional[str] = None
    exit_run_id: Optional[str] = None
    pnl_amount: Optional[float] = None
    pnl_pct: Optional[float] = None
    decision_bar_at: Optional[datetime] = None
    bars_held: Optional[int] = None
    outcome_flags: Optional[str] = None
    quantity: Optional[float] = None
    raw_entry_price: Optional[float] = None
    entry_commission: Optional[float] = None
    raw_exit_price: Optional[float] = None
    exit_commission: Optional[float] = None
    requested_notional: Optional[float] = None
    decision_session_id: Optional[str] = None
    last_settled_session_id: Optional[str] = None
    policy_version: Optional[str] = None
    price_adjustment: Optional[str] = None
    entry_filled_at: Optional[datetime] = None
    exit_settled_at: Optional[datetime] = None
    created_at: Optional[datetime] = None


class BotEquityPointOut(BaseModel):
    as_of: datetime
    total_equity: float
    realized_pnl: float
    unrealized_pnl: Optional[float] = None


class BotOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: Optional[str] = None
    name: Optional[str] = None
    symbol: str
    model_path: str
    model_filename: Optional[str] = None
    confidence_threshold: float
    img_size: int
    tp_pct: Optional[float] = None
    sl_pct: Optional[float] = None
    runtime_days: Optional[int] = None
    run_time: Optional[str] = None
    timezone: Optional[str] = None
    timeframe: Optional[str] = None
    chart_span_unit: Optional[str] = None
    chart_span_count: Optional[int] = None
    chart_type: Optional[str] = None
    chart_span_source: Optional[str] = None
    exchange: Optional[str] = None
    exchange_calendar: Optional[str] = None
    exchange_timezone: Optional[str] = None
    price_adjustment: Optional[str] = None
    market_data_provider: Optional[str] = None
    last_execution_state: Optional[str] = None
    engine_version: Optional[str] = None
    position_policy: Optional[str] = None
    sizing_basis: Optional[str] = None
    max_concurrent_positions: Optional[int] = None
    max_gross_exposure_pct: Optional[float] = None
    max_positions_per_symbol: Optional[int] = None
    currency: Optional[str] = None
    additional_capital_contributed: Optional[float] = None
    capital_returned: Optional[float] = None
    final_capital_returned_at: Optional[datetime] = None
    funding_source: Optional[str] = None
    last_slot_at: Optional[datetime] = None
    execution_assumptions: Optional[Dict[str, Any]] = None
    starting_capital: float = 10000.0
    horizon_days: int = 5
    position_size_pct: float = 10.0
    commission_pct: float = 0.1
    slippage_pct: float = 0.05
    is_active: bool
    last_run_at: Optional[datetime] = None
    last_signal: Optional[str] = None
    last_confidence: Optional[float] = None
    last_chart_date: Optional[datetime] = None
    last_error: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    latest_run: Optional[BotRunOut] = None
    derived_status: Optional[str] = None
    operational_state: Optional[str] = None
    lifecycle_state: str = "active"
    lifecycle_changed_at: Optional[datetime] = None
    last_settlement_at: Optional[datetime] = None
    last_settlement_session_id: Optional[str] = None
    last_inference_at: Optional[datetime] = None
    last_inference_session_id: Optional[str] = None
    last_observed_session_id: Optional[str] = None
    missed_decisions_count: Optional[int] = None
    next_scheduled_run_iso: Optional[str] = None
    provenance: Optional[str] = None
    source_model_id: Optional[str] = None
    source_training_run_id: Optional[str] = None
    source_backtest_run_id: Optional[str] = None


class BotSummarySectionOut(BaseModel):
    id: str
    symbol: str
    model_filename: Optional[str] = None
    started_at: Optional[datetime] = None
    runtime_days: Optional[int] = None
    lifecycle_state: str
    derived_status: str
    next_scheduled_run_iso: Optional[str] = None
    days_running: int = 0


class BotConfigSectionOut(BaseModel):
    starting_capital: float
    tp_pct: Optional[float] = None
    sl_pct: Optional[float] = None
    horizon_days: int
    position_size_pct: float
    commission_pct: float
    slippage_pct: float
    run_time: Optional[str] = None
    timezone: Optional[str] = None
    engine_version: Optional[str] = None
    position_policy: Optional[str] = None
    sizing_basis: Optional[str] = None
    max_concurrent_positions: Optional[int] = None
    max_gross_exposure_pct: Optional[float] = None
    max_positions_per_symbol: Optional[int] = None


class BotPortfolioSummaryOut(BaseModel):
    starting_capital: float
    current_equity: float
    current_cash: float
    reserved_cash: float
    available_cash: float
    open_market_value: float
    invested_cost_open: float
    gross_exposure_pct: float
    realized_pnl: float
    unrealized_pnl: float
    estimated_liquidation_value: float
    estimated_exit_costs: float
    total_commissions: float
    open_positions_count: int
    pending_entries_count: int
    valuation_basis: str
    valuation_stale: bool = False
    price_basis: Optional[str] = None
    accounting_warning: Optional[str] = None
    # D4: Bot capital flow breakdown
    additional_capital_contributed: float = 0.0
    capital_returned: float = 0.0
    net_contributed_capital: float = 0.0
    returnable_cash: float = 0.0
    currency: str = "USD"
    return_methodology: str = "simple_no_flows"


class BotPerformanceSectionOut(BaseModel):
    current_equity: float
    realized_pnl: float
    unrealized_pnl: Optional[float] = None
    total_return_pct: float
    """Winning (TP) trades / all closed trades."""
    accuracy_winning_trades_over_total_closed: Optional[float] = None
    # Unified with the fleet Overview: closed trades with net P&L > 0 / all closed trades.
    trade_win_rate: Optional[float] = None
    trade_win_sample: int = 0
    closed_trades_count: int
    open_trades_count: int
    pending_entries_count: int = 0
    predictions_count: int


class BotOpenTradeRowOut(BaseModel):
    id: str
    symbol: Optional[str] = None
    prediction_run_id: Optional[str] = None
    decision_session_id: Optional[str] = None
    entry_date: date
    entry_price: float
    raw_entry_price: Optional[float] = None
    quantity: Optional[float] = None
    position_notional: Optional[float] = None
    entry_commission: Optional[float] = None
    tp_price: Optional[float] = None
    sl_price: Optional[float] = None
    current_price: Optional[float] = None
    current_market_value: Optional[float] = None
    unrealized_pnl: float
    unrealized_return_pct: Optional[float] = None
    days_held: int
    bars_held: Optional[int] = None
    horizon_days: Optional[int] = None
    remaining_bars: Optional[int] = None
    status: str = "open"
    price_basis_warning: Optional[str] = None


class BotPendingEntryRowOut(BaseModel):
    run_id: str
    decision_session_id: Optional[str] = None
    signal: Optional[str] = None
    confidence: Optional[float] = None
    intended_entry_session: Optional[str] = None
    reserved_notional: Optional[float] = None
    reserved_commission: Optional[float] = None
    entry_state: str
    rejection_reason: Optional[str] = None
    created_at: Optional[datetime] = None


class BotPredictionHistoryRowOut(BaseModel):
    run_id: str
    run_at: datetime
    chart_date: Optional[datetime] = None
    decision_session_id: Optional[str] = None
    signal: Optional[str] = None
    confidence: Optional[float] = None
    label: Optional[str] = None
    status: str
    execution_state: Optional[str] = None
    entry_state: Optional[str] = None
    entry_rejection_reason: Optional[str] = None
    trade_opened: bool
    linked_trade_id: Optional[str] = None
    # D6-D7: Separate explanation availability & computational metadata
    explanation_status: Optional[str] = None
    worker_exit_class: Optional[str] = None
    duration_ms: Optional[int] = None


class BotDetailOut(BaseModel):
    bot: BotOut
    total_runs: int
    success_runs: int
    error_runs: int


class DashboardOverviewOut(BaseModel):
    total_realized_pnl: float
    open_unrealized_pnl: float
    active_bots: int
    best_bot_id: Optional[str] = None
    best_bot_name: Optional[str] = None
    best_realized_pnl: Optional[float] = None
    win_rate_closed: Optional[float] = None
    total_closed_trades: int
    open_trades_count: int
    next_scheduled_run_iso: Optional[str] = None
    # Aggregate account context (sum across non-archived bots)
    total_starting_capital: float = 0.0
    current_equity: float = 0.0
    # Among closed trades opened from a LONG (label 1) prediction: wins / (wins + losses)
    label_1_precision: Optional[float] = None
    label_1_precision_sample: int = 0
    # Best bot snapshot (by realized PnL)
    best_bot_symbol: Optional[str] = None
    best_bot_starting_capital: Optional[float] = None
    best_bot_return_pct: Optional[float] = None
    best_bot_max_drawdown_pct: Optional[float] = None
    best_bot_label_1_precision: Optional[float] = None
    best_bot_label_1_sample: int = 0
    poll_interval_seconds: int = 60
    total_bots: int = 0
    paused_bots: int = 0
    error_bots: int = 0
    analyses_24h: int = 0


class DashboardLastPredictionOut(BaseModel):
    bot_id: Optional[str] = None
    run_id: Optional[str] = None
    symbol: Optional[str] = None
    model: Optional[str] = None
    signal: Optional[str] = None
    tp_pct: Optional[float] = None
    sl_pct: Optional[float] = None
    confidence: Optional[float] = None
    has_heatmap: bool = False
    finished_at: Optional[datetime] = None


class DashboardAccuracyOut(BaseModel):
    week_pct: Optional[float] = None
    month_pct: Optional[float] = None
    year_pct: Optional[float] = None


class DashboardLabelMatchOut(BaseModel):
    correct_l1_pct: Optional[float] = None
    wrong_l1_pct: Optional[float] = None
    correct_l0_pct: Optional[float] = None


class DashboardDailyProfitOut(BaseModel):
    day: str
    profit: float
    sma: float
    metric: str = "pnl"


class DashboardActivityItemOut(BaseModel):
    """Unified feed row for dashboard overview."""

    at: datetime
    kind: str  # prediction | trade_closed | trade_open
    symbol: str
    bot_name: Optional[str] = None
    title: str
    subtitle: Optional[str] = None
    pnl_amount: Optional[float] = None
    confidence: Optional[float] = None


class EquitySeriesOut(BaseModel):
    bot_id: str
    name: Optional[str] = None
    symbol: str
    points: List[BotEquityPointOut]


class DashboardBundleOut(BaseModel):
    overview: DashboardOverviewOut
    equity_by_bot: List[EquitySeriesOut]
    activity_feed: List[DashboardActivityItemOut] = Field(default_factory=list)
    last_prediction: Optional[DashboardLastPredictionOut] = None
    accuracy: DashboardAccuracyOut = Field(default_factory=DashboardAccuracyOut)
    label_match: DashboardLabelMatchOut = Field(default_factory=DashboardLabelMatchOut)
    daily_profit: List[DashboardDailyProfitOut] = Field(default_factory=list)


class DashboardTradeRowOut(BaseModel):
    """Flattened trade for cross-bot history UI."""

    id: str
    bot_id: str
    bot_name: str
    symbol: str
    entry_date: str
    exit_date: Optional[str] = None
    status: str
    pnl_amount: Optional[float] = None
    pnl_pct: Optional[float] = None


class BotTradingDetailFullOut(BaseModel):
    """Complete trading dashboard payload for one bot."""

    bot: BotOut
    summary: BotSummarySectionOut
    config: BotConfigSectionOut
    portfolio: Optional[BotPortfolioSummaryOut] = None
    performance: BotPerformanceSectionOut
    open_trades_detail: List[BotOpenTradeRowOut]
    pending_entries: List[BotPendingEntryRowOut] = Field(default_factory=list)
    closed_trades: List[BotTradeOut]
    prediction_history: List[BotPredictionHistoryRowOut]
    equity_history: List[BotEquityPointOut]
    recent_runs: List[BotRunOut]


class BotExecutionAttemptOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bot_id: str
    bot_run_id: Optional[str] = None
    trigger: str
    worker_id: Optional[str] = None
    attempt_number: int = 1
    lease_generation: int = 1
    scheduled_slot_at: Optional[datetime] = None
    started_at: datetime
    finished_at: Optional[datetime] = None
    duration_ms: Optional[int] = None
    decision_session_id: Optional[str] = None
    execution_stage: str
    outcome_class: str
    outcome_code: str
    prediction_status: Optional[str] = None
    settlement_summary: Optional[str] = None
    pending_entry_result: Optional[str] = None
    reason: Optional[str] = None
    # D6-D7: Subordinate computational diagnostics
    inference_request_id: Optional[str] = None
    input_fingerprint: Optional[str] = None
    model_checksum: Optional[str] = None
    worker_exit_class: Optional[str] = None
    explanation_status: Optional[str] = None
    peak_rss_mb: Optional[float] = None
    stage_timings_json: Optional[str] = None


class BotActiveLeaseOut(BaseModel):
    run_id: str
    worker_id: Optional[str] = None
    lease_generation: int = 1
    lease_expires_at: Optional[datetime] = None
    heartbeat_at: Optional[datetime] = None
    execution_stage: Optional[str] = None
    is_expired: bool = False


class BotRetryStateOut(BaseModel):
    attempts: int = 0
    max_attempts: int = 3
    failure_class: Optional[str] = None
    next_retry_at: Optional[datetime] = None
    exhausted: bool = False


class BotScheduleSpecOut(BaseModel):
    run_time: Optional[str] = None
    user_timezone: Optional[str] = None
    exchange: Optional[str] = None
    exchange_calendar: Optional[str] = None
    exchange_timezone: Optional[str] = None
    timeframe: Optional[str] = None
    effective_activated_at: Optional[datetime] = None
    runtime_days: Optional[int] = None


class BotOperationsOut(BaseModel):
    bot_id: str
    symbol: str
    lifecycle_state: str
    derived_status: str
    operational_condition: str
    schedule: BotScheduleSpecOut
    next_scheduled_check: Optional[str] = None
    last_scheduler_attempt: Optional[datetime] = None
    last_successful_inference: Optional[datetime] = None
    last_successful_inference_session: Optional[str] = None
    last_successful_settlement: Optional[datetime] = None
    last_successful_settlement_session: Optional[str] = None
    last_observed_session_id: Optional[str] = None
    last_processed_session_id: Optional[str] = None
    active_execution_stage: Optional[str] = None
    active_lease: Optional[BotActiveLeaseOut] = None
    retry_state: Optional[BotRetryStateOut] = None
    data_availability_status: str = "unknown"
    most_recent_error: Optional[str] = None
    missed_decisions_count: int = 0
    open_positions_count: int = 0
    pending_entries_count: int = 0
    pause_policy_note: str
    wallet_reconciled: bool = True
    wallet_reconciliation_warning: Optional[str] = None
    model_checksum_prefix: Optional[str] = None
    environment_mode: str = "local_machine_dependent"
    worker_capacity: Dict[str, Any] = Field(default_factory=dict)
    attempts_total: int = 0
    attempts: List[BotExecutionAttemptOut] = Field(default_factory=list)


class FleetOperationsBotItemOut(BaseModel):
    bot_id: str
    name: Optional[str] = None
    symbol: str
    lifecycle_state: str
    derived_status: str
    operational_condition: str
    open_positions_count: int = 0
    pending_entries_count: int = 0
    missed_decisions_count: int = 0
    next_scheduled_check: Optional[str] = None
    last_successful_inference: Optional[datetime] = None
    last_successful_settlement: Optional[datetime] = None
    most_recent_error: Optional[str] = None


class FleetOperationsSummaryOut(BaseModel):
    total_bots: int = 0
    active_healthy: int = 0
    paused: int = 0
    paused_managing_positions: int = 0
    waiting_market_data: int = 0
    waiting_capacity: int = 0
    executing: int = 0
    retrying: int = 0
    blocked: int = 0
    closing_unresolved: int = 0
    closed: int = 0
    environment_mode: str = "local_machine_dependent"
    worker_capacity: Dict[str, Any] = Field(default_factory=dict)
    scheduler: Dict[str, Any] = Field(default_factory=dict)
    bots: List[FleetOperationsBotItemOut] = Field(default_factory=list)
