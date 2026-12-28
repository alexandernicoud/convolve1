/**
 * Compact selected-model summary card for Backtester Step 1 (BT-01 / UX-14).
 * Displays actual user-assigned name, core scientific contract, and provenance,
 * with expandable technical details and honest missing-metadata communication.
 */
import { ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import { useState } from "react";
import type { ResolvedModelRequirements } from "../modelRequirements";

interface SelectedModelCardProps {
  requirements: ResolvedModelRequirements;
  loadingMetadata?: boolean;
  metadataError?: string | null;
  onRetryMetadata?: () => void;
  onChangeModel: () => void;
  onClearModel?: () => void;
}

function fmtPct(frac: number | null): string {
  if (frac === null) return "—";
  return `${+(frac * 100).toFixed(2)}%`;
}

export function SelectedModelCard({
  requirements: r,
  loadingMetadata = false,
  metadataError = null,
  onRetryMetadata,
  onChangeModel,
  onClearModel,
}: SelectedModelCardProps) {
  const [expanded, setExpanded] = useState(false);

  const lookback =
    r.timespanCount !== null && r.timespanUnit
      ? `${r.timespanCount} ${r.timespanUnit}`
      : null;
  const chartStyle =
    r.useCandles === true ? "Candlestick" : r.useCandles === false ? "Line" : null;
  const tpSlHorizon =
    r.takeProfitFraction !== null || r.stopLossFraction !== null || r.horizonBars !== null
      ? `TP ${fmtPct(r.takeProfitFraction)} / SL ${fmtPct(r.stopLossFraction)}${
          r.horizonBars !== null ? ` · H${r.horizonBars}` : ""
        }`
      : "—";
  const trainingPeriod =
    r.trainingPeriodStart && r.trainingPeriodEnd
      ? `${r.trainingPeriodStart.slice(0, 10)} → ${r.trainingPeriodEnd.slice(0, 10)}`
      : "—";

  const statusPill =
    r.source === "recorded"
      ? {
          cls: "border-[#A6ECC8]/35 bg-[#A6ECC8]/10 text-[#A6ECC8]",
          label: "Requirements recorded",
        }
      : r.source === "partial"
        ? {
            cls: "border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]",
            label: "Partial metadata",
          }
        : {
            cls: "border-[#2E2E2E] bg-[#0D0D0D] text-[#FAFAFA]/60",
            label: "Manual configuration required",
          };

  return (
    <div className="rounded-xl border border-[#2E2E2E] bg-[#141414] p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-[15px] font-medium text-[#FAFAFA]">{r.displayName}</h3>
            <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${statusPill.cls}`}>
              {statusPill.label}
            </span>
            {loadingMetadata ? (
              <span className="inline-flex items-center gap-1 text-[12px] text-[#FAFAFA]/55">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Loading contract…
              </span>
            ) : null}
          </div>
          <p className="text-[12.5px] text-[#FAFAFA]/55">{r.provenanceLabel}</p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onChangeModel}
            className="min-h-9 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 text-[12.5px] font-medium text-[#FAFAFA]/85 transition hover:border-[#FAFAFA]/30 hover:text-[#FAFAFA]"
          >
            Change model
          </button>
          {onClearModel ? (
            <button
              type="button"
              onClick={onClearModel}
              className="min-h-9 rounded-lg px-2 text-[12.5px] text-[#FAFAFA]/50 transition hover:text-[#FAFAFA]/80"
            >
              Clear
            </button>
          ) : null}
        </div>
      </div>

      {/* Compact key-fact grid */}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-[#2E2E2E] pt-3 sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-[11px] text-[#FAFAFA]/45">Asset universe</dt>
          <dd className="truncate text-[13px] font-medium text-[#FAFAFA]">{r.symbols || "—"}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11px] text-[#FAFAFA]/45">Timeframe</dt>
          <dd className="truncate text-[13px] font-medium text-[#FAFAFA]">
            {r.timeframe ? r.timeframe.toUpperCase() : "—"}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11px] text-[#FAFAFA]/45">Labeling (TP / SL · H)</dt>
          <dd className="truncate text-[13px] font-medium text-[#FAFAFA]">{tpSlHorizon}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11px] text-[#FAFAFA]/45">Chart window</dt>
          <dd className="truncate text-[13px] text-[#FAFAFA]/85">
            {[lookback, chartStyle].filter(Boolean).join(" · ") || "—"}
          </dd>
        </div>
        <div className="min-w-0 sm:col-span-2">
          <dt className="text-[11px] text-[#FAFAFA]/45">Training period</dt>
          <dd className="truncate text-[13px] text-[#FAFAFA]/85">{trainingPeriod}</dd>
        </div>
      </dl>

      {/* Honest missing-metadata or retrieval-failure notice */}
      {metadataError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-3 py-2 text-[12.5px] text-[#FCA5A5]">
          <span>Could not retrieve model metadata: {metadataError}</span>
          {onRetryMetadata ? (
            <button
              type="button"
              onClick={onRetryMetadata}
              className="rounded border border-[#EF4444]/40 px-2 py-0.5 text-[12px] text-[#FAFAFA] hover:bg-[#EF4444]/20"
            >
              Try again
            </button>
          ) : null}
        </div>
      ) : r.source !== "recorded" && !loadingMetadata ? (
        <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-3 py-2 text-[12.5px] text-[#FCD34D]">
          {r.source === "unavailable" ? (
            <span>
              No training chart or labeling metadata is recorded for this model. Configure chart and labeling settings
              explicitly when generating or selecting a test dataset; input dimensions alone do not establish compatibility.
            </span>
          ) : (
            <span>
              Missing recorded fields: <strong className="font-medium text-[#FAFAFA]">{r.missingCriticalFields.join(", ")}</strong>.
              Verify these manually before generating a test set or interpreting compatibility.
            </span>
          )}
        </div>
      ) : null}

      {/* Expandable technical details */}
      <div className="border-t border-[#2E2E2E] pt-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1 text-[12px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]"
        >
          {expanded ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
          {expanded ? "Hide technical details" : "Technical details"}
        </button>
        {expanded ? (
          <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 text-[12px] sm:grid-cols-3">
            <div>
              <dt className="text-[#FAFAFA]/40">Image size</dt>
              <dd className="text-[#FAFAFA]/80">{r.imageDimension != null ? `${r.imageDimension}×${r.imageDimension} px` : "—"}</dd>
            </div>
            <div>
              <dt className="text-[#FAFAFA]/40">Indicator overlay</dt>
              <dd className="text-[#FAFAFA]/80">
                {r.useSma === true ? `SMA(${r.smaLength ?? "?"})` : r.useSma === false ? "None" : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-[#FAFAFA]/40">Price adjustment</dt>
              <dd className="text-[#FAFAFA]/80">{r.priceAdjustment || "—"}</dd>
            </div>
            <div>
              <dt className="text-[#FAFAFA]/40">Architecture</dt>
              <dd className="text-[#FAFAFA]/80">{r.architecture || "—"}</dd>
            </div>
            <div>
              <dt className="text-[#FAFAFA]/40">Selection / threshold</dt>
              <dd className="text-[#FAFAFA]/80">
                {[r.selectionMetric, r.predictionThreshold != null ? `p ≥ ${r.predictionThreshold}` : null]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-[#FAFAFA]/40">Preprocessing</dt>
              <dd className="truncate text-[#FAFAFA]/80">{r.inputPipeline || "—"}</dd>
            </div>
            {r.trainingRunId ? (
              <div className="col-span-2 sm:col-span-1">
                <dt className="text-[#FAFAFA]/40">Training run ID</dt>
                <dd className="truncate font-mono text-[11.5px] text-[#FAFAFA]/65">{r.trainingRunId}</dd>
              </div>
            ) : null}
            {r.modelId ? (
              <div className="col-span-2 sm:col-span-1">
                <dt className="text-[#FAFAFA]/40">Model ID</dt>
                <dd className="truncate font-mono text-[11.5px] text-[#FAFAFA]/65">{r.modelId}</dd>
              </div>
            ) : null}
            {r.trainingDatasetId ? (
              <div className="col-span-2 sm:col-span-1">
                <dt className="text-[#FAFAFA]/40">Training dataset ID</dt>
                <dd className="truncate font-mono text-[11.5px] text-[#FAFAFA]/65">{r.trainingDatasetId}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </div>
    </div>
  );
}
