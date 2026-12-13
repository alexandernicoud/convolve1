/**
 * Single source of truth for API base URL (browser bundle).
 *
 * **Resolution:** `import.meta.env.VITE_API_BASE_URL` (Vite) when set and non-empty; otherwise `''`.
 * With an empty base, requests use same-origin relative paths (`/api/...`, `/trainer/...`, …).
 *
 * **Local dev:** leave `VITE_API_BASE_URL` unset → `npm run dev:frontend` + Vite `server.proxy` forwards
 * to the backend (LAN-safe; no hardcoded `127.0.0.1` in client code).
 *
 * **Production (API on another host):** set `VITE_API_BASE_URL=https://api.example.com` at build time.
 *
 * Do not use `process.env` in client code; Vite only exposes `VITE_*` via `import.meta.env`.
 * @see https://vitejs.dev/guide/env-and-mode.html
 */
import type { ChartEstimate } from "@/features/generator/plan";
import { isRunStartPath } from "@/features/credits/model";
import { captureSession, linkSessionAbort, sessionOwns, StaleSessionError } from "@/session/lifecycle";

function resolveApiBase(): string {
  const raw = import.meta.env.VITE_API_BASE_URL as string | undefined;
  if (raw == null || String(raw).trim() === '') {
    return '';
  }
  return String(raw).trim().replace(/\/+$/, '');
}

/** Resolved API origin, no trailing slash. Same as empty string when using same-origin / proxy. */
export const API_BASE = resolveApiBase();

