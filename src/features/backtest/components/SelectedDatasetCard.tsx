/**
 * Compact selected-dataset card for Backtester Step 2 (BT-01 / UX-14).
 * Shows the user-assigned dataset name, asset/timeframe, period, chart count,
 * dataset type, backend-backed compatibility status, experiment location,
 * Change dataset (via shared research library picker), and Inspect dataset.
 */
import { ChevronDown, ChevronUp, ExternalLink, Folder, Loader2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { BacktestDatasetCapabilities } from "@/lib/api";
import type { StructuredCompatibility } from "../compatibility";

export interface SelectedDatasetCardProps {
  datasetId: string;
  displayName: string;
  symbols?: string | null;
  timeframe?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  totalImages?: number | null;
  kind?: "training" | "test" | "unknown" | string | null;
  experimentNames?: string[];
  compatibility: StructuredCompatibility | null;
  capabilities?: BacktestDatasetCapabilities | null;
  capabilitiesLoading?: boolean;
  capabilitiesError?: string | null;
  onRetryCapabilities?: () => void;
  onChangeDataset: () => void;
  inspectHref?: string | null;
}

export function SelectedDatasetCard({
  datasetId,
  displayName,
  symbols,
  timeframe,
  periodStart,
  periodEnd,
  totalImages,
  kind,
  experimentNames = [],
  compatibility,
  capabilities,
  capabilitiesLoading = false,
  capabilitiesError = null,
  onRetryCapabilities,
  onChangeDataset,
  inspectHref,
}: SelectedDatasetCardProps) {
  const [expanded, setExpanded] = useState(false);

  const periodText =
    periodStart && periodEnd
      ? `${String(periodStart).slice(0, 10)} → ${String(periodEnd).slice(0, 10)}`
      : "—";
  const kindLabel =
    kind === "test" ? "Test set" : kind === "training" ? "Training set" : "Chart dataset";
  const marketText =
    [symbols, timeframe ? timeframe.toUpperCase() : null].filter(Boolean).join(" · ") || "—";
  const chartCount =
    totalImages != null
      ? `${totalImages.toLocaleString("en-US")} charts`
      : capabilities?.n_samples != null
        ? `${capabilities.n_samples.toLocaleString("en-US")} charts`
        : "—";

  const pill =
    capabilitiesLoading
      ? {
          cls: "border-[#2E2E2E] bg-[#0D0D0D] text-[#FAFAFA]/60",
          label: "Checking compatibility…",
        }
      : compatibility?.status === "compatible"
        ? {
            cls: "border-[#A6ECC8]/35 bg-[#A6ECC8]/10 text-[#A6ECC8]",
            label: "Compatible",
          }
        : compatibility?.status === "incompatible"
          ? {
              cls: "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]",
              label: "Incompatible",
            }
          : {
              cls: "border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FCD34D]",
              label: "Insufficient metadata",
            };

  const contract = capabilities?.chart_contract;
  const ld = capabilities?.label_definition;

  return (
    <div className="rounded-xl border border-[#2E2E2E] bg-[#141414] p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-[15px] font-medium text-[#FAFAFA]">{displayName}</h3>
            <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${pill.cls}`}>
              {capabilitiesLoading ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : null}
              {pill.label}
            </span>
          </div>
          {experimentNames.length > 0 ? (
            <p className="inline-flex items-center gap-1.5 text-[12px] text-[#FAFAFA]/55">
              <Folder className="h-3.5 w-3.5 shrink-0 text-[#FAFAFA]/40" aria-hidden />
              <span className="truncate">{experimentNames.join(" · ")}</span>
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onChangeDataset}
            className="min-h-9 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 text-[12.5px] font-medium text-[#FAFAFA]/85 transition hover:border-[#FAFAFA]/30 hover:text-[#FAFAFA]"
          >
            Change dataset
          </button>
          {inspectHref ? (
            <Link
              to={inspectHref}
              className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2.5 text-[12.5px] text-[#FAFAFA]/65 transition hover:text-[#FAFAFA]"
            >
              Inspect dataset
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </Link>
          ) : null}
        </div>
      </div>

      {/* Compact dataset facts */}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-[#2E2E2E] pt-3 sm:grid-cols-4">
        <div className="min-w-0">
          <dt className="text-[11px] text-[#FAFAFA]/45">Asset & timeframe</dt>
          <dd className="truncate text-[13px] font-medium text-[#FAFAFA]">{marketText}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11px] text-[#FAFAFA]/45">Historical period</dt>
          <dd className="truncate text-[13px] text-[#FAFAFA]/85">{periodText}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11px] text-[#FAFAFA]/45">Size</dt>
          <dd className="truncate text-[13px] text-[#FAFAFA]/85">{chartCount}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11px] text-[#FAFAFA]/45">Dataset type</dt>
          <dd className="truncate text-[13px] text-[#FAFAFA]/85">
            {kindLabel}
            {capabilities?.engine === "v2" ? " · v2 bars" : capabilities?.engine === "v1" ? " · v1" : ""}
          </dd>
        </div>
      </dl>

      {/* Capabilities retrieval error */}
      {capabilitiesError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-3 py-2 text-[12.5px] text-[#FCA5A5]">
          <span>Could not verify dataset compatibility: {capabilitiesError}</span>
          {onRetryCapabilities ? (
            <button
              type="button"
              onClick={onRetryCapabilities}
              className="rounded border border-[#EF4444]/40 px-2 py-0.5 text-[12px] text-[#FAFAFA] hover:bg-[#EF4444]/20"
            >
              Try again
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Hard incompatibility callout (blocks launch) */}
      {compatibility?.status === "incompatible" && compatibility.hardMismatches.length > 0 ? (
        <div className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2.5 space-y-1.5">
          <p className="text-[12.5px] font-medium text-[#FCA5A5]">
            Confirmed incompatible with the selected model
          </p>
          <ul className="list-disc pl-4 space-y-0.5 text-[12px] text-[#FCA5A5]/90">
            {compatibility.hardMismatches.map((m, i) => (
              <li key={`${m.field}-${i}`}>{m.detail}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Insufficient metadata disclosure */}
      {compatibility?.status === "insufficient_metadata" && !capabilitiesLoading ? (
        <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-3 py-2 text-[12px] text-[#FCD34D]">
          {compatibility.summary}
        </div>
      ) : null}

      {/* Methodological notes (in-sample, overlap, cross-asset generalisation, price adjustment) */}
      {compatibility?.methodologicalNotes.length ? (
        <ul className="space-y-1.5">
          {compatibility.methodologicalNotes.map((n, i) => (
            <li
              key={`${n.code}-${i}`}
              className={`rounded-lg border px-3 py-2 text-[12px] ${
                n.severity === "warning"
                  ? "border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FCD34D]"
                  : "border-[#2E2E2E] bg-[#0D0D0D] text-[#FAFAFA]/70"
              }`}
            >
              {n.detail}
            </li>
          ))}
        </ul>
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
              <dt className="text-[#FAFAFA]/40">Label contract</dt>
              <dd className="text-[#FAFAFA]/80">
                {ld?.tp_frac != null && ld?.sl_frac != null
                  ? `TP ${+(ld.tp_frac * 100).toFixed(2)}% / SL ${+(ld.sl_frac * 100).toFixed(2)}% · H${ld.horizon_bars ?? "?"}`
                  : contract?.take_profit_fraction != null
                    ? `TP ${+(contract.take_profit_fraction * 100).toFixed(2)}% / SL ${+((contract.stop_loss_fraction ?? 0) * 100).toFixed(2)}%`
                    : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-[#FAFAFA]/40">Chart representation</dt>
              <dd className="text-[#FAFAFA]/80">
                {contract?.use_candles === true
                  ? "Candlestick"
                  : contract?.use_candles === false
                    ? "Line"
                    : "—"}
                {contract?.timespan_count != null && contract?.timespan_unit
                  ? ` · ${contract.timespan_count} ${contract.timespan_unit}`
                  : ""}
              </dd>
            </div>
            <div>
              <dt className="text-[#FAFAFA]/40">Image / SMA</dt>
              <dd className="text-[#FAFAFA]/80">
                {[
                  contract?.image_dimension != null ? `${contract.image_dimension}px` : null,
                  contract?.use_sma === true ? `SMA(${contract.sma_length ?? "?"})` : contract?.use_sma === false ? "No SMA" : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-[#FAFAFA]/40">Price adjustment</dt>
              <dd className="text-[#FAFAFA]/80">{capabilities?.price_adjustment || contract?.price_adjustment || "—"}</dd>
            </div>
            <div className="col-span-2">
              <dt className="text-[#FAFAFA]/40">Internal dataset ID</dt>
              <dd className="truncate font-mono text-[11.5px] text-[#FAFAFA]/65">{datasetId}</dd>
            </div>
          </dl>
        ) : null}
      </div>
    </div>
  );
}
