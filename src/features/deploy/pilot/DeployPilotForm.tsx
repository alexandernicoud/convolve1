import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import { ChevronDown, ChevronRight, FolderSearch, Plus, Upload } from "lucide-react";
import { Link } from "react-router-dom";
import {
  paperWalletApi,
  type Bot,
  type DeployCapabilities,
  type DeployPreflight,
  type ExperimentFolder,
  type InternalModel,
  type PolicyCompatibilityReport,
  type ReviewDataset,
  type ReviewModel,
  type ReviewRun,
} from "@/lib/api";
import type { BacktestAdvice } from "@/features/deploy/backtestAdvice";
import { backtestTitle } from "@/features/deploy/backtestAdvice";
import type {
  BacktestEvidenceRow,
  EvaluationEvidenceSummary,
  ExecutionPolicyAssessment,
  ModelResearchProfile,
  ReadinessDimension,
  ReadinessState,
} from "@/features/deploy/readiness";
import { InheritedArtifactStatus } from "@/features/research/InheritedArtifactStatus";
import {
  IANA_TIMEZONES,
  TIMEFRAMES,
  type Check,
  type Timeframe,
} from "@/features/deploy/shared";
import { ResearchArtifactPicker } from "@/features/research/ResearchArtifactPicker";
import type { ResearchArtifactChoice } from "@/features/research/artifactIdentity";
import { ExperimentContextBar } from "@/features/research/laboratory";
import {
  OptionCard,
  SegmentedControl,
  fieldClass,
  fieldLabel,
} from "@/features/workspace/fields";
import { WorkspaceInfo } from "@/features/workspace/info";
import { ConfigColumns, configPageClass, workspaceSurface } from "@/features/workspace/layout";
import { NextRequiredProvider, NextRequiredTarget } from "@/features/workspace/nextRequired";
import { DeployAssistance, deployContext } from "./deployAssistance";

export interface DeployPilotProps {
  experimentFolderId?: string | null;
  experiments?: ExperimentFolder[];
  reviewModels?: ReviewModel[];
  reviewDatasets?: ReviewDataset[];
  capabilities: DeployCapabilities | null;
  preflight: DeployPreflight | null;
  checkingInstrument: boolean;
  onVerifyInstrument: () => void;
  researchProfile: ModelResearchProfile | null;
  evidenceRows?: BacktestEvidenceRow[];
  selectedEvidenceRow?: BacktestEvidenceRow | null;
  modelBacktests?: ReviewRun[];
  evidenceSummary: EvaluationEvidenceSummary;
  policyAssessment: ExecutionPolicyAssessment;
  readinessDimensions: ReadinessDimension[];
  acknowledgePolicyMismatch: boolean;
  setAcknowledgePolicyMismatch: (v: boolean) => void;
  modelSource: "library" | "upload";
  setModelSource: (v: "library" | "upload") => void;
  library: InternalModel[] | null;
  libraryError: string | null;
  selectedKey: string;
  setSelectedKey: (v: string) => void;
  selectedModel: InternalModel | null;
  wantedRun: string | null;
  wantedModel: string | null;
  inheritedCancelled?: boolean;
  onCancelInherited?: () => void;
  onRetryInherited?: () => void;
  backtests: ReviewRun[] | null;
  backtestId: string;
  setBacktestId: (v: string) => void;
  advice: BacktestAdvice | null;
  appliedSource: ReviewRun | null;
  changeNote: string | null;
  modelFile: File | null;
  setModelFile: (f: File | null) => void;
  name: string;
  setName: (v: string) => void;
  symbol: string;
  setSymbol: (v: string) => void;
  confidenceThreshold: number;
  setConfidenceThreshold: (v: number) => void;
  imgSize: number;
  setImgSize: (v: number) => void;
  timeframe: Timeframe;
  setTimeframe: (v: Timeframe) => void;
  chartType: "candlestick" | "line";
  setChartType: (v: "candlestick" | "line") => void;
  chartSpanUnit: string;
  setChartSpanUnit: (v: string) => void;
  chartSpanCount: string;
  setChartSpanCount: (v: string) => void;
  chartSpanSource: "provenance" | "manual" | "missing";
  tpPct: string;
  setTpPct: (v: string) => void;
  slPct: string;
  setSlPct: (v: string) => void;
  runTime: string;
  setRunTime: (v: string) => void;
  timezone: string;
  setTimezone: (v: string) => void;
  startingCapital: string;
  setStartingCapital: (v: string) => void;
  horizonDays: string;
  setHorizonDays: (v: string) => void;
  positionSizePct: string;
  setPositionSizePct: (v: string) => void;
  positionPolicy: "single_position_per_symbol" | "multiple_positions_per_symbol";
  setPositionPolicy: (v: "single_position_per_symbol" | "multiple_positions_per_symbol") => void;
  maxConcurrentPositions: string;
  setMaxConcurrentPositions: (v: string) => void;
  maxGrossExposurePct: string;
  setMaxGrossExposurePct: (v: string) => void;
  maxPositionsPerSymbol: string;
  setMaxPositionsPerSymbol: (v: string) => void;
  policyCompat: PolicyCompatibilityReport | null;
  policyCompatError?: string | null;
  onRetryPolicyCompat?: () => void;
  onAdoptBacktestParams: () => void;
  commissionPct: string;
  setCommissionPct: (v: string) => void;
  slippagePct: string;
  setSlippagePct: (v: string) => void;
  runtimeDays: string;
  setRuntimeDays: (v: string) => void;
  runUntilPaused: boolean;
  setRunUntilPaused: (v: boolean) => void;
  modelName: string | null;
  chartSpan: { unit: string; count: number } | null;
  checks: Check[];
  deployAvailable: number | null;
  walletCurrency?: string;
  walletState?: "loading" | "unavailable" | "uninitialized" | "reconciliation_error" | "ready";
  onRefreshWallet?: () => void;
  blockReason: string | null;
  reviewing: boolean;
  isSubmitting: boolean;
  error: string | null;
  successBot: Bot | null;
  onSubmit: (e: FormEvent) => void;
  onEdit: () => void;
  onConfirm: () => void;
  onDeployAnother: () => void;
}

