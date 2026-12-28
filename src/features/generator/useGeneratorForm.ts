/**
 * Generator form state shared by the redesigned pilot.
 * The classic page keeps its own copy of this wiring. Both call the same validation,
 * estimate, preview, pricing and run APIs. This hook does not start a job by itself.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { trainingChartGeneratorApi, reviewApi, ApiError, type ChartPreviewResult } from "@/lib/api";
import { datasetHealth, type TestSetRef } from "@/features/generator/health";
import { parseGeneratorTransfer, transferProvenance, type ParsedTransfer } from "@/features/labeling/research";
import { TIMESPAN_PRESETS } from "@/components/generator/timespanPresets";
import {
  computeEndOffsetFromReferenceEnd,
  estimateBarsBetween,
  isoDateString,
  parseIsoDate,
  shiftCalendarByTimespan,
  startOfLocalDay,
  subtractTimeframeSteps,
} from "@/lib/generatorDates";
import { countTradingDays } from "@/lib/tradingCalendar";
import {
  confirmRun,
  chargeRunCredits,
  resolveRunStartAccepted,
  resolveRunStartConflict,
  resolveRunStartRejected,
  useCreditsStore,
} from "@/state/creditsStore";
import { useRunsStore } from "@/state/runsStore";
import {
  duplicateSubmissionRunId,
  isDuplicateSubmission,
  isOperationPayloadMismatch,
  operationConflictFromError,
  type OperationConflictState,
} from "@/features/reliability/operationIdentity";
import {
  rememberRunExperimentOrigin,
  withExperimentDestination,
} from "@/features/research/laboratory";
import {
  estimateRows,
  fallbackStartIso,
  initialWindow,
  timelineEstimate,
  type ChartEstimate,
} from "./plan";
import {
  AUTO_PREVIEW_SYMBOL_LIMIT,
  EstimateCache,
  buildPreflightSnapshot,
  derivePreviewState,
  fullEstimateKey,
  naturalConfigKey,
  type PreviewConfigSnapshot,
} from "./datasetPreview";
import {
  FIELD_IDS,
  errorList,
  fieldErrorsFromServer,
  revealPlan,
  submitIfValid,
  suggestDatasetName,
  validateGenerator,
  type FieldErrors,
  type FieldKey,
} from "./validation";

export interface GeneratorConfig {
  symbols: string;
  chartsPerLabel: number;
  useCandles: boolean;
  timeframe: "1d" | "1wk" | "1mo";
  timespanUnit: string;
  timespanCount: number;
  horizonBars: number;
  takeProfitFraction: number;
  stopLossFraction: number;
  imageDimension: number;
  endOffset: number;
  balanceMode: "match_minority" | "keep_all";
}

export const defaultGeneratorConfig: GeneratorConfig = {
  symbols: "",
  chartsPerLabel: 1000,
  useCandles: true,
  timeframe: "1d",
  timespanUnit: "months",
  timespanCount: 6,
  horizonBars: 7,
  takeProfitFraction: 0.02,
  stopLossFraction: 0.01,
  imageDimension: 224,
  endOffset: 1,
  balanceMode: "match_minority",
};

export function useGeneratorForm(resultsPath: (runId: string) => string) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [config, setConfig] = useState<GeneratorConfig>(defaultGeneratorConfig);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [operationConflict, setOperationConflict] = useState<OperationConflictState | null>(null);
  const [errorDetails, setErrorDetails] = useState<Record<string, unknown> | null>(null);
  const [experimentFolderId, setExperimentFolderId] = useState("");
  const [assignmentNotice, setAssignmentNotice] = useState<
    import("@/lib/api").ExperimentAssignmentOutcome | null
  >(null);
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>([]);
  const [preview, setPreview] = useState<ChartPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [initial] = useState(() => initialWindow(new Date()));
  const [volumeMode, setVolumeMode] = useState<"by_charts" | "by_period">(initial.volumeMode);
  const [referenceEndIso, setReferenceEndIso] = useState(initial.referenceEndIso);
  const [trainingStartIso, setTrainingStartIso] = useState(initial.trainingStartIso);
  const [useRawEndOffset, setUseRawEndOffset] = useState(false);
  const [extendHistory, setExtendHistory] = useState(false);
  const [transfer, setTransfer] = useState<ParsedTransfer | null>(null);
  const [datasetName, setDatasetName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [estimate, setEstimate] = useState<ChartEstimate | null>(null);
  const [estimateLoading, setEstimateLoading] = useState(false);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [estimateMeta, setEstimateMeta] = useState<{ naturalKey: string; fullKey: string } | null>(null);
  const [estimateNonce, setEstimateNonce] = useState(0);
  const estimateCacheRef = useRef(new EstimateCache(32));
  const estimateSeqRef = useRef(0);
  const estimateAbortRef = useRef<AbortController | null>(null);
  const manualRequestedKeyRef = useRef<string | null>(null);
  const [testSets, setTestSets] = useState<TestSetRef[] | undefined>(undefined);
  const [attempted, setAttempted] = useState(false);
  const [touched, setTouched] = useState<Partial<Record<FieldKey, boolean>>>({});
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [reviewing, setReviewing] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const chartsTyped = useRef(false);

  useEffect(() => {
    void useRunsStore.getState().mergeRunsFromBackendList(200);
  }, []);

  useEffect(() => {
    let live = true;
    reviewApi
      .getOverview()
      .then((o) => {
        if (!live) return;
        setTestSets(
          o.datasets
            .filter((d) => d.kind === "test" && d.symbols && d.period_start && d.period_end)
            .map((d) => ({
              name: d.name || d.dataset_id || d.id,
              symbols: String(d.symbols).split(/[,\s]+/).filter(Boolean),
              start: String(d.period_start).slice(0, 10),
              end: String(d.period_end).slice(0, 10),
            })),
        );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    setConfig((c) => ({ ...c, symbols: selectedSymbols.join(",") }));
  }, [selectedSymbols]);

  const betaChartCap = useCreditsStore((s) => s.beta?.max_charts_per_label ?? 0);
  useEffect(() => {
    if (betaChartCap <= 0) return;
    setConfig((c) =>
      c.chartsPerLabel === defaultGeneratorConfig.chartsPerLabel && c.chartsPerLabel > betaChartCap
        ? { ...c, chartsPerLabel: betaChartCap }
        : c,
    );
  }, [betaChartCap]);

  useEffect(() => {
    if (useRawEndOffset) return;
    const ref = parseIsoDate(referenceEndIso);
    if (!ref) return;
    const eo = computeEndOffsetFromReferenceEnd(ref, config.timeframe);
    setConfig((c) => (c.endOffset === eo ? c : { ...c, endOffset: eo }));
  }, [referenceEndIso, config.timeframe, useRawEndOffset]);

  const todayIsoMax = useMemo(() => isoDateString(startOfLocalDay(new Date())), []);

  const effectiveEndIso = useMemo(() => {
    if (!useRawEndOffset) return referenceEndIso;
    if (!Number.isInteger(config.endOffset) || config.endOffset < 0) return referenceEndIso;
    return isoDateString(subtractTimeframeSteps(startOfLocalDay(new Date()), config.timeframe, config.endOffset));
  }, [useRawEndOffset, referenceEndIso, config.endOffset, config.timeframe]);

  const sourceOptimizer = useMemo(() => (transfer ? transferProvenance(transfer.values) : null), [transfer]);
  const researchFloorIso =
    sourceOptimizer && typeof sourceOptimizer.research_start === "string"
      ? sourceOptimizer.research_start
      : null;

  const previewConfigSnapshot: PreviewConfigSnapshot = useMemo(
    () => ({
      symbols: selectedSymbols,
      timeframe: config.timeframe,
      timespanUnit: config.timespanUnit,
      timespanCount: config.timespanCount,
      horizonBars: config.horizonBars,
      takeProfitFraction: config.takeProfitFraction,
      stopLossFraction: config.stopLossFraction,
      useCandles: config.useCandles,
      volumeMode,
      effectiveEndIso,
      trainingStartIso,
      extendHistory: volumeMode === "by_period" && extendHistory,
      researchFloorIso,
      chartsPerLabel: config.chartsPerLabel,
      balanceMode: config.balanceMode,
    }),
    [
      selectedSymbols,
      config.timeframe,
      config.timespanUnit,
      config.timespanCount,
      config.horizonBars,
      config.takeProfitFraction,
      config.stopLossFraction,
      config.useCandles,
      volumeMode,
      effectiveEndIso,
      trainingStartIso,
      extendHistory,
      researchFloorIso,
      config.chartsPerLabel,
      config.balanceMode,
    ],
  );

  const currentNaturalKey = useMemo(() => naturalConfigKey(previewConfigSnapshot), [previewConfigSnapshot]);
  const currentFullKey = useMemo(() => fullEstimateKey(previewConfigSnapshot), [previewConfigSnapshot]);
  const manualPreviewRequired = selectedSymbols.length > AUTO_PREVIEW_SYMBOL_LIMIT;

  const estimateConfigValid = useMemo(
    () =>
      selectedSymbols.length > 0 &&
      Number.isInteger(config.chartsPerLabel) &&
      config.chartsPerLabel >= 1 &&
      Number.isInteger(config.horizonBars) &&
      config.horizonBars >= 1 &&
      config.takeProfitFraction > 0 &&
      config.stopLossFraction > 0 &&
      config.stopLossFraction < 1 &&
      !!parseIsoDate(effectiveEndIso) &&
      (volumeMode !== "by_period" || (!!parseIsoDate(trainingStartIso) && trainingStartIso < effectiveEndIso)),
    [
      selectedSymbols.length,
      config.chartsPerLabel,
      config.horizonBars,
      config.takeProfitFraction,
      config.stopLossFraction,
      effectiveEndIso,
      volumeMode,
      trainingStartIso,
    ],
  );

  // If the user edits any scientifically relevant setting while reviewing, leave review mode
  // cleanly so final review always matches the current configuration (experiment destination stays intact).
  const prevReviewKeyRef = useRef(currentFullKey);
  useEffect(() => {
    if (prevReviewKeyRef.current !== currentFullKey) {
      prevReviewKeyRef.current = currentFullKey;
      setReviewing(false);
    }
  }, [currentFullKey]);

  const refreshEstimate = useCallback(() => {
    manualRequestedKeyRef.current = currentFullKey;
    setEstimateError(null);
    setEstimateNonce((n) => n + 1);
  }, [currentFullKey]);

  useEffect(() => {
    estimateAbortRef.current?.abort();
    if (!estimateConfigValid) {
      estimateSeqRef.current += 1;
      setEstimate(null);
      setEstimateMeta(null);
      setEstimateError(null);
      setEstimateLoading(false);
      return;
    }

    const forceBypassCache = manualRequestedKeyRef.current === currentFullKey && estimateNonce > 0;
    const cached = !forceBypassCache ? estimateCacheRef.current.get(currentFullKey) : undefined;
    if (cached) {
      estimateSeqRef.current += 1;
      setEstimate(cached);
      setEstimateMeta({ naturalKey: currentNaturalKey, fullKey: currentFullKey });
      setEstimateError(null);
      setEstimateLoading(false);
      return;
    }

    if (manualPreviewRequired && manualRequestedKeyRef.current !== currentFullKey) {
      setEstimateLoading(false);
      setEstimateError(null);
      return;
    }

    const seq = ++estimateSeqRef.current;
    const controller = new AbortController();
    estimateAbortRef.current = controller;
    setEstimateLoading(true);
    setEstimateError(null);

    const samplingOnlyChange = estimateMeta?.naturalKey === currentNaturalKey;
    const delayMs = forceBypassCache ? 0 : samplingOnlyChange ? 220 : 550;

    const handle = window.setTimeout(() => {
      trainingChartGeneratorApi
        .estimate(
          {
            symbols: selectedSymbols.join(","),
            chartsPerLabel: config.chartsPerLabel,
            useCandles: config.useCandles,
            timeframe: config.timeframe,
            timespanUnit: config.timespanUnit,
            timespanCount: config.timespanCount,
            horizonBars: config.horizonBars,
            takeProfitFraction: config.takeProfitFraction,
            stopLossFraction: config.stopLossFraction,
            balanceMode: config.balanceMode,
            volumeMode,
            referenceEndIso: effectiveEndIso,
            trainingStartIso,
            extendHistory: volumeMode === "by_period" && extendHistory,
            ...(sourceOptimizer ? { sourceOptimizer } : {}),
          },
          controller.signal,
        )
        .then((res) => {
          if (seq !== estimateSeqRef.current || controller.signal.aborted) return;
          if (res.ok) {
            estimateCacheRef.current.set(currentFullKey, res);
            setEstimate(res);
            setEstimateMeta({ naturalKey: currentNaturalKey, fullKey: currentFullKey });
            setEstimateError(null);
          } else {
            setEstimate(null);
            setEstimateMeta(null);
            setEstimateError(res.message || "Could not evaluate dataset distribution for these settings.");
          }
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          if (seq !== estimateSeqRef.current) return;
          setEstimate(null);
          setEstimateMeta(null);
          setEstimateError(
            err instanceof Error ? err.message : "Market data preview is temporarily unavailable.",
          );
        })
        .finally(() => {
          if (seq === estimateSeqRef.current && !controller.signal.aborted) {
            setEstimateLoading(false);
          }
        });
    }, delayMs);

    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [
    estimateConfigValid,
    currentNaturalKey,
    currentFullKey,
    manualPreviewRequired,
    estimateNonce,
    selectedSymbols,
    config.chartsPerLabel,
    config.useCandles,
    config.timeframe,
    config.timespanUnit,
    config.timespanCount,
    config.horizonBars,
    config.takeProfitFraction,
    config.stopLossFraction,
    config.balanceMode,
    volumeMode,
    effectiveEndIso,
    trainingStartIso,
    extendHistory,
    sourceOptimizer,
  ]);

  const previewState = useMemo(
    () =>
      derivePreviewState({
        configValid: estimateConfigValid,
        symbolCount: selectedSymbols.length,
        loading: estimateLoading,
        error: estimateError,
        estimate,
        currentNaturalKey,
        currentFullKey,
        estimateNaturalKey: estimateMeta?.naturalKey ?? null,
        estimateFullKey: estimateMeta?.fullKey ?? null,
        manualRequired: manualPreviewRequired,
      }),
    [
      estimateConfigValid,
      selectedSymbols.length,
      estimateLoading,
      estimateError,
      estimate,
      currentNaturalKey,
      currentFullKey,
      estimateMeta,
      manualPreviewRequired,
    ],
  );

  const windowChartsEstimate = useMemo(() => {
    if (volumeMode !== "by_period") return null;
    if (estimate?.ok && estimate.window_per_class != null) return Math.max(1, estimate.window_per_class);
    const a = parseIsoDate(trainingStartIso);
    const b = parseIsoDate(effectiveEndIso);
    if (!a || !b || a >= b) return null;
    const firstChart = shiftCalendarByTimespan(a, config.timespanUnit, -config.timespanCount);
    if (firstChart >= b) return 1;
    const bars = config.timeframe === "1d" ? countTradingDays(firstChart, b) : estimateBarsBetween(firstChart, b, config.timeframe);
    const horizon = Number.isFinite(config.horizonBars) ? config.horizonBars : 0;
    return Math.max(1, Math.floor((bars - horizon) / 2));
  }, [volumeMode, estimate, trainingStartIso, effectiveEndIso, config.timeframe, config.timespanUnit, config.timespanCount, config.horizonBars]);

  useEffect(() => {
    chartsTyped.current = false;
  }, [volumeMode, trainingStartIso, effectiveEndIso, config.timeframe, config.timespanUnit, config.timespanCount]);

  useEffect(() => {
    if (windowChartsEstimate == null || chartsTyped.current) return;
    setConfig((c) => (c.chartsPerLabel === windowChartsEstimate ? c : { ...c, chartsPerLabel: windowChartsEstimate }));
  }, [windowChartsEstimate]);

  const requestedTotal = Number.isFinite(config.chartsPerLabel) ? config.chartsPerLabel * 2 * selectedSymbols.length : 0;

  const fallbackStart = useMemo(
    () =>
      fallbackStartIso({
        perClass: config.chartsPerLabel,
        timeframe: config.timeframe,
        horizonBars: Number.isFinite(config.horizonBars) ? config.horizonBars : 0,
        lookbackUnit: config.timespanUnit,
        lookbackCount: config.timespanCount,
        endIso: effectiveEndIso,
      }),
    [config.chartsPerLabel, config.timeframe, config.horizonBars, config.timespanUnit, config.timespanCount, effectiveEndIso],
  );

  const timeline = useMemo(
    () =>
      timelineEstimate({
        estimate,
        loading: estimateLoading,
        volumeMode,
        trainingStartIso,
        endIso: effectiveEndIso,
        requestedTotal: Math.max(requestedTotal, Number.isFinite(config.chartsPerLabel) ? config.chartsPerLabel * 2 : 0),
        fallbackStart,
      }),
    [estimate, estimateLoading, volumeMode, trainingStartIso, effectiveEndIso, requestedTotal, config.chartsPerLabel, fallbackStart],
  );

  const health = useMemo(
    () =>
      estimate?.ok
        ? datasetHealth({
            estimate,
            timeframe: config.timeframe,
            horizonBars: config.horizonBars,
            timespanUnit: config.timespanUnit,
            timespanCount: config.timespanCount,
            balanceMode: config.balanceMode,
            volumeMode,
            symbols: selectedSymbols,
            todayIso: todayIsoMax,
            testSets,
          })
        : null,
    [
      estimate,
      config.timeframe,
      config.horizonBars,
      config.timespanUnit,
      config.timespanCount,
      config.balanceMode,
      volumeMode,
      selectedSymbols,
      todayIsoMax,
      testSets,
    ],
  );

  const addSymbol = useCallback((sym: string) => {
    setSelectedSymbols((prev) => (prev.includes(sym) ? prev : [...prev, sym]));
  }, []);
  const removeSymbol = useCallback((sym: string) => {
    setSelectedSymbols((prev) => prev.filter((x) => x !== sym));
  }, []);

  useEffect(() => {
    if (nameEdited) return;
    setDatasetName(suggestDatasetName(selectedSymbols, config.timeframe, config.takeProfitFraction, config.stopLossFraction));
  }, [nameEdited, selectedSymbols, config.timeframe, config.takeProfitFraction, config.stopLossFraction]);

  const errors = useMemo(
    () =>
      validateGenerator({
        symbols: selectedSymbols,
        chartsPerLabel: config.chartsPerLabel,
        volumeMode,
        trainingStartIso,
        referenceEndIso,
        datasetName,
        horizonBars: config.horizonBars,
        takeProfitFraction: config.takeProfitFraction,
        stopLossFraction: config.stopLossFraction,
        useRawEndOffset,
        endOffset: config.endOffset,
        todayIso: todayIsoMax,
      }),
    [
      selectedSymbols,
      config.chartsPerLabel,
      volumeMode,
      trainingStartIso,
      referenceEndIso,
      datasetName,
      config.horizonBars,
      config.takeProfitFraction,
      config.stopLossFraction,
      useRawEndOffset,
      config.endOffset,
      todayIsoMax,
    ],
  );

  useEffect(() => {
    setServerErrors({});
  }, [errors, config]);

  const visibleErrors: FieldErrors = useMemo(() => {
    const out: FieldErrors = {};
    for (const { field, message } of errorList(errors)) {
      if (attempted || touched[field]) out[field] = message;
    }
    return { ...serverErrors, ...out };
  }, [errors, attempted, touched, serverErrors]);

  const touch = (field: FieldKey) => () => setTouched((t) => (t[field] ? t : { ...t, [field]: true }));

  const focusField = useCallback((field: FieldKey) => {
    window.requestAnimationFrame(() => {
      const el = document.getElementById(FIELD_IDS[field]) ?? document.querySelector(`[data-field="${field}"]`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      const input = el instanceof HTMLInputElement || el instanceof HTMLSelectElement ? el : el?.querySelector("input, select");
      (input as HTMLElement | null)?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    if (!focusRequest) return;
    const { focus } = revealPlan(visibleErrors);
    if (focus) focusField(focus);
  }, [focusRequest, visibleErrors, focusField]);

  const revealErrors = (errs: FieldErrors) => {
    setAttempted(true);
    setReviewing(false);
    setFocusRequest((n) => n + 1);
    return revealPlan(errs).open;
  };

  useEffect(() => {
    const syms = searchParams.get("symbols")?.trim();
    if (syms) setSelectedSymbols(syms.toUpperCase().split(",").map((x) => x.trim()).filter(Boolean));
    const tf = searchParams.get("tf");
    const months = Number(searchParams.get("months"));
    const charts = Number(searchParams.get("charts"));
    setConfig((c) => ({
      ...c,
      ...(tf === "1d" || tf === "1wk" || tf === "1mo" ? { timeframe: tf } : {}),
      ...(Number.isFinite(months) && months >= 1 ? { timespanUnit: "months", timespanCount: Math.round(months) } : {}),
      ...(Number.isFinite(charts) && charts >= 1 ? { chartsPerLabel: Math.round(charts) } : {}),
    }));
    const t = parseGeneratorTransfer(searchParams, isoDateString(startOfLocalDay(new Date())));
    if (t) {
      const v = t.values;
      setTransfer(t);
      setConfig((c) => ({
        ...c,
        ...(v.tp != null ? { takeProfitFraction: v.tp } : {}),
        ...(v.sl != null ? { stopLossFraction: v.sl } : {}),
        ...(v.h != null ? { horizonBars: v.h } : {}),
      }));
      const w = initialWindow(new Date(), v);
      setVolumeMode(w.volumeMode);
      setTrainingStartIso(w.trainingStartIso);
      setReferenceEndIso(w.referenceEndIso);
      if (v.experimentFolderId) setExperimentFolderId(v.experimentFolderId);
    }
    const exp = searchParams.get("experiment")?.trim() || searchParams.get("experiment_folder_id")?.trim();
    if (exp) setExperimentFolderId(exp);
    const q = searchParams.get("runId")?.trim();
    if (q) navigate(resultsPath(q), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pricingParams = useMemo(
    () => ({
      symbols: selectedSymbols.join(","),
      charts_per_label: Number.isFinite(config.chartsPerLabel) ? config.chartsPerLabel : 0,
      image_dimension: config.imageDimension,
    }),
    [selectedSymbols, config.chartsPerLabel, config.imageDimension],
  );

  const startGeneration = async (forceFreshOperation = false) => {
    const preflightSummary =
      previewState.status === "ready" && estimate?.ok ? buildPreflightSnapshot(estimate) : undefined;
    const payload = {
      ...config,
      symbols: selectedSymbols.join(","),
      volumeMode,
      referenceEndIso: effectiveEndIso,
      trainingStartIso,
      datasetName: datasetName.trim(),
      extendHistory: volumeMode === "by_period" && extendHistory,
      ...(sourceOptimizer ? { sourceOptimizer } : {}),
      ...(experimentFolderId ? { experiment_folder_id: experimentFolderId } : {}),
      ...(preflightSummary ? { preflightSummary } : {}),
    };
    setOperationConflict(null);
    if (
      !(await confirmRun("training-chart-generator", pricingParams, {
        payload: payload as unknown as Record<string, unknown>,
        forceFreshOperation,
      }))
    ) {
      return;
    }
    setError(null);
    setErrorDetails(null);
    setAssignmentNotice(null);
    setStarting(true);
    try {
      const response = await trainingChartGeneratorApi.run(payload);
      const newRunId = response.run_id;
      const dest = withExperimentDestination(resultsPath(newRunId), experimentFolderId);
      rememberRunExperimentOrigin(newRunId, experimentFolderId);
      resolveRunStartAccepted("training-chart-generator", newRunId, dest);
      chargeRunCredits("training-chart-generator");
      if (response.experiment_assignment?.status === "failed" && typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem(
            `convolve:assignment:${newRunId}`,
            JSON.stringify(response.experiment_assignment),
          );
        } catch {
          /* ignore */
        }
      }
      useRunsStore.getState().registerRun({
        id: newRunId,
        tool: "training-chart-generator",
        status: "running",
        progress: 0.01,
        stage: "starting",
        message: "Initializing chart generator...",
        route: dest,
      });
      navigate(dest);
    } catch (err) {
      const dupId = duplicateSubmissionRunId(err);
      if (isDuplicateSubmission(err) && dupId) {
        const dest = withExperimentDestination(resultsPath(dupId), experimentFolderId);
        rememberRunExperimentOrigin(dupId, experimentFolderId);
        resolveRunStartAccepted("training-chart-generator", dupId, dest);
        chargeRunCredits("training-chart-generator");
        useRunsStore.getState().registerRun({
          id: dupId,
          tool: "training-chart-generator",
          status: "running",
          progress: 0.01,
          stage: "starting",
          message: "Reconnecting to existing generation...",
          route: dest,
        });
        navigate(dest);
        return;
      }
      if (isOperationPayloadMismatch(err)) {
        const conflict = operationConflictFromError(err);
        resolveRunStartConflict("training-chart-generator", conflict?.existingRunId);
        setOperationConflict(conflict);
        setError(null);
        setErrorDetails(null);
        return;
      }
      if (err instanceof ApiError) {
        if (err.status >= 400 && err.status < 500) {
          resolveRunStartRejected("training-chart-generator");
        }
        if (err.refusal) {
          setError(err.message);
          setErrorDetails({ type: "refused", message: err.message, status: err.status });
          return;
        }
        const fieldErrs = err.status === 422 ? fieldErrorsFromServer(err.message) : {};
        if (Object.keys(fieldErrs).length) {
          setServerErrors(fieldErrs);
          revealErrors(fieldErrs);
          return;
        }
        setError(err.message);
        setErrorDetails({ type: err.status === 422 ? "validation_error" : "api_error", details: err.message });
      } else {
        setError(err instanceof Error ? err.message : "Failed to start generation");
        setErrorDetails({ type: "network_error", details: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      setStarting(false);
    }
  };

  const handleGenerate = async (forceFreshOperation = false) => {
    setError(null);
    setErrorDetails(null);
    const started = await submitIfValid(errors, () => startGeneration(forceFreshOperation === true));
    if (!started) revealErrors(errors);
  };

  useLayoutEffect(() => {
    const u = config.timespanUnit.toLowerCase();
    const hit = TIMESPAN_PRESETS.some((p) => p.unit === u && p.count === config.timespanCount);
    if (hit) return;
    setConfig((c) => ({ ...c, timespanUnit: "months", timespanCount: 6 }));
  }, [config.timespanUnit, config.timespanCount]);

  const timespanPresetKey = useMemo(() => {
    const u = config.timespanUnit.toLowerCase();
    return TIMESPAN_PRESETS.find((p) => p.unit === u && p.count === config.timespanCount)?.key ?? "months:6";
  }, [config.timespanUnit, config.timespanCount]);

  const previewSymbol = selectedSymbols[0] ?? "";
  const previewBlocked = !!(errors.horizonBars || errors.takeProfit || errors.stopLoss || errors.trainingStart || errors.referenceEnd);

  useEffect(() => {
    if (!previewSymbol) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    if (previewBlocked) {
      setPreviewLoading(false);
      return;
    }
    const controller = new AbortController();
    const handle = window.setTimeout(() => {
      setPreviewLoading(true);
      setPreviewError(null);
      trainingChartGeneratorApi
        .preview(
          {
            symbols: previewSymbol,
            useCandles: config.useCandles,
            timeframe: config.timeframe,
            timespanUnit: config.timespanUnit,
            timespanCount: config.timespanCount,
            horizonBars: config.horizonBars,
            takeProfitFraction: config.takeProfitFraction,
            stopLossFraction: config.stopLossFraction,
            imageDimension: config.imageDimension,
            volumeMode,
            trainingStartIso,
            referenceEndIso,
          },
          controller.signal,
        )
        .then((res) => {
          setPreview(res);
          setPreviewError(res.ok ? null : res.message ?? "Preview unavailable");
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          setPreview(null);
          setPreviewError(err instanceof Error ? err.message : "Preview failed");
        })
        .finally(() => setPreviewLoading(false));
    }, 500);
    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [
    previewSymbol,
    config.useCandles,
    config.timeframe,
    config.timespanUnit,
    config.timespanCount,
    config.horizonBars,
    config.takeProfitFraction,
    config.stopLossFraction,
    config.imageDimension,
    volumeMode,
    trainingStartIso,
    referenceEndIso,
    previewBlocked,
  ]);

  return {
    config,
    setConfig,
    starting,
    error,
    errorDetails,
    selectedSymbols,
    addSymbol,
    removeSymbol,
    preview,
    previewLoading,
    previewError,
    previewSymbol,
    volumeMode,
    setVolumeMode,
    referenceEndIso,
    setReferenceEndIso,
    trainingStartIso,
    setTrainingStartIso,
    useRawEndOffset,
    setUseRawEndOffset,
    extendHistory,
    setExtendHistory,
    transfer,
    setTransfer,
    datasetName,
    setDatasetName,
    setNameEdited,
    estimate,
    estimateLoading,
    estimateError,
    previewState,
    manualPreviewRequired,
    refreshEstimate,
    estimateRows: estimate?.ok ? estimateRows(estimate) : [],
    health,
    todayIsoMax,
    effectiveEndIso,
    sourceOptimizer,
    windowChartsEstimate,
    timeline,
    requestedTotal,
    errors,
    visibleErrors,
    summaryErrors: attempted ? errorList(visibleErrors) : [],
    touch,
    focusField,
    revealErrors,
    reviewing,
    setReviewing,
    experimentFolderId,
    setExperimentFolderId,
    assignmentNotice,
    setAssignmentNotice,
    pricingParams,
    handleGenerate,
    operationConflict,
    clearOperationConflict: () => setOperationConflict(null),
    timespanPresetKey,
    markChartsTyped: () => {
      chartsTyped.current = true;
    },
    applyWindowEstimate: () => {
      if (windowChartsEstimate == null) return;
      chartsTyped.current = false;
      setConfig((c) => ({ ...c, chartsPerLabel: windowChartsEstimate }));
    },
  };
}

export type GeneratorForm = ReturnType<typeof useGeneratorForm>;
