import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBetaInfo } from "@/features/beta/BetaUI";
import { useIsAdmin } from "@/features/admin/useIsAdmin";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Loader2, Play, Sparkles, X } from "lucide-react";
import {
  ApiError,
  getTrainerModelMetadata,
  getUploadedModelMetadata,
  testDataGeneratorApi,
  trainingChartGeneratorApi,
  type ModelTrainingMetadata,
  type TestDataGeneratorRequest,
} from "@/lib/api";
import { useRunsStore } from "@/state/runsStore";
import {
  confirmRun,
  chargeRunCredits,
  resolveRunStartAccepted,
  resolveRunStartConflict,
  resolveRunStartRejected,
} from "@/state/creditsStore";
import {
  duplicateSubmissionRunId,
  isDuplicateSubmission,
  isOperationPayloadMismatch,
  operationConflictFromError,
  OperationConflictNotice,
  SubmissionUncertainty,
  type OperationConflictState,
} from "@/features/reliability";
import { RunCost, RunCostHint } from "@/components/RunCostHint";
import FieldTip from "@/components/generator/FieldTip";
import StepSection from "@/components/generator/StepSection";
import { NextRequiredProvider, NextRequiredTarget } from "@/features/workspace/nextRequired";
import SymbolBasket from "@/components/generator/SymbolBasket";
import TestPeriodTimeline from "@/components/generator/TestPeriodTimeline";
import { TIMESPAN_PRESETS } from "@/components/generator/timespanPresets";
import {
  calendarDaysBetween,
  computeEndOffsetFromReferenceEnd,
  estimateBarsBetween,
  isoDateString,
  parseIsoDate,
  startOfLocalDay,
  timespanToApproxDays,
} from "@/lib/generatorDates";
import { DateIsoInput } from "@/components/forms/DateIsoInput";
import { NumericInput } from "@/components/forms/NumericInput";
import { suggestTestDatasetName } from "@/features/backtest/modelRequirements";
import type { ExperimentAssignmentOutcome } from "@/lib/api";

interface TestDataGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGenerationStarted: (runId: string, meta?: { experimentAssignment?: ExperimentAssignmentOutcome | null }) => void;
  /** Model currently selected on the Backtester page (uploaded .keras), if any. */
  uploadedModel?: { model_id: string; original_filename: string } | null;
  /** Preselected fitting source, e.g. "trainer:<run_id>" or "generator:<run_id>". */
  defaultSourceKey?: string;
  /** Actual user-assigned name of the selected model (avoids opaque run-ID labels). */
  selectedModelName?: string | null;
  /** Originating experiment folder destination so generated test datasets stay in the experiment. */
  experimentFolderId?: string | null;
  /** Human-readable name of the originating experiment folder, if known. */
  experimentName?: string | null;
  /**
   * Where the generated charts will be used.
   * - test: independent Backtester period (default)
   * - validation: chronological hold-out for Trainer checkpoint selection (ASV/VTR / separate validation)
   */
  purpose?: "test" | "validation";
}

type Timeframe = "1d" | "1wk" | "1mo";

interface TestGenConfig {
  useCandles: boolean;
  timeframe: Timeframe;
  timespanUnit: string;
  timespanCount: number;
  horizonBars: number;
  takeProfitFraction: number;
  stopLossFraction: number;
  imageDimension: number;
  useSma: boolean;
  smaLength: number;
}

/** Normalized training settings resolved from a model / run (only genuinely known fields). */
interface FittingInfo {
  modelName?: string;
  symbols?: string;
  useCandles?: boolean;
  timeframe?: Timeframe;
  timespanUnit?: string;
  timespanCount?: number;
  chartsPerLabel?: number;
  horizonBars?: number;
  takeProfitFraction?: number;
  stopLossFraction?: number;
  imageDimension?: number;
  useSma?: boolean;
  smaLength?: number;
  priceAdjustment?: string;
  inputPipeline?: string;
  trainingPeriodStart?: string | null;
  trainingPeriodEnd?: string | null;
  modelId?: string;
  trainingRunId?: string;
  generatorRunId?: string;
}

const TIMEFRAMES: Timeframe[] = ["1d", "1wk", "1mo"];

function asTimeframe(value: unknown): Timeframe | undefined {
  return TIMEFRAMES.includes(value as Timeframe) ? (value as Timeframe) : undefined;
}

function missingFittingFields(info: FittingInfo | null): string[] {
  if (!info) return ["timeframe", "chart representation", "lookback window", "take-profit", "stop-loss", "prediction horizon", "image dimensions"];
  const missing: string[] = [];
  if (info.timeframe == null) missing.push("timeframe");
  if (info.useCandles == null) missing.push("chart representation");
  if (info.timespanUnit == null || info.timespanCount == null) missing.push("lookback window");
  if (info.takeProfitFraction == null) missing.push("take-profit");
  if (info.stopLossFraction == null) missing.push("stop-loss");
  if (info.horizonBars == null) missing.push("prediction horizon");
  if (info.imageDimension == null) missing.push("image dimensions");
  return missing;
}

/** Does the metadata carry at least one recorded generator requirement? */
function hasAnyGeneratorSettings(info: FittingInfo): boolean {
  return (
    info.timeframe != null ||
    info.useCandles != null ||
    (info.timespanUnit != null && info.timespanCount != null) ||
    info.horizonBars != null ||
    info.takeProfitFraction != null ||
    info.stopLossFraction != null ||
    info.imageDimension != null
  );
}

function fittingFromGeneratorConfig(
  gc: Record<string, unknown>,
  ids: Pick<FittingInfo, "modelId" | "trainingRunId" | "generatorRunId">,
): FittingInfo {
  const volumeMode = typeof gc.volumeMode === "string" ? gc.volumeMode : null;
  return {
    ...ids,
    symbols: typeof gc.symbols === "string" ? gc.symbols : undefined,
    useCandles: typeof gc.useCandles === "boolean" ? gc.useCandles : undefined,
    timeframe: asTimeframe(gc.timeframe),
    timespanUnit: typeof gc.timespanUnit === "string" ? gc.timespanUnit : undefined,
    timespanCount: typeof gc.timespanCount === "number" ? gc.timespanCount : undefined,
    chartsPerLabel: typeof gc.chartsPerLabel === "number" ? gc.chartsPerLabel : undefined,
    horizonBars: typeof gc.horizonBars === "number" ? gc.horizonBars : undefined,
    takeProfitFraction: typeof gc.takeProfitFraction === "number" ? gc.takeProfitFraction : undefined,
    stopLossFraction: typeof gc.stopLossFraction === "number" ? gc.stopLossFraction : undefined,
    imageDimension: typeof gc.imageDimension === "number" ? gc.imageDimension : undefined,
    useSma: typeof gc.useSma === "boolean" ? gc.useSma : undefined,
    smaLength: typeof gc.smaLength === "number" ? gc.smaLength : undefined,
    priceAdjustment: typeof gc.priceAdjustment === "string" ? gc.priceAdjustment : undefined,
    trainingPeriodStart:
      volumeMode === "by_period" && typeof gc.trainingStartIso === "string" ? gc.trainingStartIso : null,
    trainingPeriodEnd: typeof gc.referenceEndIso === "string" ? gc.referenceEndIso : null,
  };
}

