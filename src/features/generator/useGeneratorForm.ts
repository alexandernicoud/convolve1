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
import { confirmRun, chargeRunCredits, useCreditsStore } from "@/state/creditsStore";
import { useRunsStore } from "@/state/runsStore";
import {
  estimateRows,
  fallbackStartIso,
  initialWindow,
  timelineEstimate,
  type ChartEstimate,
} from "./plan";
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
  const [errorDetails, setErrorDetails] = useState<Record<string, unknown> | null>(null);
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

  useEffect(() => {
    const valid =
      selectedSymbols.length > 0 &&
      Number.isInteger(config.chartsPerLabel) &&
      config.chartsPerLabel >= 1 &&
      Number.isInteger(config.horizonBars) &&
      config.horizonBars >= 1 &&
      config.takeProfitFraction > 0 &&
      config.stopLossFraction > 0 &&
      config.stopLossFraction < 1 &&
      !!parseIsoDate(effectiveEndIso) &&
      (volumeMode !== "by_period" || (!!parseIsoDate(trainingStartIso) && trainingStartIso < effectiveEndIso));
    if (!valid) {
      setEstimate(null);
      setEstimateLoading(false);
      return;
    }
    const controller = new AbortController();
    setEstimateLoading(true);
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
        .then((res) => setEstimate(res.ok ? res : null))
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          setEstimate(null);
        })
        .finally(() => {
          if (!controller.signal.aborted) setEstimateLoading(false);
        });
    }, 600);
    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [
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
    }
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

  const startGeneration = async () => {
    if (!(await confirmRun("training-chart-generator", pricingParams))) return;
    setError(null);
    setErrorDetails(null);
    setStarting(true);
    try {
      const payload = {
        ...config,
        symbols: selectedSymbols.join(","),
        volumeMode,
        referenceEndIso: effectiveEndIso,
        trainingStartIso,
        datasetName: datasetName.trim(),
        extendHistory: volumeMode === "by_period" && extendHistory,
        ...(sourceOptimizer ? { sourceOptimizer } : {}),
      };
      const response = await trainingChartGeneratorApi.run(payload);
      const newRunId = response.run_id;
      chargeRunCredits("training-chart-generator");
      useRunsStore.getState().registerRun({
        id: newRunId,
        tool: "training-chart-generator",
        status: "running",
        progress: 0.01,
        stage: "starting",
        message: "Initializing chart generator...",
        route: resultsPath(newRunId),
      });
      navigate(resultsPath(newRunId));
    } catch (err) {
      if (err instanceof ApiError) {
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

  const handleGenerate = async () => {
    setError(null);
    setErrorDetails(null);
    const started = await submitIfValid(errors, startGeneration);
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
    pricingParams,
    handleGenerate,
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
