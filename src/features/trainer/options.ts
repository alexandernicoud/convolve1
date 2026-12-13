/**
 * Trainer 2.0 options on the Trainer page. The server validates every value again
 * (backend/runners/trainer_options.py); this module only builds the request, mirrors the checks
 * that are cheap to show early, and describes what each section changes and costs.
 */
import type {
  OptimizerSettings,
  ScheduleSettings,
  SelectionMetric,
  TrainerArchitecture,
  TrainerRunRequest,
  TransferMode,
  ValidationMethod,
  ValidationSource,
} from "@/lib/api";

export type TrainingMethodology = "ml" | "economic";
export type ResearchRetention = "standard" | "research_efficient" | "research_full";

export interface AdvancedOptions {
  /** Product bifurcation: ML (statistical selection) vs Economic (ASV/VTR selection). */
  training_methodology: TrainingMethodology;
  /** Optional Scientific Research Mode retention (not a third methodology). */
  research_retention: ResearchRetention;
  /** Additional research criteria; primary selection is always included server-side. */
  research_criteria: SelectionMetric[];
  validation_source: ValidationSource;
  /** Required when validation_source is external_dataset. */
  validation_dataset_id: string | null;
  validation_method: ValidationMethod;
  test_fraction: number;
  evaluate_test: boolean;
  purge_chart_windows: boolean;
  embargo_bars: number;
  /** null: taken from the dataset's generator settings. */
  label_horizon_bars: number | null;
  /** Bar size the horizon is counted in; only sent together with label_horizon_bars. */
  label_timeframe: "1d" | "1wk" | "1mo";
  optimizer: OptimizerSettings;
  lr_schedule: ScheduleSettings;
  /** null: the architecture's own default. */
  dropout: number | null;
  l2: number;
  early_stopping: { enabled: boolean; patience: number; min_delta: number; monitor: SelectionMetric };
  selection_metric: SelectionMetric;
  /** Shared threshold for threshold-dependent classification metrics and selection. */
  prediction_threshold: number;
  /** Shared per-side transaction costs (%; Backtester defaults). ASV uses a constant round-trip; VTR uses fill simulation. */
  economic_costs: { commission_pct: number; slippage_pct: number };
  /** VTR / Backtester execution constraints (ignored unless VTR is selected). */
  execution: {
    starting_capital: number;
    position_size_pct: number;
    max_exposure_pct: number;
    max_concurrent_positions: number;
  };
  class_weighting: "none" | "balanced";
  augmentation: string[];
  transfer: { mode: TransferMode; trainable_layers: number };
}

export const OPTIMIZER_DEFAULTS: Record<OptimizerSettings["name"], OptimizerSettings> = {
  adam: { name: "adam", learning_rate: 1e-3 },
  adamw: { name: "adamw", learning_rate: 1e-3, weight_decay: 1e-4 },
  sgd: { name: "sgd", learning_rate: 1e-2, momentum: 0.9, nesterov: true },
};

export const SCHEDULE_DEFAULTS: Record<ScheduleSettings["name"], ScheduleSettings> = {
  constant: { name: "constant" },
  reduce_on_plateau: { name: "reduce_on_plateau", factor: 0.5, patience: 2, min_learning_rate: 1e-6, monitor: "val_loss" },
  cosine: { name: "cosine", alpha: 0 },
  warmup_cosine: { name: "warmup_cosine", warmup_epochs: 1, alpha: 0 },
};

export const DEFAULT_OPTIONS: AdvancedOptions = {
  training_methodology: "ml",
  research_retention: "standard",
  research_criteria: [],
  validation_source: "internal",
  validation_dataset_id: null,
  validation_method: "chronological",
  test_fraction: 0,
  evaluate_test: false,
  purge_chart_windows: true,
  embargo_bars: 0,
  label_horizon_bars: null,
  label_timeframe: "1d",
  optimizer: OPTIMIZER_DEFAULTS.adam,
  lr_schedule: SCHEDULE_DEFAULTS.constant,
  dropout: null,
  l2: 0,
  early_stopping: { enabled: true, patience: 5, min_delta: 0, monitor: "val_loss" },
  selection_metric: "val_loss",
  prediction_threshold: 0.5,
  economic_costs: { commission_pct: 0.1, slippage_pct: 0.05 },
  execution: {
    starting_capital: 10_000,
    position_size_pct: 10,
    max_exposure_pct: 100,
    max_concurrent_positions: 10,
  },
  class_weighting: "none",
  augmentation: [],
  transfer: { mode: "scratch", trainable_layers: 20 },
};