function fittingFromModelMetadata(meta: ModelTrainingMetadata, modelId?: string): FittingInfo {
  const base: FittingInfo = meta.generator_config
    ? fittingFromGeneratorConfig(meta.generator_config as Record<string, unknown>, {})
    : {};
  const tcfg = (meta.training_config ?? {}) as Record<string, unknown>;
  const imgFromTcfg = typeof tcfg.image_height === "number" ? tcfg.image_height : undefined;
  return {
    ...base,
    modelName: typeof meta.model_name === "string" ? meta.model_name : undefined,
    symbols: meta.symbols ?? base.symbols,
    useCandles: meta.useCandles ?? base.useCandles,
    timeframe: asTimeframe(meta.timeframe) ?? base.timeframe,
    timespanUnit: meta.timespanUnit ?? base.timespanUnit,
    timespanCount: meta.timespanCount ?? base.timespanCount,
    chartsPerLabel: meta.chartsPerLabel ?? base.chartsPerLabel,
    horizonBars: meta.horizonBars ?? base.horizonBars,
    takeProfitFraction: meta.takeProfitFraction ?? base.takeProfitFraction,
    stopLossFraction: meta.stopLossFraction ?? base.stopLossFraction,
    imageDimension: meta.imageDimension ?? base.imageDimension ?? imgFromTcfg,
    useSma: meta.useSma ?? base.useSma,
    smaLength: meta.smaLength ?? base.smaLength,
    priceAdjustment: meta.price_adjustment ?? base.priceAdjustment,
    inputPipeline: meta.input_pipeline ?? (typeof tcfg.input_pipeline === "string" ? tcfg.input_pipeline : undefined),
    trainingPeriodStart: meta.training_period_start ?? base.trainingPeriodStart ?? null,
    trainingPeriodEnd: meta.training_period_end ?? base.trainingPeriodEnd ?? null,
    modelId,
    trainingRunId: meta.training_run_id,
    generatorRunId: meta.generator_run_id,
  };
}

function defaultTestEndIso(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return isoDateString(d);
}

function defaultTestStartIso(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 1);
  return isoDateString(d);
}

const defaultConfig: TestGenConfig = {
  useCandles: true,
  timeframe: "1d",
  timespanUnit: "months",
  timespanCount: 6,
  horizonBars: 7,
  takeProfitFraction: 0.02,
  stopLossFraction: 0.01,
  imageDimension: 224,
  useSma: false,
  smaLength: 20,
};

/** Approximate trading bars (= chart images per symbol) inside the test period. */
function estimateChartsPerSymbol(start: Date, end: Date, timeframe: Timeframe): number {
  const bars = estimateBarsBetween(start, end, timeframe);
  if (timeframe === "1d") return Math.max(0, Math.round(bars * (5 / 7)));
  return bars;
}

