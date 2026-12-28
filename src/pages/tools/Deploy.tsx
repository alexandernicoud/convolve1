import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  botsApi,
  internalModelsApi,
  paperWalletApi,
  reviewApi,
  type Bot,
  type DeployCapabilities,
  type DeployPreflight,
  type ExperimentFolder,
  type InternalModel,
  type PaperWalletSummary,
  type PolicyCompatibilityReport,
  type ReviewDataset,
  type ReviewModel,
  type ReviewRun,
} from "@/lib/api";
import { candidatesLast, lifecycleSuffix } from "@/lib/modelLifecycle";
import { stageUpload } from "@/lib/directUpload";
import { requestRunCredits, chargeRunCredits } from "@/state/creditsStore";
import { backtestAdvice, backtestTitle, thresholdChangeNote } from "@/features/deploy/backtestAdvice";
import { DeployPilotForm } from "@/features/deploy/pilot/DeployPilotForm";
import {
  assessDeploymentReadiness,
  assessExecutionPolicyCompatibility,
  buildBacktestEvidenceRows,
  buildModelResearchProfile,
  summarizeEvaluationEvidence,
} from "@/features/deploy/readiness";
import { IANA_TIMEZONES, SPAN_UNITS, TIMEFRAMES, compatibilityChecks, isTimeframe, libraryKey, libraryLabel, type Timeframe } from "@/features/deploy/shared";
import { ExperimentContextBar, parseExperimentId } from "@/features/research/laboratory";

const DEFAULT_SYMBOL = "";
const DEFAULT_TIMEFRAME: Timeframe = "1d";
const DEFAULT_IMG_SIZE = 224;
const DEFAULT_TP_PCT = "2";
const DEFAULT_SL_PCT = "2";
const DEFAULT_HORIZON = "5";
const DEFAULT_THRESHOLD = 0.5;

