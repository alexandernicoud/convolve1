import { AlertTriangle, ArrowRight, FolderPlus, Star } from "lucide-react";
import { useMemo } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { ExperimentFolder } from "@/lib/api";
import { computeEvaluationCoverage } from "@/features/dashboard/pilot/overviewAnalytics";
import { ExpandableCollection, MetricStrip, WorkspaceInfo, workspaceSurface } from "@/features/workspace";
import { useReview } from "../ReviewContext";
import { formatDuration, formatRelative, int } from "../lib/format";
import { formatBytes, formatComputeTime } from "../lib/activity";
import { TOOL_LABELS } from "../lib/naming";
import { useRunRoute } from "../components/assets";
import { ActivityChart } from "../components/ActivityChart";
import { ModelClassLabelChips } from "../components/ModelClassLabels";
import { btn, cx, panelLink, StatusPill } from "../components/primitives";

/**
 * Search Hub Overview — research library and organisation control centre.
 * Distinct from Workspace Overview (account operational summary).
 */
export function OverviewView() {
  const { data, setTab, names, open } = useReview();
  const [, setParams] = useSearchParams();
  const navigate = useNavigate();
  const routeFor = useRunRoute();

  const experiments = useMemo(() => (data?.experiments ?? []).filter((e) => !e.archived), [data?.experiments]);
  const recentExperiments = useMemo(
    () =>
      [...experiments].sort(
        (a, b) => (b.last_activity_at ?? b.updated_at ?? 0) - (a.last_activity_at ?? a.updated_at ?? 0),
      ),
    [experiments],
  );
  const favModels = useMemo(
    () => (data?.models ?? []).filter((m) => m.favorite && !m.archived),
    [data?.models],
  );
  const favDatasets = useMemo(
    () => (data?.datasets ?? []).filter((d) => d.favorite && !d.archived),
    [data?.datasets],
  );
  const expById = useMemo(() => {
    const m = new Map<string, ExperimentFolder>();
    for (const e of data?.experiments ?? []) m.set(e.id, e);
    return m;
  }, [data?.experiments]);
  const evaluatedModels = useMemo(() => computeEvaluationCoverage(data)?.evaluated ?? 0, [data]);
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

  const unassignedTotal = data.unassigned?.total ?? data.summary.unassignedAssets ?? 0;
  const active = data.runs.filter((r) => r.status === "running" || r.status === "queued");
  const interrupted = data.runs.filter((r) => r.status === "interrupted");
  const failed = data.runs.filter((r) => r.status === "failed").slice(0, 8);
  const needsAttention = [...interrupted, ...failed];
  const s = data.summary;
  const labelled = s.labelledModels ?? data.models.filter((m) => (m.class_labels?.length ?? 0) > 0).length;
  const favourites = s.favouriteModels ?? favModels.length;

  const openExperiment = (id: string) =>
    setParams((p) => {
      p.set("tab", "experiments");
      p.set("experiment", id);
      return p;
    });

  const metrics = [
    {
      id: "experiments",
      label: "Experiments",
      value: String(s.totalExperiments ?? experiments.length),
      onClick: () => setTab("experiments"),
    },
    { id: "runs", label: "Research runs", value: String(s.totalRuns), onClick: () => setTab("runs") },
    { id: "models", label: "Trained models", value: String(s.totalModels), onClick: () => setTab("models") },
    { id: "datasets", label: "Datasets", value: String(s.totalDatasets), onClick: () => setTab("datasets") },
    { id: "fav", label: "Favourite models", value: String(favourites), onClick: () => setTab("models") },
    {
      id: "evaluated",
      label: "Evaluated models",
      value: String(evaluatedModels),
      note: "Models with a completed backtest in this overview",
      onClick: () => setTab("models"),
    },
    {
      id: "labelled",
      label: "Labelled models",
      value: String(labelled),
      note: "User classifications — not verified science",
      onClick: () => setTab("models"),
    },
    { id: "unorg", label: "Unorganised", value: String(unassignedTotal), onClick: () => setTab("experiments") },
  ];

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-2.5 pb-4">
      <header className="flex flex-wrap items-end justify-between gap-3 px-0.5">
        <div className="min-w-0">
          <p className="text-[13px] text-[#FAFAFA]/70">
            Discover, organise and classify research · distinct from the account Overview
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-4 text-[13px] font-semibold text-[#050505]"
            onClick={() => setTab("experiments")}
          >
            <FolderPlus className="h-4 w-4" />
            New Experiment
          </button>
          <button type="button" className={btn} onClick={() => setTab("models")}>
            Models
          </button>
        </div>
      </header>

      <MetricStrip
        label="Library"
        metrics={metrics}
        info={
          <WorkspaceInfo label="What these library counts include">
            <p>Loaded Search Hub overview · runs capped at the newest discovered inventory.</p>
            <p>Labelled models count user classifications, not independently verified science.</p>
            <p>Evaluated models have at least one completed backtest in this overview.</p>
            <p>Unorganised counts assets not in an experiment folder.</p>
          </WorkspaceInfo>
        }
      />
      <div className="flex flex-wrap gap-2 px-0.5 text-[12.5px]">
        {(
          [
            ["experiments", "Experiments"],
            ["runs", "Runs"],
            ["models", "Models"],
            ["datasets", "Datasets"],
          ] as const
        ).map(([tab, label]) => (
          <button key={tab} type="button" className="text-[#FAFAFA]/70 underline underline-offset-2 hover:text-[#FAFAFA]" onClick={() => setTab(tab)}>
            Open {label}
          </button>
        ))}
        {labelled > 0 ? (
          <button type="button" className="text-[#A6ECC8]/90 underline underline-offset-2" onClick={() => setTab("models")}>
            Filter labelled models
          </button>
        ) : null}
      </div>

      <div className="grid items-start gap-2.5 xl:grid-cols-[minmax(0,1.55fr)_minmax(16rem,0.85fr)]">
        <ActivityChart runs={data.runs} />
        <div className="grid gap-2.5 content-start">
          <ExpandableCollection
            id="hub-favorites"
            title="Favorites"
            count={favModels.length + favDatasets.length}
            preview={favModels[0] || favDatasets[0] ? "one" : "none"}
            persistenceScope="search-hub-overview"
            status={
              favModels.length || favDatasets.length
                ? `${favModels.length} models · ${favDatasets.length} datasets`
                : "Empty"
            }
            aside={
              <button type="button" className={panelLink} onClick={() => setTab("models")}>
                Library <ArrowRight className="h-3.5 w-3.5" />
              </button>
            }
            empty={
              <span className="text-[#FAFAFA]/55">
                Star models or datasets in the library to pin them here.
              </span>
            }
            items={[
              ...favModels.map((m) => (
                <button
                  key={`m-${m.id}`}
                  type="button"
                  className="flex w-full items-start gap-2 px-3.5 py-2.5 text-left hover:bg-[#141414] sm:px-4"
                  onClick={() => open("models", { kind: "model", id: m.id })}
                >
                  <Star className="mt-0.5 h-3.5 w-3.5 shrink-0 fill-[#A6ECC8] text-[#A6ECC8]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] text-[#FAFAFA]">{names.model.get(m.id)}</span>
                    <span className="mt-0.5 block text-[12px] text-[#FAFAFA]/55">Model</span>
                    <ModelClassLabelChips labels={m.class_labels} />
                  </span>
                </button>
              )),
              ...favDatasets.map((d) => (
                <button
                  key={`d-${d.id}`}
                  type="button"
                  className="flex w-full items-start gap-2 px-3.5 py-2.5 text-left hover:bg-[#141414] sm:px-4"
                  onClick={() => open("datasets", { kind: "dataset", id: d.id })}
                >
                  <Star className="mt-0.5 h-3.5 w-3.5 shrink-0 fill-[#A6ECC8] text-[#A6ECC8]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] text-[#FAFAFA]">{names.dataset.get(d.id)}</span>
                    <span className="mt-0.5 block text-[12px] text-[#FAFAFA]/55">Dataset</span>
                  </span>
                </button>
              )),
            ]}
          />

          {active.length || needsAttention.length ? (
            <ExpandableCollection
              id="hub-needs-attention"
              title="Needs attention"
              count={active.length + needsAttention.length}
              preview="none"
              persistenceScope="search-hub-overview"
              status={
                active.length
                  ? `${active.length} active`
                  : `${interrupted.length} interrupted · ${failed.length} failed`
              }
              items={[
                ...active.map((r) => (
                  <button
                    key={`a-${r.id}`}
                    type="button"
                    className="block w-full px-3 py-2 text-left hover:bg-[#141414] sm:px-4"
                    onClick={() => navigate(routeFor(r))}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] text-[#FAFAFA]">{names.run.get(r.id)}</span>
                      <StatusPill status={r.status} progress={r.progress} />
                    </div>
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[#2A2A2A]">
                      <div
                        className="h-full bg-[#A6ECC8]/80"
                        style={{ width: `${Math.max(2, Math.round((r.progress || 0) * 100))}%` }}
                      />
                    </div>
                  </button>
                )),
                ...needsAttention.map((r) => (
                  <button
                    key={`n-${r.id}`}
                    type="button"
                    className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-[#141414] sm:px-4"
                    onClick={() => navigate(routeFor(r))}
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FCD34D]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] text-[#FAFAFA]">{names.run.get(r.id)}</span>
                      <span className="mt-0.5 block text-[11.5px] text-[#FAFAFA]/45">
                        {r.status === "interrupted"
                          ? r.recovery?.resumable_from_epoch != null
                            ? `Interrupted · resume from epoch ${r.recovery.resumable_from_epoch}`
                            : "Interrupted · open for retry"
                          : r.error?.slice(0, 80) || "Failed"}
                      </span>
                    </span>
                  </button>
                )),
              ]}
            />
          ) : null}

          {(totalCompute != null || modelStorage != null) && (
            <ExpandableCollection
              id="hub-local-resources"
              title="Local resources"
              count={(totalCompute != null ? 1 : 0) + (modelStorage != null ? 1 : 0)}
              preview="none"
              persistenceScope="search-hub-overview"
              status="Recorded metadata"
              items={[
                ...(totalCompute != null
                  ? [
                      <div key="compute" className="flex justify-between gap-3 px-3.5 py-2.5 text-[13px] sm:px-4">
                        <span className="text-[#FAFAFA]/55">Recorded compute time</span>
                        <span className="font-digits tabular-nums text-[#FAFAFA]">{formatComputeTime(totalCompute)}</span>
                      </div>,
                    ]
                  : []),
                ...(modelStorage != null
                  ? [
                      <div key="storage" className="flex justify-between gap-3 px-3.5 py-2.5 text-[13px] sm:px-4">
                        <span className="text-[#FAFAFA]/55">Model storage</span>
                        <span className="font-digits tabular-nums text-[#FAFAFA]">{formatBytes(modelStorage)}</span>
                      </div>,
                    ]
                  : []),
                <p key="note" className="px-3.5 pb-2.5 text-[11.5px] text-[#FAFAFA]/40 sm:px-4">
                  From recorded metadata only — not a live disk scan.
                </p>,
              ]}
            />
          )}
        </div>
      </div>

      <div className="grid items-start gap-2.5 lg:grid-cols-2">
        <ExpandableCollection
          id="hub-recent-runs"
          title="Recent runs"
          count={data.runs.length}
          preview="few"
          persistenceScope="search-hub-overview"
          aside={
            <button type="button" className={panelLink} onClick={() => setTab("runs")}>
              All runs <ArrowRight className="h-3.5 w-3.5" />
            </button>
          }
          empty={<span>No runs recorded yet.</span>}
          items={[...(data.runs ?? [])]
            .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
            .map((r) => {
              const expName = (r.experiment_ids ?? []).map((id) => expById.get(id)?.name).filter(Boolean)[0];
              return (
                <button
                  key={r.id}
                  type="button"
                  className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-[#141414] sm:px-4"
                  onClick={() => navigate(routeFor(r))}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-medium text-[#FAFAFA]">{names.run.get(r.id)}</div>
                    <div className="mt-0.5 truncate text-[12.5px] text-[#FAFAFA]/55">
                      {TOOL_LABELS[r.tool] ?? r.tool}
                      {expName ? ` · ${expName}` : ""}
                    </div>
                  </div>
                  <StatusPill status={r.status} progress={r.progress} />
                  <span className="hidden font-digits text-[13px] tabular-nums text-[#FAFAFA]/70 sm:inline">
                    {formatDuration(r.duration_s)}
                  </span>
                  <span className="shrink-0 text-[12.5px] text-[#FAFAFA]/55">{formatRelative(r.created_at)}</span>
                </button>
              );
            })}
        />

        <div className="space-y-2">
          <ExpandableCollection
            id="hub-recent-experiments"
            title="Research projects"
            count={recentExperiments.length}
            preview={recentExperiments.length ? "few" : "none"}
            persistenceScope="search-hub-overview"
            status={unassignedTotal > 0 ? `${int(unassignedTotal)} unorganised` : undefined}
            aside={
              <button type="button" className={panelLink} onClick={() => setTab("experiments")}>
                Open experiments <ArrowRight className="h-3.5 w-3.5" />
              </button>
            }
            empty={
              <span className="flex flex-wrap items-center gap-3">
                No experiment folders yet.
                <button type="button" className={btn} onClick={() => setTab("experiments")}>
                  Create experiment
                </button>
              </span>
            }
            items={recentExperiments.map((exp) => (
              <button
                key={exp.id}
                type="button"
                onClick={() => openExperiment(exp.id)}
                className="flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition hover:bg-[#141414] sm:px-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-[14px] font-medium text-[#FAFAFA]">{exp.name}</span>
                    {(exp.counts.active || 0) > 0 ? (
                      <span className="text-[11.5px] text-[#A6ECC8]">{exp.counts.active} active</span>
                    ) : null}
                    {(exp.counts.interrupted || 0) > 0 ? (
                      <span className="text-[11.5px] text-[#FCD34D]">{exp.counts.interrupted} interrupted</span>
                    ) : null}
                  </div>
                  {exp.description ? (
                    <p className="mt-0.5 line-clamp-1 text-[12.5px] text-[#FAFAFA]/45">{exp.description}</p>
                  ) : null}
                  <p className="mt-1 font-digits text-[12px] tabular-nums text-[#FAFAFA]/45">
                    {[
                      exp.counts.datasets ? `${exp.counts.datasets} ds` : null,
                      exp.counts.runs ? `${exp.counts.runs} runs` : null,
                      exp.counts.models ? `${exp.counts.models} models` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Empty"}
                  </p>
                </div>
                <span className="shrink-0 text-[12px] text-[#FAFAFA]/45">
                  {formatRelative(exp.last_activity_at ?? exp.updated_at)}
                </span>
              </button>
            ))}
          />
          {unassignedTotal > 0 ? (
            <p className="px-0.5 text-[12.5px] text-[#FAFAFA]/55">
              <span className="font-digits tabular-nums text-[#FAFAFA]">{int(unassignedTotal)}</span> unorganised items
              <button type="button" className="ml-2 text-[#FAFAFA] underline underline-offset-2" onClick={() => setTab("experiments")}>
                Organise
              </button>
            </p>
          ) : null}
        </div>
      </div>

      {(data.model_label_distribution?.length ?? 0) > 0 ? (
        <section className={cx(workspaceSurface, "px-3.5 py-3 sm:px-4")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[14px] font-medium text-[#FAFAFA]">Label distribution</h2>
            <p className="text-[11.5px] text-[#FAFAFA]/45">Overlapping groups · user classifications</p>
          </div>
          <ul className="mt-2 flex flex-wrap gap-2">
            {data.model_label_distribution!.slice(0, 12).map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12.5px] hover:bg-[#141414]"
                  style={{ borderColor: `${row.color}55`, color: row.color }}
                  onClick={() => setTab("models")}
                  title="Opens Models — apply label filter there"
                >
                  <span className="font-medium">{row.name}</span>
                  <span className="font-digits tabular-nums text-[#FAFAFA]/70">{row.models}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
