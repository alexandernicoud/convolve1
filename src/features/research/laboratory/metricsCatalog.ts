/**
 * Inventory of metrics and artefacts actually wired in Convolve APIs (E0).
 * availability: "overview" | "run_detail" | "research_mode" | "partial" | "absent"
 */
export type MetricAvailability = "overview" | "run_detail" | "research_mode" | "partial" | "absent";

export type MetricCatalogEntry = {
  id: string;
  label: string;
  domain: "statistical" | "economic" | "backtest" | "config" | "prediction" | "timeseries" | "visual";
  unitHint?: string;
  /** Where values typically appear today. */
  availability: MetricAvailability;
  /** Association target. */
  associatedWith: "model" | "training_run" | "checkpoint" | "backtest_run" | "analysis_run" | "dataset" | "mixed";
  notes?: string;
};

export const METRICS_CATALOG: MetricCatalogEntry[] = [
  // Statistical (validation / training)
  { id: "accuracy", label: "Training accuracy", domain: "statistical", unitHint: "fraction", availability: "overview", associatedWith: "model" },
  { id: "val_accuracy", label: "Validation accuracy", domain: "statistical", unitHint: "fraction", availability: "overview", associatedWith: "model" },
  { id: "loss", label: "Training loss", domain: "statistical", availability: "overview", associatedWith: "model" },
  { id: "val_loss", label: "Validation loss", domain: "statistical", availability: "overview", associatedWith: "model" },
  { id: "val_precision", label: "Validation precision", domain: "statistical", unitHint: "fraction", availability: "partial", associatedWith: "model", notes: "On ReviewTrainingMetrics when recorded." },
  { id: "val_label_1_recall", label: "Validation label-1 recall", domain: "statistical", unitHint: "fraction", availability: "overview", associatedWith: "model" },
  { id: "val_f1", label: "Validation F1", domain: "statistical", availability: "partial", associatedWith: "model" },
  { id: "val_auc", label: "Validation ROC-AUC", domain: "statistical", availability: "partial", associatedWith: "model", notes: "Field val_auc on training metrics when logged." },
  { id: "val_pr_auc", label: "Validation PR-AUC", domain: "statistical", availability: "partial", associatedWith: "model" },
  { id: "val_balanced_accuracy", label: "Validation balanced accuracy", domain: "statistical", availability: "partial", associatedWith: "model" },
  { id: "prediction_threshold", label: "Prediction threshold", domain: "statistical", availability: "overview", associatedWith: "training_run" },
  { id: "train_samples", label: "Training observations", domain: "statistical", availability: "overview", associatedWith: "training_run" },
  { id: "val_samples", label: "Validation observations", domain: "statistical", availability: "overview", associatedWith: "training_run" },
  { id: "confusion", label: "Confusion counts", domain: "statistical", availability: "run_detail", associatedWith: "training_run", notes: "Session/result panels; not always on overview model card." },
  { id: "class_distribution", label: "Class distribution", domain: "statistical", availability: "partial", associatedWith: "dataset", notes: "Dataset label_distribution / generator stats." },

  // Economic validation (not live trading)
  { id: "val_asv", label: "Annualised Signal Value (ASV)", domain: "economic", availability: "overview", associatedWith: "model", notes: "Checkpoint selection / validation only." },
  { id: "val_vtr", label: "Validation Trading Return (VTR)", domain: "economic", availability: "overview", associatedWith: "model" },
  { id: "val_vtr_total_return", label: "VTR total return", domain: "economic", availability: "run_detail", associatedWith: "training_run" },
  { id: "val_vtr_max_drawdown", label: "VTR max drawdown", domain: "economic", availability: "run_detail", associatedWith: "training_run" },
  { id: "val_vtr_sharpe", label: "VTR Sharpe", domain: "economic", availability: "run_detail", associatedWith: "training_run" },
  { id: "val_vtr_executed_trades", label: "VTR executed trades", domain: "economic", availability: "run_detail", associatedWith: "training_run" },
  { id: "val_vtr_signals_generated", label: "VTR signals generated", domain: "economic", availability: "run_detail", associatedWith: "training_run" },
  { id: "selection_metric", label: "Checkpoint selection metric", domain: "economic", availability: "overview", associatedWith: "training_run" },

  // Backtest
  { id: "return_pct", label: "Net return", domain: "backtest", unitHint: "percent", availability: "overview", associatedWith: "backtest_run" },
  { id: "pnl", label: "Net P&L", domain: "backtest", availability: "overview", associatedWith: "backtest_run" },
  { id: "max_drawdown_pct", label: "Max drawdown", domain: "backtest", unitHint: "percent", availability: "overview", associatedWith: "backtest_run" },
  { id: "sharpe_ratio", label: "Sharpe (daily, annualized hint)", domain: "backtest", availability: "overview", associatedWith: "backtest_run" },
  { id: "profit_factor", label: "Profit factor", domain: "backtest", availability: "overview", associatedWith: "backtest_run" },
  { id: "win_rate", label: "Win rate", domain: "backtest", availability: "overview", associatedWith: "backtest_run" },
  { id: "trades", label: "Trade count", domain: "backtest", availability: "overview", associatedWith: "backtest_run" },
  { id: "buy_hold", label: "Buy-and-hold / benchmark", domain: "backtest", availability: "partial", associatedWith: "backtest_run", notes: "Present on richer backtest payloads / yearly series when recorded." },
  { id: "sortino", label: "Sortino", domain: "backtest", availability: "absent", associatedWith: "backtest_run", notes: "Not a first-class ReviewBacktestPerformance field today." },
  { id: "calmar", label: "Calmar", domain: "backtest", availability: "partial", associatedWith: "backtest_run", notes: "Appears on some bot/backtest summary shapes; not always on review overview." },
  { id: "cls_*", label: "Backtest classification agreement", domain: "backtest", availability: "overview", associatedWith: "backtest_run", notes: "Label agreement — not P&L." },

  // Config
  { id: "architecture", label: "Architecture", domain: "config", availability: "overview", associatedWith: "model" },
  { id: "dataset_id", label: "Training dataset id", domain: "config", availability: "overview", associatedWith: "mixed" },
  { id: "validation_dataset_id", label: "External validation dataset", domain: "config", availability: "overview", associatedWith: "training_run" },
  { id: "take_profit_fraction", label: "Take profit", domain: "config", availability: "overview", associatedWith: "mixed" },
  { id: "stop_loss_fraction", label: "Stop loss", domain: "config", availability: "overview", associatedWith: "mixed" },
  { id: "horizon_bars", label: "Horizon", domain: "config", availability: "overview", associatedWith: "mixed" },
  { id: "timeframe", label: "Timeframe", domain: "config", availability: "overview", associatedWith: "mixed" },
  { id: "learning_rate", label: "Learning rate", domain: "config", availability: "overview", associatedWith: "training_run" },
  { id: "batch_size", label: "Batch size", domain: "config", availability: "overview", associatedWith: "training_run" },
  { id: "epochs", label: "Configured epochs", domain: "config", availability: "overview", associatedWith: "training_run" },
  { id: "random_seed", label: "Random seed", domain: "config", availability: "overview", associatedWith: "training_run" },
  { id: "optimizer", label: "Optimizer", domain: "config", availability: "overview", associatedWith: "training_run" },
  { id: "early_stopping", label: "Early stopping", domain: "config", availability: "run_detail", associatedWith: "training_run" },

  // Predictions / research mode
  { id: "research_checkpoints", label: "Retained research checkpoints", domain: "prediction", availability: "research_mode", associatedWith: "training_run", notes: "/trainer/runs/{id}/research" },
  { id: "research_predictions", label: "Per-epoch prediction artefacts", domain: "prediction", availability: "research_mode", associatedWith: "checkpoint", notes: "Gzip JSON per epoch; not on overview." },
  { id: "observation_identity", label: "Stable observation ids for cross-model match", domain: "prediction", availability: "partial", associatedWith: "mixed", notes: "Requires shared dataset layout + research predictions; not guaranteed historically." },

  // Time series
  { id: "epoch_curves", label: "Per-epoch train/val metrics", domain: "timeseries", availability: "run_detail", associatedWith: "training_run" },
  { id: "equity_curve", label: "Backtest equity curve", domain: "timeseries", availability: "run_detail", associatedWith: "backtest_run" },
  { id: "drawdown_series", label: "Drawdown series", domain: "timeseries", availability: "partial", associatedWith: "backtest_run" },
  { id: "trade_list", label: "Individual trades", domain: "timeseries", availability: "run_detail", associatedWith: "backtest_run" },

  // Visual
  { id: "gradcam", label: "Grad-CAM / attribution maps", domain: "visual", availability: "run_detail", associatedWith: "analysis_run", notes: "Analysis instrument artefacts." },
  { id: "chart_images", label: "Original chart images", domain: "visual", availability: "partial", associatedWith: "dataset", notes: "On demand from dataset store; never via overview." },
];

export function metricsByDomain(domain: MetricCatalogEntry["domain"]): MetricCatalogEntry[] {
  return METRICS_CATALOG.filter((m) => m.domain === domain);
}