export const ML_SELECTION_METRICS: readonly SelectionMetric[] = [
  "val_loss",
  "val_accuracy",
  "val_balanced_accuracy",
  "val_precision",
  "val_f1",
  "val_auc",
  "val_pr_auc",
];

export const ECONOMIC_SELECTION_METRICS: readonly SelectionMetric[] = ["val_asv", "val_vtr"];

export const METHODOLOGY_COPY: Record<
  TrainingMethodology,
  { title: string; subtitle: string; description: string }
> = {
  ml: {
    title: "ML Training",
    subtitle: "Optimise predictive performance.",
    description: "Select neural network checkpoints using conventional statistical validation metrics.",
  },
  economic: {
    title: "Economic Training",
    subtitle: "Optimise financial decision value.",
    description: "Select neural network checkpoints using the economic consequences of their predictions.",
  },
};

export const ASV_SHORT =
  "Annualised net value of positive predictions. Signals are evaluated independently and may overlap.";
export const VTR_SHORT =
  "Annualised simulated portfolio return under execution and capital constraints.";

export const SELECTION_LABEL: Record<SelectionMetric, string> = {
  val_loss: "Validation loss (lowest)",
  val_balanced_accuracy: "Validation balanced accuracy (highest)",
  val_auc: "Validation ROC-AUC (highest)",
  val_pr_auc: "Validation PR-AUC (highest)",
  val_accuracy: "Validation accuracy (highest)",
  val_precision: "Validation precision (highest)",
  val_f1: "Validation F1 (highest)",
  val_asv: "Annualised Signal Value (highest)",
  val_vtr: "Validation Trading Return (highest)",
};

/** Monitors for early stopping / reduce-on-plateau (includes ASV/VTR when eligible). */
export const MONITOR_LABEL: Record<SelectionMetric, string> = { ...SELECTION_LABEL };

export const THRESHOLD_DEPENDENT: ReadonlySet<SelectionMetric> = new Set([
  "val_accuracy",
  "val_balanced_accuracy",
  "val_precision",
  "val_f1",
  "val_asv",
  "val_vtr",
]);

export const ECONOMIC_SELECTION: ReadonlySet<SelectionMetric> = new Set(["val_asv", "val_vtr"]);

export const ASV_DESCRIPTION =
  "Annualised Signal Value measures the annualised sum of estimated net returns associated with positive predictions. Signals are evaluated independently and may overlap. ASV is not an annualised portfolio return.";

export const VTR_DESCRIPTION =
  "Validation Trading Return measures simulated portfolio performance during the validation period under the configured execution and capital constraints. It is not independent out-of-sample performance.";

/** Switch methodology while preserving shared hyperparameters; remembers last selection per side. */
export function applyMethodology(
  o: AdvancedOptions,
  next: TrainingMethodology,
  remembered: { ml: SelectionMetric; economic: SelectionMetric },
): { opts: AdvancedOptions; remembered: { ml: SelectionMetric; economic: SelectionMetric } } {
  const rem = { ...remembered };
  if (o.training_methodology === "ml") rem.ml = o.selection_metric;
  else rem.economic = o.selection_metric;

  if (next === "economic") {
    const selection = ECONOMIC_SELECTION.has(rem.economic) ? rem.economic : "val_asv";
    return {
      remembered: rem,
      opts: {
        ...o,
        training_methodology: "economic",
        selection_metric: selection,
        validation_source: "external_dataset",
        validation_method: "chronological",
        // Economic early-stopping may follow the economic metric; LR schedule stays independent.
        early_stopping: {
          ...o.early_stopping,
          monitor: ECONOMIC_SELECTION.has(o.early_stopping.monitor) ? o.early_stopping.monitor : selection,
        },
      },
    };
  }
  const selection = ML_SELECTION_METRICS.includes(rem.ml) ? rem.ml : "val_loss";
  return {
    remembered: rem,
    opts: {
      ...o,
      training_methodology: "ml",
      selection_metric: selection,
      early_stopping: {
        ...o.early_stopping,
        monitor: ECONOMIC_SELECTION.has(o.early_stopping.monitor) ? "val_loss" : o.early_stopping.monitor,
      },
    },
  };
}