export default function Deploy({ pilot = false }: { pilot?: boolean } = {}) {
  const [searchParams] = useSearchParams();
  const wantedRun = searchParams.get("trainingRunId") || searchParams.get("modelRunId");
  const wantedModel = searchParams.get("modelId");
  const [inheritedCancelled, setInheritedCancelled] = useState(false);
  const [libraryReloadKey, setLibraryReloadKey] = useState(0);
  const wantedBacktest = searchParams.get("backtestRunId");
  const experimentFolderId =
    parseExperimentId(searchParams.get("experiment")) ||
    parseExperimentId(searchParams.get("experiment_folder_id"));

  // D1: Library-first by default; local .keras upload stays available as a secondary workflow.
  const [modelSource, setModelSource] = useState<"library" | "upload">("library");
  const [library, setLibrary] = useState<InternalModel[] | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [reviewModels, setReviewModels] = useState<ReviewModel[]>([]);
  const [reviewDatasets, setReviewDatasets] = useState<ReviewDataset[]>([]);
  const [experiments, setExperiments] = useState<ExperimentFolder[]>([]);
  const [capabilities, setCapabilities] = useState<DeployCapabilities | null>(null);
  const [selectedKey, setSelectedKey] = useState<string>(
    wantedRun ? `run:${wantedRun}` : wantedModel ? `model:${wantedModel}` : "",
  );
  const [backtests, setBacktests] = useState<ReviewRun[] | null>(null);
  const [backtestId, setBacktestId] = useState(wantedBacktest ?? "");
  const [acknowledgePolicyMismatch, setAcknowledgePolicyMismatch] = useState(false);
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState(DEFAULT_SYMBOL);
  const [confidenceThreshold, setConfidenceThreshold] = useState(DEFAULT_THRESHOLD);
  const [imgSize, setImgSize] = useState(DEFAULT_IMG_SIZE);
  const [timeframe, setTimeframe] = useState<Timeframe>(DEFAULT_TIMEFRAME);
  const [chartType, setChartType] = useState<"candlestick" | "line">("candlestick");
  const [chartSpanUnit, setChartSpanUnit] = useState<string>("");
  const [chartSpanCount, setChartSpanCount] = useState<string>("");
  const [preflight, setPreflight] = useState<DeployPreflight | null>(null);
  const [checkingInstrument, setCheckingInstrument] = useState(false);
  const [tpPct, setTpPct] = useState(DEFAULT_TP_PCT);
  const [slPct, setSlPct] = useState(DEFAULT_SL_PCT);
  const [runTime, setRunTime] = useState("22:00");
  const [timezone, setTimezone] = useState("America/New_York");
  const [startingCapital, setStartingCapital] = useState("10000");
  const [horizonDays, setHorizonDays] = useState(DEFAULT_HORIZON);
  const [positionSizePct, setPositionSizePct] = useState("10");
  const [positionPolicy, setPositionPolicy] = useState<"single_position_per_symbol" | "multiple_positions_per_symbol">("single_position_per_symbol");
  const [maxConcurrentPositions, setMaxConcurrentPositions] = useState("10");
  const [maxGrossExposurePct, setMaxGrossExposurePct] = useState("100");
  const [maxPositionsPerSymbol, setMaxPositionsPerSymbol] = useState("");
  const [policyCompat, setPolicyCompat] = useState<PolicyCompatibilityReport | null>(null);
  const [policyCompatError, setPolicyCompatError] = useState<string | null>(null);
  const [policyCompatNonce, setPolicyCompatNonce] = useState(0);
  const [commissionPct, setCommissionPct] = useState("0.1");
  const [slippagePct, setSlippagePct] = useState("0.05");
  const [runtimeDays, setRuntimeDays] = useState("");
  const [runUntilPaused, setRunUntilPaused] = useState(true);
  const [modelFile, setModelFile] = useState<File | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successBot, setSuccessBot] = useState<Bot | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [walletSummary, setWalletSummary] = useState<PaperWalletSummary | null>(null);
  const [walletLoading, setWalletLoading] = useState(true);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [deployIdempotencyKey, setDeployIdempotencyKey] = useState<string>(() =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? `deploy-${crypto.randomUUID()}`
      : `deploy-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const reviewRef = useRef<HTMLElement>(null);

  const refreshWallet = async () => {
    setWalletLoading(true);
    setWalletError(null);
    try {
      const summary = await paperWalletApi.getSummary();
      setWalletSummary(summary);
    } catch (e) {
      setWalletError(e instanceof Error ? e.message : "Paper wallet unavailable");
      setWalletSummary(null);
    } finally {
      setWalletLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [summary, caps] = await Promise.all([
          paperWalletApi.getSummary().catch((e) => {
            if (!cancelled) setWalletError(e instanceof Error ? e.message : "Paper wallet unavailable");
            return null;
          }),
          botsApi.getCapabilities().catch(() => null),
        ]);
        if (cancelled) return;
        setCapabilities(caps);
        setWalletSummary(summary);
      } finally {
        if (!cancelled) setWalletLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const instrumentCurrency = useMemo(
    () => (preflight?.instrument?.currency || "").trim().toUpperCase(),
    [preflight],
  );
  const activeWalletCompartment = useMemo(
    () => walletSummary?.compartments.find((c) => c.currency === instrumentCurrency) ?? null,
    [walletSummary, instrumentCurrency],
  );
  const deployAvailable = walletSummary
    ? (activeWalletCompartment ? activeWalletCompartment.unallocated_cash : 0)
    : null;
  const walletState: "loading" | "ready" | "uninitialized" | "unavailable" | "reconciliation_error" = useMemo(() => {
    if (walletLoading && !walletSummary) return "loading";
    if (walletError || !walletSummary) return "unavailable";
    if (!walletSummary.reconciliation.reconciled) return "reconciliation_error";
    if (!activeWalletCompartment || (!activeWalletCompartment.initialized && activeWalletCompartment.unallocated_cash <= 0)) {
      return "uninitialized";
    }
    return "ready";
  }, [walletLoading, walletSummary, walletError, activeWalletCompartment]);

  useEffect(() => {
    let cancelled = false;
    setLibrary(null);
    setLibraryError(null);
    internalModelsApi.list().then(
      (res) => {
        if (cancelled) return;
        const usable = candidatesLast(res.models.filter((m) => !m.archived));
        setLibrary(usable);
        // Never silently select or substitute another model: resolve ONLY explicit URL context if provided.
        if (!inheritedCancelled && (wantedRun || wantedModel)) {
          const exact = usable.find((m) =>
            wantedRun
              ? m.training_run_id === wantedRun || m.model_id === wantedRun
              : m.model_id === wantedModel || m.training_run_id === wantedModel,
          );
          if (exact) setSelectedKey(libraryKey(exact));
        }
      },
      (e) => {
        if (cancelled) return;
        if (e instanceof DOMException && e.name === "AbortError") return;
        setLibraryError(e instanceof Error ? e.message : "Could not load the model library");
      },
    );
    reviewApi.getOverview().then(
      (o) => {
        if (cancelled) return;
        setBacktests(o.runs.filter((r) => r.tool === "backtester" && r.status === "succeeded"));
        setReviewModels(o.models ?? []);
        setReviewDatasets(o.datasets ?? []);
        setExperiments(o.experiments ?? []);
      },
      () => {
        if (cancelled) return;
        setBacktests([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [wantedRun, wantedModel, inheritedCancelled, libraryReloadKey]);

  const selectedModel = useMemo(
    () => library?.find((m) => libraryKey(m) === selectedKey) ?? null,
    [library, selectedKey],
  );

  const selectedReviewModel = useMemo(() => {
    if (!selectedModel) return null;
    return (
      reviewModels.find((rm) =>
        selectedModel.kind === "trained" && selectedModel.training_run_id
          ? rm.training_run_id === selectedModel.training_run_id || rm.id === selectedModel.training_run_id
          : rm.id === selectedModel.model_id,
      ) ?? null
    );
  }, [reviewModels, selectedModel]);

  const modelExperimentNames = useMemo(() => {
    const ids = selectedReviewModel?.experiment_ids ?? [];
    if (!ids.length) return [];
    const byId = new Map(experiments.map((e) => [e.id, e.name]));
    return ids.map((id) => byId.get(id)).filter((n): n is string => Boolean(n));
  }, [selectedReviewModel, experiments]);

  const modelBacktests = useMemo(() => {
    if (!selectedModel || !backtests) return [];
    return backtests.filter((r) =>
      selectedModel.kind === "trained"
        ? r.links?.trainer_run_id === selectedModel.training_run_id ||
          (selectedModel.model_id && r.links?.model_id === selectedModel.model_id)
        : r.links?.model_id === selectedModel.model_id,
    );
  }, [selectedModel, backtests]);

  const evidenceRows = useMemo(() => buildBacktestEvidenceRows(modelBacktests), [modelBacktests]);

  useEffect(() => {
    // Wait until the library model and completed backtests have loaded. Clearing earlier
    // drops an informing backtestRunId before its recorded run can be matched.
    if (!backtestId) {
      if (
        wantedBacktest &&
        backtests != null &&
        selectedModel &&
        modelBacktests.some((r) => r.id === wantedBacktest)
      ) {
        setBacktestId(wantedBacktest);
      }
      return;
    }
    if (backtests == null || !selectedModel) return;
    if (!modelBacktests.some((r) => r.id === backtestId)) {
      setBacktestId("");
      setAcknowledgePolicyMismatch(false);
    }
  }, [backtests, selectedModel, modelBacktests, backtestId, wantedBacktest]);

  useEffect(() => {
    setAcknowledgePolicyMismatch(false);
  }, [backtestId, selectedKey, modelSource]);

  const inheritedInformingBacktestRef = useRef<string | null>(null);

  // Changing the selected model must invalidate stale inherited parameters & evaluation evidence.
  const prevModelIdentityRef = useRef<string | null>(null);
  useEffect(() => {
    const currentIdentity = modelSource === "library" ? selectedKey : `upload:${modelFile?.name ?? ""}`;
    const changed = prevModelIdentityRef.current !== null && prevModelIdentityRef.current !== currentIdentity;
    prevModelIdentityRef.current = currentIdentity;

    if (changed) {
      inheritedInformingBacktestRef.current = null;
      setBacktestId(wantedBacktest && currentIdentity === (wantedRun ? `run:${wantedRun}` : wantedModel ? `model:${wantedModel}` : "") ? wantedBacktest : "");
      setAcknowledgePolicyMismatch(false);
      setConfidenceThreshold(DEFAULT_THRESHOLD);
      setReviewing(false);
      setError(null);
      setSuccessBot(null);
    }

    if (modelSource !== "library" || !selectedModel) {
      if (changed) {
        setSymbol(DEFAULT_SYMBOL);
        setTimeframe(DEFAULT_TIMEFRAME);
        setImgSize(DEFAULT_IMG_SIZE);
        setChartType("candlestick");
        setChartSpanUnit("");
        setChartSpanCount("");
        setPreflight(null);
        setTpPct(DEFAULT_TP_PCT);
        setSlPct(DEFAULT_SL_PCT);
        setHorizonDays(DEFAULT_HORIZON);
      }
      return;
    }

    // Populate strictly from recorded model metadata; reset unrecorded fields cleanly instead of keeping stale values.
    const firstSymbol = (selectedModel.symbols ?? "")
      .toUpperCase()
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)[0];
    setSymbol(firstSymbol ?? DEFAULT_SYMBOL);
    setTimeframe(isTimeframe(selectedModel.timeframe) ? selectedModel.timeframe : DEFAULT_TIMEFRAME);
    // An informing backtest owns recorded execution exits after inheritance.
    // Later model-metadata refreshes must not overwrite those recorded values.
    if (!inheritedInformingBacktestRef.current) {
      setHorizonDays(
        selectedModel.horizon_bars && selectedModel.horizon_bars > 0
          ? String(selectedModel.horizon_bars)
          : DEFAULT_HORIZON,
      );
      setTpPct(
        selectedModel.take_profit_fraction && selectedModel.take_profit_fraction > 0
          ? String(+(selectedModel.take_profit_fraction * 100).toFixed(2))
          : DEFAULT_TP_PCT,
      );
      setSlPct(
        selectedModel.stop_loss_fraction && selectedModel.stop_loss_fraction > 0
          ? String(+(selectedModel.stop_loss_fraction * 100).toFixed(2))
          : DEFAULT_SL_PCT,
      );
    }
    setImgSize(
      selectedModel.image_dimension && [128, 224, 256, 512].includes(selectedModel.image_dimension)
        ? selectedModel.image_dimension
        : DEFAULT_IMG_SIZE,
    );
    const recUnit = selectedModel.timespan_unit?.toLowerCase();
    const recCount = Number(selectedModel.timespan_count);
    if (recUnit && SPAN_UNITS.includes(recUnit) && Number.isInteger(recCount) && recCount > 0) {
      setChartSpanUnit(recUnit);
      setChartSpanCount(String(recCount));
    } else {
      setChartSpanUnit("");
      setChartSpanCount("");
    }
    setChartType("candlestick");
    setPreflight(null);
  }, [modelSource, selectedKey, selectedModel, modelFile, wantedBacktest, wantedRun, wantedModel]);

  const recordedChartSpan = useMemo(() => {
    if (modelSource !== "library" || !selectedModel) return null;
    const unit = selectedModel.timespan_unit?.toLowerCase();
    const count = Number(selectedModel.timespan_count);
    return unit && SPAN_UNITS.includes(unit) && Number.isInteger(count) && count > 0 ? { unit, count } : null;
  }, [modelSource, selectedModel]);

  const chartSpan = useMemo(() => {
    const unit = chartSpanUnit.trim().toLowerCase();
    const count = Number(chartSpanCount);
    if (unit && SPAN_UNITS.includes(unit) && Number.isInteger(count) && count > 0) {
      return { unit, count };
    }
    return null;
  }, [chartSpanUnit, chartSpanCount]);

  const chartSpanSource: "provenance" | "manual" | "missing" = useMemo(() => {
    if (!chartSpan) return "missing";
    if (
      recordedChartSpan &&
      recordedChartSpan.unit === chartSpan.unit &&
      recordedChartSpan.count === chartSpan.count
    ) {
      return "provenance";
    }
    return "manual";
  }, [chartSpan, recordedChartSpan]);

  // Passive Deploy preflight (never triggers an external market-data download on its own).
  useEffect(() => {
    let cancelled = false;
    const sym = symbol.trim().toUpperCase();
    const timer = window.setTimeout(() => {
      botsApi
        .getPreflight({
          symbol: sym || undefined,
          timeframe,
          source_model_id: modelSource === "library" && selectedModel?.kind !== "trained" ? selectedModel?.model_id : undefined,
          source_training_run_id:
            modelSource === "library" && selectedModel?.kind === "trained" ? selectedModel?.training_run_id : undefined,
          chart_type: chartType,
          chart_span_unit: chartSpan?.unit ?? undefined,
          chart_span_count: chartSpan?.count ?? undefined,
          img_size: imgSize,
          resolve_live: false,
        })
        .then((res) => {
          if (cancelled) return;
          setPreflight(res);
          // Authoritative provenance recovery: if Trainer/Generator metadata recorded chart type or span, adopt it when unset.
          if (res.model_input.field_sources.chart_type === "provenance" && (res.model_input.chart_type === "line" || res.model_input.chart_type === "candlestick")) {
            setChartType(res.model_input.chart_type);
          }
          if (
            !chartSpanUnit &&
            !chartSpanCount &&
            res.model_input.field_sources.lookback === "provenance" &&
            res.model_input.lookback_unit &&
            res.model_input.lookback_count
          ) {
            setChartSpanUnit(res.model_input.lookback_unit);
            setChartSpanCount(String(res.model_input.lookback_count));
          }
        })
        .catch(() => {
          if (!cancelled) setPreflight(null);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [symbol, timeframe, modelSource, selectedModel, chartType, chartSpan, imgSize, chartSpanUnit, chartSpanCount]);

  const verifyInstrument = async () => {
    const sym = symbol.trim().toUpperCase();
    if (!sym) return;
    setCheckingInstrument(true);
    try {
      const res = await botsApi.getPreflight({
        symbol: sym,
        timeframe,
        source_model_id: modelSource === "library" && selectedModel?.kind !== "trained" ? selectedModel?.model_id : undefined,
        source_training_run_id:
          modelSource === "library" && selectedModel?.kind === "trained" ? selectedModel?.training_run_id : undefined,
        chart_type: chartType,
        chart_span_unit: chartSpan?.unit ?? undefined,
        chart_span_count: chartSpan?.count ?? undefined,
        img_size: imgSize,
        resolve_live: true,
      });
      setPreflight(res);
      const exchangeTz = res.instrument?.exchange_timezone?.trim();
      if (exchangeTz) setTimezone(exchangeTz);
    } catch {
      // Leave current preflight state intact
    } finally {
      setCheckingInstrument(false);
    }
  };

  const selectedEvidenceRow = useMemo(
    () => (backtestId ? evidenceRows.find((r) => r.runId === backtestId) ?? null : null),
    [backtestId, evidenceRows],
  );

  const policyAssessment = useMemo(
    () => assessExecutionPolicyCompatibility(selectedEvidenceRow, positionPolicy),
    [selectedEvidenceRow, positionPolicy],
  );

  // Fetch canonical 20-dimension Backtester compatibility whenever an informing backtest is selected.
  useEffect(() => {
    if (!backtestId) {
      setPolicyCompat(null);
      setPolicyCompatError(null);
      return;
    }
    let cancelled = false;
    setPolicyCompatError(null);
    const effConc = positionPolicy === "single_position_per_symbol" ? 1 : (Number(maxConcurrentPositions) || 10);
    const effExp = parseFloat(String(maxGrossExposurePct).replace(",", ".")) || 100;
    const effSymCap =
      positionPolicy === "single_position_per_symbol"
        ? 1
        : maxPositionsPerSymbol.trim()
          ? Number(maxPositionsPerSymbol)
          : null;
    const timer = window.setTimeout(() => {
      botsApi
        .getPolicyCompatibility({
          backtest_run_id: backtestId,
          symbol: symbol.trim().toUpperCase() || undefined,
          timeframe,
          position_policy: positionPolicy,
          starting_capital: parseFloat(String(startingCapital).replace(",", ".")) || 10000,
          position_size_pct: parseFloat(String(positionSizePct).replace(",", ".")) || 10,
          max_concurrent_positions: effConc,
          max_gross_exposure_pct: effExp,
          max_positions_per_symbol: effSymCap,
          confidence_threshold: confidenceThreshold,
          tp_pct: parseFloat(tpPct.replace(",", ".")) || undefined,
          sl_pct: parseFloat(slPct.replace(",", ".")) || undefined,
          horizon_days: Number(horizonDays) || 5,
          commission_pct: parseFloat(commissionPct.replace(",", ".")) || 0,
          slippage_pct: parseFloat(slippagePct.replace(",", ".")) || 0,
        })
        .then((res) => {
          if (!cancelled) {
            setPolicyCompat(res);
            setPolicyCompatError(res.available ? null : "The informing backtest could not be re-read.");
          }
        })
        .catch((err) => {
          if (cancelled) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          setPolicyCompat(null);
          setPolicyCompatError("Compatibility check failed. Retry before reviewing deployment.");
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    backtestId, symbol, timeframe, positionPolicy, startingCapital, positionSizePct,
    maxConcurrentPositions, maxGrossExposurePct, maxPositionsPerSymbol,
    confidenceThreshold, tpPct, slPct, horizonDays, commissionPct, slippagePct, policyCompatNonce,
  ]);

  const adoptBacktestParams = () => {
    const p = policyCompat?.inheritable_params;
    if (!p) return;
    if (p.position_policy === "single_position_per_symbol" || p.position_policy === "multiple_positions_per_symbol") {
      setPositionPolicy(p.position_policy);
    }
    if (typeof p.starting_capital === "number") setStartingCapital(String(p.starting_capital));
    if (typeof p.position_size_pct === "number") setPositionSizePct(String(p.position_size_pct));
    if (typeof p.max_concurrent_positions === "number") setMaxConcurrentPositions(String(p.max_concurrent_positions));
    if (typeof p.max_gross_exposure_pct === "number") setMaxGrossExposurePct(String(p.max_gross_exposure_pct));
    if (typeof p.max_positions_per_symbol === "number") setMaxPositionsPerSymbol(String(p.max_positions_per_symbol));
    else setMaxPositionsPerSymbol("");
    if (typeof p.confidence_threshold === "number") setConfidenceThreshold(p.confidence_threshold);
    if (typeof p.commission_pct === "number") setCommissionPct(String(p.commission_pct));
    if (typeof p.slippage_pct === "number") setSlippagePct(String(p.slippage_pct));
    if (typeof p.tp_pct === "number") setTpPct(String(p.tp_pct));
    if (typeof p.sl_pct === "number") setSlPct(String(p.sl_pct));
    if (typeof p.horizon_days === "number") setHorizonDays(String(p.horizon_days));
    setAcknowledgePolicyMismatch(false);
  };

  useEffect(() => {
    if (!backtestId) inheritedInformingBacktestRef.current = null;
  }, [backtestId]);

  useEffect(() => {
    if (!wantedBacktest || backtestId !== wantedBacktest) return;
    if (!policyCompat?.available || policyCompat.backtest_run_id !== wantedBacktest) return;
    if (inheritedInformingBacktestRef.current === wantedBacktest) return;
    inheritedInformingBacktestRef.current = wantedBacktest;
    adoptBacktestParams();
  }, [wantedBacktest, backtestId, policyCompat]);

  useEffect(() => {
    setReviewing(false);
    setDeployIdempotencyKey(
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `deploy-${crypto.randomUUID()}`
        : `deploy-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  }, [
    modelSource, selectedKey, modelFile, backtestId, acknowledgePolicyMismatch, name, symbol, timeframe,
    confidenceThreshold, imgSize, tpPct, slPct, runTime, timezone, startingCapital, horizonDays,
    positionSizePct, positionPolicy, maxConcurrentPositions, maxGrossExposurePct, maxPositionsPerSymbol,
    commissionPct, slippagePct, runtimeDays, runUntilPaused,
  ]);

  const buildForm = (): FormData | string => {
    if (modelSource === "upload" && !modelFile) return "Please upload a .keras model file.";
    if (modelSource === "library" && !selectedModel) return "Select a model from your research library.";

    const cleanSymbol = symbol.trim().toUpperCase();
    if (!cleanSymbol) return "Enter a single asset ticker symbol (for example, QQQ or AAPL).";
    if (/[\s,;]/.test(cleanSymbol)) return "Paper deployment currently supports one asset ticker per bot.";

    if (backtestId && policyCompatError) {
      return policyCompatError;
    }
    if (backtestId && !policyCompat) {
      return "Checking informing-backtest compatibility. Review stays unavailable until that check finishes.";
    }
    if (policyCompat?.blocks_deployment) {
      return "The informing backtest used an execution methodology that paper deployment cannot execute.";
    }
    if (
      (policyAssessment.requiresAcknowledgement || policyCompat?.requires_acknowledgement) &&
      !acknowledgePolicyMismatch
    ) {
      return "Acknowledge the informing-backtest deviation before reviewing deployment. Execution-policy parity is not claimed.";
    }
    if (!chartSpan) {
      return "Your model's original chart history could not be established. Specify the chart history lookback explicitly before deploying.";
    }
    if (preflight?.instrument?.resolution_status === "unsupported_calendar") {
      return "This exchange is not yet supported for scheduled operation.";
    }
    if (!instrumentCurrency) {
      return "Verify the trading instrument so the paper-wallet currency can be resolved. Currency is not assumed to be USD.";
    }

    const tp = parseFloat(tpPct.replace(",", "."));
    const sl = parseFloat(slPct.replace(",", "."));
    if (!Number.isFinite(tp) || tp <= 0) return "Take profit % must be a positive number.";
    if (!Number.isFinite(sl) || sl <= 0 || sl >= 100) return "Stop loss % must be between 0 and 100.";
    const horizon = Number(horizonDays);
    if (!Number.isInteger(horizon) || horizon < 1) return "Horizon must be a whole number of bars (at least 1).";
    if (!runTime || !runTime.trim()) return "Please set a daily run time.";

    const capReq = parseFloat(String(startingCapital).replace(",", "."));
    const sizeReq = parseFloat(String(positionSizePct).replace(",", "."));
    const expReq = parseFloat(String(maxGrossExposurePct).replace(",", "."));
    const concReq = positionPolicy === "single_position_per_symbol" ? 1 : Number(maxConcurrentPositions);
    const symCapReq =
      positionPolicy === "single_position_per_symbol"
        ? 1
        : maxPositionsPerSymbol.trim()
          ? Number(maxPositionsPerSymbol)
          : null;
    if (!Number.isFinite(capReq) || capReq <= 0) return "Starting paper capital must be a positive number.";
    if (!Number.isFinite(sizeReq) || sizeReq <= 0 || sizeReq > 100) return "Position size % must be between 0 and 100.";
    if (!Number.isFinite(expReq) || expReq <= 0 || expReq > 100) return "Max gross exposure % must be in (0, 100]% (no leverage).";
    if (!Number.isInteger(concReq) || concReq < 1 || concReq > 500) return "Max concurrent positions must be a whole number from 1 to 500.";
    if (symCapReq !== null) {
      if (!Number.isInteger(symCapReq) || symCapReq < 1 || symCapReq > 500) {
        return "Max positions per asset must be a whole number from 1 to 500.";
      }
      if (symCapReq > concReq) {
        return "Max positions per asset cannot exceed max concurrent positions.";
      }
    }
    if (walletState === "unavailable") {
      return "Authoritative paper wallet is currently unavailable. Retry loading your wallet balance before deploying.";
    }
    if (walletState === "uninitialized") {
      return `Your ${instrumentCurrency} paper wallet has not been funded yet. Add simulated ${instrumentCurrency} funds in Fleet before deploying.`;
    }
    if (deployAvailable != null && Number.isFinite(capReq) && capReq > deployAvailable + 1e-6) {
      return `Requested allocation (${capReq.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${instrumentCurrency}) exceeds available unallocated paper wallet (${deployAvailable.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${instrumentCurrency}). Reduce the allocation, add virtual funds, or return idle bot cash in Fleet.`;
    }

    const formData = new FormData();
    formData.append("symbol", cleanSymbol);
    formData.append("confidence_threshold", String(confidenceThreshold));
    formData.append("img_size", String(imgSize));
    formData.append("timeframe", timeframe);
    formData.append("chart_type", chartType);
    formData.append("position_policy", positionPolicy);
    formData.append("max_concurrent_positions", String(concReq));
    formData.append("max_gross_exposure_pct", String(expReq));
    if (symCapReq !== null) {
      formData.append("max_positions_per_symbol", String(symCapReq));
    }
    formData.append("acknowledge_policy_mismatch", acknowledgePolicyMismatch ? "true" : "false");
    formData.append("chart_span_unit", chartSpan.unit);
    formData.append("chart_span_count", String(chartSpan.count));
    formData.append("tp_pct", String(tp));
    formData.append("sl_pct", String(sl));
    formData.append("run_time", runTime.trim());
    formData.append("timezone", timezone);

    if (name.trim()) {
      formData.append("name", name.trim());
    }
    if (!runUntilPaused && runtimeDays) {
      formData.append("runtime_days", runtimeDays);
    }
    formData.append("starting_capital", startingCapital || "10000");
    formData.append("idempotency_key", deployIdempotencyKey);
    formData.append("wallet_currency", instrumentCurrency);
    formData.append("horizon_days", horizonDays || "5");
    formData.append("position_size_pct", positionSizePct || "10");
    formData.append("commission_pct", commissionPct || "0.1");
    formData.append("slippage_pct", slippagePct || "0.05");
    return formData;
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccessBot(null);
    const built = buildForm();
    if (typeof built === "string") {
      setError(built);
      return;
    }
    setReviewing(true);
  };

  const confirmDeploy = async () => {
    setError(null);
    const formData = buildForm();
    if (typeof formData === "string") {
      setError(formData);
      setReviewing(false);
      return;
    }
    if (!requestRunCredits("bot")) return;

    setIsSubmitting(true);
    try {
      if (modelSource === "library" && selectedModel) {
        if (selectedModel.kind === "trained" && selectedModel.training_run_id) {
          formData.append("source_training_run_id", selectedModel.training_run_id);
        } else {
          formData.append("source_model_id", selectedModel.model_id);
        }
        if (backtestId) formData.append("source_backtest_run_id", backtestId);
      } else if (modelFile) {
        const uploadId = await stageUpload("model", modelFile);
        if (uploadId) {
          formData.append("model_upload_id", uploadId);
        } else {
          formData.append("model_file", modelFile);
        }
      }
      const created = await botsApi.createBot(formData);
      chargeRunCredits("bot");
      setSuccessBot(created);
      setReviewing(false);
      void refreshWallet();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Deploy failed. Please try again.");
      // Refresh authoritative wallet balance without resetting any of the user's configuration!
      void refreshWallet();
    } finally {
      setIsSubmitting(false);
    }
  };

  const bar = TIMEFRAMES.find((t) => t.value === timeframe) ?? TIMEFRAMES[0];
  const spanText = chartSpan
    ? `${chartSpan.count} ${chartSpan.unit}${chartSpanSource === "manual" ? " (manual)" : ""}`
    : "Not configured";
  const checks = compatibilityChecks(modelSource === "library" ? selectedModel : null, {
    symbol: symbol.trim().toUpperCase(),
    timeframe,
    imgSize,
    horizon: horizonDays,
    tp: tpPct,
    sl: slPct,
  });
  const warnings = checks.filter((c) => c.state === "warn");
  const unrecorded = checks.length > 0 && checks.every((c) => c.state === "unknown");

  const researchProfile = useMemo(
    () =>
      modelSource === "library" && selectedModel
        ? buildModelResearchProfile({
            selectedModel,
            reviewModel: selectedReviewModel,
            datasets: reviewDatasets,
            experimentNames: modelExperimentNames,
            chartSpan,
          })
        : null,
    [modelSource, selectedModel, selectedReviewModel, reviewDatasets, modelExperimentNames, chartSpan],
  );

  const evidenceSummary = useMemo(
    () => summarizeEvaluationEvidence(modelSource, selectedModel, evidenceRows),
    [modelSource, selectedModel, evidenceRows],
  );

  const capNum = parseFloat(String(startingCapital).replace(",", "."));
  const sizeNum = parseFloat(String(positionSizePct).replace(",", "."));
  const capitalValid = Number.isFinite(capNum) && capNum > 0 && Number.isFinite(sizeNum) && sizeNum > 0 && sizeNum <= 100;
  const capitalWithinWallet = deployAvailable == null || !Number.isFinite(capNum) || capNum <= deployAvailable + 1e-6;

  const readinessDimensions = useMemo(
    () =>
      assessDeploymentReadiness({
        modelSource,
        selectedModel,
        reviewModel: selectedReviewModel,
        modelFile,
        chartSpan,
        chartSpanSource,
        chartType,
        preflight,
        checks,
        evidence: evidenceSummary,
        policyAssessment,
        capabilities,
        symbol,
        timeframe,
        imgSize,
        capitalValid,
        capitalWithinWallet,
        acknowledgePolicyMismatch,
      }),
    [
      modelSource,
      selectedModel,
      selectedReviewModel,
      modelFile,
      chartSpan,
      chartSpanSource,
      chartType,
      preflight,
      checks,
      evidenceSummary,
      policyAssessment,
      capabilities,
      symbol,
      timeframe,
      imgSize,
      capitalValid,
      capitalWithinWallet,
      acknowledgePolicyMismatch,
    ],
  );

  const modelName =
    modelSource === "library"
      ? researchProfile?.title ?? (selectedModel ? libraryLabel(selectedModel) : null)
      : modelFile?.name ?? null;

  useEffect(() => {
    if (!pilot && reviewing) reviewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [pilot, reviewing]);

  const advice = modelSource === "library" && selectedModel && backtests ? backtestAdvice(modelBacktests, backtestId) : null;
  const appliedSource = backtestId ? modelBacktests.find((r) => r.id === backtestId) ?? null : null;
  const appliedThreshold = appliedSource?.backtest?.assumptions?.confidence_threshold ?? null;
  const changeNote = appliedSource ? thresholdChangeNote(confidenceThreshold, appliedThreshold) : null;

  const summary: [string, string][] = [
    ["Model", modelName ?? "—"],
    ["Evidence", evidenceSummary.label],
    ["Asset", `${symbol || "—"} · ${bar.label} bars · chart window ${spanText} · ${imgSize}px`],
    [
      "Signal",
      `BUY when P(up) ≥ ${confidenceThreshold.toFixed(2)}${
        appliedSource && appliedThreshold != null
          ? changeNote
            ? ` · changed from ${appliedThreshold.toFixed(2)} in selected backtest`
            : ` · matches selected backtest`
          : " · not taken from a backtest"
      }`,
    ],
    ["Schedule", `Every day at ${runTime} ${timezone.replace(/_/g, " ")}, on the latest completed ${bar.bar}`],
    ["Entry", `Next bar's open + ${slippagePct || 0}% slippage`],
    ["Exits", `TP +${tpPct}% · SL −${slPct}% (stop checked first) · or close of bar ${horizonDays}`],
    ["Size", `${positionSizePct}% of prev-close equity per lot · ${positionPolicy === "multiple_positions_per_symbol" ? `multiple positions (max ${maxConcurrentPositions}, exposure ≤ ${maxGrossExposurePct}%)` : "single position per asset"} · long only`],
    ["Costs", `${commissionPct}% commission per side`],
    ["Capital", `$${Number(startingCapital || 0).toLocaleString()} simulated`],
    ["Runtime", runUntilPaused || !runtimeDays ? "Until paused or stopped" : `${runtimeDays} days`],
  ];

  if (pilot) {
    const built = buildForm();
    return (
      <DeployPilotForm
        wantedRun={wantedRun}
        wantedModel={wantedModel}
        inheritedCancelled={inheritedCancelled}
        onCancelInherited={() => {
          setInheritedCancelled(true);
          setSelectedKey("");
        }}
        onRetryInherited={() => setLibraryReloadKey((n) => n + 1)}
        experimentFolderId={experimentFolderId}
        modelSource={modelSource}
        setModelSource={setModelSource}
        library={library}
        libraryError={libraryError}
        selectedKey={selectedKey}
        setSelectedKey={setSelectedKey}
        selectedModel={selectedModel}
        researchProfile={researchProfile}
        evidenceSummary={evidenceSummary}
        evidenceRows={evidenceRows}
        selectedEvidenceRow={selectedEvidenceRow}
        policyAssessment={policyAssessment}
        readinessDimensions={readinessDimensions}
        capabilities={capabilities}
        preflight={preflight}
        checkingInstrument={checkingInstrument}
        onVerifyInstrument={verifyInstrument}
        chartType={chartType}
        setChartType={setChartType}
        chartSpanUnit={chartSpanUnit}
        setChartSpanUnit={setChartSpanUnit}
        chartSpanCount={chartSpanCount}
        setChartSpanCount={setChartSpanCount}
        chartSpanSource={chartSpanSource}
        acknowledgePolicyMismatch={acknowledgePolicyMismatch}
        setAcknowledgePolicyMismatch={setAcknowledgePolicyMismatch}
        backtests={backtests}
        backtestId={backtestId}
        setBacktestId={setBacktestId}
        modelBacktests={modelBacktests}
        name={name}
        setName={setName}
        modelFile={modelFile}
        setModelFile={setModelFile}
        symbol={symbol}
        setSymbol={setSymbol}
        timeframe={timeframe}
        setTimeframe={setTimeframe}
        imgSize={imgSize}
        setImgSize={setImgSize}
        confidenceThreshold={confidenceThreshold}
        setConfidenceThreshold={setConfidenceThreshold}
        tpPct={tpPct}
        setTpPct={setTpPct}
        slPct={slPct}
        setSlPct={setSlPct}
        horizonDays={horizonDays}
        setHorizonDays={setHorizonDays}
        startingCapital={startingCapital}
        setStartingCapital={setStartingCapital}
        positionSizePct={positionSizePct}
        setPositionSizePct={setPositionSizePct}
        positionPolicy={positionPolicy}
        setPositionPolicy={setPositionPolicy}
        maxConcurrentPositions={maxConcurrentPositions}
        setMaxConcurrentPositions={setMaxConcurrentPositions}
        maxGrossExposurePct={maxGrossExposurePct}
        setMaxGrossExposurePct={setMaxGrossExposurePct}
        maxPositionsPerSymbol={maxPositionsPerSymbol}
        setMaxPositionsPerSymbol={setMaxPositionsPerSymbol}
        policyCompat={policyCompat}
        policyCompatError={policyCompatError}
        onRetryPolicyCompat={() => setPolicyCompatNonce((n) => n + 1)}
        onAdoptBacktestParams={adoptBacktestParams}
        commissionPct={commissionPct}
        setCommissionPct={setCommissionPct}
        slippagePct={slippagePct}
        setSlippagePct={setSlippagePct}
        deployAvailable={deployAvailable}
        walletState={walletState}
        walletCurrency={instrumentCurrency}
        onRefreshWallet={() => void refreshWallet()}
        runTime={runTime}
        setRunTime={setRunTime}
        timezone={timezone}
        setTimezone={setTimezone}
        runUntilPaused={runUntilPaused}
        setRunUntilPaused={setRunUntilPaused}
        runtimeDays={runtimeDays}
        setRuntimeDays={setRuntimeDays}
        chartSpan={chartSpan}
        checks={checks}
        advice={advice}
        appliedSource={appliedSource}
        changeNote={changeNote}
        modelName={modelName}
        blockReason={typeof built === "string" ? built : null}
        error={error}
        reviewing={reviewing}
        isSubmitting={isSubmitting}
        successBot={successBot}
        onSubmit={handleSubmit}
        onConfirm={() => void confirmDeploy()}
        onEdit={() => setReviewing(false)}
        onDeployAnother={() => setSuccessBot(null)}
      />
    );
  }

  const field =
    "h-10 w-full rounded-md border border-white/[0.12] bg-white/[0.02] px-3 text-[13.5px] text-white transition-colors placeholder:text-white/30 hover:border-white/20 focus:border-white/40 focus:outline-none [&>option]:bg-[#0a0a0a]";
  const label = "mb-1.5 block text-[12px] text-white/50";
  const req = <span className="text-white/35">*</span>;

  return (
    <div className="pb-2">
      <p className="sr-only">Deploy a trained model on a daily schedule, with take profit, stop loss and simulated execution.</p>

      <form onSubmit={handleSubmit} className="tech-surface mx-auto w-full max-w-5xl px-5 md:px-10">
        <Section n="01" title="Model" note="A trained network from your library, or a .keras file." data-tour="deploy-model" data-help="deploy-model">
          <div className="flex items-center gap-1 self-start rounded-md border border-white/10 p-0.5" role="radiogroup" aria-label="Model source">
            {(["library", "upload"] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={modelSource === s}
                onClick={() => setModelSource(s)}
                className={`rounded px-3 py-1 text-xs transition ${modelSource === s ? "bg-white/10 text-white" : "text-white/50 hover:text-white"}`}
              >
                {s === "library" ? "From library" : "Upload .keras"}
              </button>
            ))}
          </div>

          {modelSource === "upload" ? (
            <input
              type="file"
              accept=".keras"
              onChange={(e) => setModelFile(e.target.files?.[0] || null)}
              className="w-full max-w-xl text-sm text-white/70 file:mr-4 file:rounded-md file:border-0 file:bg-white/10 file:px-4 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-white/20"
            />
          ) : libraryError ? (
            <p className="text-xs text-[#f87171]">{libraryError}</p>
          ) : !library ? (
            <p className="text-xs text-white/50">Loading model library…</p>
          ) : library.length === 0 ? (
            <p className="text-xs text-white/50">
              No models in your library yet. Train one in the{" "}
              <Link to="/archive/tools/trainer" className="underline underline-offset-2">trainer</Link> or switch to upload.
            </p>
          ) : (
            <div className="grid max-w-2xl gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <div>
                <label className={label}>Model</label>
                <select value={selectedKey} onChange={(e) => setSelectedKey(e.target.value)} aria-label="Library model" className={field}>
                  {selectedKey && !selectedModel ? <option value={selectedKey}>Requested model not found in your library</option> : null}
                  {library.map((m) => (
                    <option key={libraryKey(m)} value={libraryKey(m)}>
                      {libraryLabel(m)} ({m.kind}){lifecycleSuffix(m)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={label}>Informed by backtest</label>
                <select
                  value={backtestId}
                  onChange={(e) => setBacktestId(e.target.value)}
                  disabled={!modelBacktests.length}
                  aria-label="Source backtest"
                  className={`${field} disabled:opacity-50`}
                >
                  <option value="">{backtests == null ? "Loading…" : modelBacktests.length ? "None" : "No completed backtests"}</option>
                  {modelBacktests.map((r) => {
                    const ret = r.backtest?.performance?.return_pct;
                    const cls = r.backtest?.methodology?.evaluation_class;
                    return (
                      <option key={r.id} value={r.id}>
                        {backtestTitle(r)}
                        {ret != null ? ` · net ${ret > 0 ? "+" : ""}${ret.toFixed(2)}%` : ""}
                        {cls === "independent_test" ? " · independent" : cls === "exploratory" ? " · exploratory" : ""}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>
          )}

          {advice && advice.status !== "independent" ? (
            <div className="max-w-2xl rounded-lg border border-amber-300/25 bg-amber-300/[0.06] px-4 py-3 text-[13px] leading-relaxed text-amber-100/85">
              <p className="font-medium text-amber-100">
                {advice.status === "none" ? "This model has no backtest yet." : "This model has no independent backtest."}
              </p>
              <p className="mt-1 text-amber-100/70">
                {advice.status === "none"
                  ? "Nothing has tested it on market data it has not seen, so the paper bot would be its first test. "
                  : "Its backtests ran on data that was not independent of training, so they cannot show an edge. "}
                You can still deploy a paper bot; it trades simulated money only.
              </p>
              <Link
                to={
                  selectedModel?.kind === "trained" && selectedModel.training_run_id
                    ? `/tools/backtester?modelRunId=${encodeURIComponent(selectedModel.training_run_id)}`
                    : `/tools/backtester?modelId=${encodeURIComponent(selectedModel?.model_id ?? "")}`
                }
                className="mt-2 inline-block text-[12.5px] font-medium text-amber-100 underline underline-offset-2"
              >
                Backtest this model first
              </Link>
            </div>
          ) : null}

          {modelSource === "library" && selectedModel ? (
            <dl className="grid max-w-2xl grid-cols-2 gap-x-6 gap-y-3 border-l border-white/10 pl-4 text-[12.5px] sm:grid-cols-4">
              <Fact k="Source" v={selectedModel.kind === "trained" ? "Trained in Convolve" : "Uploaded file"} />
              <Fact k="Id" v={selectedModel.training_run_id || selectedModel.model_id} mono />
              {selectedModel.metrics?.val_accuracy != null ? (
                <Fact k="Validation accuracy" v={`${(selectedModel.metrics.val_accuracy * 100).toFixed(1)}%`} />
              ) : null}
              {selectedModel.metrics?.epochs_trained != null ? <Fact k="Epochs trained" v={String(selectedModel.metrics.epochs_trained)} /> : null}
            </dl>
          ) : null}

          <div className="max-w-sm">
            <label className={label}>Deployment name (optional)</label>
            <input value={name} onChange={(e) => setName(e.target.value)} className={field} placeholder="Momentum v3" />
          </div>
        </Section>

        <Section n="02" title="Market" note="The chart the model reads at every run." data-tour="deploy-market">
          <div className="grid max-w-2xl grid-cols-1 gap-4 sm:grid-cols-3">
            <div data-help="deploy-symbol">
              <label className={label}>Asset</label>
              <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} aria-label="Symbol" className={`${field} font-mono`} />
            </div>
            <div data-help="deploy-timeframe">
              <label className={label}>Bar size</label>
              <select value={timeframe} onChange={(e) => setTimeframe(e.target.value as Timeframe)} aria-label="Bar size" className={field}>
                {TIMEFRAMES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={label}>Image size</label>
              <select value={imgSize} onChange={(e) => setImgSize(Number(e.target.value))} aria-label="Image size" className={field}>
                {[128, 224, 256, 512].map((size) => (
                  <option key={size} value={size}>
                    {size} × {size}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-[12px] text-white/40">
            Chart window {spanText} · input {imgSize} × {imgSize} × 3
          </p>
          {warnings.length ? (
            <ul className="max-w-2xl space-y-1 text-[12.5px] text-amber-200/85">
              {warnings.map((c) => (
                <li key={c.label}>
                  {c.detail}
                  {c.label === "Image size" && selectedModel?.image_dimension && [128, 224, 256, 512].includes(selectedModel.image_dimension) ? (
                    <button type="button" className="ml-2 underline underline-offset-2" onClick={() => setImgSize(selectedModel.image_dimension!)}>
                      Use {selectedModel.image_dimension}px
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : unrecorded ? (
            <p className="text-[12px] text-white/40">This model has no recorded training settings, so they cannot be checked against these.</p>
          ) : null}
        </Section>

        <Section n="03" title="Signal" note="How the model's output becomes a decision.">
          <div className="max-w-2xl">
            <div className="mb-2 flex items-baseline justify-between">
              <label className="text-[12px] text-white/50">Confidence threshold</label>
              <span className="font-mono text-[15px] text-white">{confidenceThreshold.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={Math.min(0.4, advice?.threshold ?? 0.4)}
              max={Math.max(0.9, advice?.threshold ?? 0.9)}
              step={0.01}
              value={confidenceThreshold}
              onChange={(e) => setConfidenceThreshold(Number(e.target.value))}
              aria-label="Confidence threshold"
              className="w-full accent-white"
            />
            <p className="mt-2 text-[12px] text-white/40">
              BUY when P(up) ≥ {confidenceThreshold.toFixed(2)}; otherwise no new position.
            </p>
          </div>
          {advice?.source && advice.threshold != null && !(appliedSource?.id === advice.source.id && !changeNote) ? (
            <div className="max-w-2xl rounded-lg border border-white/12 bg-white/[0.03] px-4 py-3 text-[13px] leading-relaxed text-white/70">
              <p>
                Backtest <span className="text-white">{backtestTitle(advice.source)}</span> used a threshold of{" "}
                <span className="font-mono text-white">{advice.threshold.toFixed(2)}</span>
                {advice.thresholdLocked ? ", chosen on validation data and then locked before the test period." : ", fixed by hand for that run."}
              </p>
              <button
                type="button"
                onClick={() => {
                  setConfidenceThreshold(advice.threshold!);
                  setBacktestId(advice.source!.id);
                }}
                className="mt-2 rounded-md border border-white/20 px-3 py-1.5 text-[12.5px] font-medium text-white hover:bg-white/10"
              >
                Use {advice.threshold.toFixed(2)} from this backtest
              </button>
            </div>
          ) : null}
          {changeNote ? <p className="max-w-2xl text-[12.5px] leading-relaxed text-amber-200/80">{changeNote}</p> : null}
          {appliedSource && !changeNote ? (
            <p className="max-w-2xl text-[12.5px] text-white/45">Matches the threshold of backtest {backtestTitle(appliedSource)}. You can still change it.</p>
          ) : null}
        </Section>

        <Section n="04" title="Schedule" note="Runs on the server, independent of this browser.">
          <div className="grid max-w-2xl grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className={label}>Daily run time {req}</label>
              <input type="time" required value={runTime} onChange={(e) => setRunTime(e.target.value)} className={`${field} font-mono`} />
            </div>
            <div className="sm:col-span-2">
              <label className={label}>Timezone</label>
              <select value={timezone} onChange={(e) => setTimezone(e.target.value)} aria-label="Timezone" className={field}>
                {IANA_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex max-w-2xl flex-wrap items-end gap-x-8 gap-y-4">
            <label className="flex cursor-pointer items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={runUntilPaused}
                aria-label="Run until paused"
                onClick={() => setRunUntilPaused(!runUntilPaused)}
                className={`h-5 w-9 shrink-0 rounded-full border border-white/15 transition-colors ${runUntilPaused ? "bg-white" : "bg-transparent"}`}
              >
                <span
                  className={`block h-3.5 w-3.5 rounded-full transition-transform ${runUntilPaused ? "translate-x-[18px] bg-[#0a0a0a]" : "translate-x-[2px] bg-white/70"}`}
                />
              </button>
              <span className="text-[13px] text-white/75">Run until paused</span>
            </label>
            {!runUntilPaused ? (
              <div className="w-40">
                <label className={label}>Runtime days</label>
                <input type="number" min="1" value={runtimeDays} onChange={(e) => setRuntimeDays(e.target.value)} className={field} placeholder="30" />
              </div>
            ) : null}
          </div>
          <p className="text-[12px] text-white/40">
            Each run reads the latest completed {bar.bar}. Days without a new bar, such as weekends and holidays, record nothing.
          </p>
        </Section>

        <Section n="05" title="Strategy" note="Exits, sizing and the simulated-execution assumptions.">
          <div className="grid max-w-2xl grid-cols-2 gap-4 sm:grid-cols-3">
            <div>
              <label className={label}>Take profit % {req}</label>
              <input type="number" required min="0.01" step="0.01" value={tpPct} onChange={(e) => setTpPct(e.target.value)} className={field} placeholder="2" />
            </div>
            <div>
              <label className={label}>Stop loss % {req}</label>
              <input type="number" required min="0.01" step="0.01" value={slPct} onChange={(e) => setSlPct(e.target.value)} className={field} placeholder="2" />
            </div>
            <div data-help="deploy-horizon">
              <label className={label}>Horizon (bars)</label>
              <input type="number" min="1" value={horizonDays} onChange={(e) => setHorizonDays(e.target.value)} className={field} />
            </div>
            <div>
              <label className={label}>Position size %</label>
              <input type="number" step="0.1" value={positionSizePct} onChange={(e) => setPositionSizePct(e.target.value)} className={field} />
            </div>
            <div>
              <label className={label}>Commission %</label>
              <input type="number" step="0.01" value={commissionPct} onChange={(e) => setCommissionPct(e.target.value)} className={field} />
            </div>
            <div>
              <label className={label}>Slippage %</label>
              <input type="number" step="0.01" value={slippagePct} onChange={(e) => setSlippagePct(e.target.value)} className={field} />
            </div>
          </div>
          <div className="max-w-xs" data-help="deploy-capital">
            <label className={label}>Starting capital ($)</label>
            <input type="number" min="1" step="any" value={startingCapital} onChange={(e) => setStartingCapital(e.target.value)} className={field} />
            {deployAvailable != null ? (
              <p className="mt-1.5 text-[11.5px] text-white/40">
                Available:{" "}
                <span className="font-digits tabular-nums text-white/70">
                  ${deployAvailable.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>{" "}
                ·{" "}
                <Link to="/dashboard/portfolio" className="text-white/70 underline-offset-2 hover:underline">
                  My Portfolio
                </Link>
              </p>
            ) : null}
          </div>
        </Section>

        <Section n="06" title="Review & deploy" note="Check the configuration, then deploy." sectionRef={reviewRef}>
          {successBot ? (
            <div className="max-w-2xl space-y-4">
              <p className="text-[14px] leading-relaxed text-white/85">
                <span className="mr-2 inline-block h-1.5 w-1.5 -translate-y-0.5 rounded-full bg-emerald-300" />
                {successBot.name || successBot.symbol} is deployed. Its first evaluation of the latest completed bar runs within a few minutes,
                then it follows its schedule.
                {successBot.next_scheduled_run_iso ? ` Next run: ${new Date(successBot.next_scheduled_run_iso).toLocaleString()}.` : ""}
              </p>
              <p className="text-[12px] text-white/45">
                Provenance:{" "}
                {successBot.provenance === "library"
                  ? `library model ${successBot.source_training_run_id || successBot.source_model_id}${successBot.source_backtest_run_id ? `, informed by backtest ${successBot.source_backtest_run_id}` : ""}`
                  : successBot.provenance === "upload"
                    ? "direct file upload"
                    : "not recorded"}
                .{" "}
                <Link to="/archive/tools/run-log?tab=lineage" className="underline underline-offset-2">View lineage</Link>
              </p>
            </div>
          ) : (
            <dl className="grid max-w-2xl grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-[12.5px]">
              {summary.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-white/40">{k}</dt>
                  <dd className={reviewing ? "text-white/90" : "text-white/60"}>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {error ? <p className="max-w-2xl rounded-md border border-[#f87171]/25 bg-[#f87171]/10 px-3 py-2 text-[13px] text-[#f87171]">{error}</p> : null}
        </Section>

        <div
          className="sticky bottom-0 z-20 -mx-5 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-white/[0.08] bg-[#0a0a0a]/95 px-5 py-4 backdrop-blur md:-mx-10 md:px-10"
          data-tour="deploy-run"
        >
          <p className="min-w-0 flex-1 text-[11.5px] leading-relaxed text-white/40">
            Execution is simulated: no orders reach a broker, and simulated results do not predict real returns.{" "}
            <Link to="/risk-disclosure" className="underline underline-offset-2 hover:text-white/70">
              Risk disclosure
            </Link>
          </p>
          {successBot ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSuccessBot(null)}
                className="rounded-lg border border-white/15 px-5 py-2.5 text-sm text-white/80 hover:border-white/30"
              >
                Deploy another
              </button>
              <Link to={`/archive/dashboard/bots/${successBot.id}`} className="rounded-lg accent-btn convolve-press px-5 py-2.5 text-sm font-medium ">
                Monitor deployment
              </Link>
            </div>
          ) : reviewing ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReviewing(false)}
                className="rounded-lg border border-white/15 px-5 py-2.5 text-sm text-white/80 hover:border-white/30"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => void confirmDeploy()}
                disabled={isSubmitting}
                className="rounded-lg accent-btn convolve-press px-6 py-2.5 text-sm font-medium  disabled:opacity-60"
              >
                {isSubmitting ? "Deploying…" : "Confirm and deploy"}
              </button>
            </div>
          ) : (
            <button
              type="submit"
              data-help="deploy-run"
              disabled={isSubmitting}
              className="rounded-lg accent-btn convolve-press px-6 py-2.5 text-sm font-medium  disabled:opacity-60"
            >
              Review deployment
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function Section({
  n,
  title,
  note,
  sectionRef,
  children,
  ...rest
}: {
  n: string;
  title: string;
  note: string;
  sectionRef?: React.Ref<HTMLElement>;
  children: React.ReactNode;
} & Record<`data-${string}`, string>) {
  return (
    <section
      ref={sectionRef}
      className="grid scroll-mt-4 gap-5 border-t border-white/[0.07] py-8 first:border-t-0 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-10"
      {...rest}
    >
      <header>
        <p className="font-mono text-[11px] tracking-[0.14em] text-white/35">{n}</p>
        <h2 className="mt-1.5 text-[15px] font-medium tracking-tight text-white">{title}</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-white/45">{note}</p>
      </header>
      <div className="flex min-w-0 flex-col gap-5">{children}</div>
    </section>
  );
}

function Fact({ k, v, mono = false }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-white/40">{k}</dt>
      <dd className={`mt-0.5 truncate text-white/80 ${mono ? "font-mono text-[11.5px]" : ""}`} title={v}>
        {v}
      </dd>
    </div>
  );
}

