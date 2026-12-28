import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import type { ReviewModel, ReviewRun } from "@/lib/api";
import { useOverviewRecord } from "@/features/workflow/overviewCache";
import { useRunsStore } from "@/state/runsStore";
import { modelName, runName } from "@/features/review/lib/naming";
import { pctUnits } from "@/features/review/lib/format";
import { withExperimentDestination } from "@/features/research/laboratory";

const INITIAL_VISIBLE = 6;

type RecentBacktestItem = {
  id: string;
  title: string;
  modelLabel: string | null;
  assetLabel: string | null;
  periodLabel: string | null;
  status: string;
  progress: number | null;
  returnPct: number | null;
  isEstimate: boolean;
  updatedMs: number;
  href: string;
};

function toMs(ts: number | string | null | undefined): number {
  if (typeof ts === "number" && Number.isFinite(ts)) {
    return ts > 1e12 ? ts : ts * 1000;
  }
  if (typeof ts === "string" && ts) {
    const parsed = Date.parse(ts);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

function statusLabel(status: string): string {
  switch (status) {
    case "succeeded":
      return "Completed";
    case "running":
      return "Running";
    case "queued":
    case "pending":
      return "Queued";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "interrupted":
      return "Interrupted";
    default:
      return status || "Unknown";
  }
}

function statusClass(status: string): string {
  switch (status) {
    case "succeeded":
      return "border-white/15 text-[#FAFAFA]/75";
    case "running":
      return "border-[#A6ECC8]/35 bg-[#A6ECC8]/10 text-[#A6ECC8]";
    case "queued":
    case "pending":
      return "border-[#FCD34D]/35 bg-[#FCD34D]/10 text-[#FCD34D]";
    case "failed":
    case "interrupted":
      return "border-[#FCA5A5]/35 bg-[#FCA5A5]/10 text-[#FCA5A5]";
    default:
      return "border-white/10 text-[#FAFAFA]/55";
  }
}

function formatDay(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  return raw.slice(0, 10);
}

function formatStamp(ms: number): string {
  if (!ms) return "";
  return new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

function resolveModelTitle(run: ReviewRun, models: ReviewModel[]): string | null {
  const trainerRunId = run.links?.trainer_run_id;
  const modelId = run.links?.model_id;
  const matched = models.find(
    (m) =>
      (trainerRunId && (m.training_run_id === trainerRunId || m.id === trainerRunId)) ||
      (modelId && m.id === modelId),
  );
  return matched ? modelName(matched).title : null;
}

export interface RecentBacktestsPanelProps {
  title?: string;
  hrefFor?: (href: string) => string;
}

export default function RecentBacktestsPanel({
  title = "Recent backtests",
  hrefFor,
}: RecentBacktestsPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const overview = useOverviewRecord().data;
  const runsById = useRunsStore((s) => s.runsById);
  const getRunRoute = useRunsStore((s) => s.getRunRoute);

  const items = useMemo<RecentBacktestItem[]>(() => {
    const models = overview?.models ?? [];
    const datasets = overview?.datasets ?? [];
    const validExpIds = new Set(
      (overview?.experiments ?? []).filter((e) => !e.archived).map((e) => e.id),
    );
    const byId = new Map<string, RecentBacktestItem>();

    // 1. Authoritative persisted backtest runs from overview (every distinct run ID preserved).
    for (const run of overview?.runs ?? []) {
      if (run.tool !== "backtester") continue;
      const bt = run.backtest;
      const perf = bt?.performance ?? null;
      const modelLabel = resolveModelTitle(run, models);
      const matchedDataset = run.links?.dataset_id
        ? datasets.find((d) => d.id === run.links?.dataset_id)
        : undefined;
      const datasetSymbols = Array.isArray(matchedDataset?.symbols)
        ? matchedDataset.symbols.join(", ")
        : typeof matchedDataset?.symbols === "string" && matchedDataset.symbols.trim()
          ? matchedDataset.symbols.trim()
          : null;
      const assetLabel = bt?.symbol || datasetSymbols;
      const startDay = formatDay(bt?.period?.start);
      const endDay = formatDay(bt?.period?.end);
      const periodLabel = startDay && endDay ? `${startDay} → ${endDay}` : startDay || endDay || null;

      // Preserve unambiguous single valid experiment context without guessing across multiple memberships.
      const validMembers = (run.experiment_ids ?? []).filter((id) => validExpIds.has(id));
      const basePath = `/tools/backtester/runs/${encodeURIComponent(run.id)}`;
      const contextualPath =
        validMembers.length === 1 ? withExperimentDestination(basePath, validMembers[0]) : basePath;
      const href = hrefFor ? hrefFor(contextualPath) : contextualPath;

      const userTitle =
        run.display_name?.trim() ||
        run.auto_name?.trim() ||
        (modelLabel
          ? assetLabel && !modelLabel.toUpperCase().includes(assetLabel.toUpperCase())
            ? `${assetLabel} · ${modelLabel}`
            : modelLabel
          : runName(run).title);

      byId.set(run.id, {
        id: run.id,
        title: userTitle,
        modelLabel,
        assetLabel,
        periodLabel,
        status: run.status,
        progress: typeof run.progress === "number" ? run.progress : null,
        returnPct: typeof perf?.return_pct === "number" && Number.isFinite(perf.return_pct) ? perf.return_pct : null,
        isEstimate: Boolean(perf?.estimate),
        updatedMs: toMs(run.updated_at || run.created_at),
        href,
      });
    }

    // 2. Include any in-session runs from runsStore not yet reflected in overview (never merging distinct IDs).
    for (const run of Object.values(runsById)) {
      if (run.tool !== "backtester") continue;
      if (byId.has(run.id)) {
        const existing = byId.get(run.id)!;
        // Reflect fresher live status/progress while keeping persisted metadata intact.
        if (run.status === "running" || run.status === "queued") {
          byId.set(run.id, {
            ...existing,
            status: run.status,
            progress: typeof run.progress === "number" ? run.progress : existing.progress,
            updatedMs: Math.max(existing.updatedMs, toMs(run.updated_at)),
          });
        }
        continue;
      }
      const route = getRunRoute(run);
      const href = hrefFor ? hrefFor(route) : route;
      byId.set(run.id, {
        id: run.id,
        title: run.message?.trim() ? `Backtest · ${run.message.trim().slice(0, 48)}` : "Backtest evaluation",
        modelLabel: null,
        assetLabel: null,
        periodLabel: null,
        status: run.status,
        progress: typeof run.progress === "number" ? run.progress : null,
        returnPct: null,
        isEstimate: false,
        updatedMs: toMs(run.updated_at),
        href,
      });
    }

    return Array.from(byId.values()).sort((a, b) => b.updatedMs - a.updatedMs);
  }, [overview, runsById, getRunRoute, hrefFor]);

  if (items.length === 0) return null;

  const visibleItems = showAll ? items : items.slice(0, INITIAL_VISIBLE);

  return (
    <section
      aria-label={title}
      className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D]"
      data-testid="recent-backtests-panel"
    >
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[13px] font-medium text-[#FAFAFA]/85 transition hover:text-[#FAFAFA]"
        >
          {expanded ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#FAFAFA]/55" aria-hidden />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-[#FAFAFA]/55" aria-hidden />
          )}
          <span className="truncate">{title}</span>
          <span className="rounded-full border border-white/[0.1] bg-[#141414] px-2 py-0.5 font-digits text-[11px] tabular-nums text-[#FAFAFA]/60">
            {items.length}
          </span>
        </button>
        <Link
          to={hrefFor ? hrefFor("/tools/run-log?tab=backtests") : "/tools/run-log?tab=backtests"}
          className="shrink-0 text-[12px] text-[#FAFAFA]/55 underline-offset-2 transition hover:text-[#FAFAFA] hover:underline"
        >
          All runs
        </Link>
      </div>

      {expanded ? (
        <div className="border-t border-[#2E2E2E] px-4 py-3">
          <ul className="space-y-1.5">
            {visibleItems.map((run) => {
              const showModel =
                run.modelLabel &&
                !run.title.toLowerCase().includes(run.modelLabel.toLowerCase());
              const showAsset =
                run.assetLabel &&
                !run.title.toLowerCase().includes(run.assetLabel.toLowerCase()) &&
                !(showModel && run.modelLabel?.toLowerCase().includes(run.assetLabel.toLowerCase()));
              return (
                <li
                  key={run.id}
                  className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-white/[0.06] bg-[#141414] px-3 py-2 text-[12.5px] transition hover:border-white/[0.14]"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-[#FAFAFA]">{run.title}</span>
                      <span
                        className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${statusClass(run.status)}`}
                      >
                        {statusLabel(run.status)}
                        {(run.status === "running" || run.status === "queued") && run.progress != null
                          ? ` · ${Math.round(run.progress * 100)}%`
                          : ""}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[#FAFAFA]/55">
                      {showModel ? <span className="truncate max-w-[240px]">{run.modelLabel}</span> : null}
                      {showAsset ? (
                        <>
                          {showModel ? <span aria-hidden="true">·</span> : null}
                          <span className="font-medium text-[#FAFAFA]/70">{run.assetLabel}</span>
                        </>
                      ) : null}
                      {run.periodLabel ? (
                        <>
                          {showModel || showAsset ? <span aria-hidden="true">·</span> : null}
                          <span className="font-digits tabular-nums">{run.periodLabel}</span>
                        </>
                      ) : null}
                      {run.updatedMs ? (
                        <>
                          {showModel || showAsset || run.periodLabel ? <span aria-hidden="true">·</span> : null}
                          <span>{formatStamp(run.updatedMs)}</span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {run.returnPct != null ? (
                      <span
                        className={`font-digits text-[12.5px] font-medium tabular-nums ${
                          run.isEstimate
                            ? "text-[#FAFAFA]/50"
                            : run.returnPct < 0
                              ? "text-[#FCA5A5]"
                              : "text-[#A6ECC8]"
                        }`}
                        title={run.isEstimate ? "Legacy label-payoff estimate (v1)" : "Recorded net return"}
                      >
                        {pctUnits(run.returnPct, 1, true)}
                        {run.isEstimate ? " est." : ""}
                      </span>
                    ) : null}
                    <Link
                      to={run.href}
                      className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11.5px] font-medium text-[#FAFAFA] transition hover:bg-white/[0.14]"
                    >
                      <ExternalLink className="h-3 w-3" aria-hidden />
                      Open
                    </Link>
                  </div>
                </li>
              );
            })}
          </ul>

          {items.length > INITIAL_VISIBLE ? (
            <div className="mt-2.5 flex justify-center">
              <button
                type="button"
                onClick={() => setShowAll((s) => !s)}
                className="text-[12px] text-[#FAFAFA]/60 transition hover:text-[#FAFAFA]"
              >
                {showAll ? "Show fewer" : `Show all ${items.length} backtests`}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