export const SCHEDULE_LABEL: Record<ScheduleSettings["name"], string> = {
  constant: "Constant",
  reduce_on_plateau: "Reduce on plateau",
  cosine: "Cosine decay",
  warmup_cosine: "Warmup, then cosine decay",
};

export const OPTIMIZER_LABEL: Record<OptimizerSettings["name"], string> = {
  adam: "Adam",
  adamw: "AdamW (decoupled weight decay)",
  sgd: "SGD with momentum",
};

export type SectionId =
  | "architecture"
  | "optimizer"
  | "schedule"
  | "regularization"
  | "imbalance"
  | "validation"
  | "augmentation"
  | "reproducibility"
  | "selection"
  | "research";

/** What a section changes, what it costs, and the trap to avoid. Shown inside each section. */
export const SECTION_COPY: Record<SectionId, { title: string; effect: string; cost: string }> = {
  architecture: {
    title: "Architecture configuration",
    effect: "Dropout and an L2 penalty on the weights, and for pretrained networks how much of the network is trained.",
    cost: "No change in credits. Fine-tuning more layers trains slower than training only the new head.",
  },
  optimizer: {
    title: "Optimizer",
    effect: "How weights are updated from the gradient. Adam with learning rate 0.001 is the setting every earlier model used.",
    cost: "No change in credits or time per epoch.",
  },
  schedule: {
    title: "Learning-rate schedule",
    effect:
      "How the learning rate changes during training. Plateau reduction monitors its own metric (default: validation BCE), independent of checkpoint selection.",
    cost: "No change in credits. A resumed run continues the schedule exactly where it stopped.",
  },
  regularization: {
    title: "Early stopping",
    effect:
      "When training stops. The monitor is independent of checkpoint selection; the saved weights still come from the selection metric.",
    cost: "Credits are priced on the maximum epochs; stopping early does not change the price. Turn it off to run a fixed number of epochs.",
  },
  imbalance: {
    title: "Class imbalance",
    effect: "Balanced weights make both labels count equally in the training loss. Validation and test always keep their natural label mix.",
    cost: "No change in credits. Expect more label-1 predictions and different precision and recall.",
  },
  validation: {
    title: "Validation and purging",
    effect:
      "Which charts are held out — an internal split of the training set, or a separate chronological validation dataset — and which training charts are purged for non-overlap.",
    cost: "Held-out and purged charts are not trained on. A separate validation dataset used for checkpoint selection is not an independent out-of-sample test set.",
  },
  augmentation: {
    title: "Augmentation",
    effect: "Small random changes to training images only. Flips, rotations and crops are not offered because they change what the label means.",
    cost: "Slightly slower epochs; no change in credits.",
  },
  reproducibility: {
    title: "Reproducibility",
    effect:
      "The seed fixes initial weights, dropout, shuffling and augmentation. With the same data, settings, seed and software, a run on the same hardware reproduces bit for bit.",
    cost: "Deterministic operations can be slightly slower. Different CPUs or a GPU can differ in the last decimal places.",
  },
  selection: {
    title: "Evaluation and model selection",
    effect:
      "The validation metric that picks the saved epoch. Training still minimises binary cross-entropy. Different metrics can pick different epochs; threshold-dependent metrics use the prediction threshold below.",
    cost: "Never the test period and never backtest profit: tuning on either would make those numbers optimistic.",
  },
  research: {
    title: "Scientific Research Mode",
    effect:
      "Optional multi-criterion checkpoint retention on one training trajectory. The primary methodology still chooses the main saved model; research criteria retain additional weights-only checkpoints and validation predictions.",
    cost: "No credit change. Efficient/Full modes use more disk for weights and per-epoch predictions.",
  },
};

export const RESEARCH_RETENTION_LABEL: Record<ResearchRetention, string> = {
  standard: "Standard",
  research_efficient: "Research — Efficient",
  research_full: "Research — Full",
};