/** Build request URL: `API_BASE` + path (`path` should start with `/`). */
export function apiUrl(path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${p}`;
}

function networkErrorMessage(cause: unknown, url: string): Error {
  if (!import.meta.env?.DEV) return new Error("Cannot reach the Convolve server. Check your connection and try again.");
  const base = `Cannot reach API (${url}).`;
  const hint =
    API_BASE === ''
      ? ' In dev, use `npm run dev:frontend` (Vite proxies backend routes). If the API is on another host, set VITE_API_BASE_URL in `.env`.'
      : ' Check VITE_API_BASE_URL, use https→https (or http→http), and ensure CORS allows this origin.';
  if (cause instanceof TypeError && String(cause.message).includes('fetch')) {
    return new Error(`${base}${hint} (${cause.message})`);
  }
  if (cause instanceof Error) {
    return new Error(`${base} ${cause.message}${hint}`);
  }
  return new Error(`${base}${hint}`);
}

/**
 * Low-level `fetch` with `apiUrl` + consistent network error handling.
 * Prefer `apiRequest` / `apiFormRequest` for JSON; use this for blobs, HEAD, or manual status checks.
 */
export async function fetchApi(path: string, init?: RequestInit): Promise<Response> {
  const url = apiUrl(path);
  const stamp = captureSession();
  let dispose = () => {};
  try {
    const headers = new Headers(init?.headers);
    const { getAccessToken } = await import("@/lib/supabase");
    const token = await getAccessToken();
    const tracked = Boolean(token);
    if (tracked && !sessionOwns(stamp)) throw new StaleSessionError();
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    const method = (init?.method ?? "GET").toUpperCase();
    // A started research job keeps running after sign-out. The response is still discarded.
    const preserveJob = method === "POST" && isRunStartPath(path);
    let signal = init?.signal;
    if (tracked && !preserveJob) {
      const linked = linkSessionAbort(init?.signal, stamp);
      dispose = linked.dispose;
      signal = linked.signal;
    }
    if (method === "POST") {
      const { takeRunStartHeaders } = await import("@/state/creditsStore");
      for (const [k, v] of Object.entries(takeRunStartHeaders(path))) headers.set(k, v);
    }
    const res = await fetch(url, { ...init, headers, signal });
    if (tracked && !sessionOwns(stamp)) throw new StaleSessionError();
    if (res.status === 402) announceInsufficientCredits(res.clone());
    else if (res.status === 403 || res.status === 409 || res.status === 451) announceBillingBlock(res.clone());
    if (RUN_REFUSAL_STATUSES.has(res.status) && method === "POST" && isRunStartPath(path)) {
      announceRunRefused(res.clone());
    }
    return res;
  } catch (e) {
    if (e instanceof StaleSessionError) throw e;
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw networkErrorMessage(e, url);
  } finally {
    dispose();
  }
}

export { StaleSessionError };

export const INSUFFICIENT_CREDITS_EVENT = "convolve:insufficient-credits";
export const BILLING_BLOCK_EVENT = "convolve:billing-block";
/** A run start refused for beta limits, capacity, a duplicate or the required questionnaire. */
export const RUN_REFUSED_EVENT = "convolve:run-refused";

const RUN_REFUSAL_STATUSES = new Set([403, 409, 422, 429, 503]);

function announceRunRefused(res: Response) {
  void res
    .json()
    .catch(() => ({}))
    .then((body: { detail?: unknown }) => {
      if (typeof window === "undefined") return;
      window.dispatchEvent(new CustomEvent(RUN_REFUSED_EVENT, { detail: { status: res.status, detail: body?.detail ?? null } }));
    });
}

const BILLING_BLOCK_CODES = new Set(["subscription_required", "feature_locked", "quota_exceeded", "country_restricted"]);

function announceBillingBlock(res: Response) {
  void res
    .json()
    .then((body: { detail?: { code?: unknown } }) => {
      if (typeof window === "undefined") return;
      const code = body?.detail && typeof body.detail === "object" ? body.detail.code : null;
      // Checkout surfaces its own country message inline; everything else opens the access dialog.
      if (typeof code === "string" && BILLING_BLOCK_CODES.has(code) && !res.url.includes("/api/billing/")) {
        window.dispatchEvent(new CustomEvent(BILLING_BLOCK_EVENT, { detail: body.detail }));
      }
    })
    .catch(() => undefined);
}

function announceInsufficientCredits(res: Response) {
  void res
    .json()
    .then((body: { detail?: unknown }) => {
      if (typeof window === "undefined") return;
      window.dispatchEvent(new CustomEvent(INSUFFICIENT_CREDITS_EVENT, { detail: body?.detail ?? null }));
    })
    .catch(() => undefined);
}

export async function apiFetch(path: string, options?: RequestInit) {
  const res = await fetchApi(path, options);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(formatHttpErrorBody(res.status, text) || res.statusText);
  }
  return res.json();
}

export interface RunRequest {
  symbol: string;
  start: string;
  end: string;
  /** Daily only. The engine rejects 1wk and 1mo. */
  timeframe?: string;
  tp_min_pct?: number;
  tp_max_pct?: number;
  sl_min_pct?: number;
  sl_max_pct?: number;
  horizon_min?: number;
  horizon_max?: number;
  min_trades?: number;
  grid_tp_steps?: number;
  grid_sl_steps?: number;
  fee_rate_pct?: number;
  objective?: string;
  /** Last day of the research period; later bars are evaluated separately and never rank candidates. */
  selection_end?: string;
}

export interface RunResponse {
  run_id: string;
}

export interface ProgressResponse {
  phase: string;
  percent: number;
  elapsed_s?: number | null;
  step: number | null;
  total_steps: number | null;
  error_message?: string;
  /** Cells the grid simulated. Eligibility is separate and arrives with the finished run. */
  simulated?: number | null;
  finite_scored?: number | null;
  eligible?: number | null;
}

export interface ArtifactsResponse {
  artifacts: string[];
}

export interface TrainingChartGeneratorConfig {
  symbols: string;
  chartsPerLabel: number;
  useCandles: boolean;
  timeframe: '1d' | '1wk' | '1mo';
  timespanUnit: string;
  timespanCount: number;
  horizonBars: number;
  takeProfitFraction: number;
  stopLossFraction: number;
  imageDimension: number;
  endOffset: number;
  /**
   * How to handle the natural label imbalance (label 1 is usually rarer):
   *  - `match_minority`: trim the majority class down to the minority count (balanced 50/50)
   *  - `keep_all`: keep every generated chart (more images, imbalanced)
   */
  balanceMode?: 'match_minority' | 'keep_all';
  /** Saved for results UI only */
  volumeMode?: string | null;
  referenceEndIso?: string | null;
  trainingStartIso?: string | null;
  datasetName?: string | null;
  /** Fixed training period: continue past the training start until the target is met. */
  extendHistory?: boolean;
  sourceOptimizer?: Record<string, unknown> | null;
}

export interface ChartPreviewRequest {
  symbols: string;
  useCandles: boolean;
  timeframe: '1d' | '1wk' | '1mo';
  timespanUnit: string;
  timespanCount: number;
  horizonBars: number;
  takeProfitFraction: number;
  stopLossFraction: number;
  /** Square PNG size — must match generation `imageDimension`. */
  imageDimension: number;
  volumeMode?: string | null;
  trainingStartIso?: string | null;
  referenceEndIso?: string | null;
}

export interface ChartPreviewResult {
  ok: boolean;
  message?: string;
  symbol?: string;
  timeframe?: string;
  image?: string; // data:image/png;base64,...
  window_start?: string;
  window_end?: string;
  horizon_bars?: number;
  horizon_end?: string;
  entry_price?: number | null;
  tp_price?: number | null;
  sl_price?: number | null;
  take_profit_pct?: number;
  stop_loss_pct?: number;
  label?: 0 | 1 | null;
  hit?: 'TP' | 'SL' | null;
  hit_date?: string | null;
}

export interface DatasetStats {
  total_charts?: number;
  symbols_count?: number;
  timeframe?: string;
  chart_type?: string;
  label_counts?: Record<string, number>;
  charts_per_label_requested?: number;
  balance_mode?: string;
  balanced?: boolean;
  removed_for_balance?: number;
  requested_total?: number;
  /** Per-run counts from the generation report (runs created after it existed). */
  breakdown?: {
    raw_bars: number;
    decision_bars: number;
    valid_windows: number;
    incomplete_horizon: number;
    invalid_windows: number;
    label1_found: number;
    label0_found: number;
    removed_for_balance: number;
    render_failed?: number;
    final_total: number;
    fulfilled: boolean;
    limit: { code: string; message: string } | null;
  };
}

export interface TrainerRunRequest {
  use_standard_config: boolean;
  folder_name?: string;
  dataset_id?: string;
  model_name: string;
  image_height?: number;
  image_width?: number;
  batch_size?: number;
  epochs?: number;
  val_split?: number;
  random_seed?: number;
  /** Chart-generator run the dataset came from (enables model→training metadata linkage). */
  generator_run_id?: string;
  /** Omitted: the original network (convolve-cnn-v1). Others are experimental profiles. */
  architecture?: string;
  /** Omitted: chronological for new runs (the server records trainer_protocol 2). */
  validation_method?: ValidationMethod;
  embargo_days?: number;
  /** Only offered when the server has a GPU pool (see TrainerCatalog.accelerators). */
  accelerator?: 'cpu' | 'gpu';
  /** Trainer 2.0 options; omitted keys use the server defaults (TrainerOptionsSchema). */
  test_fraction?: number;
  evaluate_test?: boolean;
  purge_chart_windows?: boolean;
  embargo_bars?: number;
  label_horizon_bars?: number;
  label_timeframe?: '1d' | '1wk' | '1mo';
  /** internal (default) or external_dataset for a separate chronological validation stream. */
  validation_source?: ValidationSource;
  validation_dataset_id?: string;
  optimizer?: OptimizerSettings;
  lr_schedule?: ScheduleSettings;
  regularization?: { dropout?: number | null; l2?: number };
  early_stopping?: { enabled?: boolean; patience?: number; min_delta?: number; monitor?: SelectionMetric | string };
  training_methodology?: 'ml' | 'economic';
  research_retention?: 'standard' | 'research_efficient' | 'research_full';
  research_criteria?: SelectionMetric[];
  selection_metric?: SelectionMetric;
  prediction_threshold?: number;
  /** Transaction costs for ASV/VTR (Backtester-compatible % per side). */
  economic_costs?: { commission_pct?: number; slippage_pct?: number };
  /** VTR portfolio execution settings (Backtester SimConfig fields). */
  execution?: {
    starting_capital?: number;
    position_size_pct?: number;
    max_exposure_pct?: number;
    max_concurrent_positions?: number;
    max_trades_per_day?: number | null;
    drawdown_halt_pct?: number | null;
  };
  class_weighting?: 'none' | 'balanced';
  augmentation?: string[];
  transfer?: { mode: TransferMode; trainable_layers?: number };
  /** Improve-model experiment; the server verifies it and stores its own record. */
  experiment?: {
    parent_run_id: string;
    preset?: string | null;
    origin?: string | null;
    changed?: string[];
    /** Original model of the improvement session; the server resolves it when omitted. */
    anchor_run_id?: string | null;
    variant_key?: string | null;
    replicate?: number;
  };
  /** Phase 4 research workspace folder id (experiment_folders). */
  experiment_folder_id?: string;
}

export type ValidationMethod = 'random' | 'chronological';
export type ValidationSource = 'internal' | 'external_dataset';
export type SelectionMetric =
  | 'val_loss'
  | 'val_balanced_accuracy'
  | 'val_auc'
  | 'val_pr_auc'
  | 'val_accuracy'
  | 'val_precision'
  | 'val_f1'
  | 'val_asv'
  | 'val_vtr';
export type TransferMode = 'scratch' | 'frozen' | 'fine_tune';
export type OptimizerSettings = {
  name: 'adam' | 'adamw' | 'sgd';
  learning_rate?: number;
  weight_decay?: number;
  momentum?: number;
  nesterov?: boolean;
  clipnorm?: number | null;
};
export type ScheduleSettings = {
  name: 'constant' | 'reduce_on_plateau' | 'cosine' | 'warmup_cosine';
  factor?: number;
  patience?: number;
  min_learning_rate?: number;
  alpha?: number;
  warmup_epochs?: number;
  /** Reduce-on-plateau only; independent of checkpoint selection. */
  monitor?: SelectionMetric | string;
};

export interface TrainerArchitecture {
  id: string;
  label: string;
  description: string;
  experimental: boolean;
  /** False: trainable (Improve comparisons) but not offered in the Trainer's picker. */
  listed?: boolean;
  default: boolean;
  parameters_224: number;
  forward_gflops_224: number;
  family?: 'sequential' | 'builder';
  status_note?: string | null;
  supports_transfer?: boolean;
  min_input?: number;
  default_dropout?: number | null;
  gradcam_layer?: string | null;
  stages?: string[];
}

export interface TrainerAugmentation {
  id: string;
  allowed: boolean;
  label: string;
  detail: string;
}

export interface TrainerOptionsSchema {
  protocol: number;
  training_objective?: string;
  optimizers: Record<OptimizerSettings['name'], Record<string, number | boolean | null>>;
  lr_schedules: Record<ScheduleSettings['name'], Record<string, number | string>>;
  selection_metrics: SelectionMetric[];
  selection_directions?: Record<string, 'min' | 'max'>;
  monitor_metrics?: SelectionMetric[];
  threshold_dependent_metrics?: string[];
  class_weighting: Array<'none' | 'balanced'>;
  augmentations: TrainerAugmentation[];
  transfer_modes: TransferMode[];
  early_stopping: { patience: number; min_delta: number; monitor?: SelectionMetric };
  prediction_threshold?: number;
}

export interface TrainerCatalog {
  architectures: TrainerArchitecture[];
  accelerators: Array<'cpu' | 'gpu'>;
  options?: TrainerOptionsSchema;
}

export interface SplitPreviewRequest {
  dataset_id: string;
  generator_run_id?: string;
  validation_method?: ValidationMethod;
  validation_source?: ValidationSource;
  validation_dataset_id?: string;
  val_split?: number;
  test_fraction?: number;
  random_seed?: number;
  purge_chart_windows?: boolean;
  embargo_bars?: number;
  label_horizon_bars?: number;
  label_timeframe?: string;
}

export interface DatasetCompatibilitySummary {
  compatible?: boolean;
  reason?: string;
  mismatches?: { field: string; train: unknown; validation: unknown; issue: string }[];
  warnings?: string[];
  symbol_universe?: { train_only: string[]; validation_only: string[]; shared: string[] };
  natural_stream?: {
    status?: string;
    verified?: boolean;
    reason?: string;
    blockers?: string[];
    findings?: string[];
  };
  economic_readiness?: {
    statistical_validation?: boolean;
    asv?: { compatible?: boolean; reason?: string; has_gross_returns?: boolean };
    vtr?: { compatible?: boolean; reason?: string; has_ohlcv?: boolean; market_data_missing?: string[] };
  };
  train?: {
    decision_period?: [string, string] | null;
    symbols?: string[];
    label_counts?: Record<string, number>;
    n_sample_records?: number;
    missing_metadata?: string[];
    config_sha256?: string;
  };
  validation?: {
    decision_period?: [string, string] | null;
    symbols?: string[];
    label_counts?: Record<string, number>;
    n_sample_records?: number;
    missing_metadata?: string[];
    config_sha256?: string;
    natural_stream?: DatasetCompatibilitySummary['natural_stream'];
    economic_readiness?: DatasetCompatibilitySummary['economic_readiness'];
  };
}

export interface SplitPartition {
  samples: number;
  label_counts: Record<string, number>;
  period: [string, string] | null;
  decision_period: [string, string] | null;
  symbols: string[];
  ids_sha256: string;
}

/** runners/data_split.py SplitPlan.summary() */
export interface SplitSummary {
  split_version: number;
  method: ValidationMethod | 'external_chronological' | string;
  partitions: Partial<Record<'train' | 'val' | 'test', SplitPartition>>;
  boundaries: { val_start?: string | null; test_start?: string | null; train_end?: string | null; val_end?: string | null };
  excluded_total: number;
  excluded_by_reason: Record<string, number>;
  label_purge: 'applied' | 'unverified' | 'not_applicable';
  metadata_sources: Record<string, number> | { train?: Record<string, number>; validation?: Record<string, number> };
  settings: Record<string, unknown>;
  warnings: string[];
  manifest_sha256: string;
}

export interface SplitPreviewResponse {
  ok: boolean;
  plan?: SplitSummary;
  error?: string;
  label_window: { label_horizon_bars?: number; label_timeframe?: string; label_horizon_source: 'user' | 'generator_config' | null };
  validation_source?: ValidationSource;
  validation_dataset_id?: string;
  compatibility?: DatasetCompatibilitySummary;
  external_validation?: {
    purged_total?: number;
    train_decision_period?: [string, string];
    val_decision_period?: [string, string];
    natural_stream?: DatasetCompatibilitySummary['natural_stream'];
    economic_readiness?: DatasetCompatibilitySummary['economic_readiness'];
    not_independent_test?: boolean;
    not_independent_test_note?: string;
  };
}

/** runners/eval_metrics.py binary_metrics() */
export interface PartitionMetrics {
  n: number;
  status?: 'reserved_not_evaluated' | 'evaluated_once_at_end';
  threshold?: number;
  label_counts?: Record<string, number>;
  predicted_counts?: Record<string, number>;
  confusion_matrix?: { labels: number[]; rows_true_cols_pred: number[][] };
  accuracy?: number;
  balanced_accuracy?: number | null;
  precision?: number | null;
  recall?: number | null;
  f1?: number | null;
  macro_f1?: number | null;
  roc_auc?: number | null;
  pr_auc?: number | null;
  pr_auc_no_skill?: number;
  log_loss?: number;
  brier?: number;
  mean_probability?: number;
  probability_histogram?: { edges: number[]; label_0: number[]; label_1: number[] };
  undefined?: Record<string, string>;
  baseline?: {
    source?: string;
    majority_label?: number;
    tie?: boolean;
    accuracy?: number;
    balanced_accuracy?: number | null;
    prior_label_1?: number;
    log_loss?: number;
    brier?: number;
  };
}

export interface RunEvaluation {
  validation?: PartitionMetrics;
  test?: PartitionMetrics;
  threshold_note?: string;
  selection_metric?: string;
  [key: string]: unknown;
}

export interface TrainerQueueStatus {
  /** 1 = next to start. Counts only runs that would start before this one. */
  position: number;
  waiting_for: 'user' | 'global' | 'gpu' | 'capacity';
  accelerator?: 'cpu' | 'gpu';
}

/** One row from `backend/runs/.../history.json` (per epoch). Older runs may omit label_1_recall fields. */
export interface TrainerHistoryEpoch {
  epoch: number;
  epochs?: number;
  loss?: number;
  accuracy?: number;
  val_loss?: number;
  val_accuracy?: number;
  label_1_recall?: number;
  val_label_1_recall?: number;
  /** Same as val_label_1_recall for binary models (accuracy on true positives). */
  val_label_1_accuracy?: number;
  timestamp?: number;
}

export interface TrainerProgressResponse {
  status: string;
  progress: {
    phase: string;
    percent: number;
    message?: string;
    epoch?: number;
    epochs?: number;
    loss?: number;
    accuracy?: number;
    val_loss?: number;
    val_accuracy?: number;
  };
  last_metrics?: {
    epoch?: number;
    epochs?: number;
    loss?: number;
    accuracy?: number;
    val_loss?: number;
    val_accuracy?: number;
  };
  history_preview?: Array<{
    epoch: number;
    loss: number;
    accuracy: number;
    val_loss?: number;
    val_accuracy?: number;
  }>;
  /** Optional server log tail when backend exposes it (ignored if absent). */
  log_lines?: string[];
  /** Optional server-computed timing (ignored if absent). */
  telemetry?: {
    wall_elapsed_seconds?: number;
    elapsed_train_seconds?: number;
    completed_epochs?: number;
    planned_epochs?: number;
    avg_epoch_seconds?: number;
    estimated_remaining_seconds?: number | null;
  };
  error_message?: string;
  /** Durable session view (identity, dataset, config, timing, full history). */
  session?: TrainingSession;
}

export type TrainingStage =
  | "queued"
  | "preparing"
  | "initializing"
  | "training"
  | "saving"
  | "completed"
  | "failed"
  | "cancelled";

export interface TrainingEpoch {
  epoch: number;
  epochs?: number;
  loss: number | null;
  accuracy: number | null;
  val_loss: number | null;
  val_accuracy: number | null;
  label_1_recall?: number | null;
  val_label_1_recall?: number | null;
  timestamp?: number;
  /** Trainer protocol 2 only. */
  val_auc?: number | null;
  val_pr_auc?: number | null;
  val_balanced_accuracy?: number | null;
  val_precision?: number | null;
  val_recall?: number | null;
  val_f1?: number | null;
  val_tp?: number | null;
  val_tn?: number | null;
  val_fp?: number | null;
  val_fn?: number | null;
  val_positive_predictions?: number | null;
  val_positive_rate?: number | null;
  learning_rate?: number | null;
  /** ASV (Phase 3) when economic validation is available. */
  val_asv?: number | null;
  val_asv_gross?: number | null;
  val_signal_return_gross?: number | null;
  val_signal_return_net?: number | null;
  val_signal_costs?: number | null;
  val_positive_signals?: number | null;
  val_econ_positive_signals?: number | null;
  val_econ_negative_signals?: number | null;
  val_econ_breakeven_signals?: number | null;
  val_signal_tp?: number | null;
  val_signal_sl?: number | null;
  val_signal_timeout?: number | null;
  val_asf?: number | null;
  val_nse?: number | null;
  val_incremental_asv?: number | null;
  /** VTR (Phase 4) when portfolio simulation is enabled for the run. */
  val_vtr?: number | null;
  val_vtr_total_return?: number | null;
  val_vtr_initial_equity?: number | null;
  val_vtr_final_equity?: number | null;
  val_vtr_executed_trades?: number | null;
  val_vtr_winning_trades?: number | null;
  val_vtr_losing_trades?: number | null;
  val_vtr_breakeven_trades?: number | null;
  val_vtr_expired_trades?: number | null;
  val_vtr_avg_trade_return?: number | null;
  val_vtr_profit_factor?: number | null;
  val_vtr_max_drawdown?: number | null;
  val_vtr_sharpe?: number | null;
  val_vtr_avg_exposure?: number | null;
  val_vtr_signals_generated?: number | null;
  val_vtr_signals_skipped?: number | null;
  val_incremental_vtr?: number | null;
}

export interface TrainingArchitectureLayer {
  name: string;
  shape: number[] | null;
  params: number;
  activation?: string;
  type?: string;
  trainable?: boolean;
}

export type TrainingTimingPhase =
  | "waiting_for_machine"
  | "dataset_download"
  | "framework_start"
  | "data_preparation"
  | "model_build"
  | "first_batch"
  | "training"
  | "validation"
  | "model_save"
  | "upload";

export interface TrainingTimings {
  phases: { key: TrainingTimingPhase | string; seconds: number }[];
  measured_seconds: number;
  epochs_measured?: number;
  epoch_seconds_median?: number | null;
  train_images_per_second?: number | null;
  cpu_count?: number | null;
  cpu_utilization?: number | null;
  peak_rss_mb?: number | null;
  model_file_mb?: number | null;
}

export interface TrainingSession {
  run_id: string;
  stage: TrainingStage | string;
  model_name?: string | null;
  dataset: {
    id?: string;
    name?: string;
    image_count?: number;
    label_distribution?: Record<string, number>;
    generator_run_id?: string;
    market?: Record<string, unknown> & { symbols?: string[] | string; timeframe?: string };
  };
  config: {
    use_standard_config: boolean;
    image_size?: number[];
    batch_size?: number;
    epochs?: number;
    val_split?: number;
    random_seed?: number;
    architecture?: string;
    validation_method?: ValidationMethod;
    input_pipeline?: string;
    /** 1 = runs before Trainer 2.0 (random split, Keras defaults); 2 = Trainer 2.0. */
    trainer_protocol?: number;
    test_fraction?: number;
    evaluate_test?: boolean;
    label_horizon_bars?: number;
    label_timeframe?: string;
    label_horizon_source?: 'user' | 'generator_config' | null;
  };
  architecture?: {
    id?: string;
    family: string;
    layers: TrainingArchitectureLayer[] | null;
    stages?: string[];
    total_params: number | null;
    loss: string;
    /** Protocol 1: a description string. Protocol 2: the recorded settings. */
    optimizer?: string | OptimizerSettings;
    lr_schedule?: ScheduleSettings;
    regularization?: { dropout?: number | null; l2?: number };
    early_stopping?: { monitor: string; patience: number; restore_best_weights: boolean; min_delta?: number; enabled?: boolean };
  } | null;
  trainer_protocol?: number;
  /** Resolved Trainer 2.0 options (null for older runs). */
  options?: Record<string, unknown> & {
    optimizer?: OptimizerSettings;
    lr_schedule?: ScheduleSettings;
    selection_metric?: SelectionMetric;
    class_weighting?: string;
    augmentation?: string[];
    transfer?: { mode: TransferMode; trainable_layers?: number };
    regularization?: { dropout?: number | null; l2?: number };
    early_stopping?: { enabled: boolean; patience: number; min_delta: number; monitor?: string };
    prediction_threshold?: number;
    training_objective?: string;
    training_methodology?: 'ml' | 'economic';
    selection_direction?: 'min' | 'max';
    test_fraction?: number;
    evaluate_test?: boolean;
    deterministic_ops?: boolean;
    purge_chart_windows?: boolean;
    embargo_bars?: number;
    validation_method?: ValidationMethod;
    validation_source?: ValidationSource;
    validation_dataset_id?: string;
    research_retention?: 'standard' | 'research_efficient' | 'research_full';
    research_criteria?: SelectionMetric[];
    economic_costs?: { commission_pct?: number; slippage_pct?: number };
    execution?: {
      starting_capital?: number;
      position_size_pct?: number;
      max_exposure_pct?: number;
      max_concurrent_positions?: number;
      max_trades_per_day?: number | null;
    };
  } | null;
  experiment?: ExperimentRecord | null;
  training_methodology?: 'ml' | 'economic';
  selection_metric?: { name: string; mode: 'min' | 'max' };
  /** Phase 6 Scientific Research Mode summary (absent for Standard retention / older runs). */
  research?: {
    enabled?: boolean;
    retention?: 'standard' | 'research_efficient' | 'research_full';
    primary_metric?: string;
    criteria?: string[];
    selections?: Record<
      string,
      {
        status?: string;
        metric?: string;
        direction?: string;
        epoch?: number | null;
        value?: number | null;
        primary?: boolean;
        reason?: string;
        zero_signal_checkpoint?: boolean;
        zero_trade_checkpoint?: boolean;
        val_positive_signals?: number | null;
        val_vtr_executed_trades?: number | null;
        economic_value?: string;
      }
    >;
    checkpoints?: Record<
      string,
      {
        epoch?: number;
        status?: string;
        bytes?: number | null;
        sha256?: string | null;
        referenced_by?: string[];
        weight_format?: string;
        weight_format_version?: string;
      }
    >;
    predictions_epochs?: number[];
    n_weight_artifacts?: number;
    architecture?: Record<string, unknown>;
    manifest_sha256?: string | null;
    index_version?: number;
  } | null;
  checkpoint_selection?: {
    status?: string;
    metric?: string;
    direction?: string;
    epoch?: number | null;
    value?: number | null;
    reason?: string;
    fallback_weights?: boolean;
    fallback_epoch?: number | null;
    fallback_reason?: string;
    economic_value?: string;
    economic_note?: string;
    zero_signal_checkpoint?: boolean;
    zero_trade_checkpoint?: boolean;
    val_positive_signals?: number | null;
    val_vtr_executed_trades?: number | null;
  } | null;
  prediction_threshold?: number | null;
  train_samples?: number | null;
  val_samples?: number | null;
  test_samples?: number | null;
  train_label_counts?: Record<string, number> | null;
  val_label_counts?: Record<string, number> | null;
  test_label_counts?: Record<string, number> | null;
  split?: SplitSummary | null;
  evaluation?: RunEvaluation | null;
  stopping?: { reason: 'early_stopping' | 'max_epochs' | string; detail?: string; monitor?: string; mode?: string; early_stopping_enabled?: boolean } | null;
  model?: {
    architecture?: string;
    family?: string;
    parameters?: number;
    trainable_parameters?: number;
    forward_gflops?: number;
    layer_count?: number;
    gradcam_layer?: string | null;
    pretrained_weights?: Record<string, unknown> | null;
  } | null;
  reproducibility?: {
    random_seed?: number;
    seeded?: string[];
    op_determinism?: boolean;
    sample_order?: string;
    split_manifest?: string;
    environment?: Record<string, unknown>;
    weights_sha256?: string;
  } | null;
  epochs_total?: number | null;
  epochs_completed: number;
  history: TrainingEpoch[];
  best_epoch?: number | null;
  best_metrics?: TrainingEpoch | null;
  mean_epoch_seconds?: number | null;
  started_at?: number | null;
  updated_at?: number | null;
  finished_at?: number | null;
  error?: string | null;
  worker_active?: boolean | null;
  /** Measured wall time per phase (absent for runs recorded before timings existed). */
  timings?: TrainingTimings | null;
  /** Position inside the epoch that is currently running; null between reports. */
  live_epoch?: {
    epoch_in_progress?: number | null;
    epochs?: number | null;
    batch?: number | null;
    batches?: number | null;
    images_per_second?: number | null;
    elapsed_seconds?: number | null;
    /** Set while the epoch's validation images are being scored. */
    validating?: boolean | null;
  } | null;
  summary?: {
    epochs_configured?: number;
    epochs_trained?: number;
    stopped_early?: boolean;
    best_epoch?: number | null;
    saved_weights_epoch?: number | null;
    saved_weights_metrics?: TrainingEpoch;
    saved_weights_inferred?: boolean;
    saved_weights_are_fallback?: boolean;
    summary_version?: number;
    completed_at?: number;
  };
  /** Set while the run waits for a training machine (cloud training only). */
  queue?: TrainerQueueStatus | null;
  /** Failed or cancelled cloud run with a checkpoint: "Resume" continues after this epoch. */
  resumable_from_epoch?: number | null;
  /** approximate | exact — server states resumed trajectories are not claimed identical when approximate. */
  continuation_mode?: string | null;
  /** True when the run failed/was interrupted without a usable recovery checkpoint (restart-based retry only). */
  retry_only?: boolean | null;
  /** What the trainer actually used (architecture, split, device, resume). */
  training_setup?: {
    architecture?: string;
    validation_method?: ValidationMethod;
    embargo_days?: number;
    input_pipeline?: string;
    precision?: string;
    device?: string;
    resumed_from_epoch?: number;
    resume_exact?: boolean;
    train_period?: string[];
    val_period?: string[];
    purged_overlapping_train_samples?: number;
  } | null;
}

export interface AnalysisResponse {
  analysis_id: string;
}

/** CNN analysis manifest row (mirrors backend analysis_manifest.json artifacts). */
export interface AnalysisArtifactEntry {
  id: string;
  type: string;
  render_mode: string;
  title: string;
  subtitle: string;
  tags: string[];
  layer_name?: string;
  json_file?: string;
  png_file?: string;
  legacy_compatibility?: string[];
}

export interface AnalysisStatusResponse {
  status: string;
  progress: {
    phase: string;
    percent: number;
    message?: string;
  };
  generated_files?: string[];
  /** Matrix / bundle JSON files for native dashboard rendering */
  generated_json_files?: string[];
  manifest_file?: string | null;
  artifact_metadata?: AnalysisArtifactEntry[] | null;
  error_message?: string | null;
}

export interface BacktesterStartRequest {
  model_path?: string;
  model_id?: string;
  dataset_id?: string;
  chart_folder?: string;
  sample_size: string | number;
  confidence_threshold: number;
  tp_pct: number;
  sl_pct: number;
  img_size: number;
  // Trading parameters
  starting_capital?: number;
  position_size_pct?: number;
  commission_pct?: number;
  slippage_pct?: number;
  // Risk management
  max_drawdown_pct?: number;
  max_trades_per_day?: number;
}

// New real-time backtester API
/** Prefer model_id from POST /models/upload; model_path is resolved server-side (legacy). */
export interface BacktestRunRequest {
  model_path?: string;
  model_id?: string;
  /** Internal trained model: the trainer run that produced it (no upload needed). */
  trainer_run_id?: string;
  /** Materialise / use a research checkpoint epoch from the trainer run. */
  research_epoch?: number;
  research_criterion?: SelectionMetric | string;
  dataset_path: string;
  sample_size: string | number;
  confidence_threshold: number;
  /** v1 only. v2 exits always follow the dataset's stored label definition. */
  tp_pct?: number;
  sl_pct?: number;
  img_size: number;
  starting_capital: number;
  position_size_pct: number;
  commission_pct: number;
  slippage_pct: number;
  max_drawdown_pct: number;
  max_trades_per_day?: number;
  engine?: "auto" | "v1" | "v2";
  threshold_mode?: "fixed" | "validation";
  max_exposure_pct?: number;
  max_concurrent_positions?: number;
  embargo_bars?: number;
  /** Phase 4 research workspace folder id. */
  experiment_folder_id?: string;
}

export interface BacktestStatusResponse {
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  progress: number; // 0.0 to 1.0
  message: string;
  log_tail: string;
  result_ready: boolean;
  engine?: "v1" | "v2";
  methodology?: { id: string; version: number; label: string };
  terminal?: boolean;
}

export interface BacktestDatasetCapabilities {
  dataset_id: string;
  engine: "v1" | "v2";
  reason: string | null;
  label_definition: { horizon_bars: number | null; tp_frac: number | null; sl_frac: number | null; timeframe: string | null } | null;
  n_samples?: number;
  symbols?: string[];
  benchmark_symbols?: string[];
  price_adjustment?: string;
  /** Sample symbols whose stored bars are absent: the dataset cannot be simulated. */
  market_data_missing?: string[];
}

export interface BacktestResultResponse {
  kpis: Record<string, any>;
  charts: Record<string, string>;
  trades: Array<Record<string, any>>;
  summary: Record<string, any>;
  config?: Record<string, any>;
  timestamp?: string;
  /** Full timeline incl. predicted_label 0 / NO_TRADE (required for ledger when present in JSON). */
  chart_events?: Array<Record<string, any>>;
  series?: Record<string, any>;
  benchmark?: Record<string, any>;
  classification_metrics?: Record<string, any> | null;
}

export interface BacktesterStatusResponse {
  status: string;
  progress: number;
  stage: string;
  message: string;
  live_metrics?: Record<string, any>;
}

export interface BacktesterResultResponse {
  kpis: Record<string, any>;
  charts: Record<string, string>;
  download_zip_url: string;
  csv_urls?: Record<string, string>;
  summary_url?: string;
}

export interface GlobalRun {
  id: string;
  tool: string;
  status: string;
  progress: number;
  stage: string;
  message: string;
  created_at: number;
  updated_at: number;
  route?: string;
  parent_run_id?: string | null;
  trainer_run_id?: string | null;
  analysis_id?: string | null;
  download_zip_url?: string | null;
  /** User-facing name; immutable id stays ``id``. */
  display_name?: string | null;
  auto_name?: string | null;
}

export interface RunsState {
  runsById: Record<string, GlobalRun>;
  activeRunIds: string[];
  isPolling: boolean;
}

export interface RunsStore extends RunsState {
  refreshActiveRuns: () => Promise<void>;
  refreshRun: (runId: string) => Promise<void>;
  registerRun: (run: Omit<GlobalRun, 'created_at' | 'updated_at'>) => void;
  getRunRoute: (run: GlobalRun) => string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public refusal: string | null = null) {
    super(message);
    this.name = 'ApiError';
  }
}

const extractFilename = (disposition: string | null, fallback: string) => {
  if (!disposition) return fallback;
  const match = /filename\*?=(?:UTF-8''|")?([^";]+)"?/i.exec(disposition);
  if (match && match[1]) {
    return decodeURIComponent(match[1]);
  }
  return fallback;
};

/** Authenticated blob download (anchor tags cannot send Authorization). */
export async function downloadApiFile(endpoint: string, fallbackFilename: string): Promise<void> {
  return downloadFile(endpoint, fallbackFilename);
}

async function downloadFile(endpoint: string, fallbackFilename: string): Promise<void> {
  const response = await fetchApi(endpoint);
  if (!response.ok) {
    const text = await response.text();
    throw new ApiError(response.status, text || response.statusText);
  }
  const blob = await response.blob();
  const filename = extractFilename(response.headers.get('content-disposition'), fallbackFilename);
  const blobUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(blobUrl);
}

function formatHttpErrorBody(status: number, raw: string): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return 'no response body';
  }
  try {
    const j = JSON.parse(trimmed) as { detail?: unknown };
    if (j && typeof j === 'object' && 'detail' in j) {
      const d = j.detail;
      if (typeof d === 'string') return d;
      if (d && typeof d === 'object' && typeof (d as { message?: unknown }).message === 'string') {
        return (d as { message: string }).message;
      }
      if (Array.isArray(d)) {
        return d
          .map((x) => (typeof x === 'object' && x && 'msg' in x ? String((x as { msg: unknown }).msg) : JSON.stringify(x)))
          .join('; ');
      }
      return String(d);
    }
  } catch {
    /* not JSON */
  }
  return trimmed;
}

/** Run refusals the app explains in words (beta limits, questionnaire, capacity): no status code in the message. */
const REFUSAL_CODES = new Set([
  'feedback_required',
  'market_data_restricted',
  'beta_limit',
  'daily_limit',
  'queue_full',
  'too_many_active',
  'busy',
  'duplicate_submission',
  'verification_required',
  'market_data_missing',
]);

export function refusalCode(raw: string): string | null {
  try {
    const code = (JSON.parse(raw) as { detail?: { code?: unknown } })?.detail?.code;
    return typeof code === 'string' && REFUSAL_CODES.has(code) ? code : null;
  } catch {
    return null;
  }
}

function responseStatusLabel(status: number): string {
  if (status === 404) return 'Not found';
  if (status === 422) return 'Validation error';
  if (status === 500) return 'Server error';
  if (status === 401 || status === 403) return 'Unauthorized';
  if (status === 402) return 'Not enough credits';
  return 'Error';
}

async function apiRequest<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const response = await fetchApi(endpoint, {
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
    ...options,
  });

  if (!response.ok) {
    const errorText = await response.text();
    const detail = formatHttpErrorBody(response.status, errorText);
    const refusal = refusalCode(errorText);
    throw new ApiError(response.status, refusal ? detail : `${response.status} ${responseStatusLabel(response.status)}: ${detail}`, refusal);
  }

  return response.json();
}

async function apiFormRequest<T>(endpoint: string, formData: FormData): Promise<T> {
  const response = await fetchApi(endpoint, {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    const errorText = await response.text();
    const detail = formatHttpErrorBody(response.status, errorText);
    const refusal = refusalCode(errorText);
    throw new ApiError(response.status, refusal ? detail : `${response.status} ${responseStatusLabel(response.status)}: ${detail}`, refusal);
  }

  return response.json();
}

export const labelingOptimizerApi = {
  // Start a new labeling optimizer run
  async startRun(request: RunRequest): Promise<RunResponse> {
    return apiRequest<RunResponse>('/api/labeling-optimizer/run', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  },

  // Get progress for a run
  async getProgress(runId: string): Promise<ProgressResponse> {
    return apiRequest<ProgressResponse>(`/api/labeling-optimizer/progress/${runId}`);
  },

  // List available artifacts for a run
  async listArtifacts(runId: string): Promise<ArtifactsResponse> {
    return apiRequest<ArtifactsResponse>(`/api/labeling-optimizer/runs/${runId}`);
  },

  // Get a specific artifact
  async getArtifact(runId: string, name: string): Promise<any> {
    return apiRequest<any>(`/api/labeling-optimizer/artifacts/${runId}/${name}`);
  },

  async cancel(runId: string): Promise<{ status: string; run_id: string }> {
    return apiRequest<{ status: string; run_id: string }>(`/api/labeling-optimizer/cancel/${runId}`, {
      method: 'POST',
    });
  },
};

/** Cancel any active tool run (kills subprocess when registered). */
export async function cancelAnyRun(runId: string): Promise<{ status: string; run_id: string }> {
  return apiRequest<{ status: string; run_id: string }>(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
  });
}

export const trainerApi = {
  // Start a new trainer run
  async run(config: TrainerRunRequest): Promise<RunResponse> {
    return apiRequest<RunResponse>('/trainer/runs', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  },

  // Get progress for a run
  async getProgress(runId: string): Promise<TrainerProgressResponse> {
    return apiRequest<TrainerProgressResponse>(`/trainer/runs/${runId}`);
  },

  /** Per-epoch metrics from `history.json` (analysis page training curves). */
  async getRunHistory(runId: string): Promise<TrainerHistoryEpoch[]> {
    return apiRequest<TrainerHistoryEpoch[]>(`/trainer/runs/${runId}/history`);
  },

  // Cancel a running trainer run
  async cancelRun(runId: string): Promise<{ status: string; run_id: string }> {
    return apiRequest<{ status: string; run_id: string }>(`/trainer/runs/${runId}/cancel`, {
      method: 'POST',
    });
  },

  /** Continue a failed/cancelled cloud run from its last checkpoint (same run, same settings). */
  async resumeRun(runId: string): Promise<{ status: string; run_id: string }> {
    return apiRequest<{ status: string; run_id: string }>(`/trainer/runs/${encodeURIComponent(runId)}/resume`, {
      method: 'POST',
    });
  },

  async getCatalog(): Promise<TrainerCatalog> {
    return apiRequest<TrainerCatalog>('/trainer/architectures');
  },

  /** Partitions a run with these settings would use (same code as training; nothing is charged). */
  async splitPreview(body: SplitPreviewRequest): Promise<SplitPreviewResponse> {
    return apiRequest<SplitPreviewResponse>('/trainer/split-preview', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  // Start analysis on a trained model
  async startAnalysis(runId: string, imgPath?: string): Promise<AnalysisResponse> {
    return apiRequest<AnalysisResponse>(`/trainer/runs/${runId}/analysis`, {
      method: 'POST',
      body: JSON.stringify({ img_path: imgPath }),
    });
  },

  /** Analysis runs under a trainer or standalone CNN analysis run (folder IDs). */
  async listRunAnalyses(runId: string): Promise<{ analysis_ids: string[] }> {
    return apiRequest<{ analysis_ids: string[] }>(`/trainer/runs/${runId}/analyses`);
  },

  /** Standalone analysis: uploaded .keras (model_id) or internal trained model (trainer_run_id) + dataset. */
  async startStandaloneAnalysis(body: {
    model_id?: string;
    trainer_run_id?: string;
    dataset_id: string;
    experiment_folder_id?: string;
  }): Promise<{ run_id: string; analysis_id: string }> {
    return apiRequest<{ run_id: string; analysis_id: string }>(`/trainer/analysis/standalone`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  // Get analysis status
  async getAnalysisStatus(runId: string, analysisId: string): Promise<AnalysisStatusResponse> {
    return apiRequest<AnalysisStatusResponse>(`/trainer/runs/${runId}/analysis/${analysisId}`);
  },

  /** Fetch a JSON (or other) artifact from the analysis output folder */
  async getAnalysisArtifact<T = unknown>(runId: string, analysisId: string, filename: string): Promise<T> {
    return apiRequest<T>(`/trainer/runs/${runId}/analysis/${analysisId}/artifacts/${encodeURIComponent(filename)}`);
  },

  // Download trained model
  async downloadModel(runId: string): Promise<void> {
    await downloadFile(`/trainer/runs/${runId}/download/model`, `model_${runId}.keras`);
  },

  // Download analysis results
  async downloadAnalysis(runId: string, analysisId: string): Promise<void> {
    await downloadFile(`/trainer/runs/${runId}/analysis/${analysisId}/download`, `cnn_analysis_${runId}_${analysisId}.zip`);
  },

  async getResearch(runId: string): Promise<{
    run_id: string;
    research: TrainingSession['research'];
    index: Record<string, unknown>;
    available_weight_epochs: number[];
  }> {
    return apiRequest(`/trainer/runs/${encodeURIComponent(runId)}/research`);
  },

  async materializeResearchCheckpoint(
    runId: string,
    body: { epoch: number; criterion?: string; model_name?: string },
  ): Promise<{
    status: string;
    epoch: number;
    model_name: string;
    download_url: string;
    backtester_hint: { trainer_run_id: string; research_epoch: number; research_model: string };
    lineage: Record<string, unknown>;
  }> {
    return apiRequest(`/trainer/runs/${encodeURIComponent(runId)}/research/materialize`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  async researchRetrospective(
    runId: string,
    body: { metric: string; prediction_threshold?: number },
  ): Promise<{
    status?: string;
    epoch?: number | null;
    value?: number | null;
    weight_available: boolean;
    available_weight_epochs: number[];
    limitation?: string | null;
  }> {
    return apiRequest(`/trainer/runs/${encodeURIComponent(runId)}/research/retrospective`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  async downloadResearchExport(runId: string, format: 'json' | 'csv' = 'json'): Promise<void> {
    const ext = format === 'csv' ? 'csv' : 'json';
    await downloadFile(
      `/trainer/runs/${encodeURIComponent(runId)}/research/export?export_format=${ext}`,
      `training_${runId}_research.${ext}`,
    );
  },
};

// Global runs API
export const runsApi = {
  getActiveRuns(): Promise<{ runs: GlobalRun[] }> {
    return apiRequest<{ runs: GlobalRun[] }>('/runs/active');
  },

  getRun(runId: string): Promise<GlobalRun> {
    return apiRequest<GlobalRun>(`/runs/${runId}`);
  },

  /** Merged in-memory + disk-backed runs (manifest, progress, realtime backtests). */
  listRuns(limit = 200): Promise<{ runs: GlobalRun[] }> {
    return apiRequest<{ runs: GlobalRun[] }>(`/runs?limit=${encodeURIComponent(String(limit))}`);
  },
};

// Backtester API (legacy)
export const backtesterApi = {
  startRun(request: BacktesterStartRequest): Promise<{ run_id: string }> {
    return apiRequest<{ run_id: string }>('/runs/backtester/start', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  },

  getStatus(runId: string): Promise<BacktesterStatusResponse> {
    return apiRequest<BacktesterStatusResponse>(`/runs/backtester/${runId}/status`);
  },

  getResult(runId: string): Promise<BacktesterResultResponse> {
    return apiRequest<BacktesterResultResponse>(`/runs/backtester/${runId}/result`);
  },

  getChart(runId: string, filename: string): string {
    return apiUrl(`/runs/backtester/${runId}/charts/${filename}`);
  },
};

// New real-time backtester API
export const realtimeBacktesterApi = {
  startRun(request: BacktestRunRequest): Promise<{ run_id: string }> {
    return apiRequest<{ run_id: string }>('/api/backtests/run', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  },

  getStatus(runId: string): Promise<BacktestStatusResponse> {
    return apiRequest<BacktestStatusResponse>(`/api/backtests/${runId}`);
  },

  getResult(runId: string): Promise<BacktestResultResponse> {
    return apiRequest<BacktestResultResponse>(`/api/backtests/${runId}/results`);
  },

  getDatasetCapabilities(datasetId: string): Promise<BacktestDatasetCapabilities> {
    return apiRequest<BacktestDatasetCapabilities>(`/api/backtests/dataset-capabilities/${encodeURIComponent(datasetId)}`);
  },

  getFile(runId: string, path: string): string {
    return apiUrl(`/api/backtests/${runId}/files/${path}`);
  },

  downloadZip(runId: string): Promise<void> {
    return downloadFile(`/runs/backtester/${runId}/download.zip`, `backtester_results_${runId}.zip`);
  },
};

// Test Data Generator API
export interface TestDataGeneratorRequest {
  symbols: string;
  dataset_name: string;
  use_candles: boolean;
  timeframe: string;
  span_unit: string;
  span_units_count: number;
  future_horizon_bars: number;
  tp_frac: number;
  sl_frac: number;
  img_dim: number;
  period_length_units: number;
  end_offset_units: number;
  use_sma: boolean;
  sma_length: number;
  training_period_start?: string;
  training_period_end?: string;
  test_period_start?: string;
  test_period_end?: string;
  /** Linkage when this is a "fitting" test set for a model / training run. */
  model_id?: string;
  training_run_id?: string;
  generator_run_id?: string;
}

/**
 * Model/training metadata (trainer `model_metadata.json` or uploaded-model sidecar).
 * Fields are only present when genuinely known — never fabricated by the backend.
 */
export interface ModelTrainingMetadata {
  schema_version?: number;
  source?: 'trained' | 'uploaded' | string;
  model_id?: string;
  model_name?: string;
  training_run_id?: string;
  dataset_id?: string;
  generator_run_id?: string;
  generator_config?: TrainingChartGeneratorConfig & Record<string, unknown>;
  training_config?: Record<string, unknown>;
  symbols?: string;
  useCandles?: boolean;
  timeframe?: '1d' | '1wk' | '1mo' | string;
  timespanUnit?: string;
  timespanCount?: number;
  chartsPerLabel?: number;
  horizonBars?: number;
  takeProfitFraction?: number;
  stopLossFraction?: number;
  imageDimension?: number;
  training_period_start?: string;
  training_period_end?: string;
  created_at?: number;
  uploaded_at?: string;
  original_filename?: string;
  /** Phase 7 methodology / selection / research identity (from summary when available). */
  training_methodology?: 'ml' | 'economic';
  selection_metric?: string;
  selection_metric_label?: string;
  selected_epoch?: number | null;
  selected_metric_value?: number | null;
  prediction_threshold?: number;
  validation_source?: string;
  validation_dataset_id?: string;
  research_retention?: string;
  economic_costs?: { commission_pct?: number; slippage_pct?: number };
  execution?: {
    starting_capital?: number;
    position_size_pct?: number;
    max_exposure_pct?: number;
    max_concurrent_positions?: number;
    max_trades_per_day?: number | null;
  };
  methodology_card?: string;
  research_lineage?: Record<string, unknown>;
  identity?: Record<string, unknown>;
  research?: Record<string, unknown>;
}

export interface TestDataGeneratorStatusResponse {
  status: string;
  progress: number;
  stage: string;
  message: string;
  live_metrics?: Record<string, any>;
}

export interface TestDataGeneratorResultResponse {
  dataset_id: string;
  download_zip_url: string;
  dataset_name?: string | null;
  summary: {
    total_images: number;
    label_distribution: Record<string, number>;
    start_date?: string;
    end_date?: string;
  };
}

export const testDataGeneratorApi = {
  startRun(request: TestDataGeneratorRequest): Promise<{ run_id: string }> {
    return apiRequest<{ run_id: string }>('/runs/testdata/start', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  },

  getStatus(runId: string): Promise<TestDataGeneratorStatusResponse> {
    return apiRequest<TestDataGeneratorStatusResponse>(`/runs/testdata/${runId}/status`);
  },

  getResult(runId: string): Promise<TestDataGeneratorResultResponse> {
    return apiRequest<TestDataGeneratorResultResponse>(`/runs/testdata/${runId}/result`);
  },

  downloadZip(runId: string): Promise<void> {
    return downloadFile(`/runs/testdata/${runId}/download.zip`, `testdata_${runId}.zip`);
  },

  /** Saved request for a test dataset run (linkage / history). */
  getSavedConfig(runId: string): Promise<TestDataGeneratorRequest> {
    return apiRequest<TestDataGeneratorRequest>(`/runs/testdata/${runId}/config`);
  },

  cancel(runId: string): Promise<{ status: string; run_id: string }> {
    return apiRequest<{ status: string; run_id: string }>(`/runs/testdata/${runId}/cancel`, {
      method: 'POST',
    });
  },
};

/** Metadata for an uploaded .keras model; 404 (ApiError) when none exists. */
export async function getUploadedModelMetadata(modelId: string): Promise<ModelTrainingMetadata> {
  return apiRequest<ModelTrainingMetadata>(`/models/${encodeURIComponent(modelId)}/metadata`);
}

/** Metadata for a trained model (trainer run); 404 (ApiError) for runs predating metadata support. */
export async function getTrainerModelMetadata(runId: string): Promise<ModelTrainingMetadata> {
  return apiRequest<ModelTrainingMetadata>(`/trainer/runs/${encodeURIComponent(runId)}/model-metadata`);
}

export interface YFinanceSearchRow {
  symbol: string;
  name: string;
  exchange?: string;
  type?: string;
}

/** Yahoo-backed symbol lookup for the generator (see `GET /api/yfinance/search`). */
export async function yfinanceSearch(q: string, maxResults = 12): Promise<YFinanceSearchRow[]> {
  const res = await apiRequest<{ results: YFinanceSearchRow[] }>(
    `/api/yfinance/search?q=${encodeURIComponent(q)}&max_results=${encodeURIComponent(String(maxResults))}`,
  );
  return res.results ?? [];
}

export const trainingChartGeneratorApi = {
  // Start a new training chart generator run
  async run(config: TrainingChartGeneratorConfig): Promise<RunResponse> {
    return apiRequest<RunResponse>('/api/training-chart-generator/run', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  },

  // Get progress for a run
  async getProgress(runId: string): Promise<ProgressResponse> {
    return apiRequest<ProgressResponse>(`/api/training-chart-generator/progress/${runId}`);
  },

  /** Render a single example chart for the current Step-3 settings (live preview). */
  async preview(request: ChartPreviewRequest, signal?: AbortSignal): Promise<ChartPreviewResult> {
    return apiRequest<ChartPreviewResult>('/api/training-chart-generator/preview', {
      method: 'POST',
      body: JSON.stringify(request),
      signal,
    });
  },

  /** Chart counts the current settings would yield, from real trading bars (same walk as a run). */
  async estimate(request: Record<string, unknown>, signal?: AbortSignal): Promise<ChartEstimate> {
    return apiRequest<ChartEstimate>('/api/training-chart-generator/estimate', {
      method: 'POST',
      body: JSON.stringify(request),
      signal,
    });
  },

  async getSavedConfig(runId: string): Promise<TrainingChartGeneratorConfig> {
    return apiRequest<TrainingChartGeneratorConfig>(`/api/training-chart-generator/config/${runId}`);
  },

  // List available artifacts for a run
  async getArtifacts(runId: string): Promise<DatasetStats> {
    return apiRequest<DatasetStats>(`/api/training-chart-generator/artifacts/${runId}`);
  },

  // Cancel a running generation
  async cancel(runId: string): Promise<{status: string, run_id: string}> {
    return apiRequest<{status: string, run_id: string}>(`/api/training-chart-generator/cancel/${runId}`, {
      method: 'POST',
    });
  },

  // Download the generated dataset ZIP
  async download(runId: string): Promise<void> {
    const blob = await trainingChartGeneratorApi.fetchDatasetZipBlob(runId);
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = `training-dataset-${runId}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(downloadUrl);
  },

  async listImages(
    runId: string,
    params: { offset?: number; limit?: number; label?: string | null; symbol?: string | null } = {},
  ): Promise<GeneratorImagePage> {
    const query = new URLSearchParams();
    query.set("offset", String(params.offset ?? 0));
    query.set("limit", String(params.limit ?? 24));
    if (params.label) query.set("label", params.label);
    if (params.symbol) query.set("symbol", params.symbol);
    return apiRequest<GeneratorImagePage>(
      `/api/training-chart-generator/runs/${encodeURIComponent(runId)}/images?${query.toString()}`,
    );
  },

  imagePath(runId: string, filename: string): string {
    return `/api/training-chart-generator/runs/${encodeURIComponent(runId)}/images/${encodeURIComponent(filename)}`;
  },

  /** Fetch generator output as a Blob (e.g. trainer pre-upload). */
  async fetchDatasetZipBlob(runId: string): Promise<Blob> {
    const response = await fetchApi(`/api/training-chart-generator/download/${runId}`);
    if (!response.ok) {
      throw new ApiError(response.status, 'Download failed');
    }
    return response.blob();
  },
};

