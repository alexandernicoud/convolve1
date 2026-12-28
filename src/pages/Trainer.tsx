import { type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, ClipboardCheck, Loader2, Play, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";
import ToolLayout from "@/components/ToolLayout";
import DatasetUploader from "@/components/DatasetUploader";
import TestDataGeneratorModal from "@/components/TestDataGeneratorModal";
import { type SelectionMetric, type OptimizerSettings, type ScheduleSettings } from "@/lib/api";
import { RunCost, RunCostHint } from "@/components/RunCostHint";
import { cx, PanelTitle, StatusPill, surface } from "@/features/review/components/primitives";
import { StepHeading } from "@/components/workspace/ToolUI";
import { DEFAULT_ARCHITECTURE } from "@/features/trainer/architecture";
import {
  OPTIMIZER_DEFAULTS,
  OPTIMIZER_LABEL,
  SCHEDULE_DEFAULTS,
  SCHEDULE_LABEL,
  SECTION_COPY,
  ASV_DESCRIPTION,
  ASV_SHORT,
  VTR_DESCRIPTION,
  VTR_SHORT,
  ECONOMIC_SELECTION,
  ECONOMIC_SELECTION_METRICS,
  ML_SELECTION_METRICS,
  METHODOLOGY_COPY,
  MONITOR_LABEL,
  RESEARCH_CRITERION_LABEL,
  RESEARCH_RETENTION_LABEL,
  SELECTION_LABEL,
  THRESHOLD_DEPENDENT,
  describeOptions,
  type AdvancedOptions,
  type ResearchRetention,
  type SectionId,
  type TrainingMethodology,
} from "@/features/trainer/options";
import { SplitPreviewView } from "@/features/trainer/SplitPreview";
import { YourModels } from "@/features/trainer/YourModels";
import { STANDARD, runStatus, sessionPath, useTrainerConfig } from "@/features/trainer/state";
import { NumericInput } from "@/components/forms/NumericInput";
import { fmtDateTime, fmtInt } from "@/lib/viz/format";
import { datasetListLabel } from "@/features/review/lib/naming";
import { ExperimentSelector } from "@/features/review/components/ExperimentSelector";
import { OperationConflictNotice, SubmissionUncertainty } from "@/features/reliability";

const fieldClass =
  "w-full rounded-lg border border-white/12 bg-[#0a0a0a]/70 h-10 px-3 text-[13px] text-[#F5F5F5] placeholder-[#F5F5F5]/40 focus:border-white/30 focus:ring-1 focus:ring-white/50";
const smallField =
  "mt-1 w-full rounded-lg border border-white/12 bg-[#0a0a0a]/70 px-3 py-2 text-[13.5px] text-[#F5F5F5] placeholder-[#F5F5F5]/35 focus:border-white/30 focus:ring-1 focus:ring-white/50";
const smallLabel = "text-[12.5px] text-[#F5F5F5]/50";
const hint = "mt-1.5 text-[12.5px] leading-relaxed text-white/45";

/** Number input with draft-string editing; commits on blur / Enter (no keystroke coercion). */
function NumField({
  label,
  value,
  onChange,
  min,
  max,
  step,
  placeholder,
  disabled,
  help,
  integer,
  emptyAs = "restore",
}: {
  label: string;
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  min?: number;
  max?: number;
  step?: number | "any";
  placeholder?: string;
  disabled?: boolean;
  help?: string;
  integer?: boolean;
  emptyAs?: "null" | "nan" | "restore";
}) {
  return (
    <NumericInput
      label={label}
      labelClassName={smallLabel}
      help={help}
      value={value}
      onChange={onChange}
      min={min}
      max={max}
      placeholder={placeholder}
      disabled={disabled}
      integer={integer ?? (step === 1)}
      emptyAs={emptyAs}
      className={cx(smallField, "font-digits tabular-nums disabled:opacity-50")}
    />
  );
}

/** One expandable Advanced Training section with its effect and cost explanation. */
function AdvancedSection({
  id,
  open,
  changed,
  onToggle,
  help,
  children,
}: {
  id: SectionId;
  open: boolean;
  changed: boolean;
  onToggle: () => void;
  help: string;
  children: ReactNode;
}) {
  const copy = SECTION_COPY[id];
  return (
    <div className="border-t border-white/[0.07] first:border-t-0" data-help={help}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-[13.5px] text-white/75 transition hover:text-white"
      >
        <span>{copy.title}</span>
        <span className="flex items-center gap-2 text-[11.5px] text-white/40">
          {changed ? <span className="rounded-full border border-white/25 px-2 py-0.5 text-white/75">Changed</span> : "Default"}
          <ChevronDown className={cx("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
        </span>
      </button>
      {open ? (
        <div className="space-y-4 px-4 pb-4">
          <div className="space-y-1 rounded-lg bg-white/[0.025] px-3 py-2">
            <p className="text-[12.5px] leading-relaxed text-white/60">{copy.effect}</p>
            <p className="text-[12.5px] leading-relaxed text-white/40">{copy.cost}</p>
          </div>
          {children}
        </div>
      ) : null}
    </div>
  );
}

export default function Trainer() {
  const {
    navigate,
    config,
    setConfig,
    opts,
    patchOpts,
    setOptimizer,
    setSchedule,
    setMethodology,
    isEconomic,
    catalog,
    augmentations,
    selectedArch,
    previewArch,
    effSeed,
    effValSplit,
    effEpochs,
    changed,
    showAdvanced,
    setShowAdvanced,
    openSections,
    toggleSection,
    reviewing,
    setReviewing,
    reviewRef,
    error,
    setError,
    starting,
    trainingDataset,
    manualUploadedDataset,
    setManualUploadedDataset,
    libraryDataset,
    setLibraryDataset,
    ingestingGenZip,
    lineageGeneratorRunId,
    loadedGeneratorRunIdRef,
    preferredGeneratorRunId,
    setPreferredGeneratorRunId,
    chartGenRunsWithZip,
    latestCompletedChartGen,
    genRunLabel,
    datasetsById,
    datasetCardMeta,
    setShowUpload,
    showChangeDataset,
    setShowChangeDataset,
    showServerFolder,
    setShowServerFolder,
    uploadModeOpen,
    usingLatestGenerated,
    convolveDatasetReady,
    experimentFolderId,
    setExperimentFolderId,
    validationDatasetChoices,
    validationFittingSourceKey,
    validationGenOpen,
    setValidationGenOpen,
    validationGenRunId,
    setValidationGenRunId,
    validationGenMessage,
    setValidationGenMessage,
    openValidationGenerator,
    splitPreview,
    splitRefused,
    splitCountsText,
    asvSelectionAllowed,
    vtrSelectionAllowed,
    econCompatSummary,
    economicBlockedReason,
    pricingParams,
    runSummary,
    openReview,
    handleStartTraining,
    operationConflict,
    clearOperationConflict,
    resultsPath,
    activeTrainerRun,
    recentTrainerRuns,
  } = useTrainerConfig();

  const ValidationDatasetCreateControls = (
    <div className="space-y-2">
      <button
        type="button"
        onClick={openValidationGenerator}
        disabled={!trainingDataset || !!validationGenRunId}
        className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-white/[0.04] px-3 py-2 text-[12.5px] font-medium text-white/85 transition hover:border-white/35 hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-40"
      >
        {validationGenRunId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
        {validationGenRunId ? "Generating validation dataset…" : "Create fitting validation dataset"}
      </button>
      <p className={hint}>
        Stays on this page. Copies chart settings from your training data and builds a later period (overlap blocked). When
        it finishes, it is selected automatically.
      </p>
      {validationGenMessage ? <p className="text-[12.5px] text-white/60">{validationGenMessage}</p> : null}
      {!trainingDataset ? (
        <p className="text-[12.5px] text-amber-100/80">Pick a training dataset above before creating validation charts.</p>
      ) : !validationFittingSourceKey ? (
        <p className="text-[12.5px] text-amber-100/80">
          This training dataset has no linked generator run, so settings may need confirming in the dialog.
        </p>
      ) : null}
    </div>
  );

  const AdvancedPanel = (
    <div className="rounded-xl border border-white/[0.07] bg-[#05060B]/75" data-help="train-advanced">
      <button
        type="button"
        onClick={() => setShowAdvanced((v) => !v)}
        className="flex w-full items-center justify-between px-4 py-3 text-left text-sm text-[#F5F5F5]/75"
        aria-expanded={showAdvanced}
      >
        <span>Advanced training</span>
        <span className="flex items-center gap-2 text-[12.5px] text-white/45">
          {changed.size ? `${changed.size} section${changed.size > 1 ? "s" : ""} changed` : "Defaults"}
          <ChevronDown className={cx("h-4 w-4 transition-transform", showAdvanced && "rotate-180")} aria-hidden />
        </span>
      </button>
      {showAdvanced ? (
        <div className="border-t border-white/[0.07]">
          <AdvancedSection id="validation" help="train-adv-validation" open={openSections.has("validation")} changed={changed.has("validation")} onToggle={() => toggleSection("validation")}>
            <div data-help="train-test-fraction">
              <span className={smallLabel}>Test period (latest charts, kept apart)</span>
              <select
                value={String(opts.test_fraction)}
                onChange={(e) => patchOpts({ test_fraction: Number(e.target.value), evaluate_test: Number(e.target.value) > 0 && opts.evaluate_test })}
                className={smallField}
              >
                {[0, 0.1, 0.15, 0.2, 0.25, 0.3].map((f) => (
                  <option key={f} value={f}>
                    {f === 0 ? "None (default)" : `Latest ${Math.round(f * 100)}%`}
                  </option>
                ))}
              </select>
              <p className={hint}>
                The test period is never used to pick the epoch, settings or thresholds. Look at it once, at the end; every
                further look that changes your choices makes it less independent.
              </p>
            </div>
            <label className="flex items-start gap-3" data-help="train-evaluate-test">
              <input
                type="checkbox"
                className="mt-1"
                checked={opts.evaluate_test && opts.test_fraction > 0}
                disabled={opts.test_fraction <= 0}
                onChange={(e) => patchOpts({ evaluate_test: e.target.checked })}
              />
              <span>
                <span className="block text-[13.5px] text-white/80">Evaluate the test period after training</span>
                <span className="block text-[12.5px] leading-relaxed text-white/45">
                  Off: the charts are reserved but not scored, so you can still use them later for one final check.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3" data-help="train-purge-chart-windows">
              <input
                type="checkbox"
                className="mt-1"
                checked={opts.purge_chart_windows}
                onChange={(e) => patchOpts({ purge_chart_windows: e.target.checked })}
              />
              <span>
                <span className="block text-[13.5px] text-white/80">Also leave out charts whose window overlaps a later period</span>
                <span className="block text-[12.5px] leading-relaxed text-white/45">
                  Those charts show candles that also appear in validation or test charts. Charts whose outcome window reaches a
                  later period are always left out.
                </span>
              </span>
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <NumField
                label="Embargo (bars after each outcome window)"
                help="train-embargo"
                min={0}
                max={500}
                step={1}
                integer
                value={opts.embargo_bars}
                onChange={(v) => {
                  if (v == null) return;
                  patchOpts({ embargo_bars: Math.max(0, Math.round(v)) });
                }}
              />
              <NumField
                label="Label horizon (bars)"
                help="train-label-horizon"
                min={1}
                max={1000}
                step={1}
                integer
                emptyAs="null"
                value={opts.label_horizon_bars}
                placeholder={
                  splitPreview.data?.label_window.label_horizon_source === "generator_config"
                    ? `${splitPreview.data.label_window.label_horizon_bars} (generator settings)`
                    : "From the generator settings"
                }
                onChange={(v) => patchOpts({ label_horizon_bars: v == null ? null : Math.round(v) })}
              />
              {opts.label_horizon_bars != null ? (
                <label className="block sm:col-start-2">
                  <span className={smallLabel}>Bar size of the horizon</span>
                  <select
                    value={opts.label_timeframe}
                    onChange={(e) => patchOpts({ label_timeframe: e.target.value as AdvancedOptions["label_timeframe"] })}
                    className={smallField}
                  >
                    <option value="1d">Daily bars</option>
                    <option value="1wk">Weekly bars</option>
                    <option value="1mo">Monthly bars</option>
                  </select>
                </label>
              ) : null}
            </div>
            <div className="rounded-lg border border-white/[0.07] px-3 py-3">
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/40">Split for these settings</p>
              {trainingDataset ? (
                <SplitPreviewView {...splitPreview} />
              ) : (
                <p className="text-[12.5px] text-white/45">Choose a dataset to see the partitions.</p>
              )}
            </div>
          </AdvancedSection>

          <AdvancedSection id="selection" help="train-adv-selection" open={openSections.has("selection")} changed={changed.has("selection")} onToggle={() => toggleSection("selection")}>
            {isEconomic ? (
              <div className="space-y-3">
                <div className="grid gap-2 sm:grid-cols-2">
                  {ECONOMIC_SELECTION_METRICS.map((m) => {
                    const blocked =
                      (m === "val_asv" && !asvSelectionAllowed) || (m === "val_vtr" && !vtrSelectionAllowed);
                    const active = opts.selection_metric === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        disabled={blocked}
                        onClick={() => patchOpts({ selection_metric: m })}
                        className={cx(
                          "rounded-lg border px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-40",
                          active ? "border-white/35 bg-white/[0.06]" : "border-white/[0.08] hover:border-white/20",
                        )}
                      >
                        <p className="text-[13px] font-medium text-white">{m === "val_asv" ? "Annualised Signal Value" : "Validation Trading Return"}</p>
                        <p className="mt-1 text-[12px] leading-relaxed text-white/50">{m === "val_asv" ? ASV_SHORT : VTR_SHORT}</p>
                      </button>
                    );
                  })}
                </div>
                <p className="text-[12px] text-white/45">
                  Neither metric is independent out-of-sample evidence. Training still minimises binary cross-entropy.
                </p>
                <NumField
                  label="Positive prediction threshold"
                  help="train-prediction-threshold"
                  min={0}
                  max={1}
                  value={opts.prediction_threshold}
                  onChange={(v) => {
                    if (v == null) return;
                    patchOpts({ prediction_threshold: v });
                  }}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <NumField
                    label="Commission (% per side)"
                    help="train-econ-commission"
                    min={0}
                    max={10}
                    value={opts.economic_costs.commission_pct}
                    onChange={(v) => {
                      if (v == null) return;
                      patchOpts({ economic_costs: { ...opts.economic_costs, commission_pct: v } });
                    }}
                  />
                  <NumField
                    label="Slippage (% per side)"
                    help="train-econ-slippage"
                    min={0}
                    max={10}
                    value={opts.economic_costs.slippage_pct}
                    onChange={(v) => {
                      if (v == null) return;
                      patchOpts({ economic_costs: { ...opts.economic_costs, slippage_pct: v } });
                    }}
                  />
                </div>
                <p className={hint}>
                  Estimated round-trip ≈ 2 × (commission + slippage) / 100. ASV applies this as a constant per signal; VTR
                  applies the same per-side percentages inside the Backtester fill model.
                </p>
                {opts.selection_metric === "val_vtr" ? (
                  <details className="rounded-lg border border-white/[0.08] px-3 py-2">
                    <summary className="cursor-pointer text-[12.5px] text-white/65">VTR execution settings</summary>
                    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <NumField
                        label="Initial capital"
                        help="train-vtr-capital"
                        min={1}
                        max={1e9}
                        value={opts.execution.starting_capital}
                        onChange={(v) => {
                          if (v == null) return;
                          patchOpts({ execution: { ...opts.execution, starting_capital: v } });
                        }}
                      />
                      <NumField
                        label="Position size (% of equity)"
                        help="train-vtr-position"
                        min={0.1}
                        max={100}
                        value={opts.execution.position_size_pct}
                        onChange={(v) => {
                          if (v == null) return;
                          patchOpts({ execution: { ...opts.execution, position_size_pct: v } });
                        }}
                      />
                      <NumField
                        label="Max concurrent positions"
                        help="train-vtr-max-positions"
                        min={1}
                        max={500}
                        integer
                        value={opts.execution.max_concurrent_positions}
                        onChange={(v) => {
                          if (v == null) return;
                          patchOpts({ execution: { ...opts.execution, max_concurrent_positions: v } });
                        }}
                      />
                      <NumField
                        label="Max exposure (%)"
                        help="train-vtr-exposure"
                        min={0.1}
                        max={100}
                        value={opts.execution.max_exposure_pct}
                        onChange={(v) => {
                          if (v == null) return;
                          patchOpts({ execution: { ...opts.execution, max_exposure_pct: v } });
                        }}
                      />
                    </div>
                    <p className={cx(hint, "mt-2")}>
                      TP, SL and horizon are inherited from the validation dataset labels. {VTR_DESCRIPTION}
                    </p>
                  </details>
                ) : (
                  <p className={hint}>{ASV_DESCRIPTION}</p>
                )}
              </div>
            ) : (
              <>
                <label className="block" data-help="train-selection-metric">
                  <span className={smallLabel}>Checkpoint selection metric</span>
                  <select
                    value={opts.selection_metric}
                    onChange={(e) => patchOpts({ selection_metric: e.target.value as SelectionMetric })}
                    className={smallField}
                  >
                    {ML_SELECTION_METRICS.map((m) => (
                      <option key={m} value={m}>
                        {SELECTION_LABEL[m] ?? m}
                      </option>
                    ))}
                  </select>
                </label>
                {THRESHOLD_DEPENDENT.has(opts.selection_metric) ? (
                  <NumField
                    label="Prediction threshold"
                    help="train-prediction-threshold"
                    min={0}
                    max={1}
                    value={opts.prediction_threshold}
                    onChange={(v) => {
                      if (v == null) return;
                      patchOpts({ prediction_threshold: v });
                    }}
                  />
                ) : null}
                <p className={hint}>
                  Training still minimises binary cross-entropy. ASV and VTR are available under Economic Training.
                </p>
              </>
            )}
          </AdvancedSection>

          <AdvancedSection id="regularization" help="train-adv-early-stopping" open={openSections.has("regularization")} changed={changed.has("regularization")} onToggle={() => toggleSection("regularization")}>
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={opts.early_stopping.enabled}
                onChange={(e) => patchOpts({ early_stopping: { ...opts.early_stopping, enabled: e.target.checked } })}
              />
              <span className="text-[13.5px] text-white/80">Stop early when the early-stopping monitor stops improving</span>
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className={smallLabel}>Early-stopping monitor</span>
                <select
                  value={opts.early_stopping.monitor}
                  disabled={!opts.early_stopping.enabled}
                  onChange={(e) =>
                    patchOpts({ early_stopping: { ...opts.early_stopping, monitor: e.target.value as SelectionMetric } })
                  }
                  className={cx(smallField, "disabled:opacity-50")}
                >
                  {(
                    isEconomic
                      ? ([...ML_SELECTION_METRICS, ...ECONOMIC_SELECTION_METRICS] as SelectionMetric[])
                      : (ML_SELECTION_METRICS as SelectionMetric[])
                  ).map((m) => (
                    <option key={m} value={m}>
                      {MONITOR_LABEL[m]}
                    </option>
                  ))}
                </select>
              </label>
              <NumField
                label="Patience (epochs)"
                min={1}
                max={100}
                step={1}
                integer
                disabled={!opts.early_stopping.enabled}
                value={opts.early_stopping.patience}
                onChange={(v) => {
                  if (v == null) return;
                  patchOpts({ early_stopping: { ...opts.early_stopping, patience: Math.round(v) } });
                }}
              />
              <NumField
                label="Minimum improvement"
                min={0}
                max={1}
                disabled={!opts.early_stopping.enabled}
                value={opts.early_stopping.min_delta}
                onChange={(v) => {
                  if (v == null) return;
                  patchOpts({ early_stopping: { ...opts.early_stopping, min_delta: v } });
                }}
              />
            </div>
            <p className={hint}>
              Turn early stopping off to run every configured epoch. Checkpoint selection still keeps the best epoch by the
              selection metric.
            </p>
          </AdvancedSection>

          <AdvancedSection id="optimizer" help="train-adv-optimizer" open={openSections.has("optimizer")} changed={changed.has("optimizer")} onToggle={() => toggleSection("optimizer")}>
            <label className="block">
              <span className={smallLabel}>Optimizer</span>
              <select
                value={opts.optimizer.name}
                onChange={(e) => patchOpts({ optimizer: { ...OPTIMIZER_DEFAULTS[e.target.value as OptimizerSettings["name"]] } })}
                className={smallField}
              >
                {(Object.keys(OPTIMIZER_LABEL) as OptimizerSettings["name"][]).map((n) => (
                  <option key={n} value={n}>
                    {OPTIMIZER_LABEL[n]}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <NumField
                label="Learning rate"
                min={0.000001}
                max={1}
                value={opts.optimizer.learning_rate}
                onChange={(v) => {
                  if (v == null) return;
                  setOptimizer({ learning_rate: v });
                }}
              />
              {opts.optimizer.name === "adamw" ? (
                <NumField
                  label="Weight decay"
                  min={0}
                  max={0.5}
                  value={opts.optimizer.weight_decay}
                  onChange={(v) => {
                    if (v == null) return;
                    setOptimizer({ weight_decay: v });
                  }}
                />
              ) : null}
              {opts.optimizer.name === "sgd" ? (
                <NumField
                  label="Momentum"
                  min={0}
                  max={0.999}
                  value={opts.optimizer.momentum}
                  onChange={(v) => {
                    if (v == null) return;
                    setOptimizer({ momentum: v });
                  }}
                />
              ) : null}
              <NumField
                label="Gradient clipping (norm)"
                min={0.001}
                max={100}
                placeholder="Off"
                emptyAs="null"
                value={opts.optimizer.clipnorm ?? null}
                onChange={(v) => setOptimizer({ clipnorm: v ?? undefined })}
              />
            </div>
            {opts.optimizer.name === "sgd" ? (
              <p className={hint}>SGD usually needs a higher learning rate than Adam; 0.01 with momentum 0.9 is the starting point.</p>
            ) : null}
          </AdvancedSection>

          <AdvancedSection id="schedule" help="train-adv-schedule" open={openSections.has("schedule")} changed={changed.has("schedule")} onToggle={() => toggleSection("schedule")}>
            <label className="block">
              <span className={smallLabel}>Schedule</span>
              <select
                value={opts.lr_schedule.name}
                onChange={(e) => patchOpts({ lr_schedule: { ...SCHEDULE_DEFAULTS[e.target.value as ScheduleSettings["name"]] } })}
                className={smallField}
              >
                {(Object.keys(SCHEDULE_LABEL) as ScheduleSettings["name"][]).map((n) => (
                  <option key={n} value={n}>
                    {SCHEDULE_LABEL[n]}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {opts.lr_schedule.name === "reduce_on_plateau" ? (
                <>
                  <label className="block">
                    <span className={smallLabel}>Schedule monitor</span>
                    <select
                      value={opts.lr_schedule.monitor ?? "val_loss"}
                      onChange={(e) => setSchedule({ monitor: e.target.value as SelectionMetric })}
                      className={smallField}
                    >
                      {(Object.keys(MONITOR_LABEL) as SelectionMetric[]).map((m) => (
                        <option key={m} value={m}>
                          {MONITOR_LABEL[m]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <NumField
                    label="Reduction factor"
                    min={0.05}
                    max={0.95}
                    value={opts.lr_schedule.factor}
                    onChange={(v) => {
                      if (v == null) return;
                      setSchedule({ factor: v });
                    }}
                  />
                  <NumField
                    label="Plateau patience (epochs)"
                    min={1}
                    max={50}
                    step={1}
                    integer
                    value={opts.lr_schedule.patience}
                    onChange={(v) => {
                      if (v == null) return;
                      setSchedule({ patience: Math.round(v) });
                    }}
                  />
                </>
              ) : null}
              {opts.lr_schedule.name === "warmup_cosine" ? (
                <NumField
                  label="Warmup epochs"
                  min={1}
                  max={50}
                  step={1}
                  integer
                  value={opts.lr_schedule.warmup_epochs}
                  onChange={(v) => {
                    if (v == null) return;
                    setSchedule({ warmup_epochs: Math.round(v) });
                  }}
                />
              ) : null}
              {opts.lr_schedule.name === "cosine" || opts.lr_schedule.name === "warmup_cosine" ? (
                <NumField
                  label="Final rate (fraction of start)"
                  min={0}
                  max={1}
                  value={opts.lr_schedule.alpha}
                  onChange={(v) => {
                    if (v == null) return;
                    setSchedule({ alpha: v });
                  }}
                />
              ) : null}
            </div>
            {opts.lr_schedule.name === "cosine" || opts.lr_schedule.name === "warmup_cosine" ? (
              <p className={hint}>
                Cosine schedules are planned over the maximum epochs; when early stopping ends the run sooner, the rate has not
                reached its final value.
              </p>
            ) : null}
          </AdvancedSection>

          <AdvancedSection id="architecture" help="train-adv-architecture" open={openSections.has("architecture")} changed={changed.has("architecture")} onToggle={() => toggleSection("architecture")}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <NumField
                label="Dropout before the output"
                min={0}
                max={0.8}
                emptyAs="null"
                placeholder={`Network default (${selectedArch?.default_dropout ?? 0})`}
                value={opts.dropout}
                onChange={(v) => patchOpts({ dropout: v })}
              />
              <NumField
                label="L2 penalty on weights"
                min={0}
                max={0.1}
                value={opts.l2}
                onChange={(v) => {
                  if (v == null) return;
                  patchOpts({ l2: v });
                }}
              />
            </div>
            {opts.optimizer.name === "adamw" ? (
              <p className={hint}>AdamW already applies weight decay; add an L2 penalty only with weight decay set to 0.</p>
            ) : null}
            {selectedArch?.supports_transfer ? (
              <div data-help="train-transfer">
                <span className={smallLabel}>Starting weights</span>
                <div className="mt-1.5 space-y-2">
                  {(
                    [
                      ["scratch", "From scratch", "Random initial weights, like every other network here."],
                      ["frozen", "ImageNet, frozen", "Only the new output layer trains. Fast, but ImageNet features describe photographs, not charts."],
                      ["fine_tune", "ImageNet, fine-tuned", "The last layers adapt to charts too. Batch normalization statistics stay frozen."],
                    ] as const
                  ).map(([mode, title, text]) => (
                    <label key={mode} className="flex cursor-pointer gap-3 rounded-lg border border-white/[0.07] px-3 py-2">
                      <input
                        type="radio"
                        name="transfer_mode"
                        className="mt-1"
                        checked={opts.transfer.mode === mode}
                        onChange={() => patchOpts({ transfer: { ...opts.transfer, mode } })}
                      />
                      <span>
                        <span className="block text-[13.5px] text-white/80">{title}</span>
                        <span className="block text-[12.5px] leading-relaxed text-white/45">{text}</span>
                      </span>
                    </label>
                  ))}
                </div>
                {opts.transfer.mode === "fine_tune" ? (
                  <div className="mt-3 sm:w-1/2">
                    <NumField
                      label="Layers to fine-tune (from the top)"
                      min={1}
                      max={300}
                      step={1}
                      integer
                      value={opts.transfer.trainable_layers}
                      onChange={(v) => {
                        if (v == null) return;
                        patchOpts({ transfer: { ...opts.transfer, trainable_layers: Math.round(v) } });
                      }}
                    />
                  </div>
                ) : null}
                <p className={hint}>
                  The network converts chart pixels to the input range the ImageNet weights expect inside the model, so Analysis
                  Lab and the Backtester feed it exactly like any other model.
                </p>
              </div>
            ) : (
              <p className={hint}>Pretrained starting weights are available for EfficientNet-B0 only.</p>
            )}
          </AdvancedSection>

          <AdvancedSection id="imbalance" help="train-adv-imbalance" open={openSections.has("imbalance")} changed={changed.has("imbalance")} onToggle={() => toggleSection("imbalance")}>
            {(
              [
                ["none", "Natural label mix (default)", "Every chart counts once."],
                ["balanced", "Balanced class weights", "Charts of the rarer label count more in the training loss."],
              ] as const
            ).map(([value, title, text]) => (
              <label key={value} className="flex cursor-pointer gap-3 rounded-lg border border-white/[0.07] px-3 py-2">
                <input type="radio" name="class_weighting" className="mt-1" checked={opts.class_weighting === value} onChange={() => patchOpts({ class_weighting: value })} />
                <span>
                  <span className="block text-[13.5px] text-white/80">{title}</span>
                  <span className="block text-[12.5px] leading-relaxed text-white/45">{text}</span>
                </span>
              </label>
            ))}
          </AdvancedSection>

          <AdvancedSection id="augmentation" help="train-adv-augmentation" open={openSections.has("augmentation")} changed={changed.has("augmentation")} onToggle={() => toggleSection("augmentation")}>
            <ul className="space-y-2">
              {augmentations.map((a) => (
                <li key={a.id}>
                  <label className={cx("flex gap-3 rounded-lg border border-white/[0.07] px-3 py-2", a.allowed ? "cursor-pointer" : "opacity-55")}>
                    <input
                      type="checkbox"
                      className="mt-1"
                      disabled={!a.allowed}
                      checked={opts.augmentation.includes(a.id)}
                      onChange={(e) =>
                        patchOpts({
                          augmentation: e.target.checked ? [...opts.augmentation, a.id] : opts.augmentation.filter((x) => x !== a.id),
                        })
                      }
                    />
                    <span>
                      <span className="block text-[13.5px] text-white/80">
                        {a.label}
                        {a.allowed ? "" : " · not offered"}
                      </span>
                      <span className="block text-[12.5px] leading-relaxed text-white/45">{a.detail}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </AdvancedSection>

          <AdvancedSection id="reproducibility" help="train-adv-reproducibility" open={openSections.has("reproducibility")} changed={changed.has("reproducibility")} onToggle={() => toggleSection("reproducibility")}>
            <div className="sm:w-1/2">
              <NumField
                label="Random seed"
                help="train-random_seed"
                step={1}
                integer
                disabled={config.use_standard_config}
                value={effSeed}
                onChange={(v) => {
                  if (v == null) return;
                  setConfig({ ...config, random_seed: Math.round(v) });
                }}
              />
            </div>
            <p className={hint}>
              {config.use_standard_config
                ? "The standard configuration always uses seed 7. Untick it to choose another seed."
                : "Train twice with different seeds to see how much results move by chance alone."}
            </p>
          </AdvancedSection>

          <AdvancedSection id="research" help="train-adv-research" open={openSections.has("research")} changed={changed.has("research")} onToggle={() => toggleSection("research")}>
            <label className="block">
              <span className={smallLabel}>Retention mode</span>
              <select
                className={smallField}
                value={opts.research_retention}
                onChange={(e) => {
                  const next = e.target.value as ResearchRetention;
                  patchOpts({
                    research_retention: next,
                    ...(next !== "standard" && opts.early_stopping.enabled
                      ? { early_stopping: { ...opts.early_stopping, enabled: false } }
                      : {}),
                  });
                }}
              >
                {(Object.keys(RESEARCH_RETENTION_LABEL) as ResearchRetention[]).map((m) => (
                  <option key={m} value={m}>
                    {RESEARCH_RETENTION_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
            {opts.research_retention !== "standard" ? (
              <div className="space-y-3">
                <p className="text-[12.5px] leading-relaxed text-white/50">
                  One training trajectory; multiple selection criteria. Primary saved model still follows{" "}
                  {SELECTION_LABEL[opts.selection_metric]}. Research weights are NPZ-only (not full .keras per epoch).
                  Research findings on validation are not independent out-of-sample evidence.
                </p>
                <p className={hint}>
                  Recommended research defaults applied when enabling research: early stopping off. Learning-rate schedule
                  remains independent (default validation BCE if reduce-on-plateau). Seed {effSeed}; deterministic ops follow
                  protocol 2.
                </p>
                <fieldset>
                  <legend className={smallLabel}>Additional research criteria</legend>
                  <p className="mb-2 text-[12px] text-white/40">
                    Primary criterion ({RESEARCH_CRITERION_LABEL[opts.selection_metric]}) is always retained.
                  </p>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {([...ML_SELECTION_METRICS, ...ECONOMIC_SELECTION_METRICS] as SelectionMetric[])
                      .filter((m) => m !== opts.selection_metric)
                      .map((m) => {
                        const checked = opts.research_criteria.includes(m);
                        const econBlocked =
                          ECONOMIC_SELECTION.has(m) &&
                          !(
                            (m === "val_asv" && asvSelectionAllowed) ||
                            (m === "val_vtr" && vtrSelectionAllowed) ||
                            (opts.validation_source === "external_dataset" && opts.validation_dataset_id)
                          );
                        return (
                          <label key={m} className="flex items-start gap-2 text-[12.5px] text-white/75">
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={checked}
                              disabled={econBlocked && !checked}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...opts.research_criteria, m]
                                  : opts.research_criteria.filter((x) => x !== m);
                                patchOpts({ research_criteria: next });
                              }}
                            />
                            <span>
                              {RESEARCH_CRITERION_LABEL[m]}
                              {ECONOMIC_SELECTION.has(m) ? " · economic" : ""}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                </fieldset>
                {(opts.research_criteria.some((m) => ECONOMIC_SELECTION.has(m)) || ECONOMIC_SELECTION.has(opts.selection_metric)) &&
                !isEconomic ? (
                  <div className="grid grid-cols-1 gap-3 rounded-lg border border-white/[0.08] px-3 py-3 sm:grid-cols-2">
                    <NumField
                      label="Commission (% per side)"
                      min={0}
                      max={10}
                      value={opts.economic_costs.commission_pct}
                      onChange={(v) => {
                        if (v == null) return;
                        patchOpts({ economic_costs: { ...opts.economic_costs, commission_pct: v } });
                      }}
                    />
                    <NumField
                      label="Slippage (% per side)"
                      min={0}
                      max={10}
                      value={opts.economic_costs.slippage_pct}
                      onChange={(v) => {
                        if (v == null) return;
                        patchOpts({ economic_costs: { ...opts.economic_costs, slippage_pct: v } });
                      }}
                    />
                    {opts.research_criteria.includes("val_vtr") || opts.selection_metric === "val_vtr" ? (
                      <>
                        <NumField
                          label="Initial capital"
                          min={1}
                          max={1e9}
                          value={opts.execution.starting_capital}
                          onChange={(v) => {
                            if (v == null) return;
                            patchOpts({ execution: { ...opts.execution, starting_capital: v } });
                          }}
                        />
                        <NumField
                          label="Position size (% equity)"
                          min={0.1}
                          max={100}
                          value={opts.execution.position_size_pct}
                          onChange={(v) => {
                            if (v == null) return;
                            patchOpts({ execution: { ...opts.execution, position_size_pct: v } });
                          }}
                        />
                      </>
                    ) : null}
                  </div>
                ) : null}
                <p className={hint}>
                  Storage scales with architecture ×{" "}
                  {opts.research_retention === "research_full"
                    ? `up to ${effEpochs} epochs`
                    : `up to ${1 + opts.research_criteria.filter((m) => m !== opts.selection_metric).length} distinct best checkpoints`}{" "}
                  plus validation predictions each epoch. Exact size depends on completed epochs and shared references.
                </p>
              </div>
            ) : (
              <p className={hint}>Standard retention keeps only the primary selected checkpoint (existing behaviour).</p>
            )}
          </AdvancedSection>
        </div>
      ) : null}
    </div>
  );

  const ReviewPanel = (
    <section className="space-y-4 rounded-xl border border-white/15 bg-white/[0.02] px-4 py-4" data-help="train-review" aria-label="Review before training">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">Review before training</p>
        <button type="button" onClick={() => setReviewing(false)} className="flex items-center gap-1 text-[12.5px] text-white/55 hover:text-white">
          <ArrowLeft className="h-3.5 w-3.5" /> Change settings
        </button>
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
        {(
          [
            ["Methodology", isEconomic ? "Economic Training" : "ML Training"],
            ["Training objective", "Binary cross-entropy"],
            ["Checkpoint selection", SELECTION_LABEL[opts.selection_metric] ?? opts.selection_metric],
            ["Dataset", trainingDataset ? `${datasetsById[trainingDataset.dataset_id]?.name || trainingDataset.dataset_id.slice(-8)} · ${fmtInt(trainingDataset.summary.total_images)} charts` : config.folder_name],
            ["Model file", config.model_name],
            [
              "Network",
              `${selectedArch?.label ?? "Original (v1)"}${previewArch.totalParams != null ? ` · ${fmtInt(previewArch.totalParams)} parameters` : ""}`,
            ],
            [
              "Training",
              `${previewArch.input[0]} × ${previewArch.input[1]} px · batch ${config.use_standard_config ? STANDARD.batch : config.batch_size} · up to ${effEpochs} epochs`,
            ],
            [
              "Validation",
              opts.validation_source === "external_dataset"
                ? `Separate dataset · ${opts.validation_dataset_id ?? "not selected"}`
                : `${opts.validation_method === "chronological" ? "Most recent period" : "Random sample"} · ${Math.round(effValSplit * 100)}% of training charts`,
            ],
            [
              "Early stopping",
              opts.early_stopping.enabled
                ? `${SELECTION_LABEL[opts.early_stopping.monitor] ?? opts.early_stopping.monitor} · patience ${opts.early_stopping.patience}`
                : "Disabled",
            ],
            ["LR schedule", SCHEDULE_LABEL[opts.lr_schedule.name] ?? opts.lr_schedule.name],
            ...(isEconomic
              ? ([
                  ["Prediction threshold", String(opts.prediction_threshold)],
                  [
                    "Transaction costs",
                    `${opts.economic_costs.commission_pct}% + ${opts.economic_costs.slippage_pct}% / side`,
                  ],
                  [
                    "Economic eligibility",
                    economicBlockedReason ? `Blocked — ${economicBlockedReason}` : "Ready",
                  ],
                  ...(opts.selection_metric === "val_vtr"
                    ? ([
                        [
                          "VTR execution",
                          `capital ${opts.execution.starting_capital} · ${opts.execution.position_size_pct}% · max ${opts.execution.max_concurrent_positions} pos`,
                        ],
                      ] as const)
                    : []),
                ] as const)
              : []),
            ["Hardware", config.accelerator === "gpu" ? "GPU" : "CPU"],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-[10.5px] uppercase tracking-wide text-white/40">{k}</dt>
            <dd className="truncate text-white/80">{v}</dd>
          </div>
        ))}
      </dl>
      {trainingDataset ? (
        <details className="group" open={splitRefused}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[12.5px] text-white/70 [&::-webkit-details-marker]:hidden">
            <span>
              <span className="mr-2 text-[10.5px] uppercase tracking-wide text-white/40">Images</span>
              {splitCountsText}
            </span>
            <span className="shrink-0 text-white/40 group-open:hidden">Split details</span>
            <span className="hidden shrink-0 text-white/40 group-open:inline">Hide</span>
          </summary>
          <div className="mt-3">
            <SplitPreviewView {...splitPreview} />
          </div>
        </details>
      ) : (
        <p className="text-[12.5px] text-white/45">Server folder: the split is computed when training starts.</p>
      )}
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[12.5px] text-white/70 [&::-webkit-details-marker]:hidden">
          <span>
            <span className="mr-2 text-[10.5px] uppercase tracking-wide text-white/40">Settings</span>
            {changed.size ? `${changed.size} section${changed.size === 1 ? "" : "s"} changed from the defaults` : "Defaults"}
          </span>
          <span className="shrink-0 text-white/40 group-open:hidden">Show all</span>
          <span className="hidden shrink-0 text-white/40 group-open:inline">Hide</span>
        </summary>
        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[12.5px] leading-relaxed text-white/60">
          {describeOptions(opts, effSeed).map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </details>
      {splitRefused ? (
        <p className="text-[12.5px] text-amber-100/80">Change the validation settings above; this split would make the run fail.</p>
      ) : null}
    </section>
  );

  const ActionBar = (
    <div className="sticky bottom-0 z-20 -mb-px border-t border-white/[0.08] bg-[#0a0a0a] pb-1 pt-3" data-tour="train-run">
      <div className="mb-3 max-w-md">
        <ExperimentSelector
          value={experimentFolderId}
          onChange={setExperimentFolderId}
          sourceRefs={[
            trainingDataset?.dataset_id ? { kind: "dataset", asset_id: trainingDataset.dataset_id } : null,
            lineageGeneratorRunId ? { kind: "run", asset_id: lineageGeneratorRunId } : null,
          ].filter(Boolean) as { kind: string; asset_id: string }[]}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 truncate text-[12.5px] text-white/55" title={runSummary}>
          {runSummary}
        </p>
        {reviewing ? (
          <button
            type="button"
            data-help="train-run"
            onClick={() => void handleStartTraining()}
            disabled={starting || splitRefused || (splitPreview.loading && !splitPreview.data)}
            className="flex shrink-0 items-center justify-center gap-2 rounded-lg accent-btn convolve-press px-5 py-2.5 text-sm font-medium  transition-all hover:shadow-lg hover:shadow-white/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {starting ? (
              "Starting…"
            ) : (
              <>
                Train model <RunCost tool="trainer" params={pricingParams} />
              </>
            )}
          </button>
        ) : (
          <button
            type="button"
            data-help="train-review-open"
            onClick={openReview}
            disabled={starting}
            className="flex shrink-0 items-center justify-center gap-2 rounded-lg accent-btn convolve-press px-5 py-2.5 text-sm font-medium  transition-all hover:shadow-lg hover:shadow-white/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ClipboardCheck className="h-4 w-4" />
            Review run <RunCost tool="trainer" params={pricingParams} />
          </button>
        )}
      </div>
      <RunCostHint tool="trainer" params={pricingParams} className="mt-1 text-right" />
    </div>
  );

  const InputPanel = (
    <div className="space-y-6">
      {activeTrainerRun ? (
        <Link
          to={sessionPath(activeTrainerRun.id)}
          className="flex items-center justify-between gap-3 rounded-xl border border-white/15 bg-white/[0.03] px-4 py-3 text-[13.5px] text-white/80 transition hover:border-white/30"
        >
          <span className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
            A training run is in progress. A new run may wait in the queue until it finishes.
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap text-white">
            Open session <ArrowRight className="h-4 w-4" />
          </span>
        </Link>
      ) : null}

      <div data-tour="train-methodology" data-help="train-methodology">
        <StepHeading
          step={1}
          title="Training methodology"
          status="done"
          description="Checkpoint selection objective. Training still minimises binary cross-entropy."
        />
        <div className="grid gap-3 sm:grid-cols-2">
          {(["ml", "economic"] as TrainingMethodology[]).map((id) => {
            const copy = METHODOLOGY_COPY[id];
            const active = opts.training_methodology === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setMethodology(id)}
                aria-pressed={active}
                className={cx(
                  "rounded-xl border px-4 py-3.5 text-left transition",
                  active
                    ? "border-white/35 bg-white/[0.06]"
                    : "border-white/[0.1] bg-white/[0.02] hover:border-white/20",
                )}
              >
                <p className="text-[14px] font-medium text-white">{copy.title}</p>
                <p className="mt-0.5 text-[12.5px] text-white/65">{copy.subtitle}</p>
                <p className="mt-2 text-[12px] leading-relaxed text-white/45">{copy.description}</p>
              </button>
            );
          })}
        </div>
        {isEconomic && economicBlockedReason ? (
          <p className="mt-2 text-[12.5px] text-amber-100/80">{economicBlockedReason}</p>
        ) : null}
      </div>

      <div data-tour="train-dataset" data-help="train-dataset">
        <StepHeading
          step={2}
          title="Training dataset"
          status={trainingDataset ? "done" : "todo"}
          description="A Convolve chart-generator dataset is selected by default. Upload an external ZIP only if you are not using one from Convolve."
        />

        {ingestingGenZip && !manualUploadedDataset ? (
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-3 text-sm text-white/70">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
            Importing generator dataset…
          </div>
        ) : null}

        {/* Primary: Convolve dataset confirmation (hidden while an external upload is the active input). */}
        {!uploadModeOpen && convolveDatasetReady && datasetCardMeta ? (
          <div
            className="mb-3 rounded-xl border border-white/15 bg-white/[0.03] px-4 py-4"
            data-help="train-dataset-selected"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-medium text-white">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/15">
                    <Check className="h-3 w-3 text-white" aria-hidden />
                  </span>
                  {usingLatestGenerated
                    ? "Latest generated dataset selected — Ready to train"
                    : "Selected dataset — Ready to train"}
                </p>
                <p className="mt-2 truncate text-[13.5px] text-white/85">{datasetCardMeta.name}</p>
              </div>
              <button
                type="button"
                data-help="train-dataset-change"
                onClick={() => setShowChangeDataset((v) => !v)}
                className="shrink-0 rounded-lg border border-white/12 bg-white/[0.04] px-3 py-1.5 text-[12.5px] text-white/70 transition hover:border-white/25 hover:text-white"
              >
                {showChangeDataset ? "Hide picker" : "Change dataset"}
              </button>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
              {(
                [
                  ["Stock(s)", datasetCardMeta.symbols],
                  ["Timeframe", datasetCardMeta.timeframe],
                  ["Historical period", datasetCardMeta.period],
                  ["Chart window", datasetCardMeta.lookback],
                  ["TP / SL", datasetCardMeta.tpSl],
                  ["Horizon", datasetCardMeta.horizon],
                  ["Images", fmtInt(datasetCardMeta.images)],
                  ["Readiness", "Ready to train"],
                ] as const
              )
                .filter(([, v]) => v != null && v !== "")
                .map(([k, v]) => (
                  <div key={k} className="min-w-0">
                    <dt className="text-[10.5px] uppercase tracking-wide text-white/40">{k}</dt>
                    <dd className="mt-0.5 truncate text-[13px] text-white/80">{v}</dd>
                  </div>
                ))}
            </dl>
            {datasetCardMeta.labeling ? (
              <p className="mt-2 text-[12px] text-white/45">{datasetCardMeta.labeling}</p>
            ) : null}
          </div>
        ) : null}

        {!uploadModeOpen && !convolveDatasetReady && !ingestingGenZip ? (
          <p className="mb-3 text-[13px] text-white/55">
            {chartGenRunsWithZip.length === 0
              ? "No completed chart generator run with a dataset yet. Generate one first, or upload an external ZIP."
              : "Choose a generator dataset below, or upload an external ZIP."}
          </p>
        ) : null}

        {/* Generator / library picker — primary when nothing selected, or after Change dataset. */}
        {!uploadModeOpen && (showChangeDataset || !convolveDatasetReady) ? (
          <div className="mb-3 space-y-3" data-help="train-dataset-picker">
            {chartGenRunsWithZip.length > 0 ? (
              <div className="space-y-2">
                <label className={smallLabel}>Dataset from generator run</label>
                <select
                  value={preferredGeneratorRunId ?? ""}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    loadedGeneratorRunIdRef.current = null;
                    setPreferredGeneratorRunId(v === "" ? null : v);
                    if (libraryDataset) {
                      setLibraryDataset(null);
                      navigate("/archive/tools/trainer?new=1", { replace: true });
                    }
                  }}
                  className={`${fieldClass} min-w-0`}
                >
                  <option value="">
                    Latest completed
                    {latestCompletedChartGen ? ` (${genRunLabel(latestCompletedChartGen)})` : ""}
                  </option>
                  {chartGenRunsWithZip.map((r) => (
                    <option key={r.id} value={r.id}>
                      {genRunLabel(r)}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {libraryDataset ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2.5 text-[13px] text-white/75">
                <span className="min-w-0 truncate">
                  From your workspace:{" "}
                  {datasetsById[libraryDataset.dataset_id]?.display_name ||
                    datasetsById[libraryDataset.dataset_id]?.name ||
                    libraryDataset.dataset_id}
                </span>
                <button
                  type="button"
                  className="shrink-0 text-[12.5px] text-white/50 hover:text-white"
                  onClick={() => {
                    setLibraryDataset(null);
                    navigate("/archive/tools/trainer?new=1", { replace: true });
                  }}
                >
                  Clear library dataset
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Secondary: external upload, behind an explicit control. */}
        {uploadModeOpen ? (
          <div
            className="mb-3 space-y-3 rounded-xl border border-white/15 bg-white/[0.03] px-4 py-4"
            data-help="train-dataset-upload"
          >
            {manualUploadedDataset ? (
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium text-white">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/15">
                      <Check className="h-3 w-3 text-white" aria-hidden />
                    </span>
                    Uploaded ZIP selected — Ready to train
                  </p>
                  <p className="mt-2 text-[13px] text-white/70">
                    This external ZIP is the training input ({fmtInt(manualUploadedDataset.summary.total_images)}{" "}
                    images). It takes precedence over Convolve datasets.
                  </p>
                </div>
                <button
                  type="button"
                  data-help="train-dataset-use-convolve"
                  onClick={() => {
                    setManualUploadedDataset(null);
                    setShowUpload(false);
                  }}
                  className="shrink-0 rounded-lg border border-white/12 bg-white/[0.04] px-3 py-1.5 text-[12.5px] text-white/70 transition hover:border-white/25 hover:text-white"
                >
                  Use Convolve dataset instead
                </button>
              </div>
            ) : (
              <div>
                <p className="text-sm font-medium text-white">Upload external dataset</p>
                <p className={cx(hint, "mt-1")}>
                  Alternative to a Convolve generator or library dataset. Drop a labeled chart ZIP here.
                </p>
              </div>
            )}
            <DatasetUploader
              onDatasetUploaded={(dataset) => {
                setManualUploadedDataset(dataset);
                setShowUpload(true);
                setError(null);
              }}
              onDatasetRemoved={() => {
                setManualUploadedDataset(null);
                setShowUpload(false);
              }}
              uploadedDataset={manualUploadedDataset}
            />
            {!manualUploadedDataset ? (
              <button
                type="button"
                onClick={() => setShowUpload(false)}
                className="text-[12.5px] text-white/50 hover:text-white"
              >
                Cancel — use Convolve dataset
              </button>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            data-help="train-dataset-upload-open"
            onClick={() => {
              setShowUpload(true);
              setShowChangeDataset(false);
            }}
            className="mb-3 rounded-lg border border-dashed border-white/15 bg-transparent px-3 py-2.5 text-[13px] text-white/55 transition hover:border-white/30 hover:text-white/80"
          >
            Upload external dataset
          </button>
        )}

        {/* Tertiary: server folder path when nothing else is selected. */}
        {!trainingDataset ? (
          <div className="mt-1">
            <button
              type="button"
              data-help="train-dataset-folder"
              onClick={() => setShowServerFolder((v) => !v)}
              className="flex items-center gap-1.5 text-[12.5px] text-white/45 hover:text-white/70"
            >
              <ChevronDown className={cx("h-3.5 w-3.5 transition", showServerFolder && "rotate-180")} aria-hidden />
              Or a folder path on the server
            </button>
            {showServerFolder ? (
              <input
                type="text"
                value={config.folder_name}
                onChange={(e) => setConfig({ ...config, folder_name: e.target.value })}
                placeholder="/path/to/labeled/images"
                className={`mt-2 ${fieldClass}`}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="border-t border-white/[0.07] pt-5">
        <StepHeading
          step={3}
          title="Model"
          status={config.model_name ? "done" : "todo"}
          description="Name the saved model and choose the network it trains."
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div>
        <label className={smallLabel}>
          Model name <span className="text-[#e5e5e5]">*</span>
        </label>
        <div className="relative mt-1">
          <input
            type="text"
            value={config.model_name.replace(/\.keras$/i, "")}
            onChange={(e) => {
              const base = e.target.value.replace(/\.keras$/i, "").trim();
              setConfig({ ...config, model_name: base ? `${base}.keras` : "" });
            }}
            placeholder="e.g. aapl_daily_cnn"
            className={`${fieldClass} pr-20`}
          />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded-md bg-white/10 px-2 py-0.5 font-mono text-sm text-white/55">
            .keras
          </span>
        </div>
      </div>

            <div data-help="train-architecture">
              <label className={smallLabel}>Network</label>
              <select
                value={config.architecture}
                onChange={(e) => {
                  const next = catalog?.architectures.find((a) => a.id === e.target.value);
                  setConfig({ ...config, architecture: e.target.value });
                  if (!next?.supports_transfer && opts.transfer.mode !== "scratch") patchOpts({ transfer: { ...opts.transfer, mode: "scratch" } });
                }}
                className={`mt-1 ${fieldClass} text-sm`}
              >
                {(catalog?.architectures.filter((a) => a.listed !== false || a.id === config.architecture) ?? [{ id: DEFAULT_ARCHITECTURE, label: "Original (v1)" }]).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                    {"default" in a && a.default ? " · default" : ""}
                  </option>
                ))}
              </select>
              <p className={hint}>
                {selectedArch?.description ?? "The original Convolve CNN."}
                {selectedArch?.status_note ? ` ${selectedArch.status_note}` : ""}
                {config.architecture !== DEFAULT_ARCHITECTURE
                  ? " Saved under its own identifier; existing models and bots are unaffected."
                  : ""}
              </p>
            </div>

        </div>
            {catalog?.accelerators.includes("gpu") ? (
              <div data-help="train-accelerator">
                <span className={smallLabel}>Hardware</span>
                <div className="mt-1.5 flex gap-2">
                  {(["cpu", "gpu"] as const).map((acc) => (
                    <button
                      key={acc}
                      type="button"
                      onClick={() => setConfig({ ...config, accelerator: acc })}
                      className={cx(
                        "rounded-lg border px-3 py-1.5 text-[13px]",
                        config.accelerator === acc ? "border-white/40 text-white" : "border-white/10 text-white/55",
                      )}
                    >
                      {acc === "cpu" ? "CPU (standard)" : "GPU"}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[12.5px] text-white/45">
                  Same network and float32 arithmetic on either; GPU results can differ from CPU in the last decimal places.
                </p>
              </div>
            ) : null}
      </div>

      <div className="space-y-4 border-t border-white/[0.07] pt-5">
        <StepHeading step={4} title="Training setup" description="Image size, batch, epochs and how validation images are held out." className="mb-0" />
      <div data-tour="train-config" data-help="train-standard">
        <label className="flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={config.use_standard_config}
            onChange={(e) => setConfig({ ...config, use_standard_config: e.target.checked })}
            className="h-4 w-4 rounded border-white/30 bg-[#0a0a0a] text-white focus:ring-2 focus:ring-white"
          />
          <span className="text-sm text-[#F5F5F5]/80">
            Standard configuration (224 × 224 px, batch 16, up to 30 epochs
            {opts.validation_source === "external_dataset" ? "" : ", 20% validation"})
          </span>
        </label>
      </div>

      {!config.use_standard_config && (
        <div className="space-y-3 rounded-xl border border-white/[0.07] bg-[#05060B]/75 p-4">
          <h3 className="text-sm font-medium text-[#F5F5F5]/70">Hyperparameters</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(
              [
                ["Image height (px)", "image_height", { min: 32, max: 1024, integer: true }] as const,
                ["Image width (px)", "image_width", { min: 32, max: 1024, integer: true }] as const,
                ["Batch size", "batch_size", { min: 1, integer: true }] as const,
                ["Maximum epochs", "epochs", { min: 1, integer: true }] as const,
                ...(opts.validation_source === "external_dataset"
                  ? []
                  : [["Validation split", "val_split", { min: 0.05, max: 0.45 }] as const]),
              ]
            ).map(([label, key, attrs]) => (
              <div key={key} data-help={`train-${key}`}>
                <label className={smallLabel}>{label}</label>
                <NumericInput
                  value={config[key]}
                  min={attrs.min}
                  max={"max" in attrs ? attrs.max : undefined}
                  integer={"integer" in attrs && attrs.integer}
                  emptyAs="restore"
                  onChange={(v) => {
                    if (v == null) return;
                    setConfig({ ...config, [key]: v });
                  }}
                  className={`mt-1 ${fieldClass} font-digits text-sm tabular-nums`}
                />
              </div>
            ))}
          </div>
        </div>
      )}

            <div data-help="train-validation-method">
              <span className={smallLabel}>
                {isEconomic ? "Economic validation dataset" : "Validation source"}
              </span>
              {isEconomic ? (
                <div className="mt-1.5 space-y-3">
                  <p className="text-[12.5px] leading-relaxed text-white/50">
                    Economic Training requires a verified natural chronological validation stream. Internal random and
                    internal percentage splits are not available for this methodology.
                  </p>
                  <label className="block">
                    <span className={smallLabel}>Natural chronological validation dataset</span>
                    <select
                      className={smallField}
                      value={opts.validation_dataset_id ?? ""}
                      onChange={(e) =>
                        patchOpts({
                          validation_source: "external_dataset",
                          validation_method: "chronological",
                          validation_dataset_id: e.target.value ? e.target.value : null,
                        })
                      }
                    >
                      <option value="">Select a dataset…</option>
                      {validationDatasetChoices.map((d) => (
                        <option key={d.dataset_id} value={d.dataset_id}>
                          {datasetListLabel(d)}
                          {d.kind === "test" ? " · test" : d.kind === "training" ? " · training" : ""}
                          {d.total_images != null ? ` · ${fmtInt(d.total_images)} charts` : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="mt-3">{ValidationDatasetCreateControls}</div>
                  {econCompatSummary ? (
                    <dl className="grid grid-cols-1 gap-1.5 rounded-lg border border-white/[0.08] px-3 py-3 text-[12.5px] text-white/55 sm:grid-cols-2">
                      {econCompatSummary.map(([k, v]) => (
                        <div key={k}>
                          <dt className="text-[10.5px] uppercase tracking-wide text-white/35">{k}</dt>
                          <dd className="text-white/75">{v}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}
                  {economicBlockedReason ? (
                    <p className="text-[12.5px] text-amber-100/80">{economicBlockedReason}</p>
                  ) : (
                    <p className={hint}>
                      Neither ASV nor VTR is independent out-of-sample evidence. Use the Backtester for later market tests.
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <div className="mt-1.5 grid gap-2">
                    <label className="flex cursor-pointer gap-3 rounded-lg border border-white/[0.07] px-3 py-2.5">
                      <input
                        type="radio"
                        name="validation_source"
                        checked={opts.validation_source === "internal" && opts.validation_method === "chronological"}
                        onChange={() =>
                          patchOpts({
                            validation_source: "internal",
                            validation_method: "chronological",
                            validation_dataset_id: null,
                          })
                        }
                        className="mt-1"
                      />
                      <span>
                        <span className="block text-[13.5px] text-white/80">Internal · most recent period (recommended)</span>
                        <span className="block text-[12.5px] leading-relaxed text-white/45">
                          Hold out the latest share of the training dataset. Prefer this over random splitting.
                        </span>
                      </span>
                    </label>
                    <label className="flex cursor-pointer gap-3 rounded-lg border border-white/[0.07] px-3 py-2.5">
                      <input
                        type="radio"
                        name="validation_source"
                        checked={opts.validation_source === "internal" && opts.validation_method === "random"}
                        onChange={() =>
                          patchOpts({
                            validation_source: "internal",
                            validation_method: "random",
                            validation_dataset_id: null,
                          })
                        }
                        className="mt-1"
                      />
                      <span>
                        <span className="block text-[13.5px] text-white/80">Internal · random sample</span>
                        <span className="block text-[12.5px] leading-relaxed text-white/45">
                          Neighbouring charts overlap, so scores read higher than on a later period. Prefer chronological
                          validation when possible.
                        </span>
                      </span>
                    </label>
                    <label className="flex cursor-pointer gap-3 rounded-lg border border-white/[0.07] px-3 py-2.5">
                      <input
                        type="radio"
                        name="validation_source"
                        checked={opts.validation_source === "external_dataset"}
                        onChange={() =>
                          patchOpts({
                            validation_source: "external_dataset",
                            validation_method: "chronological",
                          })
                        }
                        className="mt-1"
                      />
                      <span>
                        <span className="block text-[13.5px] text-white/80">Separate chronological validation dataset</span>
                        <span className="block text-[12.5px] leading-relaxed text-white/45">
                          Use an existing dataset only for validation and checkpoint selection — never for gradient updates.
                        </span>
                      </span>
                    </label>
                  </div>
                  {opts.validation_source === "external_dataset" ? (
                    <div className="mt-3 space-y-3">
                      <label className="block">
                        <span className={smallLabel}>Validation dataset</span>
                        <select
                          className={smallField}
                          value={opts.validation_dataset_id ?? ""}
                          onChange={(e) =>
                            patchOpts({ validation_dataset_id: e.target.value ? e.target.value : null })
                          }
                        >
                          <option value="">Select a dataset…</option>
                          {validationDatasetChoices.map((d) => (
                            <option key={d.dataset_id} value={d.dataset_id}>
                              {datasetListLabel(d)}
                              {d.kind === "test" ? " · test" : d.kind === "training" ? " · training" : ""}
                              {d.total_images != null ? ` · ${fmtInt(d.total_images)} charts` : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                      {ValidationDatasetCreateControls}
                    </div>
                  ) : (
                    <p className={hint}>
                      Test period, purging and the resulting image counts: Advanced training › Validation and purging.
                    </p>
                  )}
                </>
              )}
            </div>


      {AdvancedPanel}
      </div>

      <div className="space-y-4 border-t border-white/[0.07] pt-5">
        <StepHeading step={5} title="Review and train" description="Check the plan, then start. Training continues on the server if you leave this page." className="mb-0" />
      <SubmissionUncertainty tool="trainer" resultsPath={resultsPath} />
      <OperationConflictNotice
        conflict={operationConflict}
        existingRunHref={operationConflict?.existingRunId ? resultsPath(operationConflict.existingRunId) : null}
        onRetryFresh={() => void handleStartTraining(true)}
        onDismiss={clearOperationConflict}
        busy={starting}
      />
      {error && (
        <div className="rounded-xl border border-red-400/25 bg-red-400/[0.06] px-4 py-3 text-[13.5px] text-red-100/90" role="alert">
          {error}
        </div>
      )}

      {reviewing ? <div ref={reviewRef}>{ReviewPanel}</div> : null}

      {ActionBar}
      </div>
    </div>
  );

  const OutputPanel = (
    <div className="space-y-5">
      <section className={cx(surface, "px-5 py-5")} data-help="train-network">
        <PanelTitle>Network</PanelTitle>
        <dl className="mt-3 grid grid-cols-3 gap-3">
          {(
            [
              ["Model", selectedArch?.label ?? "Original (v1)"],
              ["Parameters", previewArch.totalParams != null ? fmtInt(previewArch.totalParams) : "image too small"],
              ["Input", `${previewArch.input[0]} × ${previewArch.input[1]} × 3`],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-[10.5px] uppercase tracking-wide text-white/40">{k}</dt>
              <dd className="mt-0.5 truncate font-digits text-[13.5px] tabular-nums text-white/85" title={v}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
        <details className="group mt-4 border-t border-white/[0.06] pt-3">
          <summary className="flex cursor-pointer list-none items-center justify-between text-[12.5px] text-white/55 hover:text-white/80 [&::-webkit-details-marker]:hidden">
            {previewArch.stages ? "Stages" : `Layer by layer · ${previewArch.layers.length} layers`}
            <span className="text-white/35 group-open:hidden">Show</span>
            <span className="hidden text-white/35 group-open:inline">Hide</span>
          </summary>
          {previewArch.stages ? (
            <ol className="mt-2 space-y-1.5 text-[13px]">
              {previewArch.stages.map((s) => (
                <li key={s} className="border-t border-white/[0.06] pt-1.5 text-white/75">
                  {s}
                </li>
              ))}
            </ol>
          ) : (
            <table className="mt-2 w-full text-[13px]">
              <tbody>
                {previewArch.layers.map((l, i) => (
                  <tr key={i} className="border-t border-white/[0.06]">
                    <td className="py-1.5 text-white/80">{l.name}</td>
                    <td className="py-1.5 text-right font-digits tabular-nums text-white/50">{l.shape.join(" × ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </details>
      </section>

      {trainingDataset ? (
        <section className={cx(surface, "px-5 py-5")}>
          <PanelTitle>Dataset</PanelTitle>
          <p className="mt-1 truncate text-[13px] text-white/60">
            {datasetsById[trainingDataset.dataset_id]?.name || `dataset ${trainingDataset.dataset_id.slice(-8)}`}
          </p>
          <dl className="mt-3 grid grid-cols-3 gap-3">
            {(
              [
                ["Charts", fmtInt(trainingDataset.summary.total_images)],
                [
                  "Label 0 / 1",
                  `${fmtInt(trainingDataset.summary.label_distribution?.["0"] ?? 0)} / ${fmtInt(trainingDataset.summary.label_distribution?.["1"] ?? 0)}`,
                ],
                [
                  "Label 1 share",
                  trainingDataset.summary.total_images
                    ? `${(((trainingDataset.summary.label_distribution?.["1"] ?? 0) / trainingDataset.summary.total_images) * 100).toFixed(1)}%`
                    : "—",
                ],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="text-[10.5px] uppercase tracking-wide text-white/40">{k}</dt>
                <dd className="mt-0.5 truncate font-digits text-[13.5px] tabular-nums text-white/85">{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      <section className={cx(surface, "px-5 py-5")} data-help="train-process">
        <PanelTitle>When you start</PanelTitle>
        <ol className="mt-3 space-y-2 text-[13px] leading-relaxed text-white/60">
          {[
            `${
              opts.validation_source === "external_dataset"
                ? "A separate chronological validation dataset is used for validation and checkpoint selection (not an independent test set)"
                : opts.validation_method === "chronological"
                  ? "The most recent charts are held out for validation, with overlapping windows purged"
                  : "A random share of charts is held out for validation"
            }${
              opts.test_fraction > 0 ? `; the latest ${Math.round(opts.test_fraction * 100)}% of the training dataset form a test period` : ""
            }.`,
            opts.early_stopping.enabled
              ? `Training runs epoch by epoch and stops after ${opts.early_stopping.patience} epochs without a better ${SELECTION_LABEL[opts.selection_metric].replace(/ \(.*\)$/, "").toLowerCase()}; the best epoch is kept.`
              : `Every epoch runs; the epoch with the best ${SELECTION_LABEL[opts.selection_metric].replace(/ \(.*\)$/, "").toLowerCase()} is kept.`,
            "The saved model is scored against always predicting the more frequent label. You can leave the page meanwhile.",
          ].map((t, i) => (
            <li key={i} className="grid grid-cols-[1.25rem_1fr] border-t border-white/[0.06] pt-2 first:border-t-0 first:pt-0">
              <span className="font-mono text-[11px] text-white/35">{i + 1}</span>
              <span>{t}</span>
            </li>
          ))}
        </ol>
      </section>

      <YourModels />

      {recentTrainerRuns.length ? (
        <section className={cx(surface, "px-5 py-5")}>
          <div className="flex items-center justify-between">
            <PanelTitle>Recent training runs</PanelTitle>
          </div>
          <ul className="mt-3">
            {recentTrainerRuns.map((r) => (
              <li key={r.id} className="border-t border-white/[0.06]">
                <Link to={sessionPath(r.id)} className="flex items-center justify-between gap-3 py-2 text-[13px] transition hover:text-white">
                  <span className="min-w-0">
                    <span className="block truncate font-mono text-[12px] text-white/70">{r.id}</span>
                    <span className="text-[12px] text-white/40">{fmtDateTime(r.updated_at > 1e12 ? r.updated_at / 1000 : r.updated_at)}</span>
                  </span>
                  <StatusPill status={runStatus(r.status)} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );

  return (
    <div className="h-full min-h-0 overflow-hidden">
      <ToolLayout
        title="Trainer"
        description="Train a CNN on labeled chart images. Training runs on the server and continues if you leave this page."
        contentMaxWidthClass="w-full max-w-none"
        outputPlacement="integrated"
        integratedOutputWide
        inputPanel={InputPanel}
        outputPanel={OutputPanel}
      />
      <TestDataGeneratorModal
        isOpen={validationGenOpen}
        onClose={() => setValidationGenOpen(false)}
        purpose="validation"
        defaultSourceKey={validationFittingSourceKey}
        onGenerationStarted={(runId) => {
          setValidationGenRunId(runId);
          setValidationGenMessage("Generating validation dataset…");
        }}
      />
    </div>
  );
}