export const RESEARCH_CRITERION_LABEL: Record<SelectionMetric, string> = {
  val_loss: "Lowest validation BCE",
  val_accuracy: "Highest validation accuracy",
  val_balanced_accuracy: "Highest validation balanced accuracy",
  val_precision: "Highest validation precision",
  val_f1: "Highest validation F1",
  val_auc: "Highest validation ROC-AUC",
  val_pr_auc: "Highest validation PR-AUC",
  val_asv: "Highest Annualised Signal Value",
  val_vtr: "Highest Validation Trading Return",
};

const near = (a: number | undefined | null, b: number | undefined | null) => (a ?? NaN) === (b ?? NaN) || Math.abs((a ?? 0) - (b ?? 0)) < 1e-12;

function sameShallow(a: object, b: object): boolean {
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => {
    const x = (a as Record<string, unknown>)[k];
    const y = (b as Record<string, unknown>)[k];
    return typeof x === "number" && typeof y === "number" ? near(x, y) : x === y;
  });
}

/** Sections whose settings differ from the defaults (shown as "Changed" on the section header). */
export function changedSections(o: AdvancedOptions, seed: number, defaultSeed = 7): Set<SectionId> {
  const d = DEFAULT_OPTIONS;
  const out = new Set<SectionId>();
  if (o.dropout !== d.dropout || o.l2 !== d.l2 || o.transfer.mode !== d.transfer.mode) out.add("architecture");
  if (!sameShallow(o.optimizer, OPTIMIZER_DEFAULTS[o.optimizer.name]) || o.optimizer.name !== d.optimizer.name) out.add("optimizer");
  if (o.lr_schedule.name !== d.lr_schedule.name || !sameShallow(o.lr_schedule, SCHEDULE_DEFAULTS[o.lr_schedule.name])) out.add("schedule");
  if (!sameShallow(o.early_stopping, d.early_stopping)) out.add("regularization");
  if (o.class_weighting !== d.class_weighting) out.add("imbalance");
  if (
    o.validation_source !== d.validation_source ||
    o.validation_dataset_id !== d.validation_dataset_id ||
    o.validation_method !== d.validation_method ||
    o.test_fraction !== d.test_fraction ||
    o.evaluate_test !== d.evaluate_test ||
    o.purge_chart_windows !== d.purge_chart_windows ||
    o.embargo_bars !== d.embargo_bars ||
    o.label_horizon_bars !== d.label_horizon_bars
  )
    out.add("validation");
  if (o.augmentation.length) out.add("augmentation");
  if (seed !== defaultSeed) out.add("reproducibility");
  if (
    o.training_methodology !== d.training_methodology ||
    o.selection_metric !== d.selection_metric ||
    o.prediction_threshold !== d.prediction_threshold ||
    o.economic_costs.commission_pct !== d.economic_costs.commission_pct ||
    o.economic_costs.slippage_pct !== d.economic_costs.slippage_pct ||
    o.execution.starting_capital !== d.execution.starting_capital ||
    o.execution.position_size_pct !== d.execution.position_size_pct ||
    o.execution.max_exposure_pct !== d.execution.max_exposure_pct ||
    o.execution.max_concurrent_positions !== d.execution.max_concurrent_positions
  )
    out.add("selection");
  if (
    o.research_retention !== d.research_retention ||
    o.research_criteria.join(",") !== d.research_criteria.join(",")
  )
    out.add("research");
  return out;
}

