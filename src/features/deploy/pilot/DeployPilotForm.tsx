import { useEffect, useMemo, useRef, type FormEvent, type ReactNode, type RefObject } from "react";
import { ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import type { Bot, InternalModel, ReviewRun } from "@/lib/api";
import { lifecycleSuffix } from "@/lib/modelLifecycle";
import type { BacktestAdvice } from "@/features/deploy/backtestAdvice";
import { backtestTitle } from "@/features/deploy/backtestAdvice";
import { IANA_TIMEZONES, TIMEFRAMES, libraryKey, libraryLabel, type Check, type Timeframe } from "@/features/deploy/shared";
import { AllocationBar } from "@/features/workspace/evidence";
import { fieldClass, fieldLabel, KeyValueGrid, OptionCard, SegmentedControl, WarningNote } from "@/features/workspace/fields";
import { WorkspaceInfo } from "@/features/workspace/info";
import { ConfigColumns, configPageClass, workspaceSurface } from "@/features/workspace/layout";
import { ConfigSection } from "@/features/workspace/section";
import { DeployAssistance, deployContext } from "./deployAssistance";
import { useWorkflowPage } from "@/features/workflow/provider";
import { WorkflowCue } from "@/features/workflow/navigator";

const link = "text-[13px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]";
const selectClass = `${fieldClass} [&>option]:bg-[#141414]`;

export type DeployPilotProps = {
  wantedRun: string | null;
  wantedModel: string | null;
  modelSource: "library" | "upload";
  setModelSource: (v: "library" | "upload") => void;
  library: InternalModel[] | null;
  libraryError: string | null;
  selectedKey: string;
  setSelectedKey: (v: string) => void;
  selectedModel: InternalModel | null;
  backtests: ReviewRun[] | null;
  backtestId: string;
  setBacktestId: (v: string) => void;
  modelBacktests: ReviewRun[];
  name: string;
  setName: (v: string) => void;
  modelFile: File | null;
  setModelFile: (f: File | null) => void;
  symbol: string;
  setSymbol: (v: string) => void;
  timeframe: Timeframe;
  setTimeframe: (v: Timeframe) => void;
  imgSize: number;
  setImgSize: (n: number) => void;
  confidenceThreshold: number;
  setConfidenceThreshold: (n: number) => void;
  tpPct: string;
  setTpPct: (v: string) => void;
  slPct: string;
  setSlPct: (v: string) => void;
  horizonDays: string;
  setHorizonDays: (v: string) => void;
  startingCapital: string;
  setStartingCapital: (v: string) => void;
  positionSizePct: string;
  setPositionSizePct: (v: string) => void;
  commissionPct: string;
  setCommissionPct: (v: string) => void;
  slippagePct: string;
  setSlippagePct: (v: string) => void;
  deployAvailable: number | null;
  runTime: string;
  setRunTime: (v: string) => void;
  timezone: string;
  setTimezone: (v: string) => void;
  runUntilPaused: boolean;
  setRunUntilPaused: (v: boolean) => void;
  runtimeDays: string;
  setRuntimeDays: (v: string) => void;
  chartSpan: { unit: string; count: number } | null;
  checks: Check[];
  advice: BacktestAdvice | null;
  appliedSource: ReviewRun | null;
  changeNote: string | null;
  modelName: string | null;
  blockReason: string | null;
  error: string | null;
  reviewing: boolean;
  isSubmitting: boolean;
  successBot: Bot | null;
  onSubmit: (event: FormEvent) => void;
  onConfirm: () => void;
  onEdit: () => void;
  onDeployAnother: () => void;
};

function money(n: number): string {
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function sent(value: string, fallback: string): { text: string; fallback: boolean } {
  return value ? { text: value, fallback: false } : { text: fallback, fallback: true };
}

function Origin({ kind }: { kind: "model" | "changed" | "deployment" }) {
  const text = kind === "model" ? "Recorded on the model" : kind === "changed" ? "Changed from the model" : "Deployment setting";
  const color = kind === "model" ? "text-[#FAFAFA]/70" : kind === "changed" ? "text-[#FCD34D]" : "text-[#FAFAFA]/45";
  return <p className={`mt-1 text-[13px] ${color}`}>{text}</p>;
}

function recordedPct(fraction: number | null | undefined): number | null {
  return fraction && fraction > 0 ? +(fraction * 100).toFixed(2) : null;
}

function num(value: string): number {
  return parseFloat(value.replace(",", "."));
}

export function DeployPilotForm(props: DeployPilotProps) {
  const p = props;
  const deployReady = p.modelSource === "upload" ? Boolean(p.modelFile) : Boolean(p.selectedModel);
  useWorkflowPage({
    instrument: "deploy",
    formAsset: p.selectedModel
      ? {
          kind: p.selectedModel.kind === "trained" ? "run" : "model",
          id: p.selectedModel.kind === "trained" ? p.selectedModel.training_run_id || p.selectedModel.model_id : p.selectedModel.model_id,
        }
      : null,
    requirement: deployReady ? null : { label: "Select a trained model.", to: "/tools/trainer" },
    evidence: null,
  });
  const reviewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (p.reviewing) reviewRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [p.reviewing]);
  const bar = TIMEFRAMES.find((t) => t.value === p.timeframe) ?? TIMEFRAMES[0];
  const warnings = p.checks.filter((c) => c.state === "warn");
  const unrecorded = p.checks.length > 0 && p.checks.every((c) => c.state === "unknown");
  const capital = sent(p.startingCapital, "10000");
  const size = sent(p.positionSizePct, "10");
  const commission = sent(p.commissionPct, "0.1");
  const slippage = sent(p.slippagePct, "0.05");
  const capitalN = num(capital.text);
  const sizeN = num(size.text);
  const sized = Number.isFinite(capitalN) && capitalN > 0 && Number.isFinite(sizeN) && sizeN > 0 && sizeN <= 100 ? (capitalN * sizeN) / 100 : null;
  const backtestTo =
    p.selectedModel?.kind === "trained" && p.selectedModel.training_run_id
      ? `/tools/backtester?modelRunId=${encodeURIComponent(p.selectedModel.training_run_id)}`
      : `/tools/backtester?modelId=${encodeURIComponent(p.selectedModel?.model_id ?? "")}`;
  const adviceText =
    p.advice && p.advice.status !== "independent"
      ? p.advice.status === "none"
        ? "This model has no backtest yet. A paper bot would be its first test on unseen market data."
        : "Recorded backtests were not an independent test, so they cannot show an edge."
      : p.changeNote;

  const context = useMemo(
    () =>
      deployContext({
        title: p.name.trim() || p.modelName || p.symbol,
        blockReason: p.blockReason,
        checks: p.checks,
        advice: adviceText,
        onTarget: (id) => document.getElementById(id)?.scrollIntoView({ block: "center", behavior: "smooth" }),
      }),
    [adviceText, p.blockReason, p.checks, p.modelName, p.name, p.symbol],
  );

  const tpRecorded = recordedPct(p.selectedModel?.take_profit_fraction);
  const slRecorded = recordedPct(p.selectedModel?.stop_loss_fraction);
  const fieldOrigin = (recorded: number | string | null | undefined, current: string | number): "model" | "changed" | "deployment" => {
    if (p.modelSource !== "library" || recorded == null || recorded === "") return "deployment";
    return String(recorded) === String(current) ? "model" : "changed";
  };

  return (
    <div className={`cv-workspace ${configPageClass} font-sans text-[#FAFAFA]`}>
      <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-[#FAFAFA]/70">Nothing is created until you confirm, and confirmation does not run a prediction.</p>
        <Link to="/tools/deploy/fleet" className={link}>Fleet</Link>
      </div>
      <DeployAssistance context={context} />

      <form id="deploy-form" onSubmit={p.onSubmit} className="flex min-h-0 flex-1 flex-col">
        <ConfigColumns
          action={<DeployRunActions p={p} reviewRef={reviewRef} />}
          main={<div className="space-y-4">
          <ConfigSection
            id="deploy-model"
            index="01"
            title="Model and provenance"
            description="A library model or a .keras file. The recorded training settings stay attached to the model."
            tour="deploy-model"
            help="deploy-model"
            info={<WorkspaceInfo title="Provenance">Library selection stores the training run or model id, and the informing backtest when one is chosen. An upload is stored as a file, with no training record inferred.</WorkspaceInfo>}
          >
            <WorkflowCue active={!deployReady}>Select a trained model.</WorkflowCue>
            <div className="grid gap-2 sm:grid-cols-2">
              <OptionCard type="radio" name="model-source" checked={p.modelSource === "library"} onChange={() => p.setModelSource("library")} title="From library" detail="Uses a model already in your library." />
              <OptionCard type="radio" name="model-source" checked={p.modelSource === "upload"} onChange={() => p.setModelSource("upload")} title="Upload .keras" detail="A file, with no recorded training settings." />
            </div>
            {p.wantedRun || p.wantedModel ? (
              <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">
                {p.wantedRun ? `Opened from training run ${p.wantedRun}.` : `Opened from model ${p.wantedModel}.`}
                {p.modelSource === "library" && p.library && !p.selectedModel ? " That model is not in the library list." : ""}
              </p>
            ) : null}
            {p.modelSource === "upload" ? (
              <input
                type="file"
                accept=".keras"
                aria-label="Model file"
                onChange={(e) => p.setModelFile(e.target.files?.[0] || null)}
                className="w-full text-[13.5px] text-[#FAFAFA]/70 file:mr-4 file:rounded-lg file:border-0 file:bg-[#141414] file:px-4 file:py-2 file:text-[13px] file:text-[#FAFAFA]"
              />
            ) : p.libraryError ? (
              <WarningNote>{p.libraryError}</WarningNote>
            ) : !p.library ? (
              <p className="text-[13px] text-[#FAFAFA]/55">Loading model library…</p>
            ) : p.library.length === 0 ? (
              <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">
                No models in your library yet. Train one in the{" "}
                <Link to="/tools/trainer" className="text-[#FAFAFA] underline underline-offset-2">trainer</Link> or switch to upload.
              </p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <label>
                  <span className={fieldLabel}>Model</span>
                  <select value={p.selectedKey} onChange={(e) => p.setSelectedKey(e.target.value)} aria-label="Library model" className={selectClass}>
                    {p.selectedKey && !p.selectedModel ? <option value={p.selectedKey}>Requested model not found in your library</option> : null}
                    {p.library.map((m) => (
                      <option key={libraryKey(m)} value={libraryKey(m)}>
                        {libraryLabel(m)} ({m.kind}){lifecycleSuffix(m)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className={fieldLabel}>Informing backtest</span>
                  <select value={p.backtestId} onChange={(e) => p.setBacktestId(e.target.value)} disabled={!p.modelBacktests.length} aria-label="Source backtest" className={`${selectClass} disabled:opacity-50`}>
                    <option value="">{p.backtests == null ? "Loading…" : p.modelBacktests.length ? "None" : "No completed backtests"}</option>
                    {p.modelBacktests.map((r) => {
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
                </label>
              </div>
            )}
            {p.advice && p.advice.status !== "independent" ? (
              <WarningNote>
                {p.advice.status === "none" ? "This model has no backtest yet. " : "This model has no independent backtest. "}
                You can still create a paper bot. It trades simulated money only.{" "}
                <Link to={backtestTo} className="underline underline-offset-2">Backtest this model first</Link>
              </WarningNote>
            ) : null}
            <label className="block max-w-sm">
              <span className={fieldLabel}>Bot name (optional)</span>
              <input value={p.name} onChange={(e) => p.setName(e.target.value)} className={fieldClass} placeholder="Momentum v3" />
              <Origin kind="deployment" />
            </label>
            {p.modelSource === "library" && p.selectedModel ? <RecordedModel model={p.selectedModel} span={p.chartSpan} /> : null}
            {p.modelSource === "upload" ? (
              <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">An uploaded file does not carry recorded training settings. Chart span is not sent.</p>
            ) : null}
          </ConfigSection>

          <ConfigSection
            id="deploy-market"
            index="02"
            title="Market and signal"
            description="The chart the model reads, and the score that becomes a BUY."
            tour="deploy-market"
            info={<WorkspaceInfo title="Score">The threshold compares the model’s label-1 output. A sigmoid head uses that unit. A two-class softmax uses column 1. Neither is a calibrated probability.</WorkspaceInfo>}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div data-help="deploy-symbol">
                <label className={fieldLabel} htmlFor="deploy-symbol">Symbol</label>
                <input id="deploy-symbol" value={p.symbol} onChange={(e) => p.setSymbol(e.target.value.toUpperCase())} aria-label="Symbol" className={`${fieldClass} font-digits`} />
                <Origin kind={symbolOrigin(p)} />
              </div>
              <div data-help="deploy-timeframe">
                <span className={fieldLabel}>Timeframe</span>
                <SegmentedControl value={p.timeframe} options={TIMEFRAMES.map((t) => [t.value, t.label] as const)} onChange={p.setTimeframe} ariaLabel="Bar size" />
                <Origin kind={fieldOrigin(p.selectedModel?.timeframe, p.timeframe)} />
              </div>
            </div>
            <div>
              <span className={fieldLabel}>Image size</span>
              <SegmentedControl
                value={String(p.imgSize)}
                options={([128, 224, 256, 512] as const).map((n) => [String(n), `${n} px`] as const)}
                onChange={(v) => p.setImgSize(Number(v))}
                ariaLabel="Image size"
              />
              <Origin kind={fieldOrigin(p.selectedModel?.image_dimension, p.imgSize)} />
            </div>
            <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">{spanSentence(p)}</p>
            {warnings.length ? (
              <ul className="space-y-1 text-[13px] leading-relaxed text-[#FCD34D]">
                {warnings.map((c) => (
                  <li key={c.label}>
                    {c.detail}
                    {c.label === "Image size" && p.selectedModel?.image_dimension && [128, 224, 256, 512].includes(p.selectedModel.image_dimension) ? (
                      <button type="button" className="ml-2 underline underline-offset-2" onClick={() => p.setImgSize(p.selectedModel!.image_dimension!)}>
                        Use {p.selectedModel.image_dimension}px
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : unrecorded ? (
              <p className="text-[13px] text-[#FAFAFA]/55">This model has no recorded training settings, so they cannot be checked against these.</p>
            ) : null}
            <div>
              <div className="mb-1.5 flex items-baseline justify-between">
                <label className={fieldLabel} htmlFor="deploy-threshold">Confidence threshold</label>
                <span className="font-digits text-[22px] tabular-nums text-[#FAFAFA]">{p.confidenceThreshold.toFixed(2)}</span>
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
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#FAFAFA]/70">
                BUY when the label-1 output is at least {p.confidenceThreshold.toFixed(2)}. Otherwise no new position. This output is not a calibrated probability.
              </p>
              <Origin kind="deployment" />
            </div>
            {p.advice?.source && p.advice.threshold != null && !(p.appliedSource?.id === p.advice.source.id && !p.changeNote) ? (
              <div className={`${workspaceSurface} px-4 py-3 text-[13px] leading-relaxed text-[#FAFAFA]/75`}>
                <p>
                  Backtest <span className="text-[#FAFAFA]">{backtestTitle(p.advice.source)}</span> used {p.advice.threshold.toFixed(2)}
                  {p.advice.thresholdLocked ? ", chosen on validation data and locked before the test period." : ", fixed by hand for that run."}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    p.setConfidenceThreshold(p.advice!.threshold!);
                    p.setBacktestId(p.advice!.source!.id);
                  }}
                  className="mt-2 rounded-lg border border-[#2E2E2E] px-3 py-1.5 text-[13px] text-[#FAFAFA] hover:border-[#FAFAFA]/40"
                >
                  Use {p.advice.threshold.toFixed(2)} from this backtest
                </button>
              </div>
            ) : null}
            {p.changeNote ? <WarningNote>{p.changeNote}</WarningNote> : null}
            {p.appliedSource && !p.changeNote ? (
              <p className="text-[13px] text-[#FAFAFA]/55">Matches the threshold of backtest {backtestTitle(p.appliedSource)}. You can still change it.</p>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-3">
              <label>
                <span className={fieldLabel}>Take profit %</span>
                <input type="number" required min="0.01" step="0.01" value={p.tpPct} onChange={(e) => p.setTpPct(e.target.value)} className={fieldClass} />
                <Origin kind={fieldOrigin(tpRecorded, num(p.tpPct))} />
              </label>
              <label>
                <span className={fieldLabel}>Stop loss %</span>
                <input type="number" required min="0.01" step="0.01" value={p.slPct} onChange={(e) => p.setSlPct(e.target.value)} className={fieldClass} />
                <Origin kind={fieldOrigin(slRecorded, num(p.slPct))} />
              </label>
              <label data-help="deploy-horizon">
                <span className={fieldLabel}>Horizon (bars)</span>
                <input type="number" min="1" value={p.horizonDays} onChange={(e) => p.setHorizonDays(e.target.value)} className={fieldClass} />
                <Origin kind={fieldOrigin(p.selectedModel?.horizon_bars, p.horizonDays.trim())} />
              </label>
            </div>
          </ConfigSection>

          <ConfigSection
            id="deploy-capital"
            index="03"
            title="Capital and execution"
            description="Simulated capital, one long position, and the costs applied at the fill."
            help="deploy-capital"
            info={<WorkspaceInfo title="Paper wallet">Available capital is the paper wallet stored in this browser, minus starting capital already assigned to non-archived bots. It is not a broker balance.</WorkspaceInfo>}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <label>
                <span className={fieldLabel}>Starting paper capital ($)</span>
                <input type="number" min="1" step="any" value={p.startingCapital} onChange={(e) => p.setStartingCapital(e.target.value)} className={fieldClass} />
                {capital.fallback ? <p className="mt-1 text-[13px] text-[#FAFAFA]/55">Empty is sent as 10000.</p> : <Origin kind="deployment" />}
              </label>
              <label>
                <span className={fieldLabel}>Position size %</span>
                <input type="number" step="0.1" value={p.positionSizePct} onChange={(e) => p.setPositionSizePct(e.target.value)} className={fieldClass} />
                {size.fallback ? <p className="mt-1 text-[13px] text-[#FAFAFA]/55">Empty is sent as 10.</p> : <Origin kind="deployment" />}
              </label>
              <label>
                <span className={fieldLabel}>Commission %</span>
                <input type="number" step="0.01" value={p.commissionPct} onChange={(e) => p.setCommissionPct(e.target.value)} className={fieldClass} />
                {commission.fallback ? <p className="mt-1 text-[13px] text-[#FAFAFA]/55">Empty is sent as 0.1.</p> : <Origin kind="deployment" />}
              </label>
              <label>
                <span className={fieldLabel}>Slippage %</span>
                <input type="number" step="0.01" value={p.slippagePct} onChange={(e) => p.setSlippagePct(e.target.value)} className={fieldClass} />
                {slippage.fallback ? <p className="mt-1 text-[13px] text-[#FAFAFA]/55">Empty is sent as 0.05.</p> : <Origin kind="deployment" />}
              </label>
            </div>
            {p.deployAvailable != null ? (
              <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">
                Paper wallet available: <span className="font-digits tabular-nums text-[#FAFAFA]">${money(p.deployAvailable)}</span>. This is not a broker balance.{" "}
                <Link to="/dashboard/portfolio" className="underline underline-offset-2">My Portfolio</Link>
              </p>
            ) : (
              <p className="text-[13px] leading-relaxed text-[#FAFAFA]/55">The paper wallet has not loaded, so this review does not apply that limit.</p>
            )}
          </ConfigSection>

          <ConfigSection
            id="deploy-schedule"
            index="04"
            title="Execution schedule"
            description="One daily clock time. A run exists only when both execution flags are on."
            info={<WorkspaceInfo title="Flags">Creation does not check LIVE_DEPLOY_ENABLED. Scheduled runs and Run now do, and they also require SCHEDULED_BOTS_ENABLED. Both default on outside the cloud profile and off in the cloud profile. This page does not read the live values.</WorkspaceInfo>}
          >
            <div className="grid gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <label>
                <span className={fieldLabel}>Daily run time</span>
                <input type="time" required value={p.runTime} onChange={(e) => p.setRunTime(e.target.value)} className={`${fieldClass} font-digits`} />
              </label>
              <label>
                <span className={fieldLabel}>Timezone</span>
                <select value={p.timezone} onChange={(e) => p.setTimezone(e.target.value)} aria-label="Timezone" className={selectClass}>
                  {IANA_TIMEZONES.map((tz) => (
                    <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <OptionCard type="radio" name="runtime" checked={p.runUntilPaused} onChange={() => p.setRunUntilPaused(true)} title="Run until paused" detail="No runtime cap is sent." />
              <OptionCard type="radio" name="runtime" checked={!p.runUntilPaused} onChange={() => p.setRunUntilPaused(false)} title="Runtime-day cap" detail="Uses the existing day-count field." />
            </div>
            {!p.runUntilPaused ? (
              <label className="block max-w-[12rem]">
                <span className={fieldLabel}>Runtime days</span>
                <input type="number" min="1" value={p.runtimeDays} onChange={(e) => p.setRuntimeDays(e.target.value)} className={fieldClass} placeholder="30" />
                {!p.runtimeDays ? <p className="mt-1 text-[13px] text-[#FAFAFA]/55">Empty sends no cap, so the bot runs until paused or closed.</p> : null}
              </label>
            ) : null}
            <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">
              Each run reads the latest completed {bar.bar}. Days without a new bar record nothing. Creating the bot does not execute that run.
            </p>
          </ConfigSection>
        </div>}
          overview={<div className="space-y-3">
          <Panel title="Selected model">
            <p className="font-digits text-[22px] leading-tight text-[#FAFAFA]">{p.modelName ?? "None selected"}</p>
            <p className="mt-1 text-[13px] leading-relaxed text-[#FAFAFA]/70">
              {p.modelSource === "library"
                ? p.selectedModel
                  ? p.selectedModel.kind === "trained"
                    ? "Trained in Convolve. Deployment settings below can differ from the recorded model settings."
                    : "Uploaded library file. Only settings recorded on that file can be compared."
                  : "Choose a library model."
                : p.modelFile
                  ? "Direct .keras upload. No training settings are recorded on the file."
                  : "Choose a .keras file."}
            </p>
          </Panel>

          <Panel title="Configuration">
            <dl className="space-y-2.5">
              <Row k="Asset" v={`${p.symbol || "—"} · ${bar.label} bars · ${p.imgSize}px`} />
              <Row k="Chart span" v={p.chartSpan ? `${p.chartSpan.count} ${p.chartSpan.unit}, recorded on the model` : "Not recorded. The engine uses 6 months."} />
              <Row k="Signal" v={`Label-1 output ≥ ${p.confidenceThreshold.toFixed(2)}`} />
              <Row k="Exits" v={`TP +${p.tpPct || "—"}% · SL −${p.slPct || "—"}% · horizon ${p.horizonDays || "—"} bars`} />
              <Row k="Size" v={`${size.text}% of cash · one long position`} />
              <Row k="Costs" v={`${commission.text}% commission per side · ${slippage.text}% slippage`} />
              <Row k="Capital" v={`$${Number(capital.text || 0).toLocaleString()} simulated`} />
            </dl>
          </Panel>

          <Panel title="Capital allocation">
            {sized != null ? (
              <>
                <div className="mb-3 grid grid-cols-2 gap-3">
                  <div>
                    <p className="text-[13px] text-[#FAFAFA]/55">First position</p>
                    <p className="font-digits text-[22px] tabular-nums text-[#FAFAFA]">${money(sized)}</p>
                  </div>
                  <div>
                    <p className="text-[13px] text-[#FAFAFA]/55">Cash at start</p>
                    <p className="font-digits text-[22px] tabular-nums text-[#FAFAFA]">${money(capitalN - sized)}</p>
                  </div>
                </div>
                <AllocationBar left={capitalN - sized} right={sized} leftLabel="Unallocated start" rightLabel="One position" />
                <p className="mt-2 text-[13px] leading-relaxed text-[#FAFAFA]/70">This split is the starting capital only. Each later fill uses {size.text}% of cash then. A second BUY is recorded and not traded.</p>
              </>
            ) : (
              <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">
                The bar uses the capital and position size that would be sent. It needs positive capital and a position size in (0, 100%].
              </p>
            )}
          </Panel>

          <Panel title="Execution">
            <ol className="space-y-2">
              <Step n="1" title="Decision" body="Close of the latest completed bar." />
              <Step n="2" title="Score" body="BUY if the label-1 output meets the threshold." />
              <Step n="3" title="Next open" body={`Fill once that bar has completed, at open × (1 + ${slippage.text}% slippage).`} />
              <Step n="4" title="Hold" body="Take-profit and stop from the entry open. The stop wins if both touch one bar." />
              <Step n="5" title="Exit" body={`Horizon close, or a target, at price × (1 − ${slippage.text}% slippage). Commission on both sides.`} />
            </ol>
          </Panel>

          <Panel title="Schedule">
            <p className="font-digits text-[22px] leading-tight text-[#FAFAFA]">{p.runTime || "—"}</p>
            <p className="mt-1 text-[13px] leading-relaxed text-[#FAFAFA]/70">
              Every day at {p.runTime || "—"} {p.timezone.replace(/_/g, " ")}, on the latest completed {bar.bar}.{" "}
              {p.runUntilPaused || !p.runtimeDays ? "Until paused or closed." : `${p.runtimeDays} days.`}
            </p>
            <p className="mt-2 text-[13px] leading-relaxed text-[#FAFAFA]/55">
              Scheduled execution and Run now require both execution flags. This page does not know whether they are on.
            </p>
          </Panel>

          <Panel title="Readiness">
            {p.blockReason ? <p className="text-[13px] leading-relaxed text-[#FCA5A5]">{p.blockReason}</p> : <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">The checks that block review are clear.</p>}
            {p.checks.length ? (
              <ul className="mt-2 space-y-1">
                {p.checks.map((c) => (
                  <li key={c.label} className={`text-[13px] leading-snug ${c.state === "warn" ? "text-[#FCD34D]" : c.state === "ok" ? "text-[#FAFAFA]/80" : "text-[#FAFAFA]/45"}`}>
                    {c.label}: {c.detail}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-[13px] text-[#FAFAFA]/55">No library model is selected, so training settings are not compared.</p>
            )}
            <p className="mt-2 text-[13px] leading-relaxed text-[#FAFAFA]/55">No credit price is shown. The confirm step uses the existing credit gate, and the server defaults leave charging off.</p>
          </Panel>

        </div>}
        />
      </form>
    </div>
  );
}

function RecordedModel({ model, span }: { model: InternalModel; span: { unit: string; count: number } | null }) {
  const pct = (f: number | null | undefined) => (f && f > 0 ? `${+(f * 100).toFixed(2)}%` : "Not recorded");
  const rows: [string, ReactNode][] = [
    ["Source", model.kind === "trained" ? "Trained in Convolve" : "Uploaded file"],
    ["Id", model.training_run_id || model.model_id],
    ["Symbols", model.symbols || "Not recorded"],
    ["Bar size", model.timeframe || "Not recorded"],
    ["Image", model.image_dimension ? `${model.image_dimension}px` : "Not recorded"],
    ["Horizon", model.horizon_bars ? `${model.horizon_bars} bars` : "Not recorded"],
    ["Take profit", pct(model.take_profit_fraction)],
    ["Stop", pct(model.stop_loss_fraction)],
    ["Chart span", span ? `${span.count} ${span.unit}` : "Not recorded"],
  ];
  if (model.metrics?.val_accuracy != null) rows.push(["Validation accuracy", `${(model.metrics.val_accuracy * 100).toFixed(1)}%`]);
  if (model.metrics?.epochs_trained != null) rows.push(["Epochs", String(model.metrics.epochs_trained)]);
  return (
    <div>
      <p className="mb-2 text-[13px] font-medium text-[#FAFAFA]/70">Recorded model settings</p>
      <KeyValueGrid rows={rows} cols={3} />
    </div>
  );
}

function spanSentence(p: DeployPilotProps): string {
  if (p.chartSpan) return `Chart span recorded on the model: ${p.chartSpan.count} ${p.chartSpan.unit}. That span is sent with the bot.`;
  if (p.modelSource === "library") return "This model has no recorded chart span. The span is not sent, and chart_span_of uses six months. Those six months were not recorded on the model.";
  return "An upload has no recorded chart span. The span is not sent, and chart_span_of uses six months.";
}

function symbolOrigin(p: DeployPilotProps): "model" | "changed" | "deployment" {
  if (p.modelSource !== "library" || !p.selectedModel) return "deployment";
  const symbols = (p.selectedModel.symbols ?? "").toUpperCase().split(/[\s,;]+/).filter(Boolean);
  if (!symbols.length) return "deployment";
  return symbols.includes(p.symbol) ? "model" : "changed";
}

function DeployRunActions({
  p,
  reviewRef,
}: {
  p: DeployPilotProps;
  reviewRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div ref={reviewRef} className={`${workspaceSurface} px-4 py-4`} data-tour="deploy-run">
      <WarningNote>Execution is simulated. No order reaches a broker. <Link to="/risk-disclosure" className="underline underline-offset-2">Risk disclosure</Link></WarningNote>
      {p.successBot ? <Success bot={p.successBot} onAnother={p.onDeployAnother} /> : null}
      {p.error ? <p className="mt-3 text-[13px] leading-relaxed text-[#FCA5A5]">{p.error}</p> : null}
      {p.successBot ? null : p.reviewing ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={p.onEdit} className="min-h-11 rounded-lg border border-[#2E2E2E] px-4 py-2 text-[13px] text-[#FAFAFA]/80">Edit</button>
          <button type="button" data-help="deploy-run" onClick={p.onConfirm} disabled={p.isSubmitting} className="min-h-11 rounded-lg bg-[#FAFAFA] px-4 py-2 text-[13px] font-semibold text-black disabled:opacity-60">
            {p.isSubmitting ? "Creating…" : "Confirm and deploy"}
          </button>
        </div>
      ) : (
        <button type="submit" data-help="deploy-run" disabled={p.isSubmitting} className="mt-3 min-h-11 rounded-lg bg-[#FAFAFA] px-4 py-2 text-[13px] font-semibold text-black disabled:opacity-60">
          Review deployment
        </button>
      )}
    </div>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={`${workspaceSurface} px-4 py-3.5`}>
      <h2 className="mb-2 text-[13px] font-medium text-[#FAFAFA]">{title}</h2>
      {children}
    </section>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-[13px] text-[#FAFAFA]/45">{k}</dt>
      <dd className="text-[13px] leading-snug text-[#FAFAFA]/85">{v}</dd>
    </div>
  );
}

function Step({ n, title, body }: { n: string; title: string; body: string }) {
  return (
    <li className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-2">
      <span className="font-digits text-[13px] text-[#FAFAFA]/45">{n}</span>
      <span>
        <span className="text-[13px] font-medium text-[#FAFAFA]">{title}</span>
        <span className="mt-0.5 block text-[13px] leading-snug text-[#FAFAFA]/70">{body}</span>
      </span>
    </li>
  );
}

function Success({ bot, onAnother }: { bot: Bot; onAnother: () => void }) {
  return (
    <div className="mt-3 space-y-2">
      <p className="text-[13px] leading-relaxed text-[#FAFAFA]/85">
        {bot.name || bot.symbol} is created. The record does not mean a prediction has run.
        {bot.next_scheduled_run_iso ? ` Next scheduled slot: ${new Date(bot.next_scheduled_run_iso).toLocaleString()}. That slot executes only when scheduled execution is enabled.` : ""}
      </p>
      <p className="text-[13px] text-[#FAFAFA]/55">
        Provenance:{" "}
        {bot.provenance === "library"
          ? `library model ${bot.source_training_run_id || bot.source_model_id}${bot.source_backtest_run_id ? `, informed by backtest ${bot.source_backtest_run_id}` : ""}`
          : bot.provenance === "upload"
            ? "direct file upload"
            : "not recorded"}
        . <Link to="/tools/run-log?tab=lineage" className="underline underline-offset-2">View lineage</Link>
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onAnother} className="rounded-lg border border-[#2E2E2E] px-4 py-2 text-[13px] text-[#FAFAFA]/80">Deploy another</button>
        <Link to={`/tools/deploy/bots/${bot.id}`} className="rounded-lg bg-[#FAFAFA] px-4 py-2 text-[13px] font-semibold text-black">Monitor deployment</Link>
      </div>
    </div>
  );
}