export interface GeneratorImageRecord {
  filename: string;
  symbol: string | null;
  label: string | null;
  window_start: string | null;
  window_end: string | null;
  /** True when symbol, label and window were read from the generator filename pattern. */
  parsed_from_filename: boolean;
}

export interface GeneratorImagePage {
  total: number;
  offset: number;
  limit: number;
  symbols: string[];
  labels: string[];
  images: GeneratorImageRecord[];
}

export interface BotRun {
  id: string;
  bot_id: string;
  run_at: string;
  run_started_at?: string | null;
  run_finished_at?: string | null;
  label?: string | null;
  signal?: string | null;
  confidence?: number | null;
  chart_path?: string | null;
  heatmap_path?: string | null;
  equity?: number | null;
  pnl?: number | null;
  status: string;
  error_message?: string | null;
  /** JSON string; may include gradcam_ok and gradcam_error when status is success */
  run_metadata_json?: string | null;
  /** "<timeframe>:<decision bar date>"; one run per bot and completed bar. */
  execution_key?: string | null;
  /** schedule | manual | deploy */
  trigger?: string | null;
  attempts?: number | null;
  decision_bar_at?: string | null;
  /** pending | filled | skipped_position_open | cancelled (BUY runs only) */
  entry_state?: string | null;
  /** created_success | created_error | skipped_already_ran | skipped_in_progress (run-now only) */
  outcome?: string | null;
}

