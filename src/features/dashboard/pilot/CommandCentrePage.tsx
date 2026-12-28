import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { useUsage, useCreditSummary, type Usage } from "@/features/account/data";
import { useAuth } from "@/context/AuthContext";
import {
  type GlobalRun,
  type ReviewModel,
  type ReviewOverviewResponse,
  type ReviewRun,
} from "@/lib/api";
import { ensureOverview, refreshOverview, useOverviewRecord } from "@/features/workflow/overviewCache";
import { writeStoredContext } from "@/features/workflow/persistence";
import { useWorkflow } from "@/features/workflow/provider";
import { useRunsStore } from "@/state/runsStore";
import { toResearchPilot } from "@/features/research/pilotRoutes";
import { isOpaqueName, modelName, runName, TOOL_LABELS } from "@/features/review/lib/naming";
import { shortId } from "@/features/review/lib/format";
import { useFleetAnalytics } from "@/features/fleet/useFleetAnalytics";
import { readFleetCurrency, readFleetPeriod, writeFleetCurrency, writeFleetPeriod } from "@/features/fleet/prefs";
import type { AnalyticsPeriod } from "@/lib/api";
import { ExpandableCollection } from "@/features/workspace/collections";
import { focusRing, workspaceSurface } from "@/features/workspace/layout";
import { WorkspaceInfo } from "@/features/workspace/info";
import { classifyServiceFailure } from "@/lib/serviceFailure";
import { ServiceUnavailable } from "@/features/workspace/ServiceUnavailable";
import { BetaBanner } from "@/features/beta/BetaUI";
import { CommandAssistance } from "./commandAssistance";
import { OverviewFleetPerformance } from "./OverviewFleetPerformance";
import {
  EvaluationCoveragePanel,
  ResearchCompositionPanel,
} from "./OverviewResearchIntelligence";
import {
  computeEvaluationCoverage,
  computeResearchComposition,
  isLabSessionRun,
  normalizeRunTool,
  reconcileOverviewRuns,
  type EvaluationCoverage,
  type ReconciledRunEntry,
  type ReconciledRunMetrics,
} from "./overviewAnalytics";

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "interrupted"]);

type MetricLine = { text: string | null; tone?: "negative" | "positive"; limitation?: string | null };

function toolLabel(tool: string): string {
  if (tool === "trainer") return "Trainer";
  if (tool === "backtester") return "Backtester";
  return TOOL_LABELS[tool] || (tool === "unknown" ? "Run" : tool);
}

function artifactName(name?: string | null): boolean {
  if (!name) return true;
  const n = name.trim();
  if (isOpaqueName(n)) return true;
  return /\.(keras|h5|zip)$/i.test(n);
}

function labSubject(message?: string | null): string | null {
  if (!message) return null;
  const match = message.match(/^Lab:\s+(.+?)(?:\s+completed|\s+failed|\s+cancelled)?\.?$/i);
  if (!match) return null;
  const subject = match[1].trim();
  if (!subject || artifactName(subject)) return null;
  return subject.charAt(0).toUpperCase() + subject.slice(1);
}

