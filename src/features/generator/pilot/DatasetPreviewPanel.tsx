/**
 * GEN-01 — Always-visible Dataset Preview & Final Review Summary for the Training Chart Generator.
 *
 * Strictly distinguishes:
 *   1. Natural label distribution (uncapped eligible history before sampling or balancing)
 *   2. Planned generated dataset (after per-symbol target cap and global balancing)
 *
 * Colour semantics: Mint (#A6ECC8) for Label 1, restrained neutral grey for Label 0 (never red).
 */
import { useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { workspaceSurface } from "@/features/workspace/layout";
import {
  AUTO_PREVIEW_SYMBOL_LIMIT,
  RARE_PROBLEM_RATIO,
  RARE_WARNING_RATIO,
  buildPreviewNotices,
  resolveNaturalDistribution,
  type DerivedPreviewState,
} from "../datasetPreview";
import type { ChartEstimate } from "../plan";

function fmtPct(pct: number | null | undefined, digits = 1): string {
  if (pct == null || !Number.isFinite(pct)) return "—";
  return `${pct.toFixed(digits)}%`;
}

/**
 * Horizontal proportional bar: Label 1 in mint (#A6ECC8), Label 0 in restrained neutral grey.
 * Direct labels appear on both ends; never colours Label 0 red.
 */
function LabelSplitBar({
  label1,
  label0,
  label1Pct,
  label0Pct,
  muted,
}: {
  label1: number;
  label0: number;
  label1Pct: number | null;
  label0Pct: number | null;
  muted?: boolean;
}) {
  const total = label1 + label0;
  const w1 = total > 0 ? Math.max(0, Math.min(100, (label1 / total) * 100)) : 0;
  const w0 = total > 0 ? Math.max(0, 100 - w1) : 0;

  return (
    <div className={muted ? "opacity-55" : undefined}>
      <div
        className="flex h-2 overflow-hidden rounded-full bg-[#242424]"
        role="img"
        aria-label={
          total > 0
            ? `Label 1 ${fmtPct(label1Pct)} (${label1.toLocaleString()}), Label 0 ${fmtPct(label0Pct)} (${label0.toLocaleString()})`
            : "No observations"
        }
      >
        {total > 0 ? (
          <>
            <div className="h-full bg-[#A6ECC8] transition-[width] duration-200" style={{ width: `${w1}%` }} />
            <div className="h-full bg-[#FAFAFA]/30 transition-[width] duration-200" style={{ width: `${w0}%` }} />
          </>
        ) : null}
      </div>
      <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-2 text-[11.5px]">
        <span className="inline-flex items-center gap-1.5 text-[#FAFAFA]/85">
          <span className="inline-block h-2 w-2 rounded-full bg-[#A6ECC8]" aria-hidden />
          <span>Label 1</span>
          <span className="font-digits tabular-nums text-[#A6ECC8]">{fmtPct(label1Pct)}</span>
          <span className="font-digits tabular-nums text-[#FAFAFA]/50">({label1.toLocaleString()})</span>
        </span>
        <span className="inline-flex items-center gap-1.5 text-[#FAFAFA]/75">
          <span className="inline-block h-2 w-2 rounded-full bg-[#FAFAFA]/35" aria-hidden />
          <span>Label 0</span>
          <span className="font-digits tabular-nums text-[#FAFAFA]/85">{fmtPct(label0Pct)}</span>
          <span className="font-digits tabular-nums text-[#FAFAFA]/50">({label0.toLocaleString()})</span>
        </span>
      </div>
    </div>
  );
}

function CollapsibleDetail({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-[#262626]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 py-2 text-left text-[12px] text-[#FAFAFA]/70 transition hover:text-[#FAFAFA]"
      >
        <span className="font-medium">{title}</span>
        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[#FAFAFA]/45">
          {meta ? <span className="font-digits tabular-nums">{meta}</span> : null}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </span>
      </button>
      {open ? <div className="pb-2.5 pt-0.5 text-[12px] text-[#FAFAFA]/70">{children}</div> : null}
    </div>
  );
}

const STOP_LABELS: Record<string, string> = {
  target_reached: "Target met",
  training_start: "Start date",
  research_start: "Research floor",
  history_start: "History start",
  no_data: "No data",
};

export function DatasetPreviewPanel({
  estimate,
  previewState,
  error,
  symbolCount,
  requestedTotal,
  onRefresh,
  className = "",
}: {
  estimate: ChartEstimate | null;
  previewState: DerivedPreviewState;
  error: string | null;
  symbolCount: number;
  requestedTotal: number;
  onRefresh: () => void;
  className?: string;
}) {
  const status = previewState.status;
  const hasEstimate = Boolean(estimate?.ok);
  const nat = hasEstimate && estimate ? resolveNaturalDistribution(estimate) : null;
  const notices = hasEstimate && estimate && previewState.naturalCurrent ? buildPreviewNotices(estimate) : [];

  const plannedTotal = estimate?.ok ? estimate.final_total : 0;
  const plannedL1Pct =
    estimate?.ok && plannedTotal > 0 ? Math.round((10000 * estimate.final_label1) / plannedTotal) / 100 : null;
  const plannedL0Pct =
    estimate?.ok && plannedTotal > 0 ? Math.round((10000 * estimate.final_label0) / plannedTotal) / 100 : null;

  const statusBadge = (() => {
    switch (status) {
      case "ready":
        return { text: "Evaluated", cls: "border-[#A6ECC8]/30 bg-[#A6ECC8]/10 text-[#A6ECC8]" };
      case "calculating":
        return { text: "Calculating…", cls: "border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/70" };
      case "updating_sampling":
        return { text: "Updating plan…", cls: "border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/70" };
      case "stale":
        return { text: "Settings changed", cls: "border-[#FCD34D]/35 bg-[#FCD34D]/10 text-[#FCD34D]" };
      case "manual_required":
        return { text: "Preview ready to run", cls: "border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/75" };
      case "unavailable":
        return { text: "Unavailable", cls: "border-[#FCA5A5]/35 bg-[#FCA5A5]/10 text-[#FCA5A5]" };
      case "incomplete":
      default:
        return { text: "Setup incomplete", cls: "border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/55" };
    }
  })();

  const perSymbolRows = nat?.perSymbol ?? [];
  const plannedBySym = new Map((estimate?.per_symbol ?? []).map((r) => [r.symbol, r]));
  const failedSet = new Set(estimate?.failed_symbols ?? []);

  return (
    <section className={`${workspaceSurface} p-4 ${className}`} aria-label="Dataset preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[#FAFAFA]">Dataset preview</h2>
          <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}>
            {statusBadge.text}
          </span>
        </div>
        {(status === "unavailable" || status === "manual_required" || (status === "stale" && symbolCount > AUTO_PREVIEW_SYMBOL_LIMIT)) ? (
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1 rounded-full border border-[#2E2E2E] bg-[#141414] px-2.5 py-1 text-[11.5px] font-medium text-[#FAFAFA]/85 transition hover:border-[#FAFAFA]/40 hover:text-[#FAFAFA]"
          >
            <RefreshCw className="h-3 w-3" aria-hidden />
            {status === "unavailable" ? "Retry preview" : "Calculate preview"}
          </button>
        ) : null}
      </div>

      {/* Honest state banners when counts cannot yet be shown as current */}
      {status === "incomplete" ? (
        <p className="mt-3 rounded-lg border border-[#262626] bg-[#111111] px-3 py-2.5 text-[12.5px] leading-relaxed text-[#FAFAFA]/60">
          {symbolCount === 0
            ? "Add at least one market symbol to evaluate the natural label distribution before generating."
            : "Complete the date range, horizon, take-profit, stop-loss, and chart count fields to evaluate the natural label distribution."}
        </p>
      ) : null}

      {status === "manual_required" ? (
        <div className="mt-3 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2.5 text-[12.5px] leading-relaxed text-[#FAFAFA]/75">
          <p>
            {symbolCount} symbols selected (auto-preview pauses above {AUTO_PREVIEW_SYMBOL_LIMIT} symbols to avoid unnecessary market-data downloads).
          </p>
          <button
            type="button"
            onClick={onRefresh}
            className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[#FAFAFA] px-3 py-1 text-[12px] font-semibold text-black transition hover:bg-white"
          >
            <RefreshCw className="h-3 w-3" aria-hidden />
            Calculate dataset preview
          </button>
        </div>
      ) : null}

      {status === "calculating" ? (
        <div className="mt-3 rounded-lg border border-[#262626] bg-[#111111] px-3 py-3 text-[12.5px] text-[#FAFAFA]/65">
          Evaluating eligible market windows and exact TP / SL outcomes…
        </div>
      ) : null}

      {status === "unavailable" ? (
        <div className="mt-3 rounded-lg border border-[#FCA5A5]/30 bg-[#FCA5A5]/[0.06] px-3 py-2.5 text-[12.5px] text-[#FCA5A5]">
          <p className="font-medium">Preview could not be calculated</p>
          <p className="mt-0.5 text-[#FAFAFA]/70">
            {error || "Market data is temporarily unavailable. Values are unavailable, not zero."}
          </p>
        </div>
      ) : null}

      {status === "stale" ? (
        <p className="mt-2.5 rounded-lg border border-[#FCD34D]/30 bg-[#FCD34D]/[0.06] px-3 py-2 text-[12px] text-[#FCD34D]">
          {symbolCount > AUTO_PREVIEW_SYMBOL_LIMIT
            ? "Configuration changed. Previous counts below are outdated — click Calculate preview to refresh."
            : "Configuration changed — recalculating natural label distribution for the updated settings…"}
        </p>
      ) : null}

      {/* Primary metrics + Natural vs Planned distributions */}
      {nat && estimate?.ok && status !== "incomplete" && status !== "unavailable" ? (
        <div className="mt-3 space-y-3.5">
          {/* Primary metric row */}
          <div
            className={`grid grid-cols-3 gap-2 rounded-lg border border-[#262626] bg-[#111111] p-2.5 ${
              !previewState.naturalCurrent ? "opacity-55" : ""
            }`}
          >
            <div className="min-w-0">
              <p className="text-[11px] text-[#FAFAFA]/50">Eligible</p>
              <p className="mt-0.5 font-digits text-[18px] font-semibold leading-none tabular-nums text-[#FAFAFA]">
                {nat.eligible.toLocaleString()}
              </p>
              <p className="mt-1 truncate text-[10.5px] text-[#FAFAFA]/45">observations</p>
            </div>
            <div className="min-w-0 border-l border-[#262626] pl-2.5">
              <p className="text-[11px] text-[#FAFAFA]/50">Label 1</p>
              <p className="mt-0.5 font-digits text-[18px] font-semibold leading-none tabular-nums text-[#A6ECC8]">
                {fmtPct(nat.label1Pct)}
              </p>
              <p className="mt-1 truncate font-digits text-[10.5px] tabular-nums text-[#FAFAFA]/50">
                {nat.label1.toLocaleString()} natural
              </p>
            </div>
            <div className="min-w-0 border-l border-[#262626] pl-2.5">
              <p className="text-[11px] text-[#FAFAFA]/50">Label 0</p>
              <p className="mt-0.5 font-digits text-[18px] font-semibold leading-none tabular-nums text-[#FAFAFA]">
                {fmtPct(nat.label0Pct)}
              </p>
              <p className="mt-1 truncate font-digits text-[10.5px] tabular-nums text-[#FAFAFA]/50">
                {nat.label0.toLocaleString()} natural
              </p>
            </div>
          </div>

          {/* Graphic 1: Natural label distribution */}
          <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <p className="text-[12px] font-medium text-[#FAFAFA]/85">Natural label distribution</p>
              <span className="text-[11px] text-[#FAFAFA]/45">Before sampling or balancing</span>
            </div>
            {nat.eligible > 0 ? (
              <LabelSplitBar
                label1={nat.label1}
                label0={nat.label0}
                label1Pct={nat.label1Pct}
                label0Pct={nat.label0Pct}
                muted={!previewState.naturalCurrent}
              />
            ) : (
              <p className="text-[12px] text-[#FCA5A5]">
                No eligible observations resolved under the current window and labeling rules.
              </p>
            )}
          </div>

          {/* Graphic 2: Planned generated dataset */}
          <div className="border-t border-[#262626] pt-3">
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <p className="text-[12px] font-medium text-[#FAFAFA]/85">Planned generated dataset</p>
              <span className="text-[11px] text-[#FAFAFA]/45">
                {estimate.balance_mode === "match_minority" ? "Balanced 50 / 50" : "Keep all"}
              </span>
            </div>
            <LabelSplitBar
              label1={estimate.final_label1}
              label0={estimate.final_label0}
              label1Pct={plannedL1Pct}
              label0Pct={plannedL0Pct}
              muted={!previewState.plannedCurrent}
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11.5px] text-[#FAFAFA]/60">
              <span>
                Planned:{" "}
                <span className="font-digits font-medium tabular-nums text-[#FAFAFA]">
                  {estimate.final_total.toLocaleString()}
                </span>{" "}
                of{" "}
                <span className="font-digits tabular-nums">{requestedTotal.toLocaleString()}</span> requested
              </span>
              <span className="text-[#FAFAFA]/45">
                {estimate.sampling?.allows_repeated_observations === false
                  ? "1 unique observation / chart · no duplication"
                  : "1 chart per eligible observation"}
              </span>
            </div>
          </div>

          {/* Contextual scarcity / feasibility / trimming notices */}
          {notices.length > 0 ? (
            <div className="space-y-1.5">
              {notices.map((n) => (
                <div
                  key={n.id}
                  className={`rounded-lg border px-2.5 py-2 text-[12px] leading-snug ${
                    n.severity === "problem"
                      ? "border-[#FCA5A5]/35 bg-[#FCA5A5]/[0.07] text-[#FAFAFA]/90"
                      : n.severity === "warning"
                        ? "border-[#FCD34D]/30 bg-[#FCD34D]/[0.06] text-[#FAFAFA]/85"
                        : "border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/70"
                  }`}
                >
                  <p
                    className={`font-medium ${
                      n.severity === "problem"
                        ? "text-[#FCA5A5]"
                        : n.severity === "warning"
                          ? "text-[#FCD34D]"
                          : "text-[#FAFAFA]/85"
                    }`}
                  >
                    {n.title}
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-[#FAFAFA]/65">{n.detail}</p>
                </div>
              ))}
            </div>
          ) : null}

          {/* Collapsed supplementary detail sections */}
          <div className="pt-0.5">
            {perSymbolRows.length > 1 || failedSet.size > 0 ? (
              <CollapsibleDetail
                title="Per-asset distribution"
                meta={`${perSymbolRows.length} symbol${perSymbolRows.length === 1 ? "" : "s"}`}
              >
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[11.5px]">
                    <thead>
                      <tr className="border-b border-[#262626] text-[#FAFAFA]/45">
                        <th className="py-1 pr-2 font-medium">Symbol</th>
                        <th className="py-1 px-2 text-right font-medium">Eligible</th>
                        <th className="py-1 px-2 text-right font-medium">Label 1</th>
                        <th className="py-1 pl-2 text-right font-medium">Planned</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E1E1E]">
                      {perSymbolRows.map((row) => {
                        const planRow = plannedBySym.get(row.symbol);
                        const plannedCount =
                          planRow && typeof planRow.kept_label0 === "number" && typeof planRow.kept_label1 === "number"
                            ? planRow.kept_label0 + planRow.kept_label1
                            : null;
                        const share1 =
                          row.eligible_observations > 0 ? row.label1_count / row.eligible_observations : null;
                        const scarce =
                          failedSet.has(row.symbol) ||
                          row.eligible_observations === 0 ||
                          row.label1_count === 0 ||
                          (share1 != null && Math.min(share1, 1 - share1) < RARE_WARNING_RATIO);
                        const severe =
                          failedSet.has(row.symbol) ||
                          row.eligible_observations === 0 ||
                          row.label1_count === 0 ||
                          (share1 != null && Math.min(share1, 1 - share1) < RARE_PROBLEM_RATIO);
                        return (
                          <tr key={row.symbol}>
                            <td className="py-1.5 pr-2 font-medium text-[#FAFAFA]">
                              {row.symbol}
                              {failedSet.has(row.symbol) ? (
                                <span className="ml-1 text-[10.5px] text-[#FCA5A5]">no data</span>
                              ) : null}
                            </td>
                            <td className="py-1.5 px-2 text-right font-digits tabular-nums text-[#FAFAFA]/75">
                              {row.eligible_observations.toLocaleString()}
                            </td>
                            <td
                              className={`py-1.5 px-2 text-right font-digits tabular-nums ${
                                severe ? "text-[#FCA5A5]" : scarce ? "text-[#FCD34D]" : "text-[#A6ECC8]"
                              }`}
                            >
                              {fmtPct(row.label1_pct)} ({row.label1_count.toLocaleString()})
                            </td>
                            <td className="py-1.5 pl-2 text-right font-digits tabular-nums text-[#FAFAFA]/70">
                              {plannedCount != null ? plannedCount.toLocaleString() : "—"}
                              {planRow?.stop_reason && planRow.stop_reason !== "target_reached" ? (
                                <span className="ml-1 text-[10px] text-[#FAFAFA]/40">
                                  · {STOP_LABELS[planRow.stop_reason] ?? planRow.stop_reason}
                                </span>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="mt-1.5 text-[11px] text-[#FAFAFA]/45">
                  Aggregate percentages are weighted by eligible counts across all symbols; each symbol × bar is counted as its own decision observation.
                </p>
              </CollapsibleDetail>
            ) : null}

            <CollapsibleDetail
              title="Candidate exclusions"
              meta={`${nat.excludedTotal.toLocaleString()} excluded`}
            >
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                <dt className="text-[#FAFAFA]/50">Bars in permitted period</dt>
                <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">{nat.rawBars.toLocaleString()}</dd>
                <dt className="text-[#FAFAFA]/50">Decision bars walked</dt>
                <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">{nat.decisionBars.toLocaleString()}</dd>
                <dt className="text-[#FAFAFA]/50">Incomplete forward horizon</dt>
                <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">
                  {nat.excludedIncomplete.toLocaleString()}
                </dd>
                <dt className="text-[#FAFAFA]/50">Invalid / missing price windows</dt>
                <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">
                  {nat.excludedInvalid.toLocaleString()}
                </dd>
              </dl>
              <p className="mt-1.5 text-[11px] text-[#FAFAFA]/45">
                Excluded and unresolved windows are omitted from eligible totals and are never classified as Label 0.
              </p>
            </CollapsibleDetail>

            <CollapsibleDetail title="Sampling & methodology" meta={estimate.sampling?.methodology ?? "LABEL_METHOD_V2"}>
              <ul className="space-y-1 text-[11.5px] leading-relaxed text-[#FAFAFA]/65">
                <li>
                  <strong className="font-medium text-[#FAFAFA]/85">Label rule:</strong> Entry at next-bar open; Label 1 when take-profit is touched before stop-loss inside the horizon, Label 0 on stop-loss or timeout (conservative intra-bar tie-break checks stop-loss first).
                </li>
                <li>
                  <strong className="font-medium text-[#FAFAFA]/85">Sampling policy:</strong> One chart per unique (symbol, decision bar). No sampling with replacement, no duplicated observations, and no synthetic augmentation.{" "}
                  {estimate.balance_mode === "match_minority"
                    ? "Balanced 50 / 50 mode globally trims the larger class down to the minority count (under-sampling)."
                    : "Keep-all mode writes every selected chart up to the per-symbol cap without trimming."}
                </li>
                <li>
                  <strong className="font-medium text-[#FAFAFA]/85">Provenance note:</strong> Neighbouring bars share overlapping chart history and outcome bars. Market data may update before execution; the post-run generation report remains the definitive record.
                </li>
              </ul>
            </CollapsibleDetail>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/**
 * Compact Final Review summary shown inside GenerateActions before launching a run (Section 12).
 */
export function FinalReviewDatasetSummary({
  estimate,
  previewState,
  requestedTotal,
  balanceMode,
  onEditSettings,
}: {
  estimate: ChartEstimate | null;
  previewState: DerivedPreviewState;
  requestedTotal: number;
  balanceMode: "match_minority" | "keep_all";
  onEditSettings: () => void;
}) {
  const nat = estimate?.ok && previewState.naturalCurrent ? resolveNaturalDistribution(estimate) : null;
  const notices = estimate?.ok && previewState.naturalCurrent ? buildPreviewNotices(estimate) : [];
  const plannedTotal = estimate?.ok && previewState.plannedCurrent ? estimate.final_total : null;
  const plannedL1Pct =
    estimate?.ok && previewState.plannedCurrent && estimate.final_total > 0
      ? ((100 * estimate.final_label1) / estimate.final_total).toFixed(1)
      : null;

  return (
    <div className="mb-3 rounded-xl border border-[#2E2E2E] bg-[#141414] p-3 text-[12px]" aria-label="Final dataset review">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold text-[#FAFAFA]">Final dataset review</p>
        <button
          type="button"
          onClick={onEditSettings}
          className="text-[11.5px] text-[#FAFAFA]/60 underline-offset-2 hover:text-[#FAFAFA] hover:underline"
        >
          Edit settings
        </button>
      </div>

      {nat && estimate?.ok ? (
        <dl className="mt-2 space-y-1.5 text-[11.5px]">
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-[#FAFAFA]/55">Natural population</dt>
            <dd className="text-right font-digits tabular-nums text-[#FAFAFA]">
              <span className="text-[#A6ECC8]">{fmtPct(nat.label1Pct)} L1</span> / {fmtPct(nat.label0Pct)} L0{" "}
              <span className="text-[#FAFAFA]/45">({nat.eligible.toLocaleString()})</span>
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-[#FAFAFA]/55">Planned output</dt>
            <dd className="text-right font-digits tabular-nums text-[#FAFAFA]">
              {plannedTotal != null ? plannedTotal.toLocaleString() : "—"} / {requestedTotal.toLocaleString()}
              {plannedL1Pct != null ? (
                <span className="text-[#FAFAFA]/55">
                  {" "}
                  ({balanceMode === "match_minority" ? "50 / 50 balanced" : `${plannedL1Pct}% L1`})
                </span>
              ) : null}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-[#FAFAFA]/55">Sampling</dt>
            <dd className="text-right text-[#FAFAFA]/75">
              1 unique observation / chart · no duplication
              {estimate.removed_for_balance > 0 ? ` · ${estimate.removed_for_balance.toLocaleString()} trimmed` : ""}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="mt-2 text-[11.5px] leading-relaxed text-[#FAFAFA]/65">
          {previewState.status === "calculating" || previewState.status === "stale" || previewState.status === "updating_sampling"
            ? "Dataset preview is still updating. You may wait a moment or generate using the exact validated settings."
            : "Market-data preview is currently unavailable. Requested output is " +
              `${requestedTotal.toLocaleString()} charts (${balanceMode === "match_minority" ? "balanced 50 / 50" : "keep all"}). Generation can still proceed; the post-run report will record exact counts.`}
        </p>
      )}

      {notices.filter((n) => n.severity !== "info").length > 0 ? (
        <ul className="mt-2 space-y-1 border-t border-[#262626] pt-2">
          {notices
            .filter((n) => n.severity !== "info")
            .slice(0, 3)
            .map((n) => (
              <li
                key={n.id}
                className={`text-[11.5px] ${n.severity === "problem" ? "text-[#FCA5A5]" : "text-[#FCD34D]"}`}
              >
                • {n.title}
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}