export interface BotTrade {
  id: string;
  bot_id: string;
  prediction_run_id?: string | null;
  entry_date: string;
  entry_price: number;
  position_notional: number;
  tp_price?: number | null;
  sl_price?: number | null;
  horizon_days: number;
  expiry_date: string;
  status: string;
  exit_date?: string | null;
  exit_price?: number | null;
  exit_reason?: string | null;
  exit_run_id?: string | null;
  pnl_amount?: number | null;
  pnl_pct?: number | null;
  created_at?: string | null;
  decision_bar_at?: string | null;
  bars_held?: number | null;
  outcome_flags?: string | null;
}

export interface BotEquityPoint {
  as_of: string;
  total_equity: number;
  realized_pnl: number;
  unrealized_pnl?: number | null;
}

export interface DashboardOverview {
  total_realized_pnl: number;
  open_unrealized_pnl: number;
  active_bots: number;
  best_bot_id?: string | null;
  best_bot_name?: string | null;
  best_realized_pnl?: number | null;
  win_rate_closed?: number | null;
  total_closed_trades: number;
  open_trades_count: number;
  next_scheduled_run_iso?: string | null;
  /** Sum of starting capital across dashboard bots (when API provides it). */
  total_starting_capital?: number;
  /** Latest total equity across bots (when API provides it). */
  current_equity?: number;
  /** LONG predictions: wins / (wins + losses) on closed trades from those runs. */
  label_1_precision?: number | null;
  label_1_precision_sample?: number;
  best_bot_symbol?: string | null;
  best_bot_starting_capital?: number | null;
  best_bot_return_pct?: number | null;
  best_bot_max_drawdown_pct?: number | null;
  best_bot_label_1_precision?: number | null;
  best_bot_label_1_sample?: number;
  poll_interval_seconds?: number;
  total_bots?: number;
  paused_bots?: number;
  error_bots?: number;
  analyses_24h?: number;
}

