import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import SymbolBasket from "@/components/generator/SymbolBasket";
import GeneratorTimeline from "@/components/generator/GeneratorTimeline";
import { TIMESPAN_PRESETS } from "@/components/generator/timespanPresets";
import { DateIsoInput } from "@/components/forms/DateIsoInput";
import { NumericInput } from "@/components/forms/NumericInput";
import { RunCost, RunCostHint } from "@/components/RunCostHint";
import LabelRuleSimulator from "@/features/generator/LabelRuleSimulator";
import { useAdminAccess } from "@/features/admin/useIsAdmin";
import { FIELD_IDS, errorList, type FieldKey } from "@/features/generator/validation";
import { useGeneratorForm } from "@/features/generator/useGeneratorForm";
import { ConfigGroup, ConfigSection } from "@/features/workspace/section";
import { KeyValueGrid, OptionCard, SegmentedControl, WarningNote, fieldClass, fieldLabel } from "@/features/workspace/fields";
import { MetricStrip } from "@/features/workspace/metrics";
import { WorkspaceInfo } from "@/features/workspace/info";
import { ConfigColumns, configPageClass, workspaceSurface } from "@/features/workspace/layout";
import { NextRequiredProvider, NextRequiredTarget } from "@/features/workspace/nextRequired";
import { closeAssistance, configAssistance, GeneratorAssistance } from "./generatorAssistance";
import { DatasetPreviewPanel, FinalReviewDatasetSummary } from "./DatasetPreviewPanel";
import { resolveNaturalDistribution } from "../datasetPreview";
import { FindingCards } from "./FindingCards";
import { useConfigurationGuidance } from "@/features/workflow/guidance/controller";
import { useWorkflowPage } from "@/features/workflow/provider";
import { FixtureMonitor, usePreviewOffer, useTerminalPreview } from "@/features/workflow/guidance/preview";
import { WorkflowCue } from "@/features/workflow/navigator";
import { ExperimentSelector } from "@/features/review/components/ExperimentSelector";
import { ExperimentContextBar } from "@/features/research/laboratory";
import { OperationConflictNotice, SubmissionUncertainty } from "@/features/reliability";

const PILOT = "/tools/generator";
const link = "text-[13px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]";

function resultsPath(runId: string) {
  return `${PILOT}/runs/${encodeURIComponent(runId)}`;
}

function FieldNote({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="mt-1.5 text-[12.5px] text-[#FCA5A5]">{message}</p>;
}

function pct(fraction: number): string {
  if (!Number.isFinite(fraction)) return "—";
  return `${Number((fraction * 100).toFixed(2))}%`;
}

function GenerateActions({
  form,
  blocking,
}: {
  form: ReturnType<typeof useGeneratorForm>;
  blocking: { field: string; message: string }[];
}) {
  return (
    <>
      <div className="mb-3">
        <ExperimentSelector
          value={form.experimentFolderId}
          onChange={form.setExperimentFolderId}
          sourceRefs={
            form.transfer?.values.runId
              ? [{ kind: "run", asset_id: form.transfer.values.runId }]
              : undefined
          }
        />
      </div>
      <div className="mb-3 space-y-2 empty:hidden">
        <SubmissionUncertainty tool="training-chart-generator" resultsPath={resultsPath} />
        <OperationConflictNotice
          conflict={form.operationConflict}
          existingRunHref={form.operationConflict?.existingRunId ? resultsPath(form.operationConflict.existingRunId) : null}
          onRetryFresh={() => void form.handleGenerate(true)}
          onDismiss={form.clearOperationConflict}
          busy={form.starting}
        />
      </div>
      {form.reviewing ? (
        <FinalReviewDatasetSummary
          estimate={form.estimate}
          previewState={form.previewState}
          requestedTotal={form.requestedTotal}
          balanceMode={form.config.balanceMode}
          onEditSettings={() => form.setReviewing(false)}
        />
      ) : blocking.length ? (
        <p className="mb-2 text-[13px] text-[#FAFAFA]/55">{blocking.length === 1 ? "One field still needs a value." : `${blocking.length} fields still need a value.`}</p>
      ) : form.previewState.status === "ready" && form.estimate?.ok ? (
        <p className="mb-2 text-[13px] text-[#FAFAFA]/70">
          {form.estimate.fulfilled
            ? "The requested size fits the available history."
            : "The requested size does not fit. The preview above shows what these settings can write."}
        </p>
      ) : form.previewState.status === "unavailable" ? (
        <p className="mb-2 text-[13px] text-[#FAFAFA]/60">Preview unavailable. You can still review and generate using these settings.</p>
      ) : (
        <p className="mb-2 text-[13px] text-[#FAFAFA]/55">
          {form.estimateLoading ? "Evaluating market data…" : "Add a symbol to preview natural labels from market data."}
        </p>
      )}
      <div data-tour="gen-run">
        {form.reviewing ? (
          <button
            type="button"
            disabled={form.starting}
            onClick={() => void form.handleGenerate()}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-[#FAFAFA] px-4 py-2.5 text-[14px] font-semibold text-black disabled:opacity-50"
          >
            {form.starting ? "Starting…" : <>Generate dataset <RunCost tool="training-chart-generator" params={form.pricingParams} /></>}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              if (blocking.length) {
                form.revealErrors(form.errors);
                return;
              }
              form.setReviewing(true);
            }}
            className="min-h-11 w-full rounded-full bg-[#FAFAFA] px-4 py-2.5 text-[14px] font-semibold text-black"
          >
            Review dataset
          </button>
        )}
      </div>
      <RunCostHint tool="training-chart-generator" params={form.pricingParams} className="mt-2 text-center" />
    </>
  );
}

