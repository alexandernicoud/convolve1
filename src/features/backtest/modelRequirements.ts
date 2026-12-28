/**
 * Authoritative resolution of a model's chart, labeling, and preprocessing requirements.
 *
 * Precedence (never silently substitutes generic Generator defaults):
 *   1. Persisted ModelTrainingMetadata top-level recorded fields
 *   2. Persisted metadata.generator_config
 *   3. Persisted metadata.training_config (image dimensions / preprocessing / architecture)
 *   4. Library InternalModel persisted fields (when sidecar/metadata omits them)
 *
 * Missing fields remain explicitly null and are listed in `missingCriticalFields`.
 */
import type { InternalModel, ModelTrainingMetadata } from "@/lib/api";
import { modelListLabel } from "@/features/review/lib/naming";

export type ModelRequirementsSource = "recorded" | "partial" | "unavailable";

export interface ResolvedModelRequirements {
  /** Stable key tied to the selected model identity; changes whenever the model changes. */
  modelIdentityKey: string;
  /** User-assigned model name or clean metadata-derived name (never raw opaque id unless unavoidable). */
  displayName: string;
  source: ModelRequirementsSource;
  originKind: "trained" | "uploaded" | "local_upload";
  trainingRunId: string | null;
  modelId: string | null;
  trainingDatasetId: string | null;
  generatorRunId: string | null;
  symbols: string | null;
  timeframe: string | null;
  useCandles: boolean | null;
  timespanUnit: string | null;
  timespanCount: number | null;
  imageDimension: number | null;
  useSma: boolean | null;
  smaLength: number | null;
  takeProfitFraction: number | null;
  stopLossFraction: number | null;
  horizonBars: number | null;
  priceAdjustment: string | null;
  inputPipeline: string | null;
  trainingPeriodStart: string | null;
  trainingPeriodEnd: string | null;
  architecture: string | null;
  trainingMethodology: "ml" | "economic" | null;
  selectionMetric: string | null;
  predictionThreshold: number | null;
  /** Human-readable names of missing scientific-contract fields. */
  missingCriticalFields: string[];
  /** Provenance description (e.g. "Trained in Convolve", "Uploaded model with recorded metadata"). */
  provenanceLabel: string;
}