/** Problems the server would reject, phrased for the form. null when the options are valid. */
export function optionsProblem(o: AdvancedOptions, arch?: TrainerArchitecture | null): string | null {
  if (o.optimizer.name === "adamw" && (o.optimizer.weight_decay ?? 0) > 0 && o.l2 > 0) {
    return "AdamW weight decay and an L2 penalty both shrink the weights; set one of them to 0.";
  }
  if (o.transfer.mode !== "scratch" && arch && !arch.supports_transfer) {
    return `${arch.label} has no pretrained weights; train it from scratch.`;
  }
  if (o.test_fraction < 0 || o.test_fraction > 0.4) return "The test share must be between 0% and 40%.";
  if (o.validation_source === "external_dataset" && !o.validation_dataset_id) {
    return "Choose a separate chronological validation dataset.";
  }
  if (o.training_methodology === "economic" && o.validation_source !== "external_dataset") {
    return "Economic Training requires a separate chronological validation dataset.";
  }
  if (o.training_methodology === "economic" && !o.validation_dataset_id) {
    return "Choose a verified natural chronological validation dataset for Economic Training.";
  }
  if (o.training_methodology === "ml" && ECONOMIC_SELECTION.has(o.selection_metric)) {
    return "ASV and VTR are only available under Economic Training.";
  }
  if (o.training_methodology === "economic" && !ECONOMIC_SELECTION.has(o.selection_metric)) {
    return "Economic Training checkpoint selection must be ASV or VTR.";
  }
  const researchEconomic = o.research_criteria.some((m) => ECONOMIC_SELECTION.has(m));
  if (
    (o.research_retention === "research_efficient" || o.research_retention === "research_full") &&
    (researchEconomic || ECONOMIC_SELECTION.has(o.selection_metric)) &&
    o.validation_source !== "external_dataset"
  ) {
    return "Research criteria that include ASV or VTR require a separate chronological validation dataset.";
  }
  if (
    (o.research_retention === "research_efficient" || o.research_retention === "research_full") &&
    researchEconomic &&
    o.validation_source === "external_dataset" &&
    !o.validation_dataset_id
  ) {
    return "Choose a verified chronological validation dataset before launching research with ASV or VTR criteria.";
  }
  if (ECONOMIC_SELECTION.has(o.selection_metric) && o.validation_source !== "external_dataset") {
    return o.selection_metric === "val_vtr"
      ? "Validation Trading Return requires a separate chronological validation dataset."
      : "Annualised Signal Value requires a separate chronological validation dataset.";
  }
  if (!(o.economic_costs.commission_pct >= 0 && o.economic_costs.commission_pct <= 10)) {
    return "Commission must be between 0% and 10% per side.";
  }
  if (!(o.economic_costs.slippage_pct >= 0 && o.economic_costs.slippage_pct <= 10)) {
    return "Slippage must be between 0% and 10% per side.";
  }
  if (!(o.execution.starting_capital >= 1 && o.execution.starting_capital <= 1e9)) {
    return "Starting capital must be between 1 and 1e9.";
  }
  if (!(o.execution.position_size_pct > 0 && o.execution.position_size_pct <= 100)) {
    return "Position size must be between 0.1% and 100% of equity.";
  }
  if (!(o.execution.max_exposure_pct > 0 && o.execution.max_exposure_pct <= 100)) {
    return "Max exposure must be between 0.1% and 100%.";
  }
  if (!(o.execution.max_concurrent_positions >= 1 && o.execution.max_concurrent_positions <= 500)) {
    return "Max concurrent positions must be between 1 and 500.";
  }
  const lr = o.optimizer.learning_rate;
  if (lr == null || Number.isNaN(lr) || !(lr >= 1e-6 && lr <= 1)) return "The learning rate must be between 0.000001 and 1.";
  if (o.dropout != null && (o.dropout < 0 || o.dropout > 0.8)) return "Dropout must be between 0 and 0.8.";
  if (o.early_stopping.enabled && (o.early_stopping.patience < 1 || o.early_stopping.patience > 100)) {
    return "Early-stopping patience must be between 1 and 100 epochs.";
  }
  if (!(o.prediction_threshold >= 0 && o.prediction_threshold <= 1)) {
    return "The prediction threshold must be between 0 and 1.";
  }
  if (o.lr_schedule.name === "reduce_on_plateau" && o.lr_schedule.monitor == null) {
    return "Choose a learning-rate schedule monitor.";
  }
  return null;
}

/**
 * Request fields for these options. Defaults are omitted, so a run with untouched settings sends
 * the same request whether or not this page knows about an option.
 */