export function GeneratorPilot() {
  const form = useGeneratorForm(resultsPath);
  useWorkflowPage({
    instrument: "generate",
    formAsset: null,
    requirement: form.selectedSymbols.length ? null : { label: "Choose a market instrument." },
    evidence: null,
  });
  const labelingPct = (value: number) => (Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : "not set");
  const preview = usePreviewOffer("generator");
  const terminalPreview = useTerminalPreview("generator");
  useConfigurationGuidance(terminalPreview ?? preview ?? {
    active: !form.reviewing && !form.starting,
    items: form.selectedSymbols.length
      ? [
          {
            id: "generator.labeling",
            instrument: "generate",
            contextKey: `${form.selectedSymbols.join(",")}:${form.config.horizonBars}:${form.config.takeProfitFraction}:${form.config.stopLossFraction}`,
            priority: 4,
            purpose: "State the labeling rule currently on the form.",
            headline: "These settings label the charts",
            explanation: `Take-profit ${labelingPct(form.config.takeProfitFraction)}, stop-loss ${labelingPct(form.config.stopLossFraction)}, and a horizon of ${Number.isFinite(form.config.horizonBars) ? form.config.horizonBars : "unset"} bars are the rule on this form. They are not a recommended optimum.`,
            primaryLabel: "Review the labeling rule",
            primaryTarget: "gen-horizon",
          },
        ]
      : [
          {
            id: "generator.market",
            instrument: "generate",
            contextKey: "no-symbol",
            priority: 1,
            purpose: "A dataset needs a market.",
            headline: "Choose a market",
            explanation: "The dataset is built from the symbols, dates and chart settings on this form. No symbol is selected yet, and opening this page does not generate a dataset.",
            primaryLabel: "Choose a symbol",
            primaryTarget: "gen-symbols",
          },
        ],
  });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const issues = form.health?.filter((finding) => finding.severity !== "ok") ?? [];
  const blocking = errorList(form.errors);

  const goTo = (target: string) => {
    closeAssistance();
    if (target === "balance") {
      document.getElementById("gen-window")?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    if (target === "endOffset") setAdvancedOpen(true);
    if (target in FIELD_IDS) form.focusField(target as FieldKey);
  };

  const context = configAssistance({
    title: form.datasetName,
    blocking: form.summaryErrors,
    health: form.health,
    onTarget: goTo,
  });

  const plannedReady = form.previewState.plannedCurrent && Boolean(form.estimate?.ok);
  const naturalReady = form.previewState.naturalCurrent && Boolean(form.estimate?.ok);
  const naturalInfo = naturalReady && form.estimate ? resolveNaturalDistribution(form.estimate) : null;
  const estimateValue = plannedReady && form.estimate
    ? form.estimate.final_total.toLocaleString()
    : form.estimateLoading
      ? "…"
      : "—";
  const requestedLabel = form.requestedTotal > 0 ? `${form.requestedTotal.toLocaleString()} requested` : "Add a symbol";
  const naturalMetricValue =
    naturalInfo && naturalInfo.label1Pct != null
      ? `${naturalInfo.label1Pct.toFixed(1)}%`
      : form.estimateLoading
        ? "…"
        : "—";
  const naturalMetricNote = naturalInfo
    ? naturalInfo.eligible > 0
      ? `${naturalInfo.label1.toLocaleString()} of ${naturalInfo.eligible.toLocaleString()} natural`
      : "0 eligible observations"
    : form.previewState.status === "unavailable"
      ? "Preview unavailable"
      : form.previewState.status === "stale"
        ? "Recalculating…"
        : "Waiting for market data";

  return (
    <NextRequiredProvider steps={[{ id: "symbols", done: form.selectedSymbols.length > 0 }]}>
    <div className={`${configPageClass} font-sans text-[#FAFAFA]`}>
      {preview ? <FixtureMonitor /> : null}
      <ExperimentContextBar experimentFolderId={form.experimentFolderId || null} className="mb-3" />
      <nav aria-label="Generator links" className="mb-4 flex shrink-0 justify-end">
        <Link to="/tools/run-log/training-chart-generator" className={link}>
          Previous runs
        </Link>
      </nav>
      <GeneratorAssistance context={context} />

      <div className="mb-5 shrink-0">
        <MetricStrip
          label="Generation estimate"
          metrics={[
            { id: "charts", label: "Planned charts", value: estimateValue, note: requestedLabel, emphasis: plannedReady, unavailable: plannedReady ? undefined : "pending" },
            { id: "natural-l1", label: "Natural Label 1", value: naturalMetricValue, note: naturalMetricNote, emphasis: Boolean(naturalInfo && naturalInfo.eligible > 0), unavailable: naturalInfo && naturalInfo.eligible > 0 ? undefined : "pending" },
            { id: "symbols", label: "Symbols", value: String(form.selectedSymbols.length), note: form.selectedSymbols.slice(0, 4).join(", ") || "None selected" },
            { id: "image", label: "Image", value: `${form.config.imageDimension} px`, note: form.config.useCandles ? "Candlestick" : "Line" },
            { id: "end", label: "Dataset end", value: form.effectiveEndIso || "—", note: form.volumeMode === "by_period" ? "Fixed period" : "Fixed size" },
          ]}
        />
      </div>

      <ConfigColumns
        action={<NextRequiredTarget id="cta"><GenerateActions form={form} blocking={blocking} /></NextRequiredTarget>}
        main={<div className="space-y-5">
          {form.transfer ? (
            <section className={`${workspaceSurface} px-4 py-3`} aria-label="Settings from the Labeling Optimizer">
              <p className="text-[13px] text-[#FAFAFA]/80">
                These label settings came from a Labeling Optimizer cell. Editing them does not change that result.
              </p>
              <div className="mt-3">
                <KeyValueGrid
                  cols={3}
                  rows={[
                    ["Take profit", form.transfer.values.tp != null ? pct(form.transfer.values.tp) : "—"],
                    ["Stop loss", form.transfer.values.sl != null ? pct(form.transfer.values.sl) : "—"],
                    ["Horizon", form.transfer.values.h != null ? `${form.transfer.values.h} bars` : "—"],
                  ]}
                />
              </div>
              <button type="button" className="mt-3 text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]" onClick={() => form.setTransfer(null)}>
                Dismiss
              </button>
            </section>
          ) : null}

          <ConfigSection
            id="gen-market"
            tour="gen-assets"
            index="01"
            title="Market data"
            description="Each symbol is a listed ticker. The run downloads that symbol’s prices for the window below."
            info={<WorkspaceInfo title="Symbols">Search by company name or ticker. Crypto pairs and invented codes are not market data for this generator.</WorkspaceInfo>}
          >
            <NextRequiredTarget id="symbols">
            <div data-field="symbols">
              <WorkflowCue active={form.selectedSymbols.length === 0}>Choose a market instrument.</WorkflowCue>
              <SymbolBasket
                selectedSymbols={form.selectedSymbols}
                onAdd={form.addSymbol}
                onRemove={form.removeSymbol}
                label="Symbols"
                inputId={FIELD_IDS.symbols}
                error={form.visibleErrors.symbols}
                layout="split"
              />
            </div>
            </NextRequiredTarget>
          </ConfigSection>

          <ConfigSection
            id="gen-window"
            tour="gen-window"
            index="02"
            title="Dataset window"
            description="Choose a target size, or a calendar period. The end date is the newest price the labels may use."
            info={
              <WorkspaceInfo title="Dataset size">
                Fixed size walks backward from the end until both classes reach the target or history runs out. A fixed period uses the dates you set. The chart count follows that period until you type a different number.
              </WorkspaceInfo>
            }
          >
            <SegmentedControl
              ariaLabel="Dataset size mode"
              value={form.volumeMode}
              onChange={(v) => form.setVolumeMode(v)}
              options={[
                ["by_charts", "Fixed size"],
                ["by_period", "Fixed period"],
              ]}
            />
            <div data-field="chartsPerLabel">
              <NumericInput
                id={FIELD_IDS.chartsPerLabel}
                label="Charts per class, per symbol"
                labelClassName={fieldLabel}
                integer
                min={1}
                emptyAs="nan"
                value={form.config.chartsPerLabel}
                onChange={(value) => {
                  form.markChartsTyped();
                  form.setConfig({ ...form.config, chartsPerLabel: value == null ? Number.NaN : value });
                }}
                onBlur={form.touch("chartsPerLabel")}
                aria-invalid={form.visibleErrors.chartsPerLabel ? true : undefined}
                className={fieldClass}
              />
              <FieldNote message={form.visibleErrors.chartsPerLabel} />
              <p className="mt-1.5 text-[13px] text-[#FAFAFA]/55">
                {form.config.chartsPerLabel.toLocaleString()} × 2 classes × {form.selectedSymbols.length} symbol{form.selectedSymbols.length === 1 ? "" : "s"} = {form.requestedTotal.toLocaleString()} requested
              </p>
            </div>
            {form.volumeMode === "by_period" && form.windowChartsEstimate != null && form.windowChartsEstimate !== form.config.chartsPerLabel ? (
              <p className="text-[13px] text-[#FAFAFA]/70">
                This period holds {form.windowChartsEstimate.toLocaleString()} per class.{" "}
                <button type="button" className="text-[#FAFAFA] underline underline-offset-2 hover:text-white" onClick={form.applyWindowEstimate}>
                  Use that count
                </button>
              </p>
            ) : null}
            <GeneratorTimeline
              mode={form.volumeMode === "by_period" ? "range" : "end-only"}
              referenceEndIso={form.referenceEndIso}
              trainingStartIso={form.trainingStartIso}
              onReferenceEndChange={form.setReferenceEndIso}
              onTrainingStartChange={form.setTrainingStartIso}
              chartsPerLabel={Number.isFinite(form.config.chartsPerLabel) ? form.config.chartsPerLabel : 0}
              timeframe={form.config.timeframe}
              estimate={form.timeline}
              quiet
            />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {form.volumeMode === "by_period" ? (
                <div data-field="trainingStart">
                  <label htmlFor={FIELD_IDS.trainingStart} className={fieldLabel}>
                    Training start
                  </label>
                  <DateIsoInput
                    id={FIELD_IDS.trainingStart}
                    value={form.trainingStartIso}
                    max={form.todayIsoMax}
                    onChange={form.setTrainingStartIso}
                    onBlur={form.touch("trainingStart")}
                    aria-invalid={form.visibleErrors.trainingStart ? true : undefined}
                    className={fieldClass}
                  />
                  <FieldNote message={form.visibleErrors.trainingStart} />
                </div>
              ) : null}
              <div data-field="referenceEnd">
                <label htmlFor={FIELD_IDS.referenceEnd} className={fieldLabel}>
                  Dataset end
                </label>
                <DateIsoInput
                  id={FIELD_IDS.referenceEnd}
                  value={form.referenceEndIso}
                  max={form.todayIsoMax}
                  onChange={form.setReferenceEndIso}
                  onBlur={form.touch("referenceEnd")}
                  aria-invalid={form.visibleErrors.referenceEnd ? true : undefined}
                  className={fieldClass}
                />
                <FieldNote message={form.visibleErrors.referenceEnd} />
              </div>
            </div>
            {form.volumeMode === "by_period" ? (
              <OptionCard
                type="checkbox"
                checked={form.extendHistory}
                onChange={form.setExtendHistory}
                title="Extend the start when the period is short"
                detail={
                  form.sourceOptimizer?.research_start
                    ? `Stops at the optimizer research start (${String(form.sourceOptimizer.research_start)}) or the first available bar. The end date stays put.`
                    : "Stops at the first available bar. The end date stays put."
                }
              />
            ) : null}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-help="gen-balance">
              <OptionCard
                type="radio"
                name="balance"
                checked={form.config.balanceMode === "match_minority"}
                onChange={() => form.setConfig({ ...form.config, balanceMode: "match_minority" })}
                title="Balanced 50 / 50"
                detail="Trim the larger class to the smaller one. Nothing is duplicated."
              />
              <OptionCard
                type="radio"
                name="balance"
                checked={form.config.balanceMode === "keep_all"}
                onChange={() => form.setConfig({ ...form.config, balanceMode: "keep_all" })}
                title="Keep all"
                detail="Keep every chart. The classes can differ."
              />
            </div>
            {form.estimate?.ok && !form.estimate.fulfilled && form.estimate.limit ? (
              <WarningNote>
                {form.estimate.limit.message} These settings can produce {form.estimate.final_total.toLocaleString()} charts.
              </WarningNote>
            ) : null}
            {form.estimate?.failed_symbols.length ? <WarningNote>No market data for {form.estimate.failed_symbols.join(", ")}.</WarningNote> : null}
          </ConfigSection>

          <ConfigSection
            id="gen-chart"
            tour="gen-labeling"
            index="03"
            title="Chart and labels"
            description="The image is the network input. The horizon, take-profit and stop-loss decide the label."
            info={
              <WorkspaceInfo title="Label rule">
                Label 1 means the take-profit was reached before the stop-loss inside the horizon. Label 0 means it was not. The entry is the open of the first bar after the chart window.
              </WorkspaceInfo>
            }
          >
            <div data-field="datasetName" data-tour="gen-name">
              <label htmlFor={FIELD_IDS.datasetName} className={fieldLabel}>
                Dataset name
              </label>
              <input
                id={FIELD_IDS.datasetName}
                value={form.datasetName}
                maxLength={160}
                onChange={(event) => {
                  form.setNameEdited(true);
                  form.setDatasetName(event.target.value);
                }}
                onBlur={form.touch("datasetName")}
                aria-invalid={form.visibleErrors.datasetName ? true : undefined}
                className={fieldClass}
              />
              <FieldNote message={form.visibleErrors.datasetName} />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block">
                <span className={fieldLabel}>Chart type</span>
                <select
                  className={fieldClass}
                  value={form.config.useCandles ? "candles" : "line"}
                  onChange={(event) => form.setConfig({ ...form.config, useCandles: event.target.value === "candles" })}
                >
                  <option value="candles">Candlestick</option>
                  <option value="line">Line</option>
                </select>
              </label>
              <label className="block" data-tour="gen-timeframe">
                <span className={fieldLabel}>Timeframe</span>
                <select
                  className={fieldClass}
                  value={form.config.timeframe}
                  onChange={(event) => form.setConfig({ ...form.config, timeframe: event.target.value as "1d" | "1wk" | "1mo" })}
                >
                  <option value="1d">Daily</option>
                  <option value="1wk">Weekly</option>
                  <option value="1mo">Monthly</option>
                </select>
              </label>
              <label className="block" data-tour="gen-lookback">
                <span className={fieldLabel}>Chart history</span>
                <select
                  className={fieldClass}
                  value={form.timespanPresetKey}
                  onChange={(event) => {
                    const preset = TIMESPAN_PRESETS.find((item) => item.key === event.target.value);
                    if (!preset) return;
                    form.setConfig({ ...form.config, timespanUnit: preset.unit, timespanCount: preset.count });
                  }}
                >
                  {TIMESPAN_PRESETS.map((preset) => (
                    <option key={preset.key} value={preset.key}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className={fieldLabel}>Image size</span>
                <select
                  className={fieldClass}
                  value={form.config.imageDimension}
                  onChange={(event) => form.setConfig({ ...form.config, imageDimension: Number(event.target.value) })}
                >
                  <option value={128}>128 × 128</option>
                  <option value={224}>224 × 224</option>
                  <option value={256}>256 × 256</option>
                  <option value={512}>512 × 512</option>
                </select>
              </label>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div data-field="horizonBars">
                <NumericInput
                  id={FIELD_IDS.horizonBars}
                  label="Horizon (bars)"
                  labelClassName={fieldLabel}
                  integer
                  min={1}
                  emptyAs="nan"
                  value={form.config.horizonBars}
                  onChange={(value) => form.setConfig({ ...form.config, horizonBars: value == null ? Number.NaN : value })}
                  onBlur={form.touch("horizonBars")}
                  aria-invalid={form.visibleErrors.horizonBars ? true : undefined}
                  className={fieldClass}
                />
                <FieldNote message={form.visibleErrors.horizonBars} />
              </div>
              <div data-field="takeProfit">
                <NumericInput
                  id={FIELD_IDS.takeProfit}
                  label="Take profit (%)"
                  labelClassName={fieldLabel}
                  min={0.1}
                  max={100}
                  scale={100}
                  emptyAs="nan"
                  value={form.config.takeProfitFraction}
                  onChange={(value) => form.setConfig({ ...form.config, takeProfitFraction: value == null ? Number.NaN : value })}
                  onBlur={form.touch("takeProfit")}
                  aria-invalid={form.visibleErrors.takeProfit ? true : undefined}
                  className={fieldClass}
                />
                <FieldNote message={form.visibleErrors.takeProfit} />
              </div>
              <div data-field="stopLoss">
                <NumericInput
                  id={FIELD_IDS.stopLoss}
                  label="Stop loss (%)"
                  labelClassName={fieldLabel}
                  min={0.1}
                  max={100}
                  scale={100}
                  emptyAs="nan"
                  value={form.config.stopLossFraction}
                  onChange={(value) => form.setConfig({ ...form.config, stopLossFraction: value == null ? Number.NaN : value })}
                  onBlur={form.touch("stopLoss")}
                  aria-invalid={form.visibleErrors.stopLoss ? true : undefined}
                  className={fieldClass}
                />
                <FieldNote message={form.visibleErrors.stopLoss} />
              </div>
            </div>
            <ConfigGroup
              title="Advanced"
              summary={form.useRawEndOffset ? `Raw end offset ${form.config.endOffset} bars` : `End offset ${form.config.endOffset}, from the dataset end`}
              open={advancedOpen}
              onToggle={() => setAdvancedOpen((open) => !open)}
            >
              <OptionCard
                type="checkbox"
                checked={form.useRawEndOffset}
                onChange={form.setUseRawEndOffset}
                title="Edit the raw end offset"
                detail="Replaces the date. The offset is how many bars the newest chart sits back from today."
              />
              {form.useRawEndOffset ? (
                <div data-field="endOffset">
                  <NumericInput
                    id={FIELD_IDS.endOffset}
                    label="End offset (bars)"
                    labelClassName={fieldLabel}
                    integer
                    min={0}
                    emptyAs="nan"
                    value={form.config.endOffset}
                    onChange={(value) => form.setConfig({ ...form.config, endOffset: value == null ? Number.NaN : value })}
                    onBlur={form.touch("endOffset")}
                    aria-invalid={form.visibleErrors.endOffset ? true : undefined}
                    className={fieldClass}
                  />
                  <FieldNote message={form.visibleErrors.endOffset} />
                  <p className="mt-1.5 text-[13px] text-[#FAFAFA]/55">Dataset end used: {form.effectiveEndIso}</p>
                </div>
              ) : null}
            </ConfigGroup>
          </ConfigSection>

          {form.error ? (
            <WarningNote>
              {form.error}
              {form.errorDetails?.details ? ` ${String(form.errorDetails.details)}` : ""}
            </WarningNote>
          ) : null}
          {form.summaryErrors.length ? (
            <div role="alert" className="rounded-xl border border-[#FCA5A5]/30 bg-[#FCA5A5]/[0.06] px-4 py-3">
              <p className="text-[13.5px] text-[#FCA5A5]">Fix {form.summaryErrors.length} field{form.summaryErrors.length === 1 ? "" : "s"} before generating.</p>
              <ul className="mt-1 space-y-1">
                {form.summaryErrors.map(({ field, message }) => (
                  <li key={field}>
                    <button type="button" className="text-left text-[13px] text-[#FAFAFA]/80 underline-offset-2 hover:underline" onClick={() => goTo(field)}>
                      {message}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {issues.length ? (
            <div>
              <h2 className="mb-2 text-[13px] font-medium text-[#FAFAFA]/70">Before generation</h2>
              <FindingCards findings={issues} onAction={goTo} maxColumns={3} />
            </div>
          ) : null}
        </div>}
        overview={<div className="space-y-3">
          <div data-tour="gen-preview">
            <DatasetPreviewPanel
              estimate={form.estimate}
              previewState={form.previewState}
              error={form.estimateError}
              symbolCount={form.selectedSymbols.length}
              requestedTotal={form.requestedTotal}
              onRefresh={form.refreshEstimate}
            />
          </div>
          <section className={`${workspaceSurface} p-4`} aria-label="Dataset preview">
            <ChartPreview form={form} />
            <div className="mt-3.5 border-t border-white/[0.06] pt-3.5">
              <LabelRuleSimulator
                className="!border-0 !bg-transparent !p-0"
                horizonBars={form.config.horizonBars}
                takeProfitFraction={form.config.takeProfitFraction}
                stopLossFraction={form.config.stopLossFraction}
                timespanUnit={form.config.timespanUnit}
                timespanCount={form.config.timespanCount}
                timeframe={form.config.timeframe}
                useCandles={form.config.useCandles}
              />
              <p className="mt-1.5 text-[12px] text-[#FAFAFA]/50">Illustrative threshold geometry — not a recorded historical price path.</p>
            </div>
          </section>
        </div>}
      />
    </div>
    </NextRequiredProvider>
  );
}

function ChartPreview({ form }: { form: ReturnType<typeof useGeneratorForm> }) {
  const dim = form.config.imageDimension;
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-[13px] font-medium text-[#FAFAFA]">
          Training chart preview
          <span className="ml-2 font-normal text-[#FAFAFA]/45">{form.previewSymbol || "no symbol selected"}</span>
        </h2>
        {form.previewLoading ? <span className="text-[12px] text-[#FAFAFA]/45">Updating…</span> : null}
      </div>
      {!form.previewSymbol ? (
        <p className="rounded-lg border border-dashed border-[#2E2E2E] bg-[#080808] px-3 py-5 text-center text-[12.5px] text-[#FAFAFA]/50">Add a symbol to preview a rendered training chart with these settings.</p>
      ) : form.previewError && !form.preview?.ok ? (
        <p className="rounded-lg border border-amber-300/25 bg-amber-300/[0.05] px-3 py-3 text-[12.5px] text-amber-100/90">{form.previewError}</p>
      ) : form.preview?.ok && form.preview.image ? (
        <div>
          <div className="flex justify-center rounded-lg border border-[#2E2E2E] bg-[#050505] p-3">
            <img
              src={form.preview.image}
              alt={`Training image for ${form.preview.symbol ?? form.previewSymbol}`}
              width={dim}
              height={dim}
              className="h-auto w-full rounded"
              style={{ maxWidth: Math.min(dim, 300), aspectRatio: "1 / 1" }}
            />
          </div>
          <p className="mt-2 font-digits text-[12px] tabular-nums text-[#FAFAFA]/65">
            Label {form.preview.label ?? "—"}
            {form.preview.label === 1 ? " · take profit reached first" : form.preview.hit === "SL" ? " · stop loss reached first" : ""}
            {form.preview.window_start ? ` · ${form.preview.window_start} → ${form.preview.window_end}` : ""}
          </p>
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-[#2E2E2E] bg-[#080808] px-3 py-5 text-center text-[12.5px] text-[#FAFAFA]/50">
          {form.previewLoading ? "Rendering sample chart…" : "Preview will appear once market data is checked."}
        </p>
      )}
    </div>
  );
}

export default function GeneratorPilotPage() {
  return <GeneratorPilot />;
}