const num = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};
const money = (v: number) =>
  v.toLocaleString(undefined, { maximumFractionDigits: 2 });
const sent = (v: string, fallback: string) =>
  v.trim() === "" ? { text: fallback, fallback: true } : { text: v.trim(), fallback: false };

function readinessLabel(state: ReadinessState): string {
  switch (state) {
    case "ready":
      return "Ready";
    case "warning":
      return "Review";
    case "requires_configuration":
      return "Incomplete";
    case "unsupported":
      return "Blocked";
    default:
      return "Unavailable";
  }
}

export function DeployPilotForm(p: DeployPilotProps) {
  const reviewRef = useRef<HTMLDivElement>(null);
  const pickerTriggerRef = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [fundingOpen, setFundingOpen] = useState(false);
  const [fundAmount, setFundAmount] = useState("10000");
  const [fundBusy, setFundBusy] = useState(false);
  const [fundErr, setFundErr] = useState<string | null>(null);

  useEffect(() => {
    if (p.reviewing) reviewRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [p.reviewing]);

  const bar = TIMEFRAMES.find((t) => t.value === p.timeframe) ?? TIMEFRAMES[0];
  const warnings = p.checks.filter((c) => c.state === "warn");
  const capital = sent(p.startingCapital, "10000");
  const size = sent(p.positionSizePct, "10");
  const commission = sent(p.commissionPct, "0.1");
  const slippage = sent(p.slippagePct, "0.05");
  const capitalN = num(capital.text);
  const ccy = p.walletCurrency || "—";
  const ws = p.walletState ?? (p.deployAvailable != null ? "ready" : "loading");
  const reqCap = Number.isFinite(capitalN) && capitalN > 0 ? capitalN : 0;
  const rem = p.deployAvailable != null ? p.deployAvailable - reqCap : null;
  const insufficientWallet = ws === "ready" && rem != null && rem < -1e-6;

  const hasModel = p.modelSource === "library" ? Boolean(p.selectedModel) : Boolean(p.modelFile);

  // Compact contextual readiness status (Section 10)
  const statusInfo = useMemo(() => {
    if (!hasModel) {
      return { label: "Select a model", tone: "neutral" as const, blocker: null as string | null };
    }
    if (p.checkingInstrument) {
      return { label: "Checking configuration…", tone: "neutral" as const, blocker: null as string | null };
    }
    if (!p.walletCurrency) {
      return {
        label: "Verify instrument",
        tone: "warn" as const,
        blocker: "Verify the trading instrument so the paper-wallet currency can be resolved.",
      };
    }
    if (ws === "uninitialized") {
      return {
        label: "Add virtual funds",
        tone: "warn" as const,
        blocker: `Fund your ${ccy} paper wallet before deploying.`,
      };
    }
    if (insufficientWallet) {
      return {
        label: "Insufficient virtual funds",
        tone: "bad" as const,
        blocker: `Available ${ccy} balance (${money(p.deployAvailable ?? 0)}) is below allocated capital (${money(reqCap)}).`,
      };
    }
    if (p.blockReason) {
      const incomplete = !p.symbol.trim() || p.chartSpanSource === "missing";
      return {
        label: incomplete ? "Complete required fields" : "Action required",
        tone: incomplete ? ("neutral" as const) : ("bad" as const),
        blocker: p.blockReason,
      };
    }
    return { label: "Ready to deploy", tone: "ok" as const, blocker: null as string | null };
  }, [hasModel, p.checkingInstrument, p.walletCurrency, ws, ccy, insufficientWallet, p.deployAvailable, reqCap, p.blockReason, p.symbol, p.chartSpanSource]);

  const adviceText =
    p.evidenceSummary.status !== "independent" ? p.evidenceSummary.explanation : p.changeNote;

  const context = useMemo(
    () =>
      deployContext({
        title: p.name.trim() || p.modelName || p.symbol || "Paper deployment",
        blockReason: p.blockReason,
        checks: p.checks,
        advice: adviceText,
        onTarget: (id) => document.getElementById(id)?.scrollIntoView({ block: "center", behavior: "smooth" }),
      }),
    [adviceText, p.blockReason, p.checks, p.modelName, p.name, p.symbol],
  );

  const handlePickerSelect = (choice: ResearchArtifactChoice) => {
    if (choice.category !== "model") return;
    p.setModelSource("library");
    if (p.library) {
      const match = p.library.find((m) =>
        choice.trainingRunId
          ? m.training_run_id === choice.trainingRunId || m.model_id === choice.trainingRunId
          : m.model_id === choice.modelId,
      );
      if (match) {
        p.setSelectedKey(
          match.training_run_id ? `run:${match.training_run_id}` : `model:${match.model_id}`,
        );
        return;
      }
    }
    p.setSelectedKey(choice.trainingRunId ? `run:${choice.trainingRunId}` : `model:${choice.modelId}`);
  };

  const selectedPickerKeys = useMemo(() => {
    if (!p.selectedModel) return [];
    const keys: string[] = [];
    if (p.selectedModel.model_id) keys.push(p.selectedModel.model_id);
    if (p.selectedModel.training_run_id) keys.push(p.selectedModel.training_run_id);
    return keys;
  }, [p.selectedModel]);

  const handleInlineFund = async () => {
    const amt = Number(fundAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setFundErr("Enter a positive virtual amount.");
      return;
    }
    setFundBusy(true);
    setFundErr(null);
    try {
      const key =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? `deploy_fund_${crypto.randomUUID()}`
          : `deploy_fund_${Date.now()}`;
      await paperWalletApi.fund({
        currency: ccy,
        amount: amt,
        idempotency_key: key,
        reason: "Funded from Deploy",
      });
      setFundingOpen(false);
      p.onRefreshWallet?.();
    } catch (e) {
      setFundErr(e instanceof Error ? e.message : "Could not add virtual funds.");
    } finally {
      setFundBusy(false);
    }
  };

  const modelMetaLine = useMemo(() => {
    if (p.modelSource === "upload") {
      return p.modelFile ? `Local upload · ${(p.modelFile.size / 1024 / 1024).toFixed(1)} MB` : null;
    }
    if (!p.selectedModel) return null;
    const parts: string[] = [];
    if (p.selectedModel.symbols) parts.push(p.selectedModel.symbols);
    if (p.selectedModel.timeframe) parts.push(p.selectedModel.timeframe.toUpperCase());
    if (p.selectedModel.image_dimension) parts.push(`${p.selectedModel.image_dimension} px`);
    if (p.evidenceRows && p.evidenceRows.length > 0) parts.push(`${p.evidenceRows.length} backtest${p.evidenceRows.length === 1 ? "" : "s"}`);
    return parts.join(" · ");
  }, [p.modelSource, p.modelFile, p.selectedModel, p.evidenceRows]);

  const chartHistorySummary = p.chartSpan
    ? `${p.chartSpan.count} ${p.chartSpan.unit}${p.chartSpanSource === "provenance" ? "" : " (manual)"}`
    : "Not set";

  const policySummary =
    p.positionPolicy === "multiple_positions_per_symbol"
      ? `Multiple lots (max ${p.maxConcurrentPositions || "10"}, ${p.maxGrossExposurePct || "100"}% exp.)`
      : "Single position per asset";

  return (
    <NextRequiredProvider
      steps={[
        { id: "model", done: hasModel, pending: Boolean(!p.inheritedCancelled && (p.wantedRun || p.wantedModel) && !hasModel && !p.libraryError) },
        { id: "instrument", done: Boolean(p.walletCurrency) },
        { id: "wallet", done: ws !== "uninitialized" },
      ]}
    >
    <div className={`cv-workspace ${configPageClass} font-sans text-[#FAFAFA]`}>
      <ExperimentContextBar experimentFolderId={p.experimentFolderId} className="mb-2.5" />

      {/* Compact status header bar */}
      <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] font-medium ${
              statusInfo.tone === "ok"
                ? "border-[#A6ECC8]/40 bg-[#A6ECC8]/10 text-[#A6ECC8]"
                : statusInfo.tone === "bad"
                  ? "border-[#FCA5A5]/40 bg-[#FCA5A5]/10 text-[#FCA5A5]"
                  : statusInfo.tone === "warn"
                    ? "border-[#FCD34D]/40 bg-[#FCD34D]/10 text-[#FCD34D]"
                    : "border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/75"
            }`}
          >
            {statusInfo.label}
          </span>
          <WorkspaceInfo label="Deployment readiness checklist & execution methodology">
            <p className="font-medium text-[#FAFAFA]">Readiness checks</p>
            <ul className="mt-1 space-y-1">
              {p.readinessDimensions.map((dim) => (
                <li key={dim.id}>
                  <span className="text-[#FAFAFA]/90">{dim.title}:</span> {readinessLabel(dim.state)} — {dim.summary}
                </li>
              ))}
            </ul>
            <p className="mt-2 font-medium text-[#FAFAFA]">Paper execution</p>
            <p className="mt-0.5">
              Long-only cash-backed simulated lots evaluated on completed bars using next-open entries and configured costs. No broker orders are ever sent.
            </p>
          </WorkspaceInfo>
          {statusInfo.blocker ? (
            <span className="text-[12px] text-[#FAFAFA]/65">{statusInfo.blocker}</span>
          ) : null}
        </div>
        <Link to="/tools/deploy/fleet" className="text-[12.5px] text-[#FAFAFA]/60 transition hover:text-[#FAFAFA]">
          Fleet
        </Link>
      </div>

      <DeployAssistance context={context} />

      <ResearchArtifactPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        category="model"
        title="Select a model to deploy"
        description="Browse trained models, favourites, experiment folders, and uploaded models."
        selectedKey={p.selectedModel?.training_run_id || p.selectedModel?.model_id || null}
        selectedKeys={selectedPickerKeys}
        initialExperimentId={p.experimentFolderId}
        onSelect={handlePickerSelect}
        emptyLabel="No models in your research library yet."
        returnFocusRef={pickerTriggerRef}
      />

      <form id="deploy-form" onSubmit={p.onSubmit} className="flex min-h-0 flex-1 flex-col">
        <ConfigColumns
          action={<DeployRunActions p={p} reviewRef={reviewRef} ccy={ccy} policySummary={policySummary} />}
          main={
            <div className="space-y-3">
              {/* 1. MODEL */}
              <NextRequiredTarget id="model">
              <section id="deploy-model" className={`${workspaceSurface} space-y-3 p-4`} data-tour="deploy-model">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[14px] font-semibold">Model</h2>
                  <button
                    type="button"
                    onClick={() => p.setModelSource(p.modelSource === "library" ? "upload" : "library")}
                    className="inline-flex items-center gap-1.5 text-[12px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden />
                    {p.modelSource === "library" ? "Upload local .keras" : "Use research library"}
                  </button>
                </div>

                {p.modelSource === "library" ? (
                  !p.inheritedCancelled && (p.wantedRun || p.wantedModel) && !p.selectedModel ? (
                    <InheritedArtifactStatus
                      loading={p.library == null && !p.libraryError}
                      error={p.libraryError || (p.library ? "The selected model could not be retrieved." : null)}
                      loadingText="Loading your trained model..."
                      onRetry={() => p.onRetryInherited?.()}
                      onChooseAnother={() => p.onCancelInherited?.()}
                    />
                  ) : (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#2E2E2E] bg-[#141414]/60 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-[13.5px] font-medium text-[#FAFAFA]">
                        {p.modelName || "No model selected"}
                      </p>
                      {modelMetaLine ? (
                        <p className="mt-0.5 truncate text-[12px] text-[#FAFAFA]/55">{modelMetaLine}</p>
                      ) : null}
                      {p.appliedSource ? (
                        <p className="mt-0.5 truncate text-[12px] text-[#FAFAFA]/55">
                          Informing backtest · {backtestTitle(p.appliedSource)}
                          {p.selectedEvidenceRow?.evaluationClassLabel
                            ? ` · ${p.selectedEvidenceRow.evaluationClassLabel}`
                            : ""}
                        </p>
                      ) : null}
                    </div>
                    <button
                      ref={pickerTriggerRef}
                      type="button"
                      onClick={() => setPickerOpen(true)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/20 bg-[#0D0D0D] px-3 py-1.5 text-[12.5px] font-medium text-[#FAFAFA] transition hover:border-white/40"
                    >
                      <FolderSearch className="h-3.5 w-3.5" aria-hidden />
                      {p.selectedModel ? "Change model" : "Select model"}
                    </button>
                  </div>
                  )
                ) : (
                  <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-dashed border-[#2E2E2E] bg-[#141414]/50 px-3.5 py-2.5">
                    <span className="truncate text-[13px] text-[#FAFAFA]/80">
                      {p.modelFile ? p.modelFile.name : "Choose local .keras or .h5 model file"}
                    </span>
                    <input
                      type="file"
                      accept=".keras,.h5"
                      className="sr-only"
                      onChange={(e) => p.setModelFile(e.target.files?.[0] ?? null)}
                    />
                    <span className="shrink-0 rounded-md border border-[#2E2E2E] px-2.5 py-1 text-[12px] text-[#FAFAFA]/80">
                      Browse
                    </span>
                  </label>
                )}

                {p.libraryError ? <p className="text-[12px] text-[#FCA5A5]">{p.libraryError}</p> : null}

                {p.policyCompatError ? (
                  <div className="rounded-lg border border-[#FCA5A5]/35 bg-[#FCA5A5]/[0.06] px-3 py-2.5 text-[12.5px] text-[#FCA5A5]">
                    <p>{p.policyCompatError}</p>
                    {p.onRetryPolicyCompat ? (
                      <button
                        type="button"
                        onClick={p.onRetryPolicyCompat}
                        className="mt-2 rounded-md border border-white/25 bg-[#0D0D0D] px-2.5 py-1 text-[12px] text-[#FAFAFA] hover:border-white/45"
                      >
                        Retry compatibility
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {/* Surface inline compatibility mismatch ONLY when an actual conflict exists */}
                {p.policyCompat?.unsupported_features?.length ? (
                  <div className="rounded-lg border border-[#FCD34D]/35 bg-[#FCD34D]/[0.06] px-3 py-2.5 text-[12.5px] text-[#FCD34D]">
                    <p className="font-medium">Unsupported informing-backtest policies</p>
                    <ul className="mt-1 space-y-0.5">
                      {p.policyCompat.unsupported_features.map((feat) => (
                        <li key={feat}>{feat}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {p.policyAssessment.selectedBacktestParity === "incompatible" ||
                p.policyCompat?.requires_acknowledgement ? (
                  <div className="rounded-lg border border-[#FCD34D]/35 bg-[#FCD34D]/[0.06] px-3 py-2.5 text-[12.5px] text-[#FCD34D]">
                    <p className="font-medium">
                      {p.policyAssessment.selectedBacktestParity === "incompatible"
                        ? p.policyAssessment.parityHeadline
                        : "This deployment differs from the informing backtest. Parity is not claimed."}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      {p.policyCompat?.available && Object.keys(p.policyCompat.inheritable_params).length > 0 ? (
                        <button
                          type="button"
                          onClick={p.onAdoptBacktestParams}
                          className="rounded-md border border-white/25 bg-[#0D0D0D] px-2.5 py-1 text-[12px] text-[#FAFAFA] hover:border-white/45"
                        >
                          Match backtest parameters
                        </button>
                      ) : null}
                      {!p.policyCompat?.blocks_deployment ? (
                        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[#FAFAFA]/90">
                          <input
                            type="checkbox"
                            checked={p.acknowledgePolicyMismatch}
                            onChange={(e) => p.setAcknowledgePolicyMismatch(e.target.checked)}
                            className="h-3.5 w-3.5 accent-[#FAFAFA]"
                          />
                          Acknowledge deviation
                        </label>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </section>
              </NextRequiredTarget>

              {/* 2. INSTRUMENT & STRATEGY */}
              <NextRequiredTarget id="instrument">
              <section id="deploy-market" className={`${workspaceSurface} space-y-3.5 p-4`} data-tour="deploy-market">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[14px] font-semibold">Instrument &amp; strategy</h2>
                  {p.advice?.source &&
                  p.advice.threshold != null &&
                  !(p.appliedSource?.id === p.advice.source.id && !p.changeNote) ? (
                    <button
                      type="button"
                      onClick={() => {
                        p.setConfidenceThreshold(p.advice!.threshold!);
                        p.setBacktestId(p.advice!.source!.id);
                      }}
                      className="text-[12px] text-[#A6ECC8] underline underline-offset-2 hover:text-white"
                    >
                      Apply backtest threshold ({p.advice.threshold.toFixed(2)})
                    </button>
                  ) : null}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div data-help="deploy-symbol">
                    <label className={fieldLabel} htmlFor="deploy-symbol">
                      Instrument
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="deploy-symbol"
                        value={p.symbol}
                        placeholder="e.g. QQQ"
                        onChange={(e) => p.setSymbol(e.target.value.toUpperCase())}
                        aria-label="Symbol"
                        className={`${fieldClass} font-digits flex-1`}
                      />
                      <button
                        type="button"
                        onClick={p.onVerifyInstrument}
                        disabled={!p.symbol.trim() || p.checkingInstrument}
                        className="shrink-0 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2 text-[12px] font-medium text-[#FAFAFA]/80 transition hover:border-white/30 disabled:opacity-45"
                      >
                        {p.checkingInstrument ? "…" : "Verify"}
                      </button>
                    </div>
                    {p.preflight?.instrument && p.preflight.instrument.resolution_status !== "unchecked" ? (
                      <p
                        className={`mt-1 text-[11.5px] ${
                          p.preflight.instrument.resolution_status === "resolved"
                            ? "text-[#A6ECC8]"
                            : p.preflight.instrument.resolution_status === "unsupported_calendar"
                              ? "text-[#FCA5A5]"
                              : "text-[#FCD34D]"
                        }`}
                      >
                        {p.preflight.instrument.resolution_status === "resolved"
                          ? `${p.preflight.instrument.exchange_name ?? p.preflight.instrument.exchange_code}`
                          : p.preflight.instrument.note || "Exchange could not be verified."}
                      </p>
                    ) : null}
                  </div>

                  <div data-help="deploy-timeframe">
                    <span className={fieldLabel}>Timeframe</span>
                    <SegmentedControl
                      value={p.timeframe}
                      options={TIMEFRAMES.map((t) => [t.value, t.label] as const)}
                      onChange={p.setTimeframe}
                      ariaLabel="Bar size"
                    />
                  </div>
                </div>

                {/* Only request missing chart lookback inline when provenance is absent */}
                {hasModel && p.chartSpanSource === "missing" ? (
                  <div className="rounded-lg border border-[#FCD34D]/35 bg-[#FCD34D]/[0.05] p-3">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="text-[12px] font-medium text-[#FCD34D]">Chart history required</span>
                      <WorkspaceInfo label="Chart history lookback">
                        This model did not record its training chart lookback. Specify the window length used during training.
                      </WorkspaceInfo>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        min="1"
                        max="520"
                        step="1"
                        placeholder="6"
                        value={p.chartSpanCount}
                        onChange={(e) => p.setChartSpanCount(e.target.value)}
                        aria-label="Chart history count"
                        className={`${fieldClass} font-digits w-24`}
                      />
                      <select
                        value={p.chartSpanUnit}
                        onChange={(e) => p.setChartSpanUnit(e.target.value)}
                        aria-label="Chart history unit"
                        className={`${fieldClass} flex-1`}
                      >
                        <option value="">Select unit…</option>
                        <option value="days">Days</option>
                        <option value="weeks">Weeks</option>
                        <option value="months">Months</option>
                        <option value="years">Years</option>
                      </select>
                    </div>
                  </div>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-3">
                  <label>
                    <span className={fieldLabel}>Take profit (%)</span>
                    <input
                      type="number"
                      required
                      min="0.01"
                      step="0.01"
                      value={p.tpPct}
                      onChange={(e) => p.setTpPct(e.target.value)}
                      className={fieldClass}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>Stop loss (%)</span>
                    <input
                      type="number"
                      required
                      min="0.01"
                      step="0.01"
                      value={p.slPct}
                      onChange={(e) => p.setSlPct(e.target.value)}
                      className={fieldClass}
                    />
                  </label>
                  <label data-help="deploy-horizon">
                    <span className={fieldLabel}>Max hold (bars)</span>
                    <input
                      type="number"
                      min="1"
                      value={p.horizonDays}
                      onChange={(e) => p.setHorizonDays(e.target.value)}
                      className={fieldClass}
                    />
                  </label>
                </div>

                {warnings.length > 0 ? (
                  <div className="rounded-lg border border-[#FCD34D]/30 bg-[#FCD34D]/[0.05] px-3 py-2 text-[12px] text-[#FCD34D]">
                    {warnings.map((w) => (
                      <p key={w.label}>
                        <strong>{w.label}:</strong> {w.detail}
                      </p>
                    ))}
                  </div>
                ) : null}
              </section>
              </NextRequiredTarget>

              {/* 3. CAPITAL & BOT NAME */}
              <NextRequiredTarget id="wallet">
              <section id="deploy-capital" className={`${workspaceSurface} space-y-3 p-4`} data-help="deploy-capital">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[14px] font-semibold">Capital &amp; identity</h2>
                  <div className="flex items-center gap-2 text-[12px]">
                    <span className="text-[#FAFAFA]/60">
                      Available:{" "}
                      <strong className="font-digits tabular-nums text-[#FAFAFA]">
                        {ws === "ready" ? `${ccy} ${money(p.deployAvailable ?? 0)}` : ws === "uninitialized" ? `${ccy} 0 (unfunded)` : "—"}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setFundErr(null);
                        setFundingOpen((v) => !v);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[#2E2E2E] bg-[#141414] px-2 py-0.5 text-[11.5px] font-medium text-[#FAFAFA]/85 hover:border-white/30"
                    >
                      <Plus className="h-3 w-3" aria-hidden />
                      Add virtual funds
                    </button>
                  </div>
                </div>

                {fundingOpen ? (
                  <div className="rounded-lg border border-white/15 bg-[#141414] p-3 text-[12.5px]">
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="flex-1 min-w-[10rem]">
                        <span className={fieldLabel}>Add virtual {ccy} funds</span>
                        <input
                          type="number"
                          min="1"
                          step="any"
                          value={fundAmount}
                          onChange={(e) => setFundAmount(e.target.value)}
                          className={fieldClass}
                        />
                      </label>
                      <button
                        type="button"
                        disabled={fundBusy}
                        onClick={() => void handleInlineFund()}
                        className="h-10 rounded-lg bg-[#FAFAFA] px-3.5 text-[12.5px] font-semibold text-black disabled:opacity-50"
                      >
                        {fundBusy ? "Adding…" : "Add funds"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setFundingOpen(false)}
                        className="h-10 rounded-lg border border-[#2E2E2E] px-3 text-[12.5px] text-[#FAFAFA]/70"
                      >
                        Cancel
                      </button>
                    </div>
                    {fundErr ? <p className="mt-1.5 text-[12px] text-[#FCA5A5]">{fundErr}</p> : null}
                  </div>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-2">
                  <label>
                    <span className={fieldLabel}>Allocated capital ({ccy})</span>
                    <input
                      type="number"
                      min="1"
                      step="any"
                      value={p.startingCapital}
                      onChange={(e) => p.setStartingCapital(e.target.value)}
                      className={fieldClass}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>Bot name</span>
                    <input
                      value={p.name}
                      onChange={(e) => p.setName(e.target.value)}
                      className={fieldClass}
                      placeholder={p.symbol ? `${p.symbol} ${bar.label}` : "Optional"}
                    />
                  </label>
                </div>

                {ws === "ready" && rem != null ? (
                  <p className={`text-[12px] ${insufficientWallet ? "text-[#FCA5A5]" : "text-[#FAFAFA]/55"}`}>
                    Projected wallet balance after deployment:{" "}
                    <strong className={`font-digits tabular-nums ${insufficientWallet ? "text-[#FCA5A5]" : "text-[#A6ECC8]"}`}>
                      {insufficientWallet ? `−${ccy} ${money(Math.abs(rem))}` : `${ccy} ${money(rem)}`}
                    </strong>
                  </p>
                ) : ws === "unavailable" ? (
                  <p className="text-[12px] text-[#FCA5A5]">
                    Paper wallet temporarily unavailable.{" "}
                    {p.onRefreshWallet ? (
                      <button type="button" onClick={p.onRefreshWallet} className="underline">
                        Retry
                      </button>
                    ) : null}
                  </p>
                ) : null}
              </section>
              </NextRequiredTarget>

              {/* 4. ADVANCED SETTINGS (Collapsed by default — closing preserves all edits!) */}
              <section className={`${workspaceSurface} overflow-hidden`}>
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-[13.5px] font-medium text-[#FAFAFA]/85 transition hover:text-[#FAFAFA]"
                >
                  <span className="inline-flex items-center gap-2">
                    {advancedOpen ? <ChevronDown className="h-4 w-4 text-[#FAFAFA]/55" /> : <ChevronRight className="h-4 w-4 text-[#FAFAFA]/55" />}
                    Advanced settings
                  </span>
                  <span className="text-[12px] font-normal text-[#FAFAFA]/45">
                    Costs, threshold, sizing, position policy, schedule
                  </span>
                </button>

                {advancedOpen ? (
                  <div className="space-y-4 border-t border-[#2E2E2E] px-4 py-4">
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <label className={fieldLabel} htmlFor="deploy-threshold">
                            Signal threshold override
                          </label>
                          <WorkspaceInfo label="Confidence threshold">
                            BUY signal triggers when the model score meets or exceeds this threshold. The score is not a calibrated probability. Leave the inherited model or backtest value unless you intend an override.
                          </WorkspaceInfo>
                        </div>
                        <span className="font-digits text-[15px] font-semibold tabular-nums text-[#FAFAFA]">
                          {p.confidenceThreshold.toFixed(2)}
                        </span>
                      </div>
                      <input
                        id="deploy-threshold"
                        type="range"
                        min={Math.min(0.4, p.advice?.threshold ?? 0.4)}
                        max={Math.max(0.9, p.advice?.threshold ?? 0.9)}
                        step={0.01}
                        value={p.confidenceThreshold}
                        onChange={(e) => p.setConfidenceThreshold(Number(e.target.value))}
                        aria-label="Confidence threshold"
                        className="w-full accent-[#FAFAFA]"
                      />
                    </div>
                    <label>
                      <span className={fieldLabel}>Position size (%)</span>
                      <input
                        type="number"
                        step="0.1"
                        value={p.positionSizePct}
                        onChange={(e) => p.setPositionSizePct(e.target.value)}
                        className={fieldClass}
                      />
                    </label>
                    {/* Costs */}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label>
                        <span className={fieldLabel}>Commission (% per side)</span>
                        <input
                          type="number"
                          step="0.01"
                          value={p.commissionPct}
                          onChange={(e) => p.setCommissionPct(e.target.value)}
                          className={fieldClass}
                        />
                      </label>
                      <label>
                        <span className={fieldLabel}>Slippage (% per side)</span>
                        <input
                          type="number"
                          step="0.01"
                          value={p.slippagePct}
                          onChange={(e) => p.setSlippagePct(e.target.value)}
                          className={fieldClass}
                        />
                      </label>
                    </div>

                    {/* Position policy */}
                    <div className="space-y-3 border-t border-white/[0.06] pt-3">
                      <div className="flex items-center gap-1.5">
                        <span className={fieldLabel}>Position policy</span>
                        <WorkspaceInfo label="Position policy">
                          Single position holds at most one active lot. Multiple positions opens independent lots per qualifying signal up to concurrency and exposure caps.
                        </WorkspaceInfo>
                      </div>
                      <SegmentedControl
                        value={p.positionPolicy}
                        options={[
                          ["single_position_per_symbol", "Single position"] as const,
                          ["multiple_positions_per_symbol", "Multiple positions"] as const,
                        ]}
                        onChange={p.setPositionPolicy}
                        ariaLabel="Position management policy"
                      />
                      {p.positionPolicy === "multiple_positions_per_symbol" ? (
                        <div className="grid gap-3 sm:grid-cols-3">
                          <label>
                            <span className={fieldLabel}>Max simultaneous</span>
                            <input
                              type="number"
                              min="1"
                              max="500"
                              value={p.maxConcurrentPositions}
                              onChange={(e) => p.setMaxConcurrentPositions(e.target.value)}
                              className={fieldClass}
                            />
                          </label>
                          <label>
                            <span className={fieldLabel}>Max exposure (%)</span>
                            <input
                              type="number"
                              min="1"
                              max="100"
                              step="any"
                              value={p.maxGrossExposurePct}
                              onChange={(e) => p.setMaxGrossExposurePct(e.target.value)}
                              className={fieldClass}
                            />
                          </label>
                          <label>
                            <span className={fieldLabel}>Max per asset</span>
                            <input
                              type="number"
                              min="1"
                              max="500"
                              placeholder="Same as max"
                              value={p.maxPositionsPerSymbol}
                              onChange={(e) => p.setMaxPositionsPerSymbol(e.target.value)}
                              className={fieldClass}
                            />
                          </label>
                        </div>
                      ) : null}
                    </div>

                    {/* Schedule & Duration */}
                    <div id="deploy-schedule" className="space-y-3 border-t border-white/[0.06] pt-3">
                      <div className="grid gap-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
                        <label>
                          <span className={fieldLabel}>Evaluation time</span>
                          <input
                            type="time"
                            required
                            value={p.runTime}
                            onChange={(e) => p.setRunTime(e.target.value)}
                            className={`${fieldClass} font-digits`}
                          />
                        </label>
                        <label>
                          <span className={fieldLabel}>Timezone</span>
                          <select
                            value={p.timezone}
                            onChange={(e) => p.setTimezone(e.target.value)}
                            aria-label="Timezone"
                            className={fieldClass}
                          >
                            {(IANA_TIMEZONES.includes(p.timezone) ? IANA_TIMEZONES : [p.timezone, ...IANA_TIMEZONES]).map((tz) => (
                              <option key={tz} value={tz}>
                                {tz.replace(/_/g, " ")}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <OptionCard
                          type="radio"
                          name="runtime"
                          checked={p.runUntilPaused}
                          onChange={() => p.setRunUntilPaused(true)}
                          title="Run until paused"
                          detail="Evaluates scheduled bars until paused or closed."
                        />
                        <OptionCard
                          type="radio"
                          name="runtime"
                          checked={!p.runUntilPaused}
                          onChange={() => p.setRunUntilPaused(false)}
                          title="Fixed duration"
                          detail="Automatically expires after N calendar days."
                        />
                      </div>
                      {!p.runUntilPaused ? (
                        <label className="block max-w-[11rem]">
                          <span className={fieldLabel}>Duration (days)</span>
                          <input
                            type="number"
                            min="1"
                            value={p.runtimeDays}
                            onChange={(e) => p.setRuntimeDays(e.target.value)}
                            className={fieldClass}
                            placeholder="30"
                          />
                        </label>
                      ) : null}
                    </div>

                    {/* Chart input & Historical backtest reference */}
                    <div className="space-y-3 border-t border-white/[0.06] pt-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <span className={fieldLabel}>Chart type</span>
                          <SegmentedControl
                            value={p.chartType}
                            options={[
                              ["candlestick", "Candlestick"] as const,
                              ["line", "Line"] as const,
                            ]}
                            onChange={p.setChartType}
                            ariaLabel="Chart type"
                          />
                        </div>
                        <div>
                          <span className={fieldLabel}>Image size</span>
                          <SegmentedControl
                            value={String(p.imgSize)}
                            options={([128, 224, 256, 512] as const).map((n) => [String(n), `${n}`] as const)}
                            onChange={(v) => p.setImgSize(Number(v))}
                            ariaLabel="Image size"
                          />
                        </div>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <span className={fieldLabel}>Chart history lookback</span>
                          <div className="flex gap-2">
                            <input
                              type="number"
                              min="1"
                              max="520"
                              step="1"
                              placeholder="e.g. 6"
                              value={p.chartSpanCount}
                              onChange={(e) => p.setChartSpanCount(e.target.value)}
                              aria-label="Chart history count"
                              className={`${fieldClass} font-digits w-20`}
                            />
                            <select
                              value={p.chartSpanUnit}
                              onChange={(e) => p.setChartSpanUnit(e.target.value)}
                              aria-label="Chart history unit"
                              className={`${fieldClass} flex-1`}
                            >
                              <option value="">Unit…</option>
                              <option value="days">Days</option>
                              <option value="weeks">Weeks</option>
                              <option value="months">Months</option>
                              <option value="years">Years</option>
                            </select>
                          </div>
                        </div>

                        {(p.modelBacktests ?? []).length > 0 ? (
                          <label>
                            <span className={fieldLabel}>Reference backtest</span>
                            <select
                              value={p.backtestId}
                              onChange={(e) => p.setBacktestId(e.target.value)}
                              className={fieldClass}
                            >
                              <option value="">None</option>
                              {(p.modelBacktests ?? []).map((bt) => (
                                <option key={bt.id} value={bt.id}>
                                  {backtestTitle(bt)}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : null}
                      </div>
                    </div>

                    {/* Notifications (account-default inheritance) */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[12.5px]">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-[#FAFAFA]/85">Notifications</span>
                        <WorkspaceInfo label="Bot notifications">
                          New bots inherit your account notification defaults. Per-bot overrides can be configured in
                          Bot Monitor after deployment.
                        </WorkspaceInfo>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-[#FAFAFA]/55">Account defaults</span>
                        <Link
                          to="/account?tab=preferences#notifications"
                          className="text-[#FAFAFA]/80 underline underline-offset-2 hover:text-[#FAFAFA]"
                        >
                          Manage
                        </Link>
                      </div>
                    </div>
                  </div>
                ) : null}
              </section>
            </div>
          }
          overview={
            <section className={`${workspaceSurface} space-y-3 p-4`}>
              <h2 className="text-[13.5px] font-semibold text-[#FAFAFA]">Deployment summary</h2>
              <dl className="space-y-2 text-[12.5px]">
                <SummaryRow k="Model" v={p.modelName || "—"} />
                <SummaryRow
                  k="Informing backtest"
                  v={
                    p.appliedSource
                      ? `${backtestTitle(p.appliedSource)}${p.selectedEvidenceRow?.evaluationClassLabel ? ` · ${p.selectedEvidenceRow.evaluationClassLabel}` : ""}`
                      : "None selected"
                  }
                />
                <SummaryRow k="Instrument" v={p.symbol || "—"} />
                <SummaryRow k="Timeframe" v={`${bar.label} · ${chartHistorySummary}`} />
                <SummaryRow k="Signal threshold" v={p.confidenceThreshold.toFixed(2)} mono />
                <SummaryRow
                  k="Exits"
                  v={`TP ${p.tpPct || "—"}% / SL ${p.slPct || "—"}% / ${p.horizonDays || "—"} bars`}
                  mono
                />
                <SummaryRow k="Policy" v={policySummary} />
                <SummaryRow
                  k="Allocated capital"
                  v={Number.isFinite(capitalN) && capitalN > 0 ? `${ccy} ${money(capitalN)}` : "—"}
                  mono
                />
                <SummaryRow k="Position size" v={`${size.text}%`} mono />
                <SummaryRow k="Costs" v={`${commission.text}% comm. · ${slippage.text}% slip.`} mono />
                <SummaryRow k="Status" v={statusInfo.label} />
              </dl>
            </section>
          }
        />
      </form>
    </div>
    </NextRequiredProvider>
  );
}

function DeployRunActions({
  p,
  reviewRef,
  ccy,
  policySummary,
}: {
  p: DeployPilotProps;
  reviewRef: RefObject<HTMLDivElement | null>;
  ccy: string;
  policySummary: string;
}) {
  const compatibilityWarnings = p.checks.filter((c) => c.state === "warn");

  return (
    <div ref={reviewRef} className={`${workspaceSurface} space-y-3 px-4 py-3.5`} data-tour="deploy-run">
      {p.successBot ? <Success bot={p.successBot} onAnother={p.onDeployAnother} /> : null}
      {p.error ? <p className="text-[12.5px] text-[#FCA5A5]">{p.error}</p> : null}

      {p.successBot ? null : p.reviewing ? (
        <div className="space-y-3 rounded-xl border border-white/15 bg-[#080808] p-3.5">
          <h3 className="text-[13.5px] font-semibold text-[#FAFAFA]">Confirm paper deployment</h3>
          <dl className="space-y-1.5 text-[12px]">
            <SummaryRow k="Model" v={p.modelName || "—"} />
            <SummaryRow
              k="Informing backtest"
              v={
                p.appliedSource
                  ? `${backtestTitle(p.appliedSource)}${p.selectedEvidenceRow?.evaluationClassLabel ? ` · ${p.selectedEvidenceRow.evaluationClassLabel}` : ""}`
                  : "None selected"
              }
            />
            <SummaryRow k="Instrument" v={`${p.symbol} · ${TIMEFRAMES.find((t) => t.value === p.timeframe)?.label ?? p.timeframe}`} />
            <SummaryRow k="Strategy" v={`Score ≥ ${p.confidenceThreshold.toFixed(2)} · TP ${p.tpPct}% / SL ${p.slPct}% / ${p.horizonDays} bars`} mono />
            <SummaryRow k="Policy" v={policySummary} />
            <SummaryRow
              k="Virtual capital"
              v={`${ccy} ${Number(p.startingCapital || 10000).toLocaleString()} (${p.positionSizePct || "10"}% / lot)`}
              mono
            />
            <SummaryRow k="Costs" v={`${p.commissionPct || "0.1"}% comm. · ${p.slippagePct || "0.05"}% slip.`} mono />
            <SummaryRow k="Schedule" v={`${p.runTime} ${p.timezone.replace(/_/g, " ")}`} />
          </dl>

          {compatibilityWarnings.length > 0 ? (
            <div className="rounded-lg border border-[#FCD34D]/30 bg-[#FCD34D]/[0.06] px-2.5 py-2 text-[11.5px] text-[#FCD34D]">
              {compatibilityWarnings.map((w) => (
                <p key={w.label}>
                  <strong>{w.label}:</strong> {w.detail}
                </p>
              ))}
            </div>
          ) : null}

          {p.policyCompat?.unsupported_features?.length ? (
            <div className="rounded-lg border border-[#FCD34D]/30 bg-[#FCD34D]/[0.06] px-2.5 py-2 text-[11.5px] text-[#FCD34D]">
              {p.policyCompat.unsupported_features.map((feat) => (
                <p key={feat}>{feat}</p>
              ))}
            </div>
          ) : null}

          {p.appliedSource ? (
            <p className="text-[11.5px] leading-snug text-[#FAFAFA]/55">
              Historical backtest results are research evidence, not a forecast of future paper or live performance.
            </p>
          ) : null}

          <p className="text-[11.5px] text-[#FAFAFA]/55">
            Simulated paper trading only — no brokerage orders or real capital.{" "}
            <Link to="/risk-disclosure" className="underline underline-offset-2">
              Risk disclosure
            </Link>
          </p>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={p.onEdit}
              className="min-h-10 rounded-lg border border-[#2E2E2E] px-3 py-2 text-[12.5px] text-[#FAFAFA]/80 hover:border-white/30"
            >
              Back
            </button>
            <button
              type="button"
              data-help="deploy-run"
              onClick={p.onConfirm}
              disabled={p.isSubmitting}
              className="min-h-10 flex-1 rounded-full bg-[#FAFAFA] px-4 py-2 text-[13px] font-semibold text-black disabled:opacity-60"
            >
              {p.isSubmitting ? "Deploying…" : "Deploy paper bot"}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-[11.5px] leading-snug text-[#FAFAFA]/55">
            Paper trading only — virtual funds, no brokerage connection.{" "}
            <Link to="/risk-disclosure" className="underline underline-offset-2">
              Risk disclosure
            </Link>
          </p>
          <NextRequiredTarget id="cta">
          <button
            type="submit"
            data-help="deploy-run"
            disabled={p.isSubmitting || Boolean(p.blockReason)}
            className="min-h-11 w-full rounded-full bg-[#FAFAFA] px-4 py-2 text-[13.5px] font-semibold text-black transition hover:bg-white disabled:opacity-45"
          >
            Review deployment
          </button>
          </NextRequiredTarget>
        </div>
      )}
    </div>
  );
}

function SummaryRow({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-[#FAFAFA]/50">{k}</dt>
      <dd className={`min-w-0 truncate text-right text-[#FAFAFA]/90 ${mono ? "font-digits tabular-nums" : ""}`}>
        {v}
      </dd>
    </div>
  );
}

function Success({ bot, onAnother }: { bot: Bot; onAnother: () => void }) {
  return (
    <div className="space-y-2.5 rounded-xl border border-[#A6ECC8]/30 bg-[#A6ECC8]/[0.05] p-3.5">
      <p className="text-[13px] text-[#FAFAFA]">
        Paper bot <strong>{bot.name || bot.symbol}</strong> deployed.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onAnother}
          className="rounded-lg border border-[#2E2E2E] px-3 py-1.5 text-[12.5px] text-[#FAFAFA]/80 hover:border-white/30"
        >
          Deploy another
        </button>
        <Link
          to={`/tools/deploy/bots/${bot.id}`}
          className="rounded-full bg-[#FAFAFA] px-4 py-1.5 text-[12.5px] font-semibold text-black"
        >
          Open bot monitor
        </Link>
      </div>
    </div>
  );
}
