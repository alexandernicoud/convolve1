import { AlertTriangle, ArrowRight, FolderPlus, Star } from "lucide-react";
import { useMemo } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { ExperimentFolder, ReviewDataset, ReviewModel, ReviewRun } from "@/lib/api";
import { useReview } from "../ReviewContext";
import { formatDuration, formatPeriod, formatRelative, int, pctFrac } from "../lib/format";
import { formatBytes, formatComputeTime } from "../lib/activity";
import { TOOL_LABELS, formatSymbols } from "../lib/naming";
import { useRunRoute } from "../components/assets";
import { scopedPath } from "@/features/research/pilotRoutes";
import { useResearchPilot } from "@/features/research/pilotScope";
import { ActivityChart } from "../components/ActivityChart";
import { btn, cx, Panel, panelLink, StatusPill, surface } from "../components/primitives";

/**
 * Search Hub Overview — dense research activity dashboard.
 * Experiment folder management lives on the Experiments tab.
 */
export function OverviewView() {
  const { data, setTab, names, open } = useReview();
  const [, setParams] = useSearchParams();
  const navigate = useNavigate();
  const routeFor = useRunRoute();

  const experiments = useMemo(() => (data?.experiments ?? []).filter((e) => !e.archived), [data?.experiments]);
  const recentExperiments = useMemo(
    () =>
      [...experiments]
        .sort((a, b) => (b.last_activity_at ?? b.updated_at ?? 0) - (a.last_activity_at ?? a.updated_at ?? 0))
        .slice(0, 4),
    [experiments],
  );
  const recentRuns = useMemo(
    () => [...(data?.runs ?? [])].sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).slice(0, 5),
    [data?.runs],
  );
  const favModels = useMemo(
    () => (data?.models ?? []).filter((m) => m.favorite && !m.archived).slice(0, 6),
    [data?.models],
  );
  const favDatasets = useMemo(
    () => (data?.datasets ?? []).filter((d) => d.favorite && !d.archived).slice(0, 4),
    [data?.datasets],
  );
  const expById = useMemo(() => {
    const m = new Map<string, ExperimentFolder>();
    for (const e of data?.experiments ?? []) m.set(e.id, e);
    return m;
  }, [data?.experiments]);
  const modelStorage = useMemo(() => {
    let sum = 0;
    let any = false;
    for (const m of data?.models ?? []) {
      if (typeof m.byte_size === "number" && m.byte_size > 0) {
        sum += m.byte_size;
        any = true;
      }
    }
    return any ? sum : null;
  }, [data?.models]);
  const totalCompute = useMemo(() => {
    let sum = 0;
    let any = false;
    for (const r of data?.runs ?? []) {
      if (typeof r.duration_s === "number" && r.duration_s >= 0) {
        sum += r.duration_s;
        any = true;
      }
    }
    return any ? sum : null;
  }, [data?.runs]);

  if (!data) return null;

  const unassignedTotal = data.unassigned?.total ?? 0;
  const active = data.runs.filter((r) => r.status === "running" || r.status === "queued");
  const interrupted = data.runs.filter((r) => r.status === "interrupted");
  const failed = data.runs.filter((r) => r.status === "failed").slice(0, 3);
  const needsAttention = [...interrupted, ...failed].slice(0, 5);

  const openExperiment = (id: string) =>
    setParams((p) => {
      p.set("tab", "experiments");
      p.set("experiment", id);
      return p;
    });

  const s = data.summary;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight text-white">Overview</h1>
          <p className="mt-0.5 text-[13px] text-white/40">Research activity and library at a glance</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={cx(btn, "bg-white text-black hover:bg-white/90")}
            onClick={() => {
              setTab("experiments");
            }}
          >
            <FolderPlus className="h-4 w-4" />
            New Experiment
          </button>
          <button type="button" className={btn} onClick={() => setTab("experiments")}>
            Experiments
          </button>
        </div>
      </header>

      {/* Compact summary strip */}
      <section className={cx(surface, "grid grid-cols-3 gap-px overflow-hidden sm:grid-cols-6")}>
        {(
          [
            ["Experiments", s.totalExperiments ?? experiments.length, () => setTab("experiments")],
            ["Runs", s.totalRuns, () => setTab("runs")],
            ["Models", s.totalModels, () => setTab("models")],
            ["Datasets", s.totalDatasets, () => setTab("datasets")],
            ["Active", s.runningRuns, () => setTab("runs")],
            ["Interrupted", s.interruptedRuns ?? 0, () => setTab("runs")],
          ] as const
        ).map(([label, value, onClick], i) => (
          <button
            key={label}
            type="button"
            onClick={onClick}
            className={cx(
              "bg-black px-3 py-3 text-left transition hover:bg-white/[0.03] focus:outline-none focus-visible:bg-white/[0.05]",
              i > 0 && "border-l border-white/[0.08]",
            )}
          >
            <div className="text-[11.5px] text-white/40">{label}</div>
            <div
              className={cx(
                "mt-1 font-digits text-[22px] font-semibold tabular-nums leading-none",
                label === "Interrupted" && value ? "text-amber-200/85" : "text-white",
              )}
            >
              {int(value)}
            </div>
          </button>
        ))}
      </section>

      <div className="grid gap-4 xl:grid-cols-12">
        {/* Main column */}
        <div className="min-w-0 space-y-4 xl:col-span-8">
          <ActivityChart runs={data.runs} />

          <Panel
            title="Recent activity"
            description="Latest runs across the workspace"
            aside={
              <button type="button" className={panelLink} onClick={() => setTab("runs")}>
                View all runs <ArrowRight className="h-3.5 w-3.5" />
              </button>
            }
            bodyClassName="px-0 pb-1"
          >
            {recentRuns.length === 0 ? (
              <p className="px-5 pb-4 text-[13px] text-white/45">No runs recorded yet.</p>
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="text-[11.5px] text-white/40">
                    <th className="px-5 py-2 font-medium">Run</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 text-right font-medium">Duration</th>
                    <th className="px-5 py-2 text-right font-medium">When</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRuns.map((r) => {
                    const expName = (r.experiment_ids ?? [])
                      .map((id) => expById.get(id)?.name)
                      .filter(Boolean)[0];
                    return (
                      <tr
                        key={r.id}
                        tabIndex={0}
                        className="cursor-pointer border-t border-white/[0.06] transition hover:bg-white/[0.03] focus:outline-none focus-visible:bg-white/[0.05]"
                        onClick={() => navigate(routeFor(r))}
                        onKeyDown={(e) => e.key === "Enter" && navigate(routeFor(r))}
                      >
                        <td className="max-w-[340px] px-5 py-2.5">
                          <div className="truncate text-[13.5px] font-medium text-white">{names.run.get(r.id)}</div>
                          <div className="mt-0.5 truncate text-[12px] text-white/40">
                            {TOOL_LABELS[r.tool] ?? r.tool}
                            {expName ? ` · ${expName}` : ""}
                            {runSecondary(r)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <StatusPill status={r.status} progress={r.progress} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-digits text-[13px] tabular-nums text-white/55">
                          {formatDuration(r.duration_s)}
                        </td>
                        <td className="whitespace-nowrap px-5 py-2.5 text-right text-[12.5px] text-white/40">
                          {formatRelative(r.created_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Panel>

          <Panel
            title="Recent experiments"
            aside={
              <button type="button" className={panelLink} onClick={() => setTab("experiments")}>
                View all experiments <ArrowRight className="h-3.5 w-3.5" />
              </button>
            }
            bodyClassName="px-0 pb-1"
          >
            {recentExperiments.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4">
                <p className="text-[13px] text-white/45">No experiment folders yet.</p>
                <button type="button" className={btn} onClick={() => setTab("experiments")}>
                  Create experiment
                </button>
              </div>
            ) : (
              <ul>
                {recentExperiments.map((exp) => (
                  <li key={exp.id}>
                    <button
                      type="button"
                      onClick={() => openExperiment(exp.id)}
                      className="flex w-full items-start gap-3 border-t border-white/[0.06] px-5 py-3 text-left transition hover:bg-white/[0.03]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <span className="text-[14px] font-medium text-white">{exp.name}</span>
                          {(exp.counts.active || 0) > 0 ? (
                            <span className="text-[11.5px] text-emerald-300/80">{exp.counts.active} active</span>
                          ) : null}
                          {(exp.counts.interrupted || 0) > 0 ? (
                            <span className="text-[11.5px] text-amber-200/75">{exp.counts.interrupted} interrupted</span>
                          ) : null}
                        </div>
                        {exp.description ? (
                          <p className="mt-0.5 line-clamp-1 text-[12.5px] text-white/40">{exp.description}</p>
                        ) : null}
                        <p className="mt-1 font-digits text-[12px] tabular-nums text-white/35">
                          {[
                            exp.counts.datasets ? `${exp.counts.datasets} ds` : null,
                            exp.counts.runs ? `${exp.counts.runs} runs` : null,
                            exp.counts.models ? `${exp.counts.models} models` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "Empty"}
                        </p>
                      </div>
                      <span className="shrink-0 text-[12px] text-white/35">
                        {formatRelative(exp.last_activity_at ?? exp.updated_at)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {unassignedTotal > 0 ? (
              <div className="flex items-center justify-between border-t border-white/[0.06] px-5 py-2.5 text-[12.5px] text-white/45">
                <span>
                  Unassigned assets: <span className="font-digits tabular-nums text-white/70">{int(unassignedTotal)}</span>
                </span>
                <button type="button" className={panelLink} onClick={() => setTab("experiments")}>
                  Organise <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : null}
          </Panel>
        </div>

        {/* Secondary column */}
        <div className="min-w-0 space-y-4 xl:col-span-4">
          <Panel
            title={
              <span className="inline-flex items-center gap-1.5">
                <Star className="h-3.5 w-3.5" /> Favourite models
              </span>
            }
            aside={
              <button type="button" className={panelLink} onClick={() => setTab("models")}>
                Library <ArrowRight className="h-3.5 w-3.5" />
              </button>
            }
            bodyClassName="px-3 pb-3"
          >
            {favModels.length === 0 ? (
              <p className="px-2 text-[13px] leading-relaxed text-white/45">
                Star models in the Models library or inspector to pin them here for quick backtest and analysis.
              </p>
            ) : (
              <ul className="space-y-1">
                {favModels.map((m) => (
                  <FavModelRow
                    key={m.id}
                    m={m}
                    title={names.model.get(m.id) || m.id}
                    expName={(m.experiment_ids ?? []).map((id) => expById.get(id)?.name).filter(Boolean)[0]}
                    onOpen={() => open("models", { kind: "model", id: m.id })}
                  />
                ))}
              </ul>
            )}
          </Panel>

          <Panel
            title={
              <span className="inline-flex items-center gap-1.5">
                <Star className="h-3.5 w-3.5" /> Favourite datasets
              </span>
            }
            aside={
              <button type="button" className={panelLink} onClick={() => setTab("datasets")}>
                Library <ArrowRight className="h-3.5 w-3.5" />
              </button>
            }
            bodyClassName="px-3 pb-3"
          >
            {favDatasets.length === 0 ? (
              <p className="px-2 text-[13px] text-white/45">Favourite datasets from the Datasets library to pin them here.</p>
            ) : (
              <ul className="space-y-1">
                {favDatasets.map((d) => (
                  <FavDatasetRow
                    key={d.id}
                    d={d}
                    title={names.dataset.get(d.id) || d.id}
                    onOpen={() => open("datasets", { kind: "dataset", id: d.id })}
                  />
                ))}
              </ul>
            )}
          </Panel>

          {active.length || needsAttention.length ? (
            <Panel title="Needs attention" bodyClassName="px-3 pb-3">
              {active.length ? (
                <div className="mb-3 space-y-2.5">
                  <p className="px-2 text-[11.5px] uppercase tracking-wide text-white/35">Active · {active.length}</p>
                  {active.slice(0, 4).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.04]"
                      onClick={() => navigate(routeFor(r))}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] text-white/85">{names.run.get(r.id)}</span>
                        <StatusPill status={r.status} progress={r.progress} />
                      </div>
                      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className="h-full bg-white/75"
                          style={{ width: `${Math.max(2, Math.round((r.progress || 0) * 100))}%` }}
                        />
                      </div>
                      <p className="mt-1 truncate text-[11.5px] text-white/40">
                        {[r.stage, formatDuration(r.duration_s)].filter(Boolean).join(" · ")}
                      </p>
                    </button>
                  ))}
                </div>
              ) : null}
              {needsAttention.length ? (
                <div className="space-y-1">
                  <p className="px-2 text-[11.5px] uppercase tracking-wide text-white/35">Recovery · {needsAttention.length}</p>
                  {needsAttention.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.04]"
                      onClick={() => navigate(routeFor(r))}
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-200/70" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] text-white/85">{names.run.get(r.id)}</span>
                        <span className="mt-0.5 block text-[11.5px] text-white/40">
                          {r.status === "interrupted"
                            ? r.recovery?.resumable_from_epoch != null
                              ? `Interrupted · resume from epoch ${r.recovery.resumable_from_epoch}`
                              : "Interrupted · open for retry"
                            : r.error?.slice(0, 80) || "Failed"}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </Panel>
          ) : null}

          {(totalCompute != null || modelStorage != null) && (
            <Panel title="Local resources" bodyClassName="px-4 pb-4">
              <dl className="space-y-2 text-[13px]">
                {totalCompute != null ? (
                  <div className="flex justify-between gap-3">
                    <dt className="text-white/45">Recorded compute time</dt>
                    <dd className="font-digits tabular-nums text-white/85">{formatComputeTime(totalCompute)}</dd>
                  </div>
                ) : null}
                {modelStorage != null ? (
                  <div className="flex justify-between gap-3">
                    <dt className="text-white/45">Model storage</dt>
                    <dd className="font-digits tabular-nums text-white/85">{formatBytes(modelStorage)}</dd>
                  </div>
                ) : null}
              </dl>
              <p className="mt-2 text-[11.5px] text-white/30">From recorded metadata only — not a live disk scan.</p>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

function runSecondary(r: ReviewRun): string {
  const d = r.details || {};
  const parts: string[] = [];
  if (typeof d.symbols === "string" && d.symbols) parts.push(formatSymbols(d.symbols) || d.symbols);
  if (typeof d.architecture === "string" && d.architecture) parts.push(d.architecture);
  if (r.backtest?.symbol) parts.push(r.backtest.symbol);
  if (!parts.length) return "";
  return ` · ${parts.join(" · ")}`;
}

function FavModelRow({
  m,
  title,
  expName,
  onOpen,
}: {
  m: ReviewModel;
  title: string;
  expName?: string;
  onOpen: () => void;
}) {
  const pilot = useResearchPilot();
  const runId = m.training_run_id || (m.source === "trained" ? m.id : null);
  const metric =
    m.metrics?.val_accuracy != null
      ? `Val acc ${pctFrac(m.metrics.val_accuracy)}`
      : m.selection_metric
        ? `Criterion ${m.selection_metric}`
        : null;
  return (
    <li className="rounded-lg px-2 py-2 hover:bg-white/[0.04]">
      <button type="button" onClick={onOpen} className="w-full text-left">
        <div className="truncate text-[13.5px] font-medium text-white">{title}</div>
        <div className="mt-0.5 truncate text-[12px] text-white/40">
          {[m.methodology_card || m.training_methodology, metric, expName].filter(Boolean).join(" · ")}
        </div>
      </button>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {runId ? (
          <Link to={scopedPath(pilot, `/tools/backtester?modelRunId=${encodeURIComponent(runId)}`)} className={btn} onClick={(e) => e.stopPropagation()}>
            Backtest
          </Link>
        ) : null}
        {runId ? (
          <Link
            to={`/tools/analysis?model=${encodeURIComponent(`trained:${runId}`)}`}
            className={btn}
            onClick={(e) => e.stopPropagation()}
          >
            Analyse
          </Link>
        ) : (
          <Link
            to={`/tools/analysis?model=${encodeURIComponent(`uploaded:${m.id}`)}`}
            className={btn}
            onClick={(e) => e.stopPropagation()}
          >
            Analyse
          </Link>
        )}
        <button type="button" className={btn} onClick={onOpen}>
          Open
        </button>
      </div>
    </li>
  );
}

function FavDatasetRow({ d, title, onOpen }: { d: ReviewDataset; title: string; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} className="w-full rounded-lg px-2 py-2 text-left hover:bg-white/[0.04]">
        <div className="truncate text-[13.5px] font-medium text-white">{title}</div>
        <div className="mt-0.5 truncate text-[12px] text-white/40">
          {[
            d.kind === "test" ? "Test" : d.kind === "training" ? "Training" : null,
            formatSymbols(d.symbols),
            d.period_start || d.period_end ? formatPeriod(d.period_start, d.period_end) : null,
            d.total_images != null ? `${int(d.total_images)} imgs` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </button>
    </li>
  );
}
