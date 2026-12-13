import { Archive, ArrowRight, FolderPlus, Plus } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import type { ExperimentFolder } from "@/lib/api";
import { reviewApi } from "@/lib/api";
import { useReview } from "../ReviewContext";
import { formatRelative, int } from "../lib/format";
import { btn, cx, EmptyState, Panel, surface } from "../components/primitives";
import { ExperimentDetailView } from "./ExperimentDetailView";

/** Dedicated experiment folder management (membership, notes, lineage). */
export function ExperimentsView() {
  const { data, names, reload } = useReview();
  const [params, setParams] = useSearchParams();
  const experimentId = params.get("experiment");

  if (!data) return null;

  if (experimentId) {
    return (
      <ExperimentDetailView
        experimentId={experimentId}
        onBack={() =>
          setParams((p) => {
            p.delete("experiment");
            p.set("tab", "experiments");
            return p;
          })
        }
      />
    );
  }

  const experiments = (data.experiments ?? []).filter((e) => !e.archived);
  const archived = (data.experiments ?? []).filter((e) => e.archived);
  const unassigned = data.unassigned ?? { runs: 0, models: 0, datasets: 0, total: 0 };

  const openExperiment = (id: string) =>
    setParams((p) => {
      p.set("tab", "experiments");
      p.set("experiment", id);
      return p;
    });

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[18px] font-semibold tracking-tight text-white">Experiments</h1>
          <p className="mt-1 text-[13px] text-white/45">
            Soft folders for related assets. Membership never copies or deletes files.
          </p>
        </div>
        <NewExperimentButton
          onCreated={(id) => {
            void reload();
            openExperiment(id);
          }}
        />
      </header>

      <div className="grid gap-4 xl:grid-cols-12">
        <div className="min-w-0 space-y-4 xl:col-span-8">
          <Panel title={`Folders · ${experiments.length}`} bodyClassName="px-0 pb-1">
            {experiments.length === 0 ? (
              <div className="px-5 pb-5">
                <EmptyState
                  title="No experiments yet"
                  body="Create a folder, then assign existing runs, models and datasets from Unassigned."
                  action={
                    <NewExperimentButton
                      onCreated={(id) => {
                        void reload();
                        openExperiment(id);
                      }}
                    />
                  }
                />
              </div>
            ) : (
              <ul>
                {experiments.map((exp) => (
                  <ExperimentRow key={exp.id} exp={exp} onOpen={() => openExperiment(exp.id)} />
                ))}
              </ul>
            )}
          </Panel>

          {archived.length ? (
            <Panel title={`Archived · ${archived.length}`} bodyClassName="px-3 pb-3">
              {archived.map((exp) => (
                <button
                  key={exp.id}
                  type="button"
                  onClick={() => openExperiment(exp.id)}
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-[14px] text-white/55 transition hover:bg-white/[0.04] hover:text-white"
                >
                  <Archive className="h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{exp.name}</span>
                  <span className="text-[12.5px] text-white/35">{formatRelative(exp.last_activity_at ?? exp.updated_at)}</span>
                </button>
              ))}
            </Panel>
          ) : null}
        </div>

        <div className="min-w-0 xl:col-span-4">
          <UnassignedPanel
            total={unassigned.total}
            runs={unassigned.runs}
            models={unassigned.models}
            datasets={unassigned.datasets}
            experiments={experiments}
            names={names}
            unassignedIds={data.unassigned_ids}
            onAssigned={() => void reload()}
          />
        </div>
      </div>
    </div>
  );
}

function NewExperimentButton({ onCreated }: { onCreated: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const row = await reviewApi.createExperiment({
        name: name.trim() || "Untitled experiment",
        description: description.trim() || undefined,
      });
      setOpen(false);
      setName("");
      setDescription("");
      onCreated(row.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create experiment");
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className={cx(btn, "bg-white text-black hover:bg-white/90")} onClick={() => setOpen(true)}>
        <FolderPlus className="h-4 w-4" />
        New Experiment
      </button>
    );
  }

  return (
    <form onSubmit={(e) => void submit(e)} className={cx(surface, "w-full max-w-md space-y-3 border border-white/15 px-4 py-4")}>
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-medium text-white">New experiment</h2>
        <button type="button" className="text-[13px] text-white/45 hover:text-white" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      <label className="block space-y-1.5">
        <span className="text-[12.5px] text-white/50">Name</span>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. CR-001 momentum baseline"
          className="h-9 w-full rounded-lg border border-white/15 bg-black px-3 text-[14px] text-white placeholder:text-white/30 focus:border-white/35 focus:outline-none"
        />
      </label>
      <label className="block space-y-1.5">
        <span className="text-[12.5px] text-white/50">Description (optional)</span>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          className="w-full rounded-lg border border-white/15 bg-black px-3 py-2 text-[13.5px] text-white placeholder:text-white/30 focus:outline-none"
        />
      </label>
      {error ? <p className="text-[13px] text-red-300/80">{error}</p> : null}
      <button type="submit" disabled={busy} className={cx(btn, "bg-white text-black hover:bg-white/90 disabled:opacity-50")}>
        <Plus className="h-4 w-4" />
        {busy ? "Creating…" : "Create experiment"}
      </button>
    </form>
  );
}