export interface DashboardLastPrediction {
  bot_id?: string | null;
  run_id?: string | null;
  symbol?: string | null;
  model?: string | null;
  signal?: string | null;
  tp_pct?: number | null;
  sl_pct?: number | null;
  confidence?: number | null;
  has_heatmap?: boolean;
  finished_at?: string | null;
}

export interface DashboardAccuracy {
  week_pct?: number | null;
  month_pct?: number | null;
  year_pct?: number | null;
}

export interface DashboardLabelMatch {
  correct_l1_pct?: number | null;
  wrong_l1_pct?: number | null;
  correct_l0_pct?: number | null;
}

export interface DashboardDailyProfitRow {
  day: string;
  profit: number;
  sma: number;
  metric?: 'pnl' | 'confidence' | string;
}

export interface DashboardActivityItem {
  at: string;
  kind: 'prediction' | 'trade_closed' | 'trade_open' | string;
  symbol: string;
  bot_name?: string | null;
  title: string;
  subtitle?: string | null;
  pnl_amount?: number | null;
  confidence?: number | null;
}

export interface DashboardEquitySeries {
  bot_id: string;
  name?: string | null;
  symbol: string;
  points: BotEquityPoint[];
}

export interface DashboardBundle {
  overview: DashboardOverview;
  equity_by_bot: DashboardEquitySeries[];
  activity_feed?: DashboardActivityItem[];
  last_prediction?: DashboardLastPrediction | null;
  accuracy?: DashboardAccuracy;
  label_match?: DashboardLabelMatch;
  daily_profit?: DashboardDailyProfitRow[];
}

