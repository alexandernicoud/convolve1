import { ArrowLeft, ArrowUpRight, Link2, Trash2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { ReviewDataset, ReviewModel, ReviewRun } from "@/lib/api";
import { reviewApi } from "@/lib/api";
import { useReview } from "../ReviewContext";
import type { Graph } from "../lib/graph";
import { formatRelative, int } from "../lib/format";
import { TOOL_LABELS } from "../lib/naming";
import { useRunRoute } from "../components/assets";
import { scopedPath } from "@/features/research/pilotRoutes";
import { useResearchPilot } from "@/features/research/pilotScope";
import { btn, btnSm, Chip, cx, Panel, StatusPill, surface } from "../components/primitives";

type MemberFilter = "all" | "datasets" | "training" | "models" | "backtests" | "analysis" | "other";

export function ExperimentDetailView({ experimentId, onBack }: { experimentId: string; onBack: () => void }) {
  const { data, names, reload, graph } = useReview();
  const navigate = useNavigate();
  const routeFor = useRunRoute();
  const pilot = useResearchPilot();
  const dest = (path: string) => scopedPath(pilot, path);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<MemberFilter>("all");
  const [notesDraft, setNotesDraft] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [descDraft, setDescDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const exp = useMemo(
    () => (data?.experiments ?? []).find((e) => e.id === experimentId) ?? null,
    [data, experimentId],
  );

  const members = useMemo(() => {
    if (!data || !exp) return { runs: [] as ReviewRun[], models: [] as ReviewModel[], datasets: [] as ReviewDataset[] };
    const ids = exp.expanded_member_ids ?? exp.member_ids ?? { model: [], dataset: [], run: [] };
    const runSet = new Set(ids.run);
    const modelSet = new Set(ids.model);
    const dsSet = new Set(ids.dataset);
    return {
      runs: data.runs.filter((r) => runSet.has(r.id)),
      models: data.models.filter((m) => modelSet.has(m.id)),
      datasets: data.datasets.filter((d) => dsSet.has(String(d.dataset_id || d.id))),
    };
  }, [data, exp]);

  const lineageLines = useMemo(() => buildLineageLines(members, graph, names), [members, graph, names]);

  if (!data) return null;
  if (!exp) {
    return (
      <div className={cx(surface, "px-5 py-8")}>
        <button type="button" className={btn} onClick={onBack}>
          <ArrowLeft className="h-4 w-4" /> Back to experiments
        </button>
        <p className="mt-4 text-[14px] text-white/55">Experiment not found. It may have been deleted.</p>
      </div>
    );
  }

  const needles = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matchText = (s: string) => !needles.length || needles.every((n) => s.toLowerCase().includes(n));

  const filteredRuns = members.runs
    .filter((r) => {
      if (filter === "datasets" || filter === "models") return false;
      if (filter === "training" && r.tool !== "trainer") return false;
      if (filter === "backtests" && r.tool !== "backtester") return false;
      if (filter === "analysis" && r.tool !== "analysis") return false;
      if (filter === "other" && ["trainer", "backtester", "analysis"].includes(r.tool)) return false;
      return matchText(`${names.run.get(r.id)} ${r.id} ${r.tool} ${r.status}`);
    })
    .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));

  const filteredModels =
    filter === "all" || filter === "models"
      ? members.models
          .filter((m) => matchText(`${names.model.get(m.id)} ${m.id}`))
          .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
      : [];

  const filteredDatasets =
    filter === "all" || filter === "datasets"
      ? members.datasets
          .filter((d) => matchText(`${names.dataset.get(d.id)} ${d.id}`))
          .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
      : [];

  const saveMeta = async (patch: { name?: string; description?: string | null; notes?: string | null; archived?: boolean }) => {
    setBusy(true);
    setError(null);
    try {
      await reviewApi.updateExperiment(exp.id, patch);
      setNameDraft(null);
      setDescDraft(null);
      setNotesDraft(null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  };

  const removeMember = async (kind: "run" | "model" | "dataset", assetId: string) => {
    setBusy(true);
    try {
      await reviewApi.removeExperimentMember(exp.id, kind, assetId);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={btn} onClick={onBack}>
          <ArrowLeft className="h-4 w-4" /> Experiments
        </button>
        <span className="font-mono text-[12px] text-white/35">{exp.id.slice(0, 8)}</span>
        {exp.archived ? <span className="rounded border border-white/15 px-2 py-0.5 text-[12px] text-white/50">Archived</span> : null}
      </div>

      <section className={cx(surface, "space-y-4 px-5 py-5")}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-2">
            {nameDraft !== null ? (
              <input
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                className="h-10 w-full max-w-xl rounded-lg border border-white/20 bg-black px-3 text-[20px] font-semibold text-white focus:outline-none"
              />
            ) : (
              <h1 className="text-[22px] font-semibold tracking-tight text-white">{exp.name}</h1>
            )}
            {descDraft !== null ? (
              <textarea
                value={descDraft}
                onChange={(e) => setDescDraft(e.target.value)}
                rows={2}
                className="w-full max-w-2xl rounded-lg border border-white/15 bg-black px-3 py-2 text-[14px] text-white focus:outline-none"
              />
            ) : (
              <p className="max-w-2xl text-[14px] text-white/50">{exp.description || "No description yet."}</p>
            )}
            <p className="text-[12.5px] text-white/35">
              Last activity {formatRelative(exp.last_activity_at ?? exp.updated_at)} ·{" "}
              {int(exp.counts.datasets)} datasets · {int(exp.counts.training_runs ?? 0)} training · {int(exp.counts.models)}{" "}
              models · {int(exp.counts.backtests ?? 0)} backtests
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {nameDraft !== null || descDraft !== null ? (
              <>
                <button
                  type="button"
                  className={btn}
                  disabled={busy}
                  onClick={() =>
                    void saveMeta({
                      name: nameDraft ?? exp.name,
                      description: descDraft ?? exp.description ?? null,
                    })
                  }
                >
                  Save
                </button>
                <button
                  type="button"
                  className={btn}
                  onClick={() => {
                    setNameDraft(null);
                    setDescDraft(null);
                  }}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                className={btn}
                onClick={() => {
                  setNameDraft(exp.name);
                  setDescDraft(exp.description ?? "");
                }}
              >
                Edit identity
              </button>
            )}
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => void saveMeta({ archived: !exp.archived })}
            >
              {exp.archived ? "Unarchive" : "Archive"}
            </button>
          </div>
        </div>
        {error ? <p className="text-[13px] text-red-300/80">{error}</p> : null}
      </section>

      <div className="grid gap-4 xl:grid-cols-12">
        <div className="min-w-0 space-y-4 xl:col-span-8">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search members…"
              className="h-9 min-w-[200px] flex-1 rounded-lg border border-white/12 bg-black px-3 text-[13px] text-white placeholder:text-white/30 focus:border-white/30 focus:outline-none"
            />
            {(
              [
                ["all", "All"],
                ["datasets", "Datasets"],
                ["training", "Training"],
                ["models", "Models"],
                ["backtests", "Backtests"],
                ["analysis", "Analysis"],
                ["other", "Other"],
              ] as const
            ).map(([id, label]) => (
              <Chip key={id} active={filter === id} onClick={() => setFilter(id)}>
                {label}
              </Chip>
            ))}
          </div>

          {filteredDatasets.length ? (
            <MemberTable
              title="Datasets"
              rows={filteredDatasets.map((d) => ({
                key: d.id,
                title: names.dataset.get(d.id) || d.id,
                meta: d.kind,
                sub: formatRelative(d.created_at),
                onOpen: () => navigate(dest(`/tools/run-log?tab=datasets&inspect=${encodeURIComponent(`dataset:${d.id}`)}`)),
                onRemove: () => void removeMember("dataset", String(d.dataset_id || d.id)),
              }))}
            />
          ) : null}

          {filteredRuns.length ? (
            <MemberTable
              title="Runs"
              rows={filteredRuns.map((r) => ({
                key: r.id,
                title: names.run.get(r.id) || r.id,
                meta: (
                  <span className="inline-flex items-center gap-2">
                    <span>{TOOL_LABELS[r.tool] ?? r.tool}</span>
                    <StatusPill status={r.status} progress={r.progress} />
                  </span>
                ),
                sub: [
                  formatRelative(r.updated_at),
                  r.research?.enabled ? "Research Mode" : null,
                  r.recovery?.resumable_from_epoch != null ? `ckpt e${r.recovery.resumable_from_epoch}` : null,
                ]
                  .filter(Boolean)
                  .join(" · "),
                onOpen: () => navigate(routeFor(r)),
                onRemove: () => void removeMember("run", r.id),
              }))}
            />
          ) : null}

          {filteredModels.length ? (
            <MemberTable
              title="Models & research checkpoints"
              rows={filteredModels.map((m) => ({
                key: m.id,
                title: names.model.get(m.id) || m.id,
                meta: m.research_derived ? "Materialised checkpoint" : m.methodology_card || m.source,
                sub: formatRelative(m.created_at),
                onOpen: () => navigate(dest(`/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${m.id}`)}`)),
                onRemove: () => void removeMember("model", m.id),
              }))}
            />
          ) : null}

          {!filteredDatasets.length && !filteredRuns.length && !filteredModels.length ? (
            <div className={cx(surface, "px-5 py-8 text-[14px] text-white/45")}>
              No members match this filter. Assign assets from the Overview Unassigned panel, or launch new runs with this
              experiment selected.
            </div>
          ) : null}
        </div>

        <div className="min-w-0 space-y-4 xl:col-span-4">
          <Panel title="Research notes">
            {notesDraft !== null ? (
              <div className="space-y-2">
                <textarea
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  rows={8}
                  className="w-full rounded-lg border border-white/15 bg-black px-3 py-2 text-[13.5px] text-white focus:outline-none"
                />
                <div className="flex gap-2">
                  <button type="button" className={btn} disabled={busy} onClick={() => void saveMeta({ notes: notesDraft })}>
                    Save notes
                  </button>
                  <button type="button" className={btn} onClick={() => setNotesDraft(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-white/65">
                  {exp.notes || "No notes yet. Record hypotheses, retention choices and follow-ups here."}
                </p>
                <button type="button" className={cx(btn, "mt-3")} onClick={() => setNotesDraft(exp.notes ?? "")}>
                  Edit notes
                </button>
              </>
            )}
          </Panel>

          <Panel title="Lineage" description="Recorded relationships among members (stable ids).">
            {lineageLines.length === 0 ? (
              <p className="text-[13px] text-white/40">No recorded links among current members yet.</p>
            ) : (
              <ul className="space-y-2">
                {lineageLines.slice(0, 24).map((line) => (
                  <li key={line.key} className="flex items-start gap-2 text-[12.5px] leading-snug text-white/60">
                    <Link2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white/30" />
                    <span>
                      <span className="text-white/85">{line.from}</span>
                      <span className="text-white/35"> → {line.relation} → </span>
                      <span className="text-white/85">{line.to}</span>
                      {line.missing ? <span className="text-amber-200/70"> · unavailable</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Continue work">
            <div className="flex flex-col gap-2">
              <Link className={btn} to={dest(`/tools/trainer?experiment=${encodeURIComponent(exp.id)}`)}>
                Train in this experiment
              </Link>
              <Link className={btn} to={dest(`/tools/backtester?experiment=${encodeURIComponent(exp.id)}`)}>
                Backtest in this experiment
              </Link>
              <Link className={btn} to={dest(`/tools/generator?experiment=${encodeURIComponent(exp.id)}`)}>
                Generate dataset
              </Link>
              <Link className={btn} to={dest("/tools/run-log?tab=experiments")}>
                All experiments
              </Link>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

function MemberTable({
  title,
  rows,
}: {
  title: string;
  rows: {
    key: string;
    title: string;
    meta: ReactNode;
    sub?: string;
    onOpen: () => void;
    onRemove: () => void;
  }[];
}) {
  return (
    <Panel title={`${title} · ${rows.length}`} bodyClassName="px-0 pb-1">
      <ul>
        {rows.map((row) => (
          <li key={row.key} className="flex items-center gap-2 border-t border-white/[0.06] px-4 py-3">
            <button type="button" onClick={row.onOpen} className="min-w-0 flex-1 text-left hover:opacity-90">
              <div className="truncate text-[14px] font-medium text-white">{row.title}</div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12.5px] text-white/45">
                {row.meta}
                {row.sub ? <span>· {row.sub}</span> : null}
              </div>
            </button>
            <button type="button" className={btnSm} title="Open" onClick={row.onOpen}>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className={btnSm}
              title="Remove from experiment (keeps artifact)"
              onClick={row.onRemove}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function buildLineageLines(
  members: { runs: ReviewRun[]; models: ReviewModel[]; datasets: ReviewDataset[] },
  graph: Graph,
  names: { run: Map<string, string>; model: Map<string, string>; dataset: Map<string, string> },
): { key: string; from: string; to: string; relation: string; missing?: boolean }[] {
  const memberKeys = new Set<string>();
  for (const r of members.runs) memberKeys.add(`run:${r.id}`);
  for (const m of members.models) memberKeys.add(`model:${m.id}`);
  for (const d of members.datasets) memberKeys.add(`dataset:${d.id}`);

  const label = (key: string) => {
    const [kind, id] = key.split(":");
    if (kind === "run") return names.run.get(id) || id.slice(0, 8);
    if (kind === "model") return names.model.get(id) || id.slice(0, 8);
    if (kind === "dataset") return names.dataset.get(id) || id.slice(0, 8);
    return key;
  };

  const lines: { key: string; from: string; to: string; relation: string; missing?: boolean }[] = [];
  const edges = graph.edges ?? [];
  for (const e of edges) {
    const srcIn = memberKeys.has(e.source);
    const tgtIn = memberKeys.has(e.target);
    if (!srcIn && !tgtIn) continue;
    if (srcIn && tgtIn) {
      lines.push({
        key: `${e.source}>${e.relation}>${e.target}`,
        from: label(e.source),
        to: label(e.target),
        relation: e.relation,
      });
    } else if (srcIn) {
      lines.push({
        key: `${e.source}>${e.relation}>${e.target}`,
        from: label(e.source),
        to: label(e.target),
        relation: e.relation,
        missing: true,
      });
    }
  }

  // Explicit recorded links from run.links when edge list is thin.
  for (const r of members.runs) {
    const links = r.links || {};
    const pairs: [string, string, string][] = [];
    if (links.dataset_id) pairs.push([`run:${r.id}`, "uses_dataset", `dataset:${links.dataset_id}`]);
    if (links.trainer_run_id) pairs.push([`run:${links.trainer_run_id}`, "produced_model_for", `run:${r.id}`]);
    if (links.model_id) pairs.push([`model:${links.model_id}`, "evaluated_by", `run:${r.id}`]);
    if (links.generator_run_id) pairs.push([`run:${links.generator_run_id}`, "generated", `run:${r.id}`]);
    for (const [a, rel, b] of pairs) {
      const key = `${a}>${rel}>${b}`;
      if (lines.some((l) => l.key === key)) continue;
      lines.push({
        key,
        from: label(a),
        to: label(b),
        relation: rel,
        missing: !memberKeys.has(a) || !memberKeys.has(b),
      });
    }
  }

  return lines;
}