function ExperimentRow({ exp, onOpen }: { exp: ExperimentFolder; onOpen: () => void }) {
  const c = exp.counts;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="group flex w-full items-start gap-4 border-t border-white/[0.06] px-5 py-3.5 text-left transition hover:bg-white/[0.03] focus:outline-none focus-visible:bg-white/[0.05]"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-[15px] font-medium text-white">{exp.name}</span>
            {(c.active || 0) > 0 ? <span className="text-[12px] text-emerald-300/80">{c.active} active</span> : null}
            {(c.interrupted || 0) > 0 ? <span className="text-[12px] text-amber-200/75">{c.interrupted} interrupted</span> : null}
          </div>
          {exp.description ? <p className="mt-1 line-clamp-2 text-[13px] text-white/45">{exp.description}</p> : null}
          <p className="mt-1.5 font-digits text-[12.5px] tabular-nums text-white/40">
            {[
              c.datasets ? `${c.datasets} dataset${c.datasets === 1 ? "" : "s"}` : null,
              c.training_runs ? `${c.training_runs} training` : null,
              c.models ? `${c.models} model${c.models === 1 ? "" : "s"}` : null,
              c.backtests ? `${c.backtests} backtest${c.backtests === 1 ? "" : "s"}` : null,
            ]
              .filter(Boolean)
              .join(" · ") || "Empty"}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[12.5px] text-white/40">{formatRelative(exp.last_activity_at ?? exp.updated_at)}</div>
          <ArrowRight className="ml-auto mt-2 h-4 w-4 text-white/25 group-hover:text-white/70" />
        </div>
      </button>
    </li>
  );
}

function UnassignedPanel({
  total,
  runs,
  models,
  datasets,
  experiments,
  names,
  unassignedIds,
  onAssigned,
}: {
  total: number;
  runs: number;
  models: number;
  datasets: number;
  experiments: ExperimentFolder[];
  names: { run: Map<string, string>; model: Map<string, string>; dataset: Map<string, string> };
  unassignedIds?: { runs: string[]; models: string[]; datasets: string[] };
  onAssigned: () => void;
}) {
  const [assignKind, setAssignKind] = useState<"run" | "model" | "dataset">("run");
  const [assetId, setAssetId] = useState("");
  const [target, setTarget] = useState(experiments[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const options = useMemo(() => {
    const ids = unassignedIds;
    if (assignKind === "run") {
      return (ids?.runs ?? []).slice(0, 80).map((id) => ({ id, label: names.run.get(id) || id.slice(0, 8) }));
    }
    if (assignKind === "model") {
      return (ids?.models ?? []).slice(0, 80).map((id) => ({ id, label: names.model.get(id) || id.slice(0, 8) }));
    }
    return (ids?.datasets ?? []).slice(0, 80).map((id) => ({ id, label: names.dataset.get(id) || id.slice(0, 8) }));
  }, [assignKind, unassignedIds, names]);

  const assign = async () => {
    if (!target || !assetId) return;
    setBusy(true);
    setMsg(null);
    try {
      await reviewApi.addExperimentMember(target, { kind: assignKind, asset_id: assetId });
      setAssetId("");
      setMsg("Assigned — linked without copying files.");
      onAssigned();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Assignment failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Unassigned" description="Historical assets not in any experiment.">
      <div className="mb-3 grid grid-cols-3 gap-2">
        {[
          ["Runs", runs],
          ["Models", models],
          ["Datasets", datasets],
        ].map(([label, n]) => (
          <div key={label as string} className="rounded-lg border border-white/[0.08] px-2.5 py-2">
            <div className="text-[11px] text-white/40">{label}</div>
            <div className="mt-0.5 font-digits text-[16px] font-semibold tabular-nums text-white">{int(n as number)}</div>
          </div>
        ))}
      </div>
      {total === 0 ? (
        <p className="text-[13px] text-white/45">Every listed asset belongs to an experiment.</p>
      ) : experiments.length === 0 ? (
        <p className="text-[13px] text-white/45">Create an experiment, then assign assets here.</p>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {(["run", "model", "dataset"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setAssignKind(k);
                  setAssetId("");
                }}
                className={cx(
                  "rounded-md border px-2 py-0.5 text-[12px]",
                  assignKind === k ? "border-white/40 text-white" : "border-white/10 text-white/45",
                )}
              >
                {k}
              </button>
            ))}
          </div>
          <select
            value={assetId}
            onChange={(e) => setAssetId(e.target.value)}
            className="h-9 w-full rounded-lg border border-white/12 bg-black px-2 text-[13px] text-white/85"
          >
            <option value="">Select {assignKind}…</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="h-9 w-full rounded-lg border border-white/12 bg-black px-2 text-[13px] text-white/85"
          >
            {experiments.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
          <button type="button" disabled={!assetId || !target || busy} className={btn} onClick={() => void assign()}>
            Add to experiment
          </button>
          {msg ? <p className="text-[12px] text-white/50">{msg}</p> : null}
        </div>
      )}
    </Panel>
  );
}