export default function TestDataGeneratorModal({
  isOpen,
  onClose,
  onGenerationStarted,
  uploadedModel,
  defaultSourceKey,
  selectedModelName,
  experimentFolderId,
  experimentName,
  purpose = "test",
}: TestDataGeneratorModalProps) {
  const runsById = useRunsStore((s) => s.runsById);
  const isValidation = purpose === "validation";
  const periodNoun = isValidation ? "validation" : "test";

  const [selectedSymbols, setSelectedSymbols] = useState<string[]>([]);
  const [datasetName, setDatasetName] = useState("");
  const [config, setConfig] = useState<TestGenConfig>(defaultConfig);
  const [testStartIso, setTestStartIso] = useState(defaultTestStartIso);
  const [testEndIso, setTestEndIso] = useState(defaultTestEndIso);

  // Fitting source ("" = configure manually)
  const [sourceKey, setSourceKey] = useState<string>("");
  const [fitting, setFitting] = useState<FittingInfo | null>(null);
  const [fittingState, setFittingState] = useState<"idle" | "loading" | "found" | "partial" | "unavailable">("idle");
  const [fittingApplied, setFittingApplied] = useState(false);

  const [useRawOffsets, setUseRawOffsets] = useState(false);
  const [rawPeriodLength, setRawPeriodLength] = useState(252);
  const [rawEndOffset, setRawEndOffset] = useState(0);

  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [operationConflict, setOperationConflict] = useState<OperationConflictState | null>(null);
  const { beta: betaInfo } = useBetaInfo();
  const beta = useIsAdmin() ? null : betaInfo;
  const settingsRef = useRef<HTMLDetailsElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const defaultDatasetName = useMemo(
    () =>
      suggestTestDatasetName({
        symbols: selectedSymbols.join(","),
        timeframe: config.timeframe,
        startDate: testStartIso,
        endDate: testEndIso,
        purpose,
      }),
    [selectedSymbols, config.timeframe, testStartIso, testEndIso, purpose],
  );

  useEffect(() => {
    if (!isOpen) return;
    void useRunsStore.getState().mergeRunsFromBackendList(200);
  }, [isOpen]);

  // Always sync sourceKey to the currently selected model when opening or switching models
  // (never retain a previous model's stale sourceKey or inherited settings).
  useEffect(() => {
    if (!isOpen) return;
    setSourceKey(defaultSourceKey ?? "");
    setDatasetName("");
    setError(null);
    setOperationConflict(null);
  }, [isOpen, defaultSourceKey]);

  const sourceOptions = useMemo(() => {
    const rows = Object.values(runsById)
      .filter(
        (r) =>
          r.status === "succeeded" && (r.tool === "training-chart-generator" || r.tool === "trainer"),
      )
      .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
      .slice(0, 30);
    return rows.map((r) => ({
      key: `${r.tool === "trainer" ? "trainer" : "generator"}:${r.id}`,
      label: `${r.tool === "trainer" ? "Trained model" : "Training dataset"} · ${r.id.slice(-8)} · ${new Date(
        (r.updated_at > 1e12 ? r.updated_at : r.updated_at * 1000) || Date.now(),
      ).toLocaleDateString()}`,
    }));
  }, [runsById]);

  // Resolve metadata when the fitting source changes
  useEffect(() => {
    setFitting(null);
    setFittingApplied(false);
    if (!sourceKey) {
      setFittingState("idle");
      return;
    }
    let cancelled = false;
    setFittingState("loading");
    void (async () => {
      try {
        let info: FittingInfo | null = null;
        if (sourceKey === "uploaded-model" && uploadedModel) {
          const meta = await getUploadedModelMetadata(uploadedModel.model_id);
          info = fittingFromModelMetadata(meta, uploadedModel.model_id);
        } else if (sourceKey.startsWith("trainer:")) {
          const runId = sourceKey.slice("trainer:".length);
          const meta = await getTrainerModelMetadata(runId);
          info = fittingFromModelMetadata(meta);
          info.trainingRunId = info.trainingRunId ?? runId;
        } else if (sourceKey.startsWith("generator:")) {
          const runId = sourceKey.slice("generator:".length);
          const gc = await trainingChartGeneratorApi.getSavedConfig(runId);
          info = fittingFromGeneratorConfig(gc as unknown as Record<string, unknown>, {
            generatorRunId: runId,
          });
        }
        if (cancelled) return;
        if (info && hasAnyGeneratorSettings(info)) {
          const missing = missingFittingFields(info);
          setFitting(info);
          setFittingState(missing.length === 0 ? "found" : "partial");
        } else {
          setFitting(info);
          setFittingState("unavailable");
        }
      } catch (e) {
        if (cancelled) return;
        setFittingState("unavailable");
        if (e instanceof ApiError && e.status === 404) {
          console.info("[testdata] fitting metadata unavailable: no metadata file recorded for this source (404)", {
            sourceKey,
          });
        } else {
          console.warn("[testdata] fitting metadata lookup failed:", { sourceKey }, e);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sourceKey, uploadedModel]);

  const applyFittingSettings = useCallback(() => {
    if (!fitting) return;
    if (fitting.symbols) {
      setSelectedSymbols(
        fitting.symbols
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
      );
    }
    setConfig((c) => ({
      ...c,
      useCandles: fitting.useCandles ?? c.useCandles,
      timeframe: fitting.timeframe ?? c.timeframe,
      timespanUnit: fitting.timespanUnit ?? c.timespanUnit,
      timespanCount: fitting.timespanCount ?? c.timespanCount,
      horizonBars: fitting.horizonBars ?? c.horizonBars,
      takeProfitFraction: fitting.takeProfitFraction ?? c.takeProfitFraction,
      stopLossFraction: fitting.stopLossFraction ?? c.stopLossFraction,
      imageDimension: fitting.imageDimension ?? c.imageDimension,
      useSma: fitting.useSma ?? c.useSma,
      smaLength: fitting.smaLength ?? c.smaLength,
    }));
    // Suggest an independent post-training window (never copy training dates as test dates).
    if (fitting.trainingPeriodEnd) {
      const trainEnd = parseIsoDate(fitting.trainingPeriodEnd);
      const yesterday = parseIsoDate(defaultTestEndIso());
      if (trainEnd && yesterday && trainEnd < yesterday) {
        const start = new Date(trainEnd);
        start.setDate(start.getDate() + 1);
        setTestStartIso(isoDateString(start));
        setTestEndIso(isoDateString(yesterday));
      }
    }
    setFittingApplied(true);
  }, [fitting]);

  // Automatically inherit recorded model requirements as soon as metadata resolves
  // (for both Backtester test sets and Trainer validation sets). Open manual chart
  // settings only when metadata is partial, unavailable, or manual mode is selected.
  useEffect(() => {
    if (!isOpen) return;
    if ((fittingState === "found" || fittingState === "partial") && fitting && !fittingApplied) {
      applyFittingSettings();
    }
    if (fittingState === "found") {
      setSettingsOpen(false);
    } else if (fittingState === "partial" || fittingState === "unavailable" || !sourceKey) {
      setSettingsOpen(true);
    }
  }, [isOpen, fittingState, fitting, fittingApplied, sourceKey, applyFittingSettings]);

  const missingRequirements = useMemo(() => missingFittingFields(fitting), [fitting]);

  /** Detect any user edits that diverge from the model's recorded scientific contract. */
  const contractOverrides = useMemo(() => {
    if (!fitting || (fittingState !== "found" && fittingState !== "partial")) return [] as string[];
    const diffs: string[] = [];
    if (fitting.timeframe != null && config.timeframe !== fitting.timeframe) {
      diffs.push(`Timeframe (${config.timeframe} vs model ${fitting.timeframe})`);
    }
    if (fitting.useCandles != null && config.useCandles !== fitting.useCandles) {
      diffs.push(`Chart type (${config.useCandles ? "candlestick" : "line"} vs model ${fitting.useCandles ? "candlestick" : "line"})`);
    }
    if (
      fitting.timespanUnit != null &&
      fitting.timespanCount != null &&
      (config.timespanUnit !== fitting.timespanUnit || config.timespanCount !== fitting.timespanCount)
    ) {
      diffs.push(`Lookback (${config.timespanCount} ${config.timespanUnit} vs model ${fitting.timespanCount} ${fitting.timespanUnit})`);
    }
    if (fitting.horizonBars != null && config.horizonBars !== fitting.horizonBars) {
      diffs.push(`Horizon (${config.horizonBars} vs model ${fitting.horizonBars} bars)`);
    }
    if (fitting.takeProfitFraction != null && Math.abs(config.takeProfitFraction - fitting.takeProfitFraction) > 1e-6) {
      diffs.push(`Take profit (${(config.takeProfitFraction * 100).toFixed(2)}% vs model ${(fitting.takeProfitFraction * 100).toFixed(2)}%)`);
    }
    if (fitting.stopLossFraction != null && Math.abs(config.stopLossFraction - fitting.stopLossFraction) > 1e-6) {
      diffs.push(`Stop loss (${(config.stopLossFraction * 100).toFixed(2)}% vs model ${(fitting.stopLossFraction * 100).toFixed(2)}%)`);
    }
    if (fitting.imageDimension != null && config.imageDimension !== fitting.imageDimension) {
      diffs.push(`Image size (${config.imageDimension}px vs model ${fitting.imageDimension}px)`);
    }
    if (fitting.useSma != null && config.useSma !== fitting.useSma) {
      diffs.push(`SMA overlay (${config.useSma ? "enabled" : "none"} vs model ${fitting.useSma ? "enabled" : "none"})`);
    } else if (fitting.useSma && config.useSma && fitting.smaLength != null && config.smaLength !== fitting.smaLength) {
      diffs.push(`SMA period (${config.smaLength} vs model ${fitting.smaLength})`);
    }
    return diffs;
  }, [fitting, fittingState, config]);

  const timespanPresetKey = useMemo(() => {
    const u = config.timespanUnit.toLowerCase();
    const preset = TIMESPAN_PRESETS.find((p) => p.unit === u && p.count === config.timespanCount);
    return preset?.key ?? "";
  }, [config.timespanUnit, config.timespanCount]);

  const todayIsoMax = useMemo(() => isoDateString(startOfLocalDay(new Date())), []);

  const testStart = parseIsoDate(testStartIso);
  const testEnd = parseIsoDate(testEndIso);

  const computedPeriodLength = useMemo(() => {
    if (!testStart || !testEnd || testStart >= testEnd) return 0;
    return estimateBarsBetween(testStart, testEnd, config.timeframe);
  }, [testStart, testEnd, config.timeframe]);

  const computedEndOffset = useMemo(() => {
    if (!testEnd) return 0;
    return computeEndOffsetFromReferenceEnd(testEnd, config.timeframe);
  }, [testEnd, config.timeframe]);

  const trainStart = fitting?.trainingPeriodStart ? parseIsoDate(fitting.trainingPeriodStart) : null;
  const trainEnd = fitting?.trainingPeriodEnd ? parseIsoDate(fitting.trainingPeriodEnd) : null;

  /** Hard overlap of the selected test window with the known training window. */
  const overlapsTraining = useMemo(() => {
    if (!testStart || !testEnd) return false;
    if (trainStart && trainEnd) return testStart < trainEnd && testEnd > trainStart;
    if (trainEnd) return testStart < trainEnd; // start unknown → anything before training end is risky
    return false;
  }, [testStart, testEnd, trainStart, trainEnd]);

  /** Soft warning: chart history windows reach back into the training period. */
  const historyLeaksIntoTraining = useMemo(() => {
    if (overlapsTraining || !trainEnd || !testStart) return false;
    const gapDays = calendarDaysBetween(trainEnd, testStart);
    return gapDays >= 0 && gapDays < timespanToApproxDays(config.timespanUnit, config.timespanCount);
  }, [overlapsTraining, trainEnd, testStart, config.timespanUnit, config.timespanCount]);

  const expectedImages = useMemo(() => {
    if (!testStart || !testEnd || testStart >= testEnd || selectedSymbols.length === 0) return null;
    return selectedSymbols.length * estimateChartsPerSymbol(testStart, testEnd, config.timeframe);
  }, [testStart, testEnd, selectedSymbols.length, config.timeframe]);

  const validate = (): { message: string; inSettings?: boolean } | null => {
    if (!selectedSymbols.length) return { message: "Add at least one symbol (step 3)." };
    if (beta?.max_symbols && selectedSymbols.length > beta.max_symbols)
      return { message: `The current limit allows up to ${beta.max_symbols} symbols per test dataset; remove ${selectedSymbols.length - beta.max_symbols} in step 3.` };
    if (!testStart || !testEnd || testStart >= testEnd)
      return { message: `${isValidation ? "Validation" : "Test"} start must be strictly before end (step 2).` };
    if (config.takeProfitFraction <= 0 || config.takeProfitFraction > 1)
      return { message: "Take profit fraction must be between 0 and 1 (Chart settings).", inSettings: true };
    if (config.stopLossFraction <= 0 || config.stopLossFraction > 1)
      return { message: "Stop loss fraction must be between 0 and 1 (Chart settings).", inSettings: true };
    if (config.imageDimension < 64 || config.imageDimension > 1024)
      return { message: "Image dimension must be between 64 and 1024 (Chart settings).", inSettings: true };
    if (beta?.max_image_dimension && config.imageDimension > beta.max_image_dimension)
      return { message: `The current limit allows images up to ${beta.max_image_dimension} px; lower the image size in Chart settings.`, inSettings: true };
    if (config.horizonBars < 1) return { message: "Horizon bars must be at least 1 (Chart settings).", inSettings: true };
    if (!useRawOffsets && computedPeriodLength < 1)
      return {
        message: `${isValidation ? "Validation" : "Test"} period is too short for the selected timeframe (step 2).`,
      };
    if (overlapsTraining)
      return {
        message: `The selected ${periodNoun} period overlaps the training period — choose a later window (step 2).`,
      };
    return null;
  };

  const pricingParams = useMemo(
    () => ({
      symbols: selectedSymbols.join(","),
      period_length_units: useRawOffsets ? rawPeriodLength : computedPeriodLength,
      img_dim: config.imageDimension,
      timeframe: config.timeframe,
      span_unit: config.timespanUnit,
      span_units_count: config.timespanCount,
      future_horizon_bars: config.horizonBars,
      end_offset_units: useRawOffsets ? rawEndOffset : computedEndOffset,
      test_period_start: testStartIso,
      test_period_end: testEndIso,
    }),
    [
      selectedSymbols,
      useRawOffsets,
      rawPeriodLength,
      computedPeriodLength,
      config.imageDimension,
      config.timeframe,
      config.timespanUnit,
      config.timespanCount,
      config.horizonBars,
      rawEndOffset,
      computedEndOffset,
      testStartIso,
      testEndIso,
    ],
  );

  const handleGenerate = async (forceFreshOperation = false) => {
    const validationError = validate();
    if (validationError) {
      setError(validationError.message);
      if (validationError.inSettings) {
        setSettingsOpen(true);
        requestAnimationFrame(() => settingsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
      }
      return;
    }
    const payload: TestDataGeneratorRequest = {
      symbols: selectedSymbols.join(","),
      dataset_name: datasetName.trim() || defaultDatasetName,
      use_candles: config.useCandles,
      timeframe: config.timeframe,
      span_unit: config.timespanUnit,
      span_units_count: config.timespanCount,
      future_horizon_bars: config.horizonBars,
      tp_frac: config.takeProfitFraction,
      sl_frac: config.stopLossFraction,
      img_dim: config.imageDimension,
      period_length_units: useRawOffsets ? rawPeriodLength : computedPeriodLength,
      end_offset_units: useRawOffsets ? rawEndOffset : computedEndOffset,
      use_sma: config.useSma,
      sma_length: config.smaLength,
      test_period_start: testStartIso,
      test_period_end: testEndIso,
      training_period_start: fitting?.trainingPeriodStart ?? undefined,
      training_period_end: fitting?.trainingPeriodEnd ?? undefined,
      model_id: fitting?.modelId,
      training_run_id: fitting?.trainingRunId,
      generator_run_id: fitting?.generatorRunId,
      experiment_folder_id: experimentFolderId || undefined,
    };

    setOperationConflict(null);
    if (
      !(await confirmRun("testdata", pricingParams, {
        payload: payload as unknown as Record<string, unknown>,
        forceFreshOperation,
      }))
    ) {
      return;
    }
    setError(null);
    setStarting(true);
    try {
      const response = await testDataGeneratorApi.startRun(payload);
      const qs = new URLSearchParams();
      qs.set("runId", response.run_id);
      if (fitting?.trainingRunId) qs.set("modelRunId", fitting.trainingRunId);
      else if (fitting?.modelId) qs.set("modelId", fitting.modelId);
      if (experimentFolderId) qs.set("experiment", experimentFolderId);
      const route = isValidation ? `/tools/trainer?new=1` : `/tools/backtester?${qs.toString()}`;
      resolveRunStartAccepted("testdata", response.run_id, route);
      chargeRunCredits("testdata");
      useRunsStore.getState().registerRun({
        id: response.run_id,
        tool: "testdata",
        status: "running",
        progress: 0.01,
        stage: "starting",
        message: isValidation ? "Generating validation dataset…" : "Initializing test data generator...",
        route,
      });
      onGenerationStarted(response.run_id, {
        experimentAssignment: response.experiment_assignment ?? null,
      });
      onClose();
    } catch (err) {
      const dupId = duplicateSubmissionRunId(err);
      if (isDuplicateSubmission(err) && dupId) {
        const route = isValidation ? `/tools/trainer?new=1` : `/tools/backtester?runId=${dupId}`;
        resolveRunStartAccepted("testdata", dupId, route);
        chargeRunCredits("testdata");
        onGenerationStarted(dupId);
        onClose();
        return;
      }
      if (isOperationPayloadMismatch(err)) {
        const conflict = operationConflictFromError(err);
        resolveRunStartConflict("testdata", conflict?.existingRunId);
        setOperationConflict(conflict);
        setError(null);
        return;
      }
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        resolveRunStartRejected("testdata");
      }
      setError(err instanceof Error ? err.message : `Failed to start ${periodNoun} data generation`);
    } finally {
      setStarting(false);
    }
  };

  if (!isOpen) return null;

  const settingRows: Array<[string, string]> | null =
    fitting && (fittingState === "found" || fittingState === "partial")
      ? [
          ["Timeframe", fitting.timeframe ? fitting.timeframe.toUpperCase() : "Missing"],
          [
            "Chart style",
            fitting.useCandles === true
              ? "Candlestick"
              : fitting.useCandles === false
                ? "Line"
                : "Missing",
          ],
          [
            "Lookback",
            fitting.timespanCount != null && fitting.timespanUnit
              ? `${fitting.timespanCount} ${fitting.timespanUnit}`
              : "Missing",
          ],
          [
            "TP / SL · Horizon",
            fitting.takeProfitFraction != null && fitting.stopLossFraction != null
              ? `${+(fitting.takeProfitFraction * 100).toFixed(2)}% / ${+(fitting.stopLossFraction * 100).toFixed(2)}%${
                  fitting.horizonBars != null ? ` · H${fitting.horizonBars}` : ""
                }`
              : "Missing",
          ],
          ["Image size", fitting.imageDimension != null ? `${fitting.imageDimension}×${fitting.imageDimension} px` : "Missing"],
          [
            "Indicators",
            fitting.useSma === true
              ? `SMA(${fitting.smaLength ?? "?"})`
              : fitting.useSma === false
                ? "None"
                : "Not recorded",
          ],
          ["Price adjustment", fitting.priceAdjustment ?? "Not recorded"],
          [
            "Training period",
            fitting.trainingPeriodStart || fitting.trainingPeriodEnd
              ? `${fitting.trainingPeriodStart ?? "?"} → ${fitting.trainingPeriodEnd ?? "?"}`
              : "Not recorded",
          ],
        ]
      : null;

  const modelDisplayTitle =
    selectedModelName ||
    fitting?.modelName ||
    (uploadedModel ? uploadedModel.original_filename.replace(/\.(keras|h5)$/i, "") : null);

  // Portal to <body> so the modal is never clipped by ToolLayout / animated parents
  // (those use transform/overflow which create a containing block for position:fixed).
  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-3 sm:p-5">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />

      {/* Modal */}
      <div className="relative flex max-h-[min(96dvh,920px)] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0a0a0a] shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-white/12 px-5 py-4 sm:px-6 sm:py-5">
          <div className="min-w-0 pr-3">
            <h2 className="text-xl font-semibold text-white sm:text-2xl">
              {isValidation ? "Create validation dataset" : "Generate Test Dataset"}
            </h2>
            <p className="mt-1 text-sm text-white/60">
              {isValidation
                ? "Copies chart settings from your training data and builds a later chronological period for checkpoint selection. Stay on the Trainer — the new dataset is selected when generation finishes."
                : "Same generator as your training data — applied to an out-of-sample test period."}
            </p>
          </div>
          <button
            onClick={onClose}
            className="shrink-0 rounded-lg p-2 transition-colors hover:bg-white/5"
            aria-label="Close"
          >
            <X className="h-5 w-5 text-white" />
          </button>
        </div>

        <NextRequiredProvider
          steps={[
            { id: "source", done: Boolean(sourceKey) },
            { id: "period", done: Boolean(testStart && testEnd && testStart < testEnd) },
            { id: "symbols", done: selectedSymbols.length > 0 },
          ]}
        >
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain p-5 sm:p-6">
          {beta ? (
            <div className="rounded-xl border border-[#2E2E2E] bg-[#141414] px-4 py-2.5 text-xs text-white/65">
              Configured limits: up to <span className="font-medium text-white">{beta.max_symbols} symbols</span> and images up to{" "}
              <span className="font-medium text-white">{beta.max_image_dimension} px</span> per test dataset.
            </div>
          ) : null}

          {/* SECTION A: MODEL REQUIREMENTS (inherited scientific contract) */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#A6ECC8]">
                Model requirements
              </p>
              <span className="text-xs text-white/50">
                Parameters that must remain compatible with the trained model
              </span>
            </div>

            <NextRequiredTarget id="source">
            <StepSection
              step={1}
              title={modelDisplayTitle ? `Inherited from ${modelDisplayTitle}` : "Model contract"}
              description="Chart rendering and labeling parameters are inherited automatically from recorded model metadata."
            >
              <div className="mb-1 flex items-center text-sm font-medium text-white/70">
                <Sparkles className="mr-2 h-4 w-4 text-[#A6ECC8]" />
                Model metadata source
                <FieldTip text="Pick the model or training dataset this test set must match. Recorded chart and labeling requirements are inherited automatically." />
              </div>
              <select
                value={sourceKey}
                onChange={(e) => setSourceKey(e.target.value)}
                className="w-full rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-4 py-3 text-sm text-[#FAFAFA] focus:border-[#A6ECC8]/40 focus:outline-none"
              >
                <option value="">Configure manually (no model link)</option>
                {uploadedModel ? (
                  <option value="uploaded-model">
                    {selectedModelName || uploadedModel.original_filename}
                  </option>
                ) : null}
                {sourceOptions.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.key === defaultSourceKey && modelDisplayTitle ? modelDisplayTitle : o.label}
                  </option>
                ))}
                {sourceKey && sourceKey !== "uploaded-model" && !sourceOptions.some((o) => o.key === sourceKey) ? (
                  <option value={sourceKey}>
                    {modelDisplayTitle ||
                      `${sourceKey.startsWith("trainer:") ? "Trained model" : "Training dataset"} · ${sourceKey.split(":")[1]?.slice(-8)}`}
                  </option>
                ) : null}
              </select>

              {fittingState === "loading" ? (
                <div className="mt-3 flex items-center gap-2 text-xs text-white/60">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Resolving recorded model requirements…
                </div>
              ) : null}

              {fittingState === "unavailable" ? (
                <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100/95">
                  <p className="font-medium text-amber-200">No recorded training metadata found for this model.</p>
                  <p className="mt-1 text-amber-100/80">
                    Configure timeframe, chart style, lookback window, TP/SL, horizon, and image dimensions explicitly below.
                    Input dimensions alone do not guarantee scientific compatibility.
                  </p>
                </div>
              ) : null}

              {(fittingState === "found" || fittingState === "partial") && settingRows ? (
                <div className="mt-3 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                        fittingState === "found" ? "text-[#A6ECC8]" : "text-amber-300"
                      }`}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {fittingState === "found"
                        ? "All recorded model requirements inherited automatically"
                        : "Partial model requirements inherited — confirm missing fields below"}
                    </div>
                    {contractOverrides.length > 0 ? (
                      <button
                        type="button"
                        onClick={applyFittingSettings}
                        className="rounded-lg border border-[#A6ECC8]/40 bg-[#A6ECC8]/10 px-2.5 py-1 text-xs font-medium text-[#A6ECC8] hover:bg-[#A6ECC8]/20"
                      >
                        Restore model requirements
                      </button>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-3 text-xs sm:grid-cols-4">
                    {settingRows.map(([k, v]) => (
                      <div key={k}>
                        <div className="text-white/45">{k}</div>
                        <div className={`break-words font-mono ${v === "Missing" ? "text-amber-300" : "text-white/90"}`}>{v}</div>
                      </div>
                    ))}
                  </div>
                  {fittingState === "partial" && missingRequirements.length > 0 ? (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100/90">
                      Missing from recorded metadata:{" "}
                      <span className="font-medium text-white">{missingRequirements.join(", ")}</span>. Confirm these fields in
                      Model chart &amp; label parameters below before generating.
                    </div>
                  ) : null}
                  {contractOverrides.length > 0 ? (
                    <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-xs text-red-200">
                      <p className="font-medium text-red-200">
                        Edited parameters differ from this model&apos;s recorded training contract:
                      </p>
                      <p className="mt-1 text-red-200/85">
                        {contractOverrides.join(" · ")}. Generating with modified requirements will produce a dataset that is
                        incompatible with this model&apos;s original scientific evaluation contract.
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </StepSection>
            </NextRequiredTarget>
          </div>

          {/* SECTION B: TEST CONFIGURATION (intentionally chosen by researcher) */}
          <div className="space-y-4 border-t border-[#2E2E2E] pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#FAFAFA]/80">
                Test configuration
              </p>
              <span className="text-xs text-white/50">
                Asset universe, independent historical period, name, and experiment destination
              </span>
            </div>

          {/* Step 2 — Period */}
          <NextRequiredTarget id="period">
          <StepSection
            step={2}
            title={isValidation ? "Choose the validation period" : "Choose the independent test period"}
            description={
              isValidation
                ? "Pick a later window after training. The Trainer will use it only for checkpoint selection — not gradient updates."
                : "Training dates are never copied as test dates. Pick an independent historical period for evaluation."
            }
          >
            <div
              className={`mb-4 rounded-lg border p-4 ${
                overlapsTraining
                  ? "border-red-500/45 bg-red-500/10"
                  : "border-[rgba(236,72,153,0.25)] bg-[rgba(236,72,153,0.08)]"
              }`}
            >
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-[#fca5a5]" />
                <div className="min-w-0">
                  <h4 className="mb-1 text-sm font-medium text-[#fca5a5]">No overlap with training data</h4>
                  <p className="text-sm text-[rgba(255,255,255,0.8)]">
                    {isValidation
                      ? "The validation period must start after training ends, or checkpoint metrics leak into the fit period."
                      : "The test period must not overlap training — otherwise the backtest is meaningless."}
                  </p>
                  {trainEnd ? (
                    <div className="mt-2 space-y-0.5 font-mono text-xs text-white/75">
                      <div>
                        Training: {fitting?.trainingPeriodStart ?? "unknown"} → {fitting?.trainingPeriodEnd}
                      </div>
                      <div>
                        {isValidation ? "Validation" : "Test"}: {testStartIso} → {testEndIso}
                      </div>
                      <div className={overlapsTraining ? "font-semibold text-red-300" : "text-emerald-300/90"}>
                        Overlap: {overlapsTraining ? "yes — generation disabled" : "no"}
                      </div>
                    </div>
                  ) : null}
                  {historyLeaksIntoTraining ? (
                    <p className="mt-2 text-xs text-amber-200/90">
                      Note: early test charts include up to {config.timespanCount} {config.timespanUnit} of history
                      reaching into training. Start the test period at least one chart window after training ends.
                    </p>
                  ) : null}
                </div>
              </div>
            </div>

            <TestPeriodTimeline
              testStartIso={testStartIso}
              testEndIso={testEndIso}
              onTestStartChange={setTestStartIso}
              onTestEndChange={setTestEndIso}
              trainingStartIso={fitting?.trainingPeriodStart}
              trainingEndIso={fitting?.trainingPeriodEnd}
            />

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-2 flex items-center text-sm font-medium text-[#F5F5F5]/75">
                  Test start <span className="text-[#e5e5e5]">*</span>
                  <FieldTip text="Same as the left timeline handle. Edit here or drag — both stay in sync." />
                </label>
                <DateIsoInput
                  value={testStartIso}
                  max={todayIsoMax}
                  onChange={setTestStartIso}
                  className="w-full rounded-xl border border-white/12 bg-[#0a0a0a]/70 px-4 py-3 font-mono text-base text-[#F5F5F5] focus:border-white/30 focus:ring-1 focus:ring-white/50"
                />
              </div>
              <div>
                <label className="mb-2 flex items-center text-sm font-medium text-[#F5F5F5]/75">
                  Test end <span className="text-[#e5e5e5]">*</span>
                  <FieldTip text="Same as the right timeline handle. Cannot be after today." />
                </label>
                <DateIsoInput
                  value={testEndIso}
                  max={todayIsoMax}
                  onChange={setTestEndIso}
                  className="w-full rounded-xl border border-white/12 bg-[#0a0a0a]/70 px-4 py-3 font-mono text-base text-[#F5F5F5] focus:border-white/30 focus:ring-1 focus:ring-white/50"
                />
              </div>
            </div>
          </StepSection>
          </NextRequiredTarget>

          {/* Step 3 — Symbols */}
          <NextRequiredTarget id="symbols">
          <StepSection
            step={3}
            title="Test asset universe"
            description={`Training symbols are suggested automatically, or choose different assets to test generalisation.${
              beta?.max_symbols ? ` Limit: up to ${beta.max_symbols} symbols.` : ""
            }`}
          >
            <SymbolBasket
              selectedSymbols={selectedSymbols}
              onAdd={(s) => setSelectedSymbols((prev) => (prev.includes(s) ? prev : [...prev, s]))}
              onRemove={(s) => setSelectedSymbols((prev) => prev.filter((x) => x !== s))}
              tipText="Tickers to generate test charts for. Training symbols are suggested, and you may also evaluate other assets for generalisation."
            />
          </StepSection>
          </NextRequiredTarget>

          <div>
            <label htmlFor="testdata-name" className="mb-2 flex items-center text-sm font-medium text-[#F5F5F5]/75">
              Dataset name <span className="ml-1.5 font-normal text-white/40">(optional)</span>
              <FieldTip text="A human-readable name shown across Backtester and Search Hub. Leave empty to use the suggested name." />
            </label>
            <input
              id="testdata-name"
              type="text"
              value={datasetName}
              onChange={(e) => setDatasetName(e.target.value)}
              placeholder={defaultDatasetName}
              className="w-full rounded-lg border border-white/12 bg-[#0a0a0a]/70 h-10 px-3 text-[13px] text-[#F5F5F5] placeholder-[rgba(255,255,255,0.35)] focus:border-white/30 focus:ring-1 focus:ring-white/50"
            />
            {experimentFolderId ? (
              <p className="mt-2 text-xs text-white/60">
                Experiment destination:{" "}
                <span className="font-medium text-[#FAFAFA]">{experimentName || experimentFolderId}</span> — this test dataset
                will be linked to the experiment when generation completes.
              </p>
            ) : null}
          </div>
          </div>

          {/* Step 4 — Model chart & label parameters (inherited / expandable override) */}
          <details
            ref={settingsRef}
            className="rounded-2xl border border-[#2E2E2E] bg-[#141414] p-4 md:p-5"
            open={settingsOpen}
            onToggle={(e) => setSettingsOpen((e.currentTarget as HTMLDetailsElement).open)}
          >
            <summary className="cursor-pointer list-none">
              <div className="flex items-start gap-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/10 text-[12px] font-semibold text-white">
                  4
                </span>
                <div>
                  <h3 className="text-[15px] font-semibold leading-7 text-white">
                    Inherited chart &amp; label parameters {fittingState === "found" ? "(locked to model)" : "(manual confirmation)"}
                  </h3>
                  <p className="text-[12.5px] leading-relaxed text-white/50">
                    {fittingState === "found"
                      ? "Automatically inherited from model metadata. Expand to inspect technical parameters — overriding breaks model compatibility."
                      : "Expand to configure or verify chart representation, timeframe, lookback, TP/SL, horizon, and image dimensions."}
                  </p>
                </div>
              </div>
            </summary>
            <div className="mt-5 space-y-4 border-t border-white/10 pt-5">
            <div>
              <label className="mb-2 flex items-center text-sm text-[#F5F5F5]/62">
                Chart Type <span className="text-[#e5e5e5]">*</span>
                <FieldTip text="Candlestick uses OHLC when available; line uses close prices. Must match the training data for a fitting test set." />
              </label>
              <select
                value={config.useCandles ? "candles" : "line"}
                onChange={(e) => setConfig({ ...config, useCandles: e.target.value === "candles" })}
                className="w-full rounded-lg border border-white/8 bg-[#0a0a0a]/60 px-3 py-2 text-[#F5F5F5] focus:border-white/30 focus:ring-1 focus:ring-white/50"
              >
                <option value="candles">Candlestick</option>
                <option value="line">Line Chart</option>
              </select>
            </div>
            <div>
              <label className="mb-2 flex items-center text-sm text-[#F5F5F5]/62">
                Timeframe <span className="text-[#e5e5e5]">*</span>
                <FieldTip text="Bar size for history: daily, weekly, or monthly candles." />
              </label>
              <select
                value={config.timeframe}
                onChange={(e) => setConfig({ ...config, timeframe: e.target.value as Timeframe })}
                className="w-full rounded-lg border border-white/8 bg-[#0a0a0a]/60 px-3 py-2 text-[#F5F5F5] focus:border-white/30 focus:ring-1 focus:ring-white/50"
              >
                <option value="1d">Daily (1d)</option>
                <option value="1wk">Weekly (1wk)</option>
                <option value="1mo">Monthly (1mo)</option>
              </select>
            </div>
            <div>
              <label className="mb-2 flex items-center text-sm text-[#F5F5F5]/62">
                Chart history window <span className="text-[#e5e5e5]">*</span>
                <FieldTip text="How much calendar history each chart image covers — must match the training charts for the model to read them correctly." />
              </label>
              <select
                value={timespanPresetKey}
                onChange={(e) => {
                  const preset = TIMESPAN_PRESETS.find((p) => p.key === e.target.value);
                  if (!preset) return;
                  setConfig({ ...config, timespanUnit: preset.unit, timespanCount: preset.count });
                }}
                className="w-full rounded-lg border border-white/8 bg-[#0a0a0a]/60 px-3 py-2 text-[#F5F5F5] focus:border-white/30 focus:ring-1 focus:ring-white/50"
              >
                {timespanPresetKey === "" ? (
                  <option value="">
                    {config.timespanCount} {config.timespanUnit} (from training)
                  </option>
                ) : null}
                {TIMESPAN_PRESETS.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-2 flex items-center text-sm text-[#F5F5F5]/62">
                Future Horizon (bars) <span className="text-[#e5e5e5]">*</span>
                <FieldTip text="How many future bars define the label horizon for each sample — keep identical to training." />
              </label>
              <NumericInput
                integer
                min={1}
                emptyAs="restore"
                value={config.horizonBars}
                onChange={(v) => {
                  if (v == null) return;
                  setConfig({ ...config, horizonBars: v });
                }}
                className="w-full rounded-lg border border-white/8 bg-[#0a0a0a]/60 px-3 py-2 text-[#F5F5F5] focus:border-white/30 focus:ring-1 focus:ring-white/50"
              />
            </div>
            <div>
              <label className="mb-2 flex items-center text-sm text-[#F5F5F5]/62">
                Take Profit (fraction) <span className="text-[#e5e5e5]">*</span>
                <FieldTip text="Up move as a fraction of price used for labeling — e.g. 0.02 means a 2% take-profit threshold." />
              </label>
              <NumericInput
                min={0.001}
                max={1}
                emptyAs="restore"
                value={config.takeProfitFraction}
                onChange={(v) => {
                  if (v == null) return;
                  setConfig({ ...config, takeProfitFraction: v });
                }}
                className="w-full rounded-lg border border-white/8 bg-[#0a0a0a]/60 px-3 py-2 text-[#F5F5F5] focus:border-white/30 focus:ring-1 focus:ring-white/50"
              />
            </div>
            <div>
              <label className="mb-2 flex items-center text-sm text-[#F5F5F5]/62">
                Stop Loss (fraction) <span className="text-[#e5e5e5]">*</span>
                <FieldTip text="Down move as a fraction of price used for labeling — e.g. 0.01 means a 1% stop-loss side." />
              </label>
              <NumericInput
                min={0.001}
                max={1}
                emptyAs="restore"
                value={config.stopLossFraction}
                onChange={(v) => {
                  if (v == null) return;
                  setConfig({ ...config, stopLossFraction: v });
                }}
                className="w-full rounded-lg border border-white/8 bg-[#0a0a0a]/60 px-3 py-2 text-[#F5F5F5] focus:border-white/30 focus:ring-1 focus:ring-white/50"
              />
            </div>
            <div>
              <label className="mb-2 flex items-center text-sm text-[#F5F5F5]/62">
                Image Dimension <span className="text-[#e5e5e5]">*</span>
                <FieldTip text="Square PNG size in pixels — must match the model's expected input size." />
              </label>
              <select
                value={config.imageDimension}
                onChange={(e) => setConfig({ ...config, imageDimension: parseInt(e.target.value, 10) })}
                className="w-full rounded-lg border border-white/8 bg-[#0a0a0a]/60 px-3 py-2 text-[#F5F5F5] focus:border-white/30 focus:ring-1 focus:ring-white/50"
              >
                <option value="128">128x128</option>
                <option value="224">224x224 (CNN standard)</option>
                <option value="256">256x256</option>
                <option value="512">512x512</option>
              </select>
            </div>

              {/* Advanced (nested inside step 4) */}
              <details className="rounded-lg border border-white/[0.08] bg-[rgba(255,255,255,0.02)] px-3 py-2">
                <summary className="cursor-pointer text-xs font-medium uppercase tracking-[0.12em] text-white/55">
                  Advanced
                </summary>
                <div className="mt-3 space-y-3 border-t border-white/10 pt-3">
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-xs text-white/70">
                  <input
                    type="checkbox"
                    checked={config.useSma}
                    onChange={(e) => setConfig({ ...config, useSma: e.target.checked })}
                    className="rounded border-white/30"
                  />
                  Draw SMA on charts
                  <FieldTip text="Adds a simple moving average line to each chart. Only enable if the training charts also had one." />
                </label>
                {config.useSma ? (
                  <label className="flex items-center gap-2 text-xs text-white/70">
                    SMA length
                    <NumericInput
                      integer
                      min={2}
                      max={200}
                      emptyAs="restore"
                      value={config.smaLength}
                      onChange={(v) => {
                        if (v == null) return;
                        setConfig({ ...config, smaLength: v });
                      }}
                      className="w-20 rounded-lg border border-white/10 bg-[#0a0a0a]/70 px-2 py-1.5 text-sm text-white"
                    />
                  </label>
                ) : null}
              </div>
              <label className="flex items-center gap-2 text-xs text-white/70">
                <input
                  type="checkbox"
                  checked={useRawOffsets}
                  onChange={(e) => {
                    setUseRawOffsets(e.target.checked);
                    if (e.target.checked) {
                      setRawPeriodLength(computedPeriodLength || 1);
                      setRawEndOffset(computedEndOffset);
                    }
                  }}
                  className="rounded border-white/30"
                />
                Edit raw period/offset units (overrides date mapping)
                <FieldTip text="Technical: period length and end offset in timeframe bars, exactly as the Python generator expects. Leave off unless you know you need this." />
              </label>
              {useRawOffsets ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-[#F5F5F5]/60">
                      period_length_units (bars in test window)
                    </label>
                    <NumericInput
                      integer
                      min={1}
                      emptyAs="restore"
                      value={rawPeriodLength}
                      onChange={(v) => {
                        if (v == null) return;
                        setRawPeriodLength(v);
                      }}
                      className="w-full rounded-lg border border-white/10 bg-[#0a0a0a]/70 px-2 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-[#F5F5F5]/60">
                      end_offset_units (bars from today)
                    </label>
                    <NumericInput
                      integer
                      min={0}
                      emptyAs="restore"
                      value={rawEndOffset}
                      onChange={(v) => {
                        if (v == null) return;
                        setRawEndOffset(v);
                      }}
                      className="w-full rounded-lg border border-white/10 bg-[#0a0a0a]/70 px-2 py-2 text-sm text-white"
                    />
                  </div>
                </div>
              ) : (
                <p className="text-xs text-white/45">
                  Computed from the test period: period length{" "}
                  <span className="font-mono text-white/80">{computedPeriodLength}</span> · end offset{" "}
                  <span className="font-mono text-white/80">{computedEndOffset}</span> (timeframe bars)
                </p>
              )}
            </div>
              </details>
            </div>
          </details>
          <div className="rounded-2xl border border-white/[0.15] bg-white/[0.06] p-5 md:p-6">
            <h3 className="text-base font-semibold text-white">Preview</h3>
            <p className="mt-3 text-lg text-[#F5F5F5]">
              <span className="text-white/50">Expected chart images: </span>
              <span className="font-mono text-2xl font-semibold tabular-nums text-white">{expectedImages ?? "—"}</span>
              {expectedImages != null ? (
                <span className="text-white/45">
                  {" "}
                  ({selectedSymbols.length} symbol{selectedSymbols.length === 1 ? "" : "s"} × ~
                  {testStart && testEnd ? estimateChartsPerSymbol(testStart, testEnd, config.timeframe) : 0} trading{" "}
                  {config.timeframe === "1d" ? "days" : "bars"} in the test window)
                </span>
              ) : null}
            </p>
            <p className="mt-2 text-[11px] leading-relaxed text-white/45">
              One chart per trading {config.timeframe === "1d" ? "day" : "bar"}; each chart shows{" "}
              {config.timespanCount} {config.timespanUnit} of history and is labeled by whether price hits +
              {(config.takeProfitFraction * 100).toFixed(1)}% (TP, label 1) before −
              {(config.stopLossFraction * 100).toFixed(1)}% (SL, label 0) within the next {config.horizonBars} bars.
              Label balance follows real market outcomes — it is not forced 50/50.
            </p>
          </div>

          <SubmissionUncertainty tool="testdata" />
          <OperationConflictNotice
            conflict={operationConflict}
            existingRunHref={operationConflict?.existingRunId ? "/tools/run-log" : null}
            onRetryFresh={() => void handleGenerate(true)}
            onDismiss={() => setOperationConflict(null)}
            busy={starting}
          />

          {/* Error */}
          {error && (
            <div className="rounded-lg border border-[#f87171]/20 bg-[#f87171]/10 p-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-[#f87171]" />
                <p className="text-sm text-[#F5F5F5]/85">{error}</p>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex flex-col-reverse gap-3 border-t border-[rgba(255,255,255,0.12)] pt-5 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[rgba(255,255,255,0.15)] px-6 py-3.5 text-base font-medium text-white transition-all duration-200 hover:bg-[rgba(255,255,255,0.06)]"
            >
              Cancel
            </button>
            <div className="flex flex-col items-stretch gap-1.5">
              <NextRequiredTarget id="cta">
              <button
                type="button"
                onClick={() => void handleGenerate()}
                disabled={starting || overlapsTraining}
                title={
                  overlapsTraining
                    ? `${isValidation ? "Validation" : "Test"} period overlaps the training period`
                    : undefined
                }
                className="flex items-center justify-center gap-2 rounded-xl accent-btn convolve-press px-8 py-3.5 text-base font-semibold  transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play className="h-5 w-5" />
                {starting ? (
                  "Starting…"
                ) : (
                  <>
                    {isValidation ? "Create validation dataset" : "Generate test dataset"}{" "}
                    <RunCost tool="testdata" params={pricingParams} />
                  </>
                )}
              </button>
              </NextRequiredTarget>
              <RunCostHint tool="testdata" params={pricingParams} className="text-center" />
            </div>
          </div>
        </div>
        </NextRequiredProvider>
      </div>
    </div>,
    document.body,
  );
}