export interface BotTradingSummary {
  id: string;
  symbol: string;
  model_filename?: string | null;
  started_at?: string | null;
  runtime_days?: number | null;
  lifecycle_state: string;
  derived_status: string;
  next_scheduled_run_iso?: string | null;
  days_running: number;
}

export interface BotTradingConfig {
  starting_capital: number;
  tp_pct?: number | null;
  sl_pct?: number | null;
  horizon_days: number;
  position_size_pct: number;
  commission_pct: number;
  slippage_pct: number;
  run_time?: string | null;
  timezone?: string | null;
}

export interface BotTradingPerformance {
  current_equity: number;
  realized_pnl: number;
  unrealized_pnl?: number | null;
  total_return_pct: number;
  accuracy_winning_trades_over_total_closed?: number | null;
  /** Closed trades with net P&L > 0 / all closed trades (shared with the fleet Overview). */
  trade_win_rate?: number | null;
  trade_win_sample?: number;
  closed_trades_count: number;
  open_trades_count: number;
  predictions_count: number;
}

export interface BotOpenTradeRow {
  id: string;
  entry_date: string;
  entry_price: number;
  tp_price?: number | null;
  sl_price?: number | null;
  current_price?: number | null;
  unrealized_pnl: number;
  days_held: number;
}

export interface BotPredictionHistoryRow {
  run_id: string;
  run_at: string;
  chart_date?: string | null;
  signal?: string | null;
  confidence?: number | null;
  label?: string | null;
  status: string;
  trade_opened: boolean;
  linked_trade_id?: string | null;
}

/** Full GET /api/bots/:id/trading payload */
export interface BotTradingDetailFull {
  bot: Bot;
  summary: BotTradingSummary;
  config: BotTradingConfig;
  performance: BotTradingPerformance;
  open_trades_detail: BotOpenTradeRow[];
  closed_trades: BotTrade[];
  prediction_history: BotPredictionHistoryRow[];
  equity_history: BotEquityPoint[];
  recent_runs: BotRun[];
}

export interface Bot {
  id: string;
  user_id?: string | null;
  name?: string | null;
  symbol: string;
  model_path: string;
  model_filename?: string | null;
  confidence_threshold: number;
  img_size: number;
  tp_pct?: number | null;
  sl_pct?: number | null;
  runtime_days?: number | null;
  run_time?: string | null;
  timezone?: string | null;
  starting_capital?: number;
  horizon_days?: number;
  position_size_pct?: number;
  commission_pct?: number;
  slippage_pct?: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  latest_run?: BotRun | null;
  last_signal?: string | null;
  last_confidence?: number | null;
  last_error?: string | null;
  /** due | waiting | running | error | paused | expired | closed | archived */
  derived_status?: string | null;
  /** active | paused | closed | archived */
  lifecycle_state?: string | null;
  next_scheduled_run_iso?: string | null;
  /** 1d | 1wk | 1mo — bar size of the chart the model reads. */
  timeframe?: string | null;
  chart_span_unit?: string | null;
  chart_span_count?: number | null;
  last_slot_at?: string | null;
  /** Paper-trading conventions applied to this bot (entry, exits, costs, data). */
  execution_assumptions?: Record<string, unknown> | null;
  /** "library" | "upload"; null on bots created before provenance was recorded. */
  provenance?: string | null;
  source_model_id?: string | null;
  source_training_run_id?: string | null;
  source_backtest_run_id?: string | null;
}

export interface DashboardTradeRow {
  id: string;
  bot_id: string;
  bot_name: string;
  symbol: string;
  entry_date: string;
  exit_date?: string | null;
  status: string;
  pnl_amount?: number | null;
  pnl_pct?: number | null;
}

export const dashboardApi = {
  getBundle(): Promise<DashboardBundle> {
    return apiRequest<DashboardBundle>('/api/dashboard/bundle');
  },

  listTrades(botId?: string): Promise<DashboardTradeRow[]> {
    const q = botId ? `?bot_id=${encodeURIComponent(botId)}` : '';
    return apiRequest<DashboardTradeRow[]>(`/api/dashboard/trades${q}`);
  },

  resetTradingHistory(): Promise<{ ok: boolean; deleted_runs: number; deleted_trades: number; deleted_snapshots: number }> {
    return apiRequest(`/api/dashboard/reset-trading-history`, { method: 'POST' });
  },
};

export const botsApi = {
  createBot(formData: FormData): Promise<Bot> {
    return apiFormRequest<Bot>('/api/bots', formData);
  },

  listBots(): Promise<Bot[]> {
    return apiRequest<Bot[]>('/api/bots');
  },

  getBot(botId: string): Promise<{ bot: Bot; total_runs: number; success_runs: number; error_runs: number }> {
    return apiRequest<{ bot: Bot; total_runs: number; success_runs: number; error_runs: number }>(`/api/bots/${botId}`);
  },

  getTrading(botId: string): Promise<BotTradingDetailFull> {
    return apiRequest<BotTradingDetailFull>(`/api/bots/${botId}/trading`);
  },

  pauseBot(botId: string): Promise<Bot> {
    return apiRequest<Bot>(`/api/bots/${botId}/pause`, { method: 'POST' });
  },

  resumeBot(botId: string): Promise<Bot> {
    return apiRequest<Bot>(`/api/bots/${botId}/resume`, { method: 'POST' });
  },

  closeBot(botId: string): Promise<BotTradingDetailFull> {
    return apiRequest<BotTradingDetailFull>(`/api/bots/${botId}/close`, { method: 'POST' });
  },

  archiveBot(botId: string): Promise<Bot> {
    return apiRequest<Bot>(`/api/bots/${botId}/archive`, { method: 'POST' });
  },

  getRuns(botId: string, limit = 10): Promise<BotRun[]> {
    return apiRequest<BotRun[]>(`/api/bots/${botId}/runs?limit=${limit}`);
  },

  toggle(botId: string): Promise<Bot> {
    return apiRequest<Bot>(`/api/bots/${botId}/toggle`, { method: 'POST' });
  },

  runNow(botId: string): Promise<BotRun & { outcome?: string | null }> {
    return apiRequest<BotRun>(`/api/bots/${botId}/run-now`, { method: 'POST' });
  },

  remove(botId: string): Promise<{ status: string }> {
    return apiRequest<{ status: string }>(`/api/bots/${botId}`, { method: 'DELETE' });
  },

  getRunChartUrl(botId: string, runId: string, cacheBust?: string): string {
    const q = cacheBust ? `?t=${encodeURIComponent(cacheBust)}` : "";
    return apiUrl(`/api/bots/${botId}/runs/${runId}/chart${q}`);
  },

  getRunHeatmapUrl(botId: string, runId: string, cacheBust?: string): string {
    const q = cacheBust ? `?t=${encodeURIComponent(cacheBust)}` : "";
    return apiUrl(`/api/bots/${botId}/runs/${runId}/heatmap${q}`);
  },
};

// ===== Review overview (asset + lineage aggregation) =====

export interface ReviewSummary {
  totalRuns: number;
  runningRuns: number;
  completedRuns: number;
  interruptedRuns?: number;
  failedRuns: number;
  cancelledRuns?: number;
  totalModels: number;
  totalDatasets: number;
  totalTrainingRuns: number;
  totalBacktests: number;
  totalAnalyses: number;
  totalOptimizerRuns?: number;
  totalBots: number;
  researchRuns?: number;
  totalExperiments?: number;
  unassignedAssets?: number;
}

export interface ExperimentFolderCounts {
  models: number;
  datasets: number;
  runs: number;
  training_runs?: number;
  backtests?: number;
  analyses?: number;
  other_runs?: number;
  active?: number;
  interrupted?: number;
  total: number;
}

export interface ExperimentFolder {
  id: string;
  name: string;
  description?: string | null;
  notes?: string | null;
  archived?: boolean;
  created_at?: number | null;
  updated_at?: number | null;
  last_activity_at?: number | null;
  member_ids?: { model: string[]; dataset: string[]; run: string[] };
  expanded_member_ids?: { model: string[]; dataset: string[]; run: string[] };
  counts: ExperimentFolderCounts;
}

export interface ExperimentUnassignedSummary {
  runs: number;
  models: number;
  datasets: number;
  total: number;
}

export interface ReviewRunLinks {
  model_id?: string | null;
  trainer_run_id?: string | null;
  generator_run_id?: string | null;
  dataset_id?: string | null;
  analysis_id?: string | null;
}

/** Final-epoch training metrics. `accuracy`/`loss` are training-set; `val_*` are validation-set. */
export interface ReviewTrainingMetrics {
  accuracy?: number;
  val_accuracy?: number;
  loss?: number;
  val_loss?: number;
  label_1_recall?: number;
  val_label_1_recall?: number;
  val_label_1_accuracy?: number;
  epochs_trained?: number;
  best_epoch?: number;
  val_asv?: number;
  val_vtr?: number;
  val_precision?: number;
  val_auc?: number;
  val_f1?: number;
  val_balanced_accuracy?: number;
  val_pr_auc?: number;
  [key: string]: number | undefined;
}