export function optionsRequest(o: AdvancedOptions): Partial<TrainerRunRequest> {
  const d = DEFAULT_OPTIONS;
  const req: Partial<TrainerRunRequest> = {};
  // Always persist methodology so the backend can validate and historical runs remain explicit.
  req.training_methodology = o.training_methodology;
  if (o.research_retention !== d.research_retention) req.research_retention = o.research_retention;
  if (o.research_retention !== "standard" || o.research_criteria.length) {
    req.research_retention = o.research_retention;
    req.research_criteria = [...o.research_criteria];
  }
  if (
    o.research_retention !== "standard" &&
    (o.research_criteria.some((m) => ECONOMIC_SELECTION.has(m)) || ECONOMIC_SELECTION.has(o.selection_metric))
  ) {
    req.economic_costs = { ...o.economic_costs };
    if (o.research_criteria.includes("val_vtr") || o.selection_metric === "val_vtr") {
      req.execution = { ...o.execution };
    }
  }
  if (o.validation_source !== d.validation_source || o.training_methodology === "economic") {
    req.validation_source = o.validation_source;
  }
  if (o.validation_source === "external_dataset" && o.validation_dataset_id) {
    req.validation_source = "external_dataset";
    req.validation_dataset_id = o.validation_dataset_id;
  } else if (o.validation_method !== d.validation_method) {
    req.validation_method = o.validation_method;
  }
  if (o.test_fraction > 0) {
    req.test_fraction = o.test_fraction;
    if (o.evaluate_test) req.evaluate_test = true;
  }
  if (!o.purge_chart_windows) req.purge_chart_windows = false;
  if (o.embargo_bars > 0) req.embargo_bars = o.embargo_bars;
  if (o.label_horizon_bars != null) {
    req.label_horizon_bars = o.label_horizon_bars;
    req.label_timeframe = o.label_timeframe;
  }
  if (o.optimizer.name !== d.optimizer.name || !sameShallow(o.optimizer, OPTIMIZER_DEFAULTS[o.optimizer.name])) {
    req.optimizer = { ...o.optimizer };
  }
  if (o.lr_schedule.name !== "constant") req.lr_schedule = { ...o.lr_schedule };
  if (o.dropout != null || o.l2 > 0) {
    req.regularization = { ...(o.dropout != null ? { dropout: o.dropout } : {}), ...(o.l2 > 0 ? { l2: o.l2 } : {}) };
  }
  if (!sameShallow(o.early_stopping, d.early_stopping)) req.early_stopping = { ...o.early_stopping };
  if (o.selection_metric !== d.selection_metric || o.training_methodology === "economic") {
    req.selection_metric = o.selection_metric;
  }
  if (o.prediction_threshold !== d.prediction_threshold || o.training_methodology === "economic") {
    req.prediction_threshold = o.prediction_threshold;
  }
  if (
    o.economic_costs.commission_pct !== d.economic_costs.commission_pct ||
    o.economic_costs.slippage_pct !== d.economic_costs.slippage_pct ||
    ECONOMIC_SELECTION.has(o.selection_metric)
  ) {
    req.economic_costs = { ...o.economic_costs };
  }
  if (
    o.selection_metric === "val_vtr" ||
    o.execution.starting_capital !== d.execution.starting_capital ||
    o.execution.position_size_pct !== d.execution.position_size_pct ||
    o.execution.max_exposure_pct !== d.execution.max_exposure_pct ||
    o.execution.max_concurrent_positions !== d.execution.max_concurrent_positions
  ) {
    req.execution = { ...o.execution };
  }
  if (o.class_weighting !== d.class_weighting) req.class_weighting = o.class_weighting;
  if (o.augmentation.length) req.augmentation = [...o.augmentation].sort();
  if (o.transfer.mode !== "scratch") {
    req.transfer = o.transfer.mode === "fine_tune" ? { ...o.transfer } : { mode: o.transfer.mode };
  }
  return req;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** One line per non-default choice, for the pre-run review. */
export function describeOptions(o: AdvancedOptions, seed: number): string[] {
  const out: string[] = [];
  const opt = o.optimizer;
  out.push(
    `${OPTIMIZER_LABEL[opt.name]}, learning rate ${opt.learning_rate}` +
      (opt.name === "adamw" ? `, weight decay ${opt.weight_decay}` : "") +
      (opt.name === "sgd" ? `, momentum ${opt.momentum}` : "") +
      (opt.clipnorm ? `, gradients clipped at norm ${opt.clipnorm}` : ""),
  );
  out.push(
    `Learning rate: ${SCHEDULE_LABEL[o.lr_schedule.name].toLowerCase()}` +
      (o.lr_schedule.name === "reduce_on_plateau" && o.lr_schedule.monitor
        ? ` (monitors ${SELECTION_LABEL[o.lr_schedule.monitor as SelectionMetric] ?? o.lr_schedule.monitor})`
        : ""),
  );
  out.push(`Methodology: ${o.training_methodology === "economic" ? "Economic Training" : "ML Training"}`);
  out.push(`Training objective: binary cross-entropy`);
  out.push(`Checkpoint selection: ${SELECTION_LABEL[o.selection_metric].toLowerCase()}`);
  if (o.research_retention !== "standard") {
    out.push(`Research retention: ${RESEARCH_RETENTION_LABEL[o.research_retention]}`);
    const crit = [o.selection_metric, ...o.research_criteria.filter((m) => m !== o.selection_metric)];
    out.push(`Research criteria: ${crit.map((m) => RESEARCH_CRITERION_LABEL[m] ?? m).join("; ")}`);
  }
  if (THRESHOLD_DEPENDENT.has(o.selection_metric) || o.prediction_threshold !== 0.5) {
    out.push(`Prediction threshold ${o.prediction_threshold}`);
  }
  if (o.training_methodology === "economic" || o.selection_metric === "val_asv") {
    out.push(
      `Transaction costs: commission ${o.economic_costs.commission_pct}%/side, slippage ${o.economic_costs.slippage_pct}%/side` +
        (o.selection_metric === "val_asv" ? " (ASV constant round-trip)" : " (VTR fill model)"),
    );
  }
  if (o.selection_metric === "val_vtr") {
    out.push(
      `VTR execution: capital ${o.execution.starting_capital}, position ${o.execution.position_size_pct}% equity, max ${o.execution.max_concurrent_positions} positions, max exposure ${o.execution.max_exposure_pct}%`,
    );
  }
  out.push(
    o.early_stopping.enabled
      ? `Early stopping on ${SELECTION_LABEL[o.early_stopping.monitor] ?? o.early_stopping.monitor} after ${o.early_stopping.patience} epochs without improvement${o.early_stopping.min_delta ? ` (by more than ${o.early_stopping.min_delta})` : ""}`
      : "No early stopping: every configured epoch runs; the selection metric still picks the saved weights",
  );
  if (o.dropout != null || o.l2 > 0) {
    out.push(
      [o.dropout != null ? `dropout ${o.dropout}` : null, o.l2 > 0 ? `L2 penalty ${o.l2}` : null].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase()),
    );
  }
  if (o.class_weighting === "balanced") out.push("Training loss weighted so both labels count equally");
  if (o.augmentation.length) out.push(`Augmentation: ${o.augmentation.join(", ").replace(/_/g, " ")}`);
  if (o.transfer.mode !== "scratch") {
    out.push(o.transfer.mode === "frozen" ? "ImageNet weights, frozen; only the new head trains" : `ImageNet weights; the last ${o.transfer.trainable_layers} layers are fine-tuned`);
  }
  if (o.validation_source === "external_dataset") {
    out.push(
      `Separate chronological validation dataset${o.validation_dataset_id ? ` (${o.validation_dataset_id})` : ""} — not an independent test set once used for checkpoint selection`,
    );
  } else {
    out.push(
      o.validation_method === "chronological"
        ? "Internal validation: most recent period of the training dataset"
        : "Internal validation: random sample of the training dataset",
    );
  }
  if (o.test_fraction > 0) {
    out.push(
      `Latest ${pct(o.test_fraction)} of the training dataset reserved as a test period${o.evaluate_test ? ", evaluated once after training" : ", not evaluated (kept untouched)"}`,
    );
  }
  out.push(`Seed ${seed}`);
  return out;
}

export const PURGE_REASON: Record<string, string> = {
  label_window_overlaps_val: "outcome window reaches the validation period",
  label_window_overlaps_test: "outcome window reaches the test period",
  chart_window_overlaps_val: "chart window overlaps the validation period",
  chart_window_overlaps_test: "chart window overlaps the test period",
  duplicate_in_validation: "same sample id also in the validation dataset",
  no_date: "no dates in the file name",
};

export const METADATA_SOURCE: Record<string, string> = {
  provenance: "recorded bars per chart",
  calendar_upper_bound: "file-name dates plus the horizon (calendar upper bound)",
  dates_only: "file-name dates only (outcome window unknown)",
  undated: "no dates",
};