function pickStr(...vals: unknown[]): string | null {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function pickNum(...vals: unknown[]): number | null {
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function pickBool(...vals: unknown[]): boolean | null {
  for (const v of vals) {
    if (typeof v === "boolean") return v;
  }
  return null;
}

export function resolveModelRequirements(params: {
  model?: InternalModel | null;
  metadata?: ModelTrainingMetadata | null;
  localFileName?: string | null;
}): ResolvedModelRequirements | null {
  const { model, metadata, localFileName } = params;
  if (!model && !metadata && !localFileName) return null;

  const gen = (metadata?.generator_config ?? {}) as Record<string, unknown>;
  const tcfg = (metadata?.training_config ?? {}) as Record<string, unknown>;
  const identity = (metadata?.identity ?? {}) as Record<string, unknown>;

  const trainingRunId = pickStr(metadata?.training_run_id, model?.training_run_id);
  const modelId = pickStr(metadata?.model_id, model?.model_id);
  const originKind: ResolvedModelRequirements["originKind"] = localFileName
    ? "local_upload"
    : model?.kind === "uploaded" || metadata?.source === "uploaded"
      ? "uploaded"
      : "trained";

  const modelIdentityKey = trainingRunId
    ? `run:${trainingRunId}`
    : modelId
      ? `model:${modelId}`
      : `upload:${localFileName ?? "unknown"}`;

  const displayName = model
    ? model.display_name?.trim() || modelListLabel(model)
    : pickStr(metadata?.model_name, localFileName?.replace(/\.(keras|h5)$/i, "")) ||
      (trainingRunId ? `Trained model ${trainingRunId.slice(-6)}` : "Selected model");

  const symbols = pickStr(metadata?.symbols, gen.symbols, model?.symbols);
  const timeframe = pickStr(metadata?.timeframe, gen.timeframe, model?.timeframe);
  const useCandles = pickBool(metadata?.useCandles, gen.useCandles);
  const timespanUnit = pickStr(metadata?.timespanUnit, gen.timespanUnit);
  const timespanCount = pickNum(metadata?.timespanCount, gen.timespanCount);
  const imageDimension = pickNum(
    metadata?.imageDimension,
    gen.imageDimension,
    tcfg.image_height,
    tcfg.img_dim,
  );
  const useSma = pickBool(metadata?.useSma, gen.useSma);
  const smaLength = pickNum(metadata?.smaLength, gen.smaLength);
  const takeProfitFraction = pickNum(
    metadata?.takeProfitFraction,
    gen.takeProfitFraction,
    model?.take_profit_fraction,
  );
  const stopLossFraction = pickNum(
    metadata?.stopLossFraction,
    gen.stopLossFraction,
    model?.stop_loss_fraction,
  );
  const horizonBars = pickNum(metadata?.horizonBars, gen.horizonBars, model?.horizon_bars);
  const priceAdjustment = pickStr(metadata?.price_adjustment, gen.priceAdjustment);
  const inputPipeline = pickStr(metadata?.input_pipeline, tcfg.input_pipeline);
  const trainingPeriodStart = pickStr(metadata?.training_period_start);
  const trainingPeriodEnd = pickStr(metadata?.training_period_end);
  const architecture = pickStr(tcfg.architecture, identity.architecture);
  const trainingMethodology =
    metadata?.training_methodology === "economic" || metadata?.training_methodology === "ml"
      ? metadata.training_methodology
      : null;
  const selectionMetric = pickStr(metadata?.selection_metric_label, metadata?.selection_metric);
  const predictionThreshold = pickNum(metadata?.prediction_threshold);

  const missingCriticalFields: string[] = [];
  if (!timeframe) missingCriticalFields.push("timeframe");
  if (useCandles === null) missingCriticalFields.push("chart representation");
  if (!timespanUnit || timespanCount === null) missingCriticalFields.push("lookback window");
  if (takeProfitFraction === null) missingCriticalFields.push("take-profit");
  if (stopLossFraction === null) missingCriticalFields.push("stop-loss");
  if (horizonBars === null) missingCriticalFields.push("prediction horizon");
  if (imageDimension === null) missingCriticalFields.push("image dimensions");

  const totalCore = 7;
  const presentCore = totalCore - missingCriticalFields.length;
  const source: ModelRequirementsSource =
    presentCore === 0 ? "unavailable" : missingCriticalFields.length === 0 ? "recorded" : "partial";

  const provenanceLabel =
    originKind === "local_upload"
      ? "Local uploaded file (no recorded training metadata)"
      : originKind === "uploaded"
        ? source === "unavailable"
          ? "Uploaded external model (no recorded training metadata)"
          : "Uploaded model with recorded metadata"
        : trainingRunId
          ? `Trained in Convolve · run ${trainingRunId}`
          : "Trained in Convolve";

  return {
    modelIdentityKey,
    displayName,
    source,
    originKind,
    trainingRunId,
    modelId,
    trainingDatasetId: pickStr(metadata?.dataset_id),
    generatorRunId: pickStr(metadata?.generator_run_id),
    symbols,
    timeframe,
    useCandles,
    timespanUnit,
    timespanCount,
    imageDimension,
    useSma,
    smaLength,
    takeProfitFraction,
    stopLossFraction,
    horizonBars,
    priceAdjustment,
    inputPipeline,
    trainingPeriodStart,
    trainingPeriodEnd,
    architecture,
    trainingMethodology,
    selectionMetric,
    predictionThreshold,
    missingCriticalFields,
    provenanceLabel,
  };
}

/**
 * Suggest an independent post-training evaluation period without ever copying training dates.
 * Returns null if training end is missing or too recent to propose a meaningful post-training window.
 */
export function suggestIndependentTestPeriod(
  trainingPeriodEnd?: string | null,
): { start: string; end: string } | null {
  if (!trainingPeriodEnd) return null;
  const endDate = new Date(`${trainingPeriodEnd.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(endDate.getTime())) return null;
  const today = new Date();
  const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const nextDay = new Date(endDate.getTime() + 86_400_000);
  // Require at least 30 days after training end to suggest a post-training window.
  if (todayUtc.getTime() - nextDay.getTime() < 30 * 86_400_000) return null;
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { start: iso(nextDay), end: iso(todayUtc) };
}

/** Build a human-readable default test dataset name (never an opaque slug like `test_qqq_2026-12-17`). */
export function suggestTestDatasetName(params: {
  symbols?: string | null;
  timeframe?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  purpose?: "test" | "validation";
}): string {
  const syms = (params.symbols || "")
    .split(/[,\s]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const symLabel = syms.length === 0 ? "Market" : syms.length <= 3 ? syms.join(" ") : `${syms.slice(0, 2).join(" ")} +${syms.length - 2}`;
  const tf = params.timeframe ? params.timeframe.toUpperCase() : null;
  const y1 = params.startDate ? params.startDate.slice(0, 4) : null;
  const y2 = params.endDate ? params.endDate.slice(0, 4) : null;
  const range = y1 && y2 ? (y1 === y2 ? y1 : `${y1}–${y2}`) : null;
  const kind = params.purpose === "validation" ? "Validation set" : "Test set";
  return [symLabel, tf, range, kind].filter(Boolean).join(" · ");
}