function withoutBareIds(name: string): string {
  return name
    .replace(/(?:^|[·\s])(?:lab_)?\d{8}_\d{6}_[a-f0-9]+(?=$|[·\s])/gi, " ")
    .replace(/\s*·\s*(?:·\s*)+/g, " · ")
    .replace(/^\s*·\s*|\s*·\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function buildTitles(models: ReviewModel[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const model of models) {
    const named = modelName(model);
    const title = named.opaque ? named.derived : named.title;
    if (model.id) map.set(model.id, title);
    if (model.training_run_id) map.set(model.training_run_id, title);
  }
  return map;
}

function researchTitle(run: ReviewRun, titles: Map<string, string>): string {
  const lab = labSubject(run.message);
  if (isLabSessionRun(run) && lab) return lab;
  const named = runName(run, titles);
  const display = run.display_name?.trim();
  if (display && !artifactName(display)) return withoutBareIds(display) || display;
  const auto = run.auto_name?.trim();
  if (auto && !artifactName(auto)) return withoutBareIds(auto) || auto;
  if (normalizeRunTool(run) === "analysis" && lab) return lab;
  if (named.opaque) return toolLabel(normalizeRunTool(run));
  const title = withoutBareIds(artifactName(named.title) ? named.derived : named.title);
  return title || toolLabel(normalizeRunTool(run));
}

function entryTitle(entry: ReconciledRunEntry, titles: Map<string, string>): string {
  if (entry.overviewRun) return researchTitle(entry.overviewRun, titles);
  const display = entry.liveRun?.message?.trim();
  if (display && !artifactName(display)) return display.slice(0, 64);
  return `${toolLabel(entry.tool)} ${shortId(entry.id)}`;
}

function entryHref(entry: ReconciledRunEntry): string {
  if (entry.overviewRun) return runHref(entry.overviewRun);
  if (entry.liveRun) return runHref(entry.liveRun);
  return toResearchPilot(`/tools/run-log?tab=runs&scope=all`);
}

function metadataNote(run: ReviewRun): string | null {
  if (isLabSessionRun(run) && run.tool && run.tool !== "analysis") {
    return `Recorded tool is ${run.tool}. The session id and lab record identify this as analysis.`;
  }
  const hasAnalysis = Boolean(run.analysis_id) || typeof run.analysis?.artifact_count === "number";
  const hasTraining = Boolean(run.training);
  if (run.tool === "trainer" && hasAnalysis && !hasTraining) {
    return "Recorded tool is trainer. Analysis metadata is also stored, and no training metrics are recorded.";
  }
  if (run.tool === "analysis" && hasTraining) {
    return "Recorded tool is analysis. Training metrics are also stored on this run.";
  }
  return null;
}

function statusLabel(status: string): string {
  if (status === "succeeded" || status === "done") return "Completed";
  if (status === "failed") return "Failed";
  if (status === "running") return "Running";
  if (status === "queued" || status === "pending") return "Queued";
  if (status === "cancelled") return "Cancelled";
  if (status === "interrupted") return "Interrupted";
  return status ? status.charAt(0).toUpperCase() + status.slice(1) : "Not recorded";
}

function statusClass(status: string): string {
  if (status === "failed") return "text-[#FCA5A5]";
  if (status === "interrupted") return "text-[#FCD34D]";
  if (status === "running") return "text-[#A6ECC8]";
  return "text-[#FAFAFA]/70";
}

function when(sec?: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return "Not recorded";
  return new Date(sec * 1000).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function labelPct(v: number): string {
  if (v >= 0 && v <= 1) return `${Math.round(v * 10000) / 100}%`;
  return String(v);
}

function runHref(run: { route?: string | null; id: string; tool: string; status: string; message?: string | null }): string {
  if (isLabSessionRun(run)) return toResearchPilot(`/tools/analysis?session=${encodeURIComponent(run.id)}`);
  const stored = run.route || useRunsStore.getState().getRunRoute(run as GlobalRun);
  return toResearchPilot(stored);
}

function recoveryText(run?: ReviewRun): string {
  if (!run) return "Recovery detail is not in the loaded overview.";
  const ep = run.recovery?.resumable_from_epoch;
  if (typeof ep === "number") return `Checkpoint after epoch ${ep}. Continuation is approximate, not a guaranteed resume.`;
  if (run.recovery?.retry_only) return "No checkpoint. Retry only — this run cannot resume.";
  if (run.tool !== "trainer") return "No resume checkpoint is recorded for this tool.";
  return "Recovery detail is not in the loaded overview.";
}

function progressText(progress?: number | null): string | null {
  if (typeof progress !== "number" || !Number.isFinite(progress)) return null;
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  return `${pct}%`;
}

function recordedLine(run: ReviewRun): MetricLine {
  const tool = normalizeRunTool(run);
  if (tool === "training-chart-generator") {
    const stats = run.generator?.stats;
    const charts = typeof stats?.total_charts === "number" ? stats.total_charts : null;
    const symbols = typeof stats?.symbols_count === "number" ? stats.symbols_count : null;
    const entries = run.generator?.label_distribution
      ? Object.entries(run.generator.label_distribution).filter((entry): entry is [string, number] => typeof entry[1] === "number")
      : [];
    const parts = [
      charts != null ? `${charts} charts` : null,
      symbols != null ? `${symbols} ${symbols === 1 ? "symbol" : "symbols"}` : null,
      ...entries.slice(0, 3).map(([key, value]) => `label ${key} ${value}`),
    ].filter(Boolean);
    return { text: parts.length ? parts.join(" · ") : null };
  }
  if (tool === "trainer") {
    const metrics = run.training?.metrics;
    const accuracy = typeof metrics?.val_accuracy === "number" && Number.isFinite(metrics.val_accuracy) ? metrics.val_accuracy : null;
    const loss = typeof metrics?.val_loss === "number" && Number.isFinite(metrics.val_loss) ? metrics.val_loss : null;
    const accuracyText =
      accuracy == null
        ? null
        : accuracy >= 0 && accuracy <= 1
          ? `${(accuracy * 100).toFixed(1)}%`
          : accuracy > 1 && accuracy <= 100
            ? `${accuracy.toFixed(1)}%`
            : accuracy.toFixed(3);
    const parts = [accuracyText ? `val acc ${accuracyText}` : null, loss != null ? `val loss ${loss.toFixed(3)}` : null].filter(Boolean);
    return { text: parts.length ? parts.join(" · ") : null };
  }
  if (tool === "backtester") {
    const performance = run.backtest?.performance;
    if (!performance) return { text: null };
    const ret = typeof performance.return_pct === "number" ? performance.return_pct : null;
    const trades = typeof performance.trades === "number" ? performance.trades : null;
    const parts = [ret != null ? `net ${ret > 0 ? "+" : ""}${ret.toFixed(2)}%` : null, trades != null ? `${trades} trades` : null].filter(Boolean);
    return {
      text: parts.length ? parts.join(" · ") : null,
      tone: ret == null || ret === 0 ? undefined : ret < 0 ? "negative" : "positive",
      limitation: performance.estimate ? "Label-payoff estimate" : null,
    };
  }
  if (tool === "labeling-optimizer") {
    const best = run.optimizer?.best;
    const tp = typeof best?.best_tp === "number" ? labelPct(best.best_tp) : null;
    const sl = typeof best?.best_sl === "number" ? labelPct(best.best_sl) : null;
    const horizon = typeof best?.best_h === "number" ? String(best.best_h) : null;
    const parts = [tp && sl ? `TP ${tp} / SL ${sl}` : null, horizon ? `horizon ${horizon}` : null].filter(Boolean);
    return { text: parts.length ? parts.join(" · ") : null, limitation: "In-sample search" };
  }
  if (tool === "analysis") {
    const count = run.analysis?.artifact_count;
    return { text: typeof count === "number" ? `${count} ${count === 1 ? "artifact" : "artifacts"}` : null };
  }
  return { text: null };
}

function toneClass(tone?: "negative" | "positive"): string {
  if (tone === "negative") return "text-[#FCA5A5]";
  if (tone === "positive") return "text-[#A6ECC8]";
  return "text-[#FAFAFA]";
}

function Centre() {
  const { user } = useAuth();
  const accountId = user?.id ?? null;
  const usage = useUsage();
  const credits = useCreditSummary();
  const record = useOverviewRecord();
  const overview = record.accountId === accountId ? record.data : null;
  const overviewError = record.accountId === accountId ? record.error : null;
  const overviewLoading = !overview && (record.loading || record.accountId !== accountId);
  const runsById = useRunsStore((s) => s.runsById);
  const [fleetPeriod, setFleetPeriod] = useState<AnalyticsPeriod>(() => readFleetPeriod());
  const [fleetCurrency, setFleetCurrency] = useState<string | null>(() => readFleetCurrency());
  const fleet = useFleetAnalytics(fleetPeriod, fleetCurrency);

  useEffect(() => {
    if (!fleetCurrency && fleet.data?.selected_currency) {
      writeFleetCurrency(fleet.data.selected_currency);
      setFleetCurrency(fleet.data.selected_currency);
    }
  }, [fleet.data?.selected_currency, fleetCurrency]);
  const seen = useRef<Record<string, string>>({});
  const refreshTimer = useRef<number | null>(null);

  useEffect(() => {
    try {
      sessionStorage.removeItem("convolve:expand:v2:workspace-overview");
    } catch {
      /* private mode */
    }
  }, []);

  useEffect(() => {
    if (accountId) void ensureOverview(accountId);
  }, [accountId]);

  useEffect(() => {
    let finished = false;
    for (const run of Object.values(runsById)) {
      const before = seen.current[run.id];
      if (before && !TERMINAL.has(before) && TERMINAL.has(run.status)) finished = true;
      seen.current[run.id] = run.status;
    }
    if (!finished || !accountId) return;
    if (refreshTimer.current != null) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      void refreshOverview(accountId);
      usage.reload();
    }, 800);
  }, [runsById, accountId, usage.reload]);

  const reconciled = useMemo(() => reconcileOverviewRuns(overview, runsById), [overview, runsById]);
  const coverage = useMemo(() => computeEvaluationCoverage(overview), [overview]);
  const composition = useMemo(() => computeResearchComposition(reconciled.entries), [reconciled.entries]);
  const titles = useMemo(() => buildTitles(overview?.models ?? []), [overview]);
  const overviewFailure = overviewError ? classifyServiceFailure(new Error(overviewError)) : null;

  if (!overview && overviewFailure?.outage && !overviewLoading) {
    return (
      <div className="cv-workspace flex h-full min-h-0 flex-col overflow-y-auto font-sans text-[#FAFAFA]">
        <div className="flex flex-1 items-center justify-center px-4 py-10">
          <ServiceUnavailable
            failure={overviewFailure}
            onRetry={() => {
              if (accountId) void refreshOverview(accountId);
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="cv-workspace flex h-full min-h-0 flex-col overflow-y-auto font-sans text-[#FAFAFA]">
      <CommandAssistance />
      <BetaBanner />
      <div className="flex flex-col gap-2.5 pb-1 lg:min-h-full">
        {overview && overviewFailure ? (
          <ServiceUnavailable
            failure={overviewFailure}
            stale
            onRetry={() => {
              if (accountId) void refreshOverview(accountId);
            }}
            className="w-full max-w-none"
          />
        ) : null}

        {/* Band 1: Eight compact, actionable KPIs */}
        <OverviewKpiStrip
          data={overview}
          loading={overviewLoading}
          error={overviewError}
          reconciled={reconciled}
          coverage={coverage}
          fleet={fleet}
        />

        {/* Band 2: Prominent Fleet Performance + Two-Part Research Intelligence */}
        <div className="grid items-start gap-2.5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <OverviewFleetPerformance
            analytics={fleet}
            period={fleetPeriod}
            currency={fleetCurrency}
            onPeriod={(next) => {
              writeFleetPeriod(next);
              setFleetPeriod(next);
            }}
            onCurrency={(next) => {
              writeFleetCurrency(next);
              setFleetCurrency(next);
            }}
          />
          <div className="flex min-w-0 flex-col gap-2.5">
            <EvaluationCoveragePanel coverage={coverage} loading={overviewLoading} />
            <ResearchCompositionPanel
              buckets={composition}
              totalExecutions={reconciled.totalRuns}
              loading={overviewLoading}
            />
          </div>
        </div>

        {/* Band 3: Reconciled Execution Status + Research Continuation */}
        <div className="grid items-stretch gap-2.5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <OpsStatus
            reconciled={reconciled}
            overviewLoaded={Boolean(overview)}
            titles={titles}
            credits={credits}
          />
          <Continue
            data={overview}
            loading={overviewLoading}
            error={overviewError}
            accountId={accountId}
            refreshing={record.loading && Boolean(overview)}
          />
        </div>

        {/* Band 4: Compact collapsed-by-default secondary collections (1 balanced row on desktop) */}
        <div className="grid items-start gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <Projects data={overview} loading={overviewLoading} />
          <RecentRuns data={overview} loading={overviewLoading} titles={titles} />
          <NeedsAttention overview={overview} reconciled={reconciled} titles={titles} />
          <SecondaryInventory data={overview} usage={usage.data} composition={composition} />
        </div>
      </div>
    </div>
  );
}

type KpiTile = {
  id: string;
  label: string;
  value: string;
  to: string;
  tone?: "positive" | "negative" | "muted";
  emphasis?: boolean;
  note?: string;
};

function OverviewKpiStrip({
  data,
  loading,
  error,
  reconciled,
  coverage,
  fleet,
}: {
  data: ReviewOverviewResponse | null;
  loading: boolean;
  error: string | null;
  reconciled: ReconciledRunMetrics;
  coverage: EvaluationCoverage | null;
  fleet: ReturnType<typeof useFleetAnalytics>;
}) {
  const pending = !data;
  const activeExperiments = data
    ? (data.experiments ?? []).filter((e) => !e.archived).length
    : null;

  const fleetReady = Boolean(fleet.data);
  const fleetUnavailable = Boolean(fleet.error && !fleet.data);
  const liveBots = fleetReady ? fleet.data!.scopes.active_fleet.bot_count : null;
  const profitableBots = fleetReady
    ? fleet.data!.bots.filter((b) => typeof b.net_trading_pnl === "number" && Number.isFinite(b.net_trading_pnl) && b.net_trading_pnl > 0).length
    : null;

  const tiles: KpiTile[] = [
    {
      id: "runs",
      label: "Research runs",
      value: pending ? (loading ? "…" : "—") : String(reconciled.totalRuns),
      to: toResearchPilot("/tools/run-log?tab=runs&scope=all"),
      tone: pending ? "muted" : undefined,
      note: reconciled.foldedAssetRuns > 0
        ? `${reconciled.totalRuns} total executions (${reconciled.standaloneRuns} standalone + ${reconciled.foldedAssetRuns} asset-producing)`
        : undefined,
    },
    {
      id: "models",
      label: "Trained models",
      value: pending ? (loading ? "…" : "—") : String(coverage?.totalTrained ?? 0),
      to: toResearchPilot("/tools/run-log?tab=models&source=trained"),
      tone: pending ? "muted" : undefined,
    },
    {
      id: "datasets",
      label: "Datasets",
      value: pending ? (loading ? "…" : "—") : String(data.datasets.length),
      to: toResearchPilot("/tools/run-log?tab=datasets"),
      tone: pending ? "muted" : undefined,
    },
    {
      id: "experiments",
      label: "Experiments",
      value: activeExperiments == null ? (loading ? "…" : "—") : String(activeExperiments),
      to: toResearchPilot("/tools/run-log?tab=experiments"),
      tone: pending ? "muted" : undefined,
    },
    {
      id: "active",
      label: "Active ops",
      value: String(reconciled.activeCount),
      to: toResearchPilot("/tools/run-log?tab=runs&scope=all&status=active"),
      emphasis: reconciled.activeCount > 0,
      tone: reconciled.activeCount > 0 ? "positive" : undefined,
    },
    {
      id: "bots",
      label: "Active paper bots",
      value: fleetUnavailable ? "—" : liveBots == null ? (fleet.loading ? "…" : "—") : String(liveBots),
      to: "/tools/deploy/fleet/bots?filter=active",
      tone: fleetUnavailable || (!fleetReady && !fleet.loading) ? "muted" : undefined,
      note: fleetUnavailable ? "Fleet unavailable" : undefined,
    },
    {
      id: "profitable",
      label: "Profitable bots",
      value: fleetUnavailable ? "—" : profitableBots == null ? (fleet.loading ? "…" : "—") : String(profitableBots),
      to: "/tools/deploy/fleet/bots?filter=profitable",
      tone:
        fleetUnavailable || (!fleetReady && !fleet.loading)
          ? "muted"
          : profitableBots != null && profitableBots > 0
            ? "positive"
            : undefined,
      note: fleetUnavailable ? "Fleet unavailable" : "Paper bots with positive recorded net P&L",
    },
    {
      id: "evaluated",
      label: "Evaluated models",
      value: pending ? (loading ? "…" : "—") : String(coverage?.evaluated ?? 0),
      to: toResearchPilot("/tools/run-log?tab=models&source=trained&evaluated=yes"),
      tone: pending ? "muted" : undefined,
      note: coverage ? `${coverage.evaluated} of ${coverage.totalTrained} eligible trained models` : undefined,
    },
  ];

  return (
    <div>
      {error && !data ? <p className="mb-1.5 text-[12px] text-[#FCA5A5]">Account inventory is temporarily unavailable.</p> : null}
      <section aria-label="Workspace key metrics" className={`${workspaceSurface} overflow-hidden`}>
        <div className="flex items-stretch">
          <div className="grid min-w-0 flex-1 grid-cols-2 sm:grid-cols-4 xl:grid-cols-8">
            {tiles.map((tile) => {
              const valueClass =
                tile.tone === "positive"
                  ? "text-[#A6ECC8]"
                  : tile.tone === "negative"
                    ? "text-[#FCA5A5]"
                    : tile.tone === "muted"
                      ? "text-[#FAFAFA]/35"
                      : "text-[#FAFAFA]";

              return (
                <Link
                  key={tile.id}
                  to={tile.to}
                  title={tile.note}
                  className={`${focusRing} group block min-w-0 border-b border-[#2E2E2E] border-t-2 px-3 py-2 transition hover:bg-[#141414] sm:border-r xl:border-b-0 ${
                    tile.emphasis ? "border-t-[#A6ECC8]" : "border-t-transparent"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[11.5px] leading-tight text-[#FAFAFA]/55 transition group-hover:text-[#FAFAFA]/80">
                      {tile.label}
                    </span>
                    <ArrowUpRight
                      className="h-3 w-3 shrink-0 text-[#FAFAFA]/20 transition group-hover:text-[#A6ECC8]"
                      aria-hidden
                    />
                  </div>
                  <p className={`mt-1 font-digits text-[21px] font-semibold leading-none tabular-nums tracking-[-0.03em] ${valueClass}`}>
                    {tile.value}
                  </p>
                </Link>
              );
            })}
          </div>
          <div className="flex items-start border-l border-[#2E2E2E]/60 px-1.5 pt-1.5">
            <WorkspaceInfo label="How Overview KPIs are scoped">
              <p>
                <strong>Research runs</strong> counts all reconciled executions in the loaded overview (newest 500 discovered runs plus live session runs). Search Hub&apos;s default All runs view folds runs that already produced a listed Model or Dataset; clicking Research runs opens Search Hub with all executions shown.
              </p>
              <p className="mt-1.5">
                <strong>Trained models</strong> and <strong>Evaluated models</strong> share the exact same population (eligible non-archived trained models, with at least one succeeded backtest for Evaluated).
              </p>
              <p className="mt-1.5">
                <strong>Active / Profitable paper bots</strong> reflect the live paper Fleet endpoint. Unavailable Fleet data renders as —, never zero.
              </p>
            </WorkspaceInfo>
          </div>
        </div>
      </section>
    </div>
  );
}

function OpsStatus({
  reconciled,
  overviewLoaded,
  titles,
  credits,
}: {
  reconciled: ReconciledRunMetrics;
  overviewLoaded: boolean;
  titles: Map<string, string>;
  credits: ReturnType<typeof useCreditSummary>;
}) {
  const rows: { key: string; label: string; value: number | null; fill: string; statusParam: string }[] = [
    { key: "running", label: "Running", value: reconciled.running.length, fill: "#A6ECC8", statusParam: "running" },
    { key: "queued", label: "Queued", value: reconciled.queued.length, fill: "rgba(250,250,250,0.55)", statusParam: "queued" },
    { key: "completed", label: "Completed", value: overviewLoaded ? reconciled.completedCount : null, fill: "rgba(250,250,250,0.82)", statusParam: "completed" },
    { key: "failed", label: "Failed", value: overviewLoaded ? reconciled.failedRuns.length : null, fill: "#FCA5A5", statusParam: "failed" },
    { key: "interrupted", label: "Interrupted", value: overviewLoaded ? reconciled.interruptedRuns.length : null, fill: "#FCD34D", statusParam: "interrupted" },
    { key: "cancelled", label: "Cancelled", value: overviewLoaded ? reconciled.cancelledCount : null, fill: "rgba(250,250,250,0.32)", statusParam: "cancelled" },
  ];

  const known = rows.filter((r) => r.value != null && r.value > 0);
  const totalKnown = known.reduce((a, r) => a + (r.value as number), 0);
  const live = [...reconciled.running.slice(0, 2), ...reconciled.queued.slice(0, 1)];
  const creditData = credits.data;
  const enforced = creditData?.mode === "enforce";
  const availableLabel = !creditData
    ? credits.loading
      ? "…"
      : "—"
    : creditData.unlimited
      ? "Unlimited"
      : enforced
        ? creditData.balance.toLocaleString()
        : "Beta";

  return (
    <section aria-label="Execution status" className={`${workspaceSurface} flex h-full min-h-0 min-w-0 flex-col justify-between p-3.5`}>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[13.5px] font-medium tracking-[-0.01em] text-[#FAFAFA]">Execution</h2>
            <WorkspaceInfo label="How execution outcomes and Needs attention reconcile">
              <p>
                Reconciles persisted overview runs (newest 500 discovered) with live in-session runs deduplicated by canonical run ID.
              </p>
              <p className="mt-1.5">
                Needs attention lists every reconciled interrupted and failed run — its total always equals Failed + Interrupted shown here.
              </p>
              {reconciled.foldedAssetRuns > 0 ? (
                <p className="mt-1.5">
                  Scope note: {reconciled.foldedAssetRuns} asset-producing runs are included in these execution totals; Search Hub&apos;s default All runs list folds them under Models and Datasets unless &ldquo;All executions&rdquo; is toggled on.
                </p>
              ) : null}
            </WorkspaceInfo>
          </div>
          <div className="flex items-center gap-2.5 text-[11.5px]">
            {reconciled.activeCount === 0 ? (
              <span className="text-[#FAFAFA]/50">Idle</span>
            ) : (
              <span className="text-[#A6ECC8]">
                {reconciled.running.length} running
                {reconciled.queued.length > 0 ? ` · ${reconciled.queued.length} queued` : ""}
              </span>
            )}
            {reconciled.attentionCount > 0 ? (
              <span className="font-digits tabular-nums text-[#FCD34D]">
                · {reconciled.attentionCount} need attention
              </span>
            ) : null}
          </div>
        </div>

        {/* Proportional outcome bar */}
        <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-[#222222]" aria-hidden>
          {totalKnown > 0
            ? known.map((row) => (
                <div
                  key={row.key}
                  className="h-full"
                  style={{ width: `${((row.value as number) / totalKnown) * 100}%`, background: row.fill }}
                  title={`${row.label}: ${row.value}`}
                />
              ))
            : null}
        </div>

        {/* Interactive reconciled status chips */}
        <ul className="mt-2 flex flex-wrap gap-x-1.5 gap-y-1 text-[11.5px]">
          {rows.map((row) => (
            <li key={row.key}>
              <Link
                to={toResearchPilot(`/tools/run-log?tab=runs&scope=all&status=${encodeURIComponent(row.statusParam)}`)}
                className={`${focusRing} inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[#FAFAFA]/60 transition hover:bg-[#141414] hover:text-[#FAFAFA]`}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: row.fill }} />
                <span>{row.label}</span>
                <span className="font-digits font-medium tabular-nums text-[#FAFAFA]">
                  {row.value == null ? "—" : row.value}
                </span>
              </Link>
            </li>
          ))}
        </ul>

        {live.length > 0 ? (
          <ul className="mt-2 border-t border-white/[0.06] pt-1.5">
            {live.map((entry) => (
              <LiveJob key={entry.id} entry={entry} titles={titles} />
            ))}
          </ul>
        ) : null}
      </div>

      {/* Compact credits & billing footer */}
      <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-white/[0.06] pt-2 text-[11.5px]">
        <div className="flex items-baseline gap-2">
          <span className="text-[#FAFAFA]/50">Credits</span>
          <span className="font-digits text-[13.5px] font-semibold tabular-nums text-[#FAFAFA]">{availableLabel}</span>
          {credits.error && !creditData ? (
            <span className="text-[#FCA5A5]">Unavailable</span>
          ) : creditData ? (
            <span className="text-[#FAFAFA]/40">
              {creditData.unlimited
                ? `Recorded balance ${creditData.balance.toLocaleString()}`
                : enforced
                  ? "Research credits active"
                  : "Credit charging off"}
            </span>
          ) : null}
        </div>
        <Link
          to="/account?tab=billing"
          className={`${focusRing} text-[#FAFAFA]/65 underline-offset-2 transition hover:text-[#FAFAFA] hover:underline`}
        >
          Billing
        </Link>
      </div>
    </section>
  );
}

function LiveJob({ entry, titles }: { entry: ReconciledRunEntry; titles: Map<string, string> }) {
  const pct = progressText(entry.liveRun?.progress ?? entry.overviewRun?.progress);
  return (
    <li className="flex items-center justify-between gap-2 py-0.5 text-[12px]">
      <Link to={entryHref(entry)} className="flex min-w-0 items-center gap-2 text-[#FAFAFA]/85 hover:text-[#FAFAFA]">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#A6ECC8]" aria-hidden />
        <span className="truncate">{entryTitle(entry, titles)}</span>
      </Link>
      <span className="shrink-0 font-digits tabular-nums text-[#FAFAFA]/75">
        {pct ?? (entry.status === "queued" ? "Queued" : "Running")}
      </span>
    </li>
  );
}

function Continue({
  data,
  loading,
  error,
  accountId,
  refreshing,
}: {
  data: ReviewOverviewResponse | null;
  loading: boolean;
  error: string | null;
  accountId: string | null;
  refreshing: boolean;
}) {
  const workflow = useWorkflow();
  const { user } = useAuth();
  const retry = () => {
    if (accountId) void refreshOverview(accountId);
  };
  const title = workflow.context.title || (workflow.context.asset ? workflow.context.asset.id : "No research selected");
  const primary = workflow.primary;

  return (
    <section
      aria-label="Continue research"
      className={`${workspaceSurface} flex h-full min-h-0 min-w-0 flex-col justify-between p-3.5`}
      style={primary ? { borderTopColor: "#A6ECC8", borderTopWidth: 2 } : undefined}
      aria-busy={loading && !data}
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[13.5px] font-medium tracking-[-0.01em] text-[#FAFAFA]">Continue research</h2>
            {refreshing ? <span className="text-[11px] text-[#FAFAFA]/45">Refreshing…</span> : null}
          </div>
          <WorkspaceInfo label="How this research context is chosen">
            <p>A selected research context is an asset you explicitly adopted. A suggestion is the newest running job or latest linked record, and is not saved.</p>
            <p className="mt-1.5">Opening a route never starts a computation and is not a performance recommendation.</p>
          </WorkspaceInfo>
        </div>

        {loading && !data ? <p className="mt-2 text-[12px] text-[#FAFAFA]/55">Loading recorded research…</p> : null}
        {error && !data ? (
          <div className="mt-2 flex items-center gap-3">
            <p className="text-[12px] text-[#FCA5A5]">Recorded research unavailable.</p>
            <button
              type="button"
              className="rounded-md border border-[#2E2E2E] px-2.5 py-1 text-[12px] text-[#FAFAFA]"
              onClick={retry}
            >
              Retry
            </button>
          </div>
        ) : null}

        {!error || data ? (
          <div className="mt-2">
            <p className="truncate text-[13.5px] font-medium text-[#FAFAFA]">{title}</p>
            <p className="mt-0.5 text-[11.5px] text-[#FAFAFA]/50">
              {workflow.context.selection === "none"
                ? "Select an experiment, model, or dataset in Search Hub."
                : workflow.context.selection === "suggestion"
                  ? "Suggested from latest recorded research"
                  : "Selected active research context"}
            </p>
            {primary?.limitation ? (
              <p className="mt-1 text-[11.5px] text-[#FCD34D]/85">{primary.limitation}</p>
            ) : null}
          </div>
        ) : null}
      </div>

      {!error || data ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {primary ? (
            <Link
              to={primary.to}
              className={`${focusRing} inline-flex h-8 items-center rounded-md bg-[#FAFAFA] px-3.5 text-[12.5px] font-semibold text-[#050505] transition hover:bg-white/90`}
            >
              {primary.label}
            </Link>
          ) : (
            <Link
              to={toResearchPilot("/tools/run-log?tab=experiments")}
              className={`${focusRing} inline-flex h-8 items-center rounded-md bg-[#FAFAFA] px-3.5 text-[12.5px] font-semibold text-[#050505] transition hover:bg-white/90`}
            >
              Open Search Hub
            </Link>
          )}
          {workflow.context.selection === "explicit" && user?.id ? (
            <button
              type="button"
              className="text-[12px] text-[#FAFAFA]/60 underline-offset-2 hover:text-[#FAFAFA] hover:underline"
              onClick={() => writeStoredContext(user.id, null)}
            >
              Clear selection
            </button>
          ) : null}
          {workflow.context.selection === "explicit" || workflow.context.selection === "suggestion" ? (
            <Link
              to="/tools/run-log"
              className="text-[12px] text-[#FAFAFA]/60 underline-offset-2 hover:text-[#FAFAFA] hover:underline"
            >
              Change research
            </Link>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function SecondaryInventory({
  data,
  usage,
  composition,
}: {
  data: ReviewOverviewResponse | null;
  usage: Usage | null;
  composition: ReturnType<typeof computeResearchComposition>;
}) {
  const secondary = composition.filter((b) => b.count > 0).map((b) => `${b.label} ${b.count}`);
  const count = secondary.length + 1;
  if (!data && !usage) return null;
  return (
    <ExpandableCollection
      id="overview-secondary-inventory"
      title="Inventory details"
      count={count}
      preview="none"
      persistenceScope="workspace-overview"
      status={secondary.length ? secondary[0] : undefined}
      empty={<span>No secondary inventory in this overview.</span>}
      items={[
        ...(secondary.length
          ? [
              <div key="inst" className="px-3.5 py-2.5 text-[12px] leading-snug text-[#FAFAFA]/70">
                Reconciled instrument executions ·{" "}
                <span className="font-digits tabular-nums text-[#FAFAFA]">{secondary.join(" · ")}</span>
              </div>,
            ]
          : []),
        ...(usage?.resources
          ? [
              <div key="reg" className="px-3.5 py-2.5 text-[12px] leading-snug text-[#FAFAFA]/70">
                Account registrations · datasets{" "}
                <span className="font-digits tabular-nums text-[#FAFAFA]">{usage.resources.datasets}</span>
                <span className="mx-1.5 text-[#FAFAFA]/30">·</span>
                models <span className="font-digits tabular-nums text-[#FAFAFA]">{usage.resources.models}</span>
                <span className="mx-1.5 text-[#FAFAFA]/30">·</span>
                bots <span className="font-digits tabular-nums text-[#FAFAFA]">{usage.resources.bots}</span>
              </div>,
            ]
          : [
              <div key="reg-miss" className="px-3.5 py-2.5 text-[12px] text-[#FAFAFA]/55">
                Registration counts unavailable.{" "}
                <Link to="/tools/run-log" className="text-[#FAFAFA] underline underline-offset-2">
                  Open Search Hub
                </Link>
              </div>,
            ]),
      ]}
    />
  );
}

function RecentRuns({
  data,
  loading,
  titles,
}: {
  data: ReviewOverviewResponse | null;
  loading: boolean;
  titles: Map<string, string>;
}) {
  const all = [...(data?.runs ?? [])].sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  const latest = all[0];
  return (
    <div className="min-w-0">
      {loading && !data ? <p className="text-[12px] text-[#FAFAFA]/55">Loading recent runs…</p> : null}
      {!loading && !data ? <p className="text-[12px] text-[#FCA5A5]">Recent runs unavailable.</p> : null}
      {data ? (
        <ExpandableCollection
          id="overview-recent"
          title="Recent research"
          count={all.length}
          preview="none"
          persistenceScope="workspace-overview"
          status={latest ? `${toolLabel(normalizeRunTool(latest))} · ${statusLabel(latest.status)}` : undefined}
          aside={
            <Link
              to={toResearchPilot("/tools/run-log?tab=runs&scope=all")}
              className="text-[12px] text-[#FAFAFA]/60 underline-offset-2 transition hover:text-[#FAFAFA] hover:underline"
            >
              All runs
            </Link>
          }
          empty={<span>No runs in this overview.</span>}
          items={all.map((run) => (
            <div key={run.id} className="px-3.5">
              <RecentRow run={run} titles={titles} />
            </div>
          ))}
        />
      ) : null}
    </div>
  );
}

function RecentRow({ run, titles }: { run: ReviewRun; titles: Map<string, string> }) {
  const tool = normalizeRunTool(run);
  const title = researchTitle(run, titles);
  const note = metadataNote(run);
  const line = recordedLine(run);
  return (
    <div className="flex items-start gap-2 py-2">
      <Link to={runHref(run)} className="min-w-0 flex-1">
        <span className="grid gap-x-2.5 gap-y-0.5 sm:grid-cols-[5.5rem_minmax(0,1fr)_auto] sm:items-baseline">
          <span className="text-[11.5px] text-[#FAFAFA]/60">{toolLabel(tool)}</span>
          <span className="truncate text-[13px] font-medium leading-snug text-[#FAFAFA]">{title}</span>
          <span className={`text-[11.5px] sm:text-right ${statusClass(run.status)}`}>
            {statusLabel(run.status)}
            <span className="text-[#FAFAFA]/35"> · </span>
            <time
              dateTime={
                Number.isFinite(run.finished_at || run.updated_at)
                  ? new Date((run.finished_at || run.updated_at) * 1000).toISOString()
                  : undefined
              }
            >
              {when(run.finished_at || run.updated_at)}
            </time>
          </span>
          {line.text ? (
            <span className={`font-digits text-[12px] tabular-nums sm:col-start-2 ${toneClass(line.tone)}`}>
              {line.text}
            </span>
          ) : null}
        </span>
        {line.limitation ? (
          <span className="mt-0.5 block text-[11.5px] text-[#FCD34D] sm:pl-[calc(5.5rem+0.625rem)]">
            {line.limitation}
          </span>
        ) : null}
        {note ? (
          <span className="mt-0.5 block text-[11.5px] text-[#FAFAFA]/45 sm:pl-[calc(5.5rem+0.625rem)]">{note}</span>
        ) : null}
      </Link>
    </div>
  );
}

function Projects({
  data,
  loading,
}: {
  data: ReviewOverviewResponse | null;
  loading: boolean;
}) {
  const folders = (data?.experiments ?? []).filter((folder) => !folder.archived);
  const unassigned = data?.unassigned?.total ?? 0;
  const current = [...folders].sort(
    (a, b) => (b.last_activity_at ?? b.updated_at ?? 0) - (a.last_activity_at ?? a.updated_at ?? 0),
  )[0];

  return (
    <div className="min-w-0">
      {loading && !data ? <p className="text-[12px] text-[#FAFAFA]/55">Loading experiments…</p> : null}
      {!loading && !data ? <p className="text-[12px] text-[#FCA5A5]">Experiments unavailable.</p> : null}
      {data ? (
        <ExpandableCollection
          id="overview-projects"
          title="Experiments"
          count={folders.length}
          preview="none"
          persistenceScope="workspace-overview"
          status={unassigned > 0 ? `${unassigned} unorganised` : current ? current.name : undefined}
          aside={
            <Link
              to={toResearchPilot("/tools/run-log?tab=experiments")}
              className="text-[12px] text-[#FAFAFA]/60 underline-offset-2 transition hover:text-[#FAFAFA] hover:underline"
            >
              Open
            </Link>
          }
          empty={<span>No experiment folders yet.</span>}
          items={folders.map((folder) => (
            <Link
              key={folder.id}
              to={toResearchPilot(`/tools/run-log?tab=experiments&experiment=${encodeURIComponent(folder.id)}`)}
              className="flex items-center justify-between gap-2 px-3.5 py-2 text-[12.5px] transition hover:bg-[#141414]"
            >
              <span className="truncate text-[#FAFAFA]">{folder.name}</span>
              <span className="shrink-0 font-digits text-[11.5px] tabular-nums text-[#FAFAFA]/55">
                {folder.counts.models}m · {folder.counts.datasets}d · {folder.counts.runs}r
              </span>
            </Link>
          ))}
        />
      ) : null}
    </div>
  );
}

function NeedsAttention({
  overview,
  reconciled,
  titles,
}: {
  overview: ReviewOverviewResponse | null;
  reconciled: ReconciledRunMetrics;
  titles: Map<string, string>;
}) {
  const { interruptedRuns, failedRuns, attentionCount } = reconciled;
  if (!overview && attentionCount === 0) return null;

  const items = [
    ...interruptedRuns.map((entry) => (
      <div key={`i-${entry.id}`} className="px-3.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <Link to={entryHref(entry)} className="min-w-0 truncate text-[12.5px] text-[#FAFAFA]/90 hover:text-[#FAFAFA]">
            {entryTitle(entry, titles)}
          </Link>
          <span className="shrink-0 text-[11.5px] text-[#FCD34D]">Interrupted</span>
        </div>
        <p className="mt-0.5 text-[11.5px] leading-snug text-[#FAFAFA]/50">{recoveryText(entry.overviewRun)}</p>
      </div>
    )),
    ...failedRuns.map((entry) => (
      <div key={`f-${entry.id}`} className="px-3.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <Link to={entryHref(entry)} className="min-w-0 truncate text-[12.5px] text-[#FAFAFA]/90 hover:text-[#FAFAFA]">
            {entryTitle(entry, titles)}
          </Link>
          <span className="shrink-0 text-[11.5px] text-[#FCA5A5]">Failed</span>
        </div>
      </div>
    )),
  ];

  return (
    <ExpandableCollection
      id="overview-needs-attention"
      title="Needs attention"
      count={attentionCount}
      preview="none"
      persistenceScope="workspace-overview"
      status={
        attentionCount === 0
          ? "Clear"
          : `${interruptedRuns.length} int · ${failedRuns.length} fail`
      }
      empty={<span>No interrupted or failed runs in this overview.</span>}
      items={items}
    />
  );
}

export default function CommandCentrePage() {
  return <Centre />;
}