export interface ReviewTrainingSetup {
  train_samples?: number;
  val_samples?: number;
  batch_size?: number;
  epochs?: number;
  epochs_trained?: number;
  best_epoch?: number;
  val_split?: number;
  random_seed?: number;
  image_size?: number[];
  architecture?: string;
  use_standard_config?: boolean;
  learning_rate?: number;
  /** Recorded optimizer. Older rows are a name; newer rows are the settings object. */
  optimizer?: string | { name?: string; learning_rate?: number; weight_decay?: number; momentum?: number };
  completed_at?: number;
  metrics?: ReviewTrainingMetrics;
  training_methodology?: 'ml' | 'economic';
  training_objective?: string;
  selection_metric?: string;
  selection_metric_label?: string;
  selection_direction?: 'min' | 'max' | string;
  selected_epoch?: number | null;
  selected_metric_value?: number | null;
  prediction_threshold?: number;
  validation_source?: string;
  validation_dataset_id?: string;
  validation_period?: unknown;
  research_retention?: string;
  research_enabled?: boolean;
  research_derived?: boolean;
  research_lineage?: {
    parent_research_run_id?: string;
    source_checkpoint_epoch?: number;
    selection_criterion?: string;
    selection_metric_value?: number | null;
    original_training_methodology?: string;
    prediction_threshold?: number;
  } | null;
  parent_training_methodology?: string;
  methodology_card?: string;
  economic_costs?: { commission_pct?: number; slippage_pct?: number };
  execution?: Record<string, unknown>;
}

/** Simulated trading outcome; P&L is net of the modelled commission and slippage. */
export interface ReviewBacktestPerformance {
  return_pct?: number;
  pnl?: number;
  win_rate?: number;
  profit_factor?: number;
  sharpe_ratio?: number;
  sharpe_ratio_annualized_hint?: number;
  max_drawdown?: number;
  max_drawdown_pct?: number;
  avg_win?: number;
  avg_loss?: number;
  trades?: number;
  no_trade_count?: number;
  trade_frequency?: number;
  total_charts_analyzed?: number;
  metrics_insufficient_sample?: boolean;
  avg_confidence_trades?: number;
  costs_included?: boolean;
  /** Legacy v1 only: lowest estimate below starting capital (not peak to trough). */
  drawdown_below_start_pct?: number;
  /** Legacy v1 only: share of selected charts labelled 1 (not a trading win rate). */
  label_precision_pct?: number;
  /** True for legacy label-payoff estimates. */
  estimate?: boolean;
  definitions?: Record<string, string>;
}

export interface ReviewBacktestMethodology {
  id: "price_sim_v2" | "label_payoff_v1";
  label: string;
  evaluation_class: "independent_test" | "exploratory" | "blocked" | null;
  threshold_source: "validation_locked" | "user_fixed" | null;
}

export interface ReviewBacktestAssumptions {
  starting_capital?: number;
  position_size_pct?: number;
  commission_pct?: number;
  slippage_pct?: number;
  confidence_threshold?: number;
  tp_pct?: number;
  sl_pct?: number;
  sample_size?: number | string;
  img_size?: number;
  max_drawdown_pct?: number;
  max_trades_per_day?: number;
}

export interface ReviewBacktestSummary {
  assumptions: ReviewBacktestAssumptions;
  methodology?: ReviewBacktestMethodology;
  performance?: ReviewBacktestPerformance;
  /** Per-image label agreement (fractions 0–1); independent of trade P&L. */
  classification?: { accuracy?: number; precision?: number; recall?: number; f1?: number };
  period?: { start?: string | null; end?: string | null };
  symbol?: string;
}

/** In-sample (hindsight) label-grid search. Not an out-of-sample trading result. */
export interface ReviewOptimizerSummary {
  in_sample: true;
  config?: Record<string, string | number | boolean>;
  best?: {
    best_tp?: number;
    best_sl?: number;
    best_h?: number;
    best_cagr?: number;
    best_linear_annual_pl?: number;
    max_drawdown?: number;
    trades?: number;
    win_rate?: number;
    calmar_ratio?: number;
    asset_annual_cagr_pct?: number;
  };
  yearly?: { years?: number[]; strategy_compounded_pct?: number[]; price_compounded_pct?: number[] };
}

export interface ReviewGeneratorSummary {
  config?: Record<string, string | number | boolean>;
  stats?: Record<string, string | number | boolean>;
  label_distribution?: Record<string, number>;
}

export interface ReviewLabelFields {
  display_name?: string | null;
  auto_name?: string | null;
  tags?: string[];
  favorite?: boolean;
  archived?: boolean;
  notes?: string | null;
}

export interface ReviewRunRecovery {
  resumable_from_epoch?: number | null;
  continuation_mode?: "approximate" | string | null;
  retry_only?: boolean;
}

export interface ReviewRunResearch {
  enabled?: boolean;
  retention?: string | null;
  primary_metric?: string | null;
  criteria?: string[] | null;
  checkpoint_count?: number | null;
  continuation_mode?: string | null;
}

export interface ReviewRun extends ReviewLabelFields {
  id: string;
  tool: string;
  status: string;
  progress: number;
  stage: string;
  message: string;
  created_at: number;
  updated_at: number;
  finished_at?: number | null;
  duration_s?: number | null;
  error?: string | null;
  route?: string | null;
  parent_run_id?: string | null;
  trainer_run_id?: string | null;
  analysis_id?: string | null;
  download_zip_url?: string | null;
  links: ReviewRunLinks;
  details: Record<string, unknown>;
  training?: ReviewTrainingSetup;
  backtest?: ReviewBacktestSummary;
  optimizer?: ReviewOptimizerSummary;
  generator?: ReviewGeneratorSummary;
  analysis?: { artifact_count?: number };
  /** Trainer runs created with Improve. */
  experiment?: ExperimentSummary;
  /** Local artifact availability for reopening / recovery UI. */
  availability?: "complete" | "partial" | "checkpoint" | "metadata" | "missing" | string;
  recovery?: ReviewRunRecovery;
  research?: ReviewRunResearch;
  /** Experiment workspace ids this run belongs to (soft membership). */
  experiment_ids?: string[];
}

export interface ExperimentSummary {
  parent_run_id: string;
  /** Version 2 records: the session's original model. Older records only know their parent. */
  anchor_run_id?: string | null;
  session_id?: string | null;
  variant_key?: string | null;
  replicate?: number | null;
  preset?: string | null;
  origin?: string | null;
  origin_kind?: string | null;
  changed?: string[];
  /** "test_results" when a backtest result was inspected somewhere in the chain before this model was designed. */
  selection?: 'validation_only' | 'test_results';
}

export interface ExperimentRecord extends ExperimentSummary {
  version: number;
  parent_dataset_id?: string | null;
  selection_history: { kind: string; run_id?: string; dataset_id?: string | null; first_decision?: string | null; last_decision?: string | null }[];
  created_at: number;
}

export type ReviewLinkProvenance = 'recorded' | 'recovered';

export interface ReviewModel extends ReviewLabelFields {
  id: string;
  name?: string | null;
  source: 'trained' | 'uploaded' | 'unknown';
  created_at?: number | null;
  uploaded_at?: number | null;
  training_run_id?: string | null;
  dataset_id?: string | null;
  generator_run_id?: string | null;
  generator_link?: ReviewLinkProvenance | null;
  symbols?: string | null;
  timeframe?: string | null;
  take_profit_fraction?: number | null;
  stop_loss_fraction?: number | null;
  horizon_bars?: number | null;
  image_dimension?: number | null;
  training_period_start?: string | null;
  training_period_end?: string | null;
  metrics?: ReviewTrainingMetrics | null;
  training?: Omit<ReviewTrainingSetup, 'metrics'> | null;
  training_methodology?: 'ml' | 'economic' | null;
  selection_metric?: string | null;
  methodology_card?: string | null;
  research_retention?: string | null;
  research_derived?: boolean | null;
  research_lineage?: ReviewTrainingSetup['research_lineage'];
  byte_size?: number | null;
  download_url?: string | null;
  metadata_available: boolean;
  status?: string | null;
  catalog_only?: boolean;
  lifecycle?: ModelLifecycle | null;
  improve?: ModelImproveLink | null;
  experiment_ids?: string[];
}

/** "model": ordinary model. Improve experiments are candidates until the user keeps or discards them. */
export type ModelLifecycle = 'model' | 'candidate' | 'kept' | 'archived';

export interface ModelImproveLink {
  parent_run_id: string;
  anchor_run_id?: string | null;
  session_id?: string | null;
  variant_key?: string | null;
  preferred?: boolean;
}

export interface ReviewDataset extends ReviewLabelFields {
  id: string;
  dataset_id?: string | null;
  name?: string | null;
  kind: 'training' | 'test' | 'unknown';
  source: 'generated' | 'uploaded' | 'unknown' | string;
  /** archive = generator ZIP output; extracted = an image folder usable by tools. */
  representation?: 'archive' | 'extracted';
  created_at?: number | null;
  generator_run_id?: string | null;
  generator_link?: ReviewLinkProvenance | null;
  testdata_run_id?: string | null;
  model_id?: string | null;
  training_run_id?: string | null;
  symbols?: string | null;
  timeframe?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  /** generator_config = recorded; sample_filenames = estimated from a few chart names. */
  period_source?: 'generator_config' | 'sample_filenames' | null;
  timespan_unit?: string | null;
  timespan_count?: number | null;
  take_profit_fraction?: number | null;
  stop_loss_fraction?: number | null;
  horizon_bars?: number | null;
  image_dimension?: number | null;
  total_images?: number | null;
  label_distribution?: Record<string, number> | null;
  download_url?: string | null;
  extracted?: boolean;
  used_by_training_runs?: string[];
  archive_key?: string | null;
  extracted_as?: string[];
  catalog_only?: boolean;
  experiment_ids?: string[];
}

export interface ReviewLineageRef {
  key?: string;
  label?: string | null;
  generator_run_id?: string | null;
  dataset_id?: string | null;
  symbols?: string | null;
}

export interface ReviewLineage {
  key: string;
  training_dataset: ReviewLineageRef | null;
  training_run: { id: string; status?: string | null } | null;
  model: { id: string; name?: string | null; source: string; metadata_available: boolean } | null;
  test_datasets: { run_id: string; dataset_id?: string | null; name?: string | null; status?: string | null }[];
  analyses: { run_id: string; trainer_run_id?: string | null; analysis_id?: string | null; status?: string | null }[];
  backtests: { run_id: string; status?: string | null }[];
  bot: { id: string; name?: string | null; symbol?: string | null } | null;
  updated_at: number;
}

export interface ReviewBot {
  id: string;
  name?: string | null;
  symbol: string;
  model_filename?: string | null;
  is_active: boolean;
  lifecycle_state?: string | null;
  created_at?: number | null;
  tp_pct?: number | null;
  sl_pct?: number | null;
  confidence_threshold?: number | null;
  starting_capital?: number | null;
  commission_pct?: number | null;
  slippage_pct?: number | null;
  last_signal?: string | null;
  last_run_at?: number | null;
  /** library | upload | unknown (bot predates provenance recording). */
  provenance?: 'library' | 'upload' | 'unknown' | string;
  source_model_id?: string | null;
  source_training_run_id?: string | null;
  source_backtest_run_id?: string | null;
}

/** A provenance edge. Node keys: run:<id>, model:<id>, dataset:<id>, bot:<id>. */
export interface ReviewEdge {
  source: string;
  target: string;
  relation: string;
  provenance: ReviewLinkProvenance;
  basis: string;
}

export interface ReviewOverviewResponse {
  summary: ReviewSummary;
  runs: ReviewRun[];
  models: ReviewModel[];
  datasets: ReviewDataset[];
  lineages: ReviewLineage[];
  bots: ReviewBot[];
  edges?: ReviewEdge[];
  experiments?: ExperimentFolder[];
  unassigned?: ExperimentUnassignedSummary;
  unassigned_ids?: { runs: string[]; models: string[]; datasets: string[] };
  sources?: { filesystem: boolean; catalog: boolean };
  generated_at?: number;
}

export interface ReviewHistoryPoint extends ReviewTrainingMetrics {
  epoch: number;
}

export interface ReviewEquityPoint {
  as_of_date?: string;
  equity?: number;
  strategy_indexed?: number;
  spy_indexed?: number;
  underlying_indexed?: number;
}

/** GET /api/review/assets/{kind}/{id} — fields present depend on the asset. */
export interface ReviewAssetDetail {
  kind: 'model' | 'dataset' | 'run';
  id: string;
  tool?: string;
  source?: string;
  run?: Partial<ReviewRun>;
  training?: ReviewTrainingSetup;
  training_config?: Record<string, unknown>;
  generator_config?: Record<string, unknown> | null;
  history?: ReviewHistoryPoint[];
  model_file?: string | null;
  research_lineage?: Record<string, unknown> | null;
  research_derived?: boolean;
  sidecar?: Record<string, unknown> | null;
  backtest?: ReviewBacktestSummary & {
    links?: { model_id?: string | null; trainer_run_id?: string | null; dataset_id?: string | null };
    equity?: ReviewEquityPoint[];
    benchmark?: { spy_ticker?: string; underlying_ticker?: string; phase_start?: string; phase_end?: string; error?: string | null } | null;
    trade_count?: number | null;
    status?: string;
  };
  optimizer?: ReviewOptimizerSummary;
  generator?: ReviewGeneratorSummary;
  testdata?: { config?: Record<string, unknown>; dataset_id?: string | null; summary?: Record<string, unknown> };
  analysis?: {
    artifact_count?: number;
    artifacts?: { id?: string; type?: string; title?: string; subtitle?: string; layer_name?: string; png_file?: string }[];
    images?: string[];
    image_urls?: Record<string, string>;
    context?: Record<string, unknown>;
  };
  representation?: 'archive' | 'extracted';
  generator_run_id?: string;
  generator_link?: ReviewLinkProvenance;
  on_disk?: boolean;
  summary?: Record<string, unknown> & { label_distribution?: Record<string, number>; total_images?: number };
  example_filenames?: string[];
  filename_coverage?: { symbols?: string; period_start?: string; period_end?: string };
}

export type ReviewAssetKind = ReviewAssetDetail['kind'];

export const reviewApi = {
  getOverview(): Promise<ReviewOverviewResponse> {
    return apiRequest<ReviewOverviewResponse>('/api/review/overview');
  },
  getAsset(kind: ReviewAssetKind, id: string): Promise<ReviewAssetDetail> {
    return apiRequest<ReviewAssetDetail>(`/api/review/assets/${kind}/${encodeURIComponent(id)}`);
  },
  updateRunLabel(runId: string, patch: LibraryLabelPatch): Promise<LibraryLabelOverlay & { run_id: string }> {
    return apiRequest<LibraryLabelOverlay & { run_id: string }>(
      `/api/review/labels/run/${encodeURIComponent(runId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    );
  },
  listExperiments(): Promise<{ experiments: ExperimentFolder[] }> {
    return apiRequest<{ experiments: ExperimentFolder[] }>('/api/review/experiments');
  },
  createExperiment(body: { name: string; description?: string; notes?: string }): Promise<ExperimentFolder> {
    return apiRequest<ExperimentFolder>('/api/review/experiments', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getExperiment(id: string): Promise<ExperimentFolder> {
    return apiRequest<ExperimentFolder>(`/api/review/experiments/${encodeURIComponent(id)}`);
  },
  updateExperiment(
    id: string,
    patch: { name?: string; description?: string | null; notes?: string | null; archived?: boolean },
  ): Promise<ExperimentFolder> {
    return apiRequest<ExperimentFolder>(`/api/review/experiments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
  deleteExperiment(id: string): Promise<{ ok: boolean }> {
    return apiRequest<{ ok: boolean }>(`/api/review/experiments/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  addExperimentMember(
    experimentId: string,
    body: { kind: 'model' | 'dataset' | 'run'; asset_id: string; from_experiment_id?: string },
  ): Promise<ExperimentFolder> {
    return apiRequest<ExperimentFolder>(
      `/api/review/experiments/${encodeURIComponent(experimentId)}/members`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  removeExperimentMember(experimentId: string, kind: string, assetId: string): Promise<ExperimentFolder> {
    return apiRequest<ExperimentFolder>(
      `/api/review/experiments/${encodeURIComponent(experimentId)}/members/${encodeURIComponent(kind)}/${encodeURIComponent(assetId)}`,
      { method: 'DELETE' },
    );
  },
  suggestExperiments(refs: { kind: string; asset_id: string }[]): Promise<{
    experiments: ExperimentFolder[];
    unambiguous_id: string | null;
    ambiguous: boolean;
  }> {
    const kinds = refs.map((r) => r.kind).join(',');
    const asset_ids = refs.map((r) => r.asset_id).join(',');
    const q = new URLSearchParams({ kinds, asset_ids });
    return apiRequest(`/api/review/experiments/suggest?${q}`);
  },
};

// ===== Internal model registry (trained + uploaded, selectable without reupload) =====

export interface InternalModel {
  model_id: string;
  kind: 'trained' | 'uploaded';
  name?: string | null;
  model_path?: string | null;
  training_run_id?: string | null;
  dataset_id?: string | null;
  generator_run_id?: string | null;
  symbols?: string | null;
  timeframe?: string | null;
  timespan_unit?: string | null;
  timespan_count?: number | null;
  horizon_bars?: number | null;
  take_profit_fraction?: number | null;
  stop_loss_fraction?: number | null;
  image_dimension?: number | null;
  metrics?: Record<string, number> | null;
  /** Recorded training setup from the run summary. Absent fields were not stored. */
  setup?: {
    architecture?: string | null;
    val_split?: number | null;
    validation_method?: string | null;
    selection_monitor?: string | null;
  } | null;
  created_at?: number | string | null;
  metadata_available: boolean;
  download_url?: string | null;
  // User-editable library organization overlay:
  display_name?: string | null;
  auto_name?: string | null;
  tags?: string[];
  favorite?: boolean;
  archived?: boolean;
  notes?: string | null;
  lifecycle?: ModelLifecycle | null;
  improve?: ModelImproveLink | null;
}

/** Partial update to an asset's user label (rename / tags / favorite / archive / notes). */
export interface LibraryLabelPatch {
  display_name?: string | null;
  tags?: string[];
  favorite?: boolean;
  archived?: boolean;
  notes?: string | null;
}

export interface LibraryLabelOverlay {
  display_name?: string | null;
  tags?: string[];
  favorite?: boolean;
  archived?: boolean;
  notes?: string | null;
}

export const internalModelsApi = {
  list(): Promise<{ models: InternalModel[] }> {
    return apiRequest<{ models: InternalModel[] }>('/api/models');
  },
  updateLabel(modelId: string, patch: LibraryLabelPatch): Promise<LibraryLabelOverlay & { model_id: string }> {
    return apiRequest<LibraryLabelOverlay & { model_id: string }>(
      `/api/models/${encodeURIComponent(modelId)}/label`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    );
  },
};

// ===== Improve: improvement sessions around one original model =====

export type ImproveVerdictId =
  | 'clearly_improved'
  | 'no_clear_difference'
  | 'insufficient_evidence'
  | 'worse'
  | 'not_comparable'
  | 'pending'
  | 'replicate';

export interface ImproveMetrics {
  roc_auc: number | null;
  pr_auc: number | null;
  balanced_accuracy: number | null;
  log_loss: number | null;
  val_loss: number | null;
  val_accuracy: number | null;
  train_val_gap: number | null;
  parameters: number | null;
  saved_epoch: number | null;
  epochs_trained: number | null;
  n_val: number | null;
  majority_share: number | null;
}

export interface ImproveVerdict {
  verdict: ImproveVerdictId;
  reason: string;
  metric?: string;
  difference?: number;
  variant_mean?: number;
  baseline_mean?: number;
  variant_runs?: number;
  baseline_runs?: number;
  margin?: number;
  seed_sd?: number;
  sampling_se?: number | null;
  efficiency?: string;
  replicate_ids?: string[];
}

export interface ImproveDecision {
  decision: 'kept' | 'discarded' | null;
  decided_at: number | null;
  preferred: boolean;
  history: { action: string; at: number; preferred?: boolean }[];
}

export type ImproveGroup = 'queued' | 'running' | 'awaiting_decision' | 'kept' | 'archived' | 'failed';

export interface ImproveExperiment {
  run_id: string;
  name?: string | null;
  display_name?: string | null;
  status: string;
  group: ImproveGroup;
  lifecycle: ModelLifecycle;
  created_at?: number | null;
  variant_key?: string | null;
  replicate?: number | null;
  preset?: string | null;
  origin?: string | null;
  parent_run_id?: string | null;
  /** False for older experiments launched from another variant (changes stack). */
  direct: boolean;
  chain: string[];
  recorded_changes: string[];
  changed: { setting: string; label: string; from: unknown; to: unknown }[];
  unchanged: string[];
  seed?: number | null;
  metrics: ImproveMetrics | null;
  deltas: Partial<Record<'roc_auc' | 'pr_auc' | 'balanced_accuracy' | 'log_loss' | 'val_loss' | 'train_val_gap', number | null>> | null;
  verdict: ImproveVerdict;
  is_replicate: boolean;
  decision: ImproveDecision | null;
  selection?: 'validation_only' | 'test_results' | null;
}

export interface ImproveSession {
  session_id: string;
  requested_run_id: string;
  opened_from_variant: boolean;
  chain: string[];
  anchor: {
    run_id: string;
    name?: string | null;
    display_name?: string | null;
    status: string;
    created_at?: number | null;
    metrics: ImproveMetrics | null;
    experiment?: ExperimentSummary | null;
  };
  noise: { baseline_run_ids: string[]; baseline_runs: number; required: number; seed_sd: number | null; sufficient: boolean };
  experiments: ImproveExperiment[];
  counts: Record<ImproveGroup, number>;
  selection: { history: ExperimentRecord['selection_history']; status: 'original' | 'validation_only' | 'test_results' };
}

export const improveApi = {
  /** ``asAnchor``: open the session in which this ordinary or kept model is the original. */
  session(runId: string, asAnchor = false): Promise<ImproveSession> {
    return apiRequest<ImproveSession>(`/api/improve/sessions/${encodeURIComponent(runId)}${asAnchor ? '?anchor=self' : ''}`);
  },
  decide(
    runId: string,
    decision: 'keep' | 'discard' | 'restore',
    preferred = false,
  ): Promise<{ run_id: string; decision: ImproveDecision; lifecycle: ModelLifecycle }> {
    return apiRequest(`/api/improve/candidates/${encodeURIComponent(runId)}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision, preferred, confirm: true }),
    });
  },
};

// ===== Extracted datasets registry (selectable folders for training / testing) =====

export interface DatasetListItem {
  dataset_id: string;
  name: string;
  kind: 'training' | 'test' | 'unknown';
  total_images?: number | null;
  symbols?: string | null;
  timeframe?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  generator_run_id?: string | null;
  created_at?: number | null;
  example_filenames?: string[];
  // User-editable library organization overlay:
  display_name?: string | null;
  auto_name?: string | null;
  tags?: string[];
  favorite?: boolean;
  archived?: boolean;
  notes?: string | null;
}

export const datasetsApi = {
  list(): Promise<{ datasets: DatasetListItem[] }> {
    return apiRequest<{ datasets: DatasetListItem[] }>('/api/datasets');
  },
  updateLabel(datasetId: string, patch: LibraryLabelPatch): Promise<LibraryLabelOverlay & { dataset_id: string }> {
    return apiRequest<LibraryLabelOverlay & { dataset_id: string }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/label`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    );
  },
};

// Utility functions
export function formatEta(elapsedSeconds: number, percentComplete: number): string {
  if (percentComplete <= 0) return 'Calculating...';

  const remainingPercent = Math.max(0, 100 - percentComplete);
  const etaSeconds = (elapsedSeconds * remainingPercent) / percentComplete;

  if (etaSeconds < 60) {
    return `${Math.ceil(etaSeconds)}s remaining`;
  } else if (etaSeconds < 3600) {
    const minutes = Math.floor(etaSeconds / 60);
    const seconds = Math.ceil(etaSeconds % 60);
    return `${minutes}m ${seconds}s remaining`;
  } else {
    const hours = Math.floor(etaSeconds / 3600);
    const minutes = Math.floor((etaSeconds % 3600) / 60);
    return `${hours}h ${minutes}m remaining`;
  }
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${Math.floor(seconds)}s`;
  } else if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60);
    const secondsRemain = Math.floor(seconds % 60);
    return `${minutes}m ${secondsRemain}s`;
  } else {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${hours}h ${minutes}m`;
  }
}
