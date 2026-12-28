import { Archive, ArrowRight, ChevronDown, ChevronRight, MoreHorizontal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { ExperimentFolder } from "@/lib/api";
import { reviewApi } from "@/lib/api";
import { buildFolderForest, displayCounts, folderPathLabel, type FolderTreeNode } from "@/features/research/laboratory";
import { useReview } from "../ReviewContext";
import { formatRelative, int } from "../lib/format";
import { ExperimentCreatePanel, NewExperimentButton, type ExperimentCreationMode } from "../components/ExperimentCreate";
import { ExperimentDeleteDialog } from "../components/ExperimentDeleteDialog";
import { btn, btnSm, cx, EmptyState, Panel } from "../components/primitives";
import { ExperimentDetailView } from "./ExperimentDetailView";

/** Dedicated experiment folder management (membership, notes, lineage). */
export function ExperimentsView() {
  const { data, names, reload } = useReview();
  const [params, setParams] = useSearchParams();
  const experimentId = params.get("experiment");
  const createParam = params.get("create");
  const [createOpen, setCreateOpen] = useState(
    createParam === "guided" || createParam === "independent" || createParam === "1",
  );
  const [createMode, setCreateMode] = useState<ExperimentCreationMode>(
    createParam === "independent" ? "independent" : "guided",
  );

  useEffect(() => {
    if (createParam === "guided" || createParam === "independent" || createParam === "1") {
      setCreateMode(createParam === "independent" ? "independent" : "guided");
      setCreateOpen(true);
    }
  }, [createParam]);

  const forest = useMemo(() => buildFolderForest(data?.experiments ?? []), [data?.experiments]);

  if (!data) return null;

  if (experimentId) {
    return (
      <ExperimentDetailView
        experimentId={experimentId}
        onBack={() =>
          setParams((p) => {
            p.delete("experiment");
            p.delete("create");
            p.set("tab", "experiments");
            return p;
          })
        }
      />
    );
  }

  const experiments = (data.experiments ?? []).filter((e) => !e.archived);
  const roots = experiments.filter((e) => !e.parent_id || !experiments.some((x) => x.id === e.parent_id));
  const archived = (data.experiments ?? []).filter((e) => e.archived);
  const unassigned = data.unassigned ?? { runs: 0, models: 0, datasets: 0, total: 0 };

  const openExperiment = (id: string) =>
    setParams((p) => {
      p.delete("create");
      p.set("tab", "experiments");
      p.set("experiment", id);
      return p;
    });

  const openCreate = (mode: ExperimentCreationMode = "guided") => {
    setCreateMode(mode);
    setCreateOpen(true);
  };

  const closeCreate = () => {
    setCreateOpen(false);
    if (params.has("create")) {
      setParams(
        (p) => {
          p.delete("create");
          return p;
        },
        { replace: true },
      );
    }
  };

  return (
    <div className="space-y-4">
      <header
        data-tour="experiments-header"
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <div className="min-w-0">
          <h1 className="text-[18px] font-semibold tracking-tight text-white">Experiments</h1>
          <p className="mt-1 text-[13px] text-white/45">
            Hierarchical research workspaces. Membership never copies or deletes files.
          </p>
        </div>
        {!createOpen ? <NewExperimentButton onClick={() => openCreate("guided")} /> : null}
      </header>

      <ExperimentCreatePanel
        open={createOpen}
        initialMode={createMode}
        onClose={closeCreate}
        onCreated={async (id) => {
          await reload();
          openExperiment(id);
        }}
      />

      <div data-tour="experiments-workspaces" className="grid gap-4 xl:grid-cols-12">
        <div className="min-w-0 space-y-4 xl:col-span-8">
          <Panel title={`Workspaces · ${roots.length} root · ${experiments.length} folders`} bodyClassName="px-0 pb-1">
            {experiments.length === 0 ? (
              <div className="px-5 pb-5">
                <EmptyState
                  title="No experiments yet"
                  body="Create a guided or independent experiment, then assign existing runs, models and datasets from Unassigned."
                  action={<NewExperimentButton onClick={() => openCreate("guided")} />}
                />
              </div>
            ) : (
              <ul>
                {forest.map((node) => (
                  <FolderTreeRows
                    key={node.folder.id}
                    node={node}
                    depth={0}
                    allFolders={data.experiments ?? []}
                    onOpen={openExperiment}
                    onDeleted={async (parentId) => {
                      await reload();
                      if (parentId) openExperiment(parentId);
                    }}
                  />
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

function FolderTreeRows({
  node,
  depth,
  allFolders,
  onOpen,
  onDeleted,
}: {
  node: FolderTreeNode;
  depth: number;
  allFolders: ExperimentFolder[];
  onOpen: (id: string) => void;
  onDeleted: (parentId: string | null) => void | Promise<void>;
}) {
  const [expanded, setExpanded] = useState(depth < 2);
  const [menuOpen, setMenuOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const exp = node.folder;
  const direct = displayCounts(exp, "direct");
  const recursive = displayCounts(exp, "recursive");
  const hasChildren = node.children.length > 0;
  return (
    <>
      <li>
        <div
          className="group flex w-full items-start gap-2 border-t border-white/[0.06] px-5 py-3 text-left transition hover:bg-white/[0.03]"
          style={{ paddingLeft: `${20 + depth * 16}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              className="mt-1 shrink-0 rounded p-0.5 text-white/45 hover:text-white"
              aria-expanded={expanded}
              aria-label={expanded ? "Collapse" : "Expand"}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </button>
          ) : (
            <span className="mt-1 w-5 shrink-0" aria-hidden />
          )}
          <button type="button" onClick={() => onOpen(exp.id)} className="min-w-0 flex-1 text-left focus:outline-none">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-[15px] font-medium text-white">{exp.name}</span>
              {hasChildren ? (
                <span className="text-[12px] text-white/40">{node.children.length} subfolder{node.children.length === 1 ? "" : "s"}</span>
              ) : null}
              {(exp.counts.active || 0) > 0 ? <span className="text-[12px] text-emerald-300/80">{exp.counts.active} active</span> : null}
            </div>
            {exp.description ? <p className="mt-1 line-clamp-2 text-[13px] text-white/45">{exp.description}</p> : null}
            <p className="mt-1.5 font-digits text-[12.5px] tabular-nums text-white/40">
              Direct {direct.total || "empty"}
              {hasChildren ? ` · Recursive ${recursive.total}` : ""}
              {direct.datasets ? ` · ${direct.datasets} datasets` : ""}
              {direct.models ? ` · ${direct.models} models` : ""}
              {direct.runs ? ` · ${direct.runs} runs` : ""}
            </p>
          </button>
          <div className="relative shrink-0 text-right">
            <div className="text-[12.5px] text-white/40">{formatRelative(exp.last_activity_at ?? exp.updated_at)}</div>
            <div className="mt-1 flex items-center justify-end gap-1">
              <button
                type="button"
                className={cx(btnSm, "px-1.5")}
                aria-label={`Manage ${exp.name}`}
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
              <ArrowRight className="h-4 w-4 text-white/25 group-hover:text-white/70" />
            </div>
            {menuOpen ? (
              <div className="absolute right-0 z-20 mt-1 w-44 rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.5)]">
                <button
                  type="button"
                  className="flex w-full rounded-lg px-2.5 py-2 text-left text-[13px] text-[#FAFAFA]/80 hover:bg-[#141414]"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpen(exp.id);
                  }}
                >
                  Open
                </button>
                <button
                  type="button"
                  className="flex w-full rounded-lg px-2.5 py-2 text-left text-[13px] text-[#FCA5A5] hover:bg-[#141414]"
                  onClick={() => {
                    setMenuOpen(false);
                    setDeleteOpen(true);
                  }}
                >
                  Delete…
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </li>
      {deleteOpen ? (
        <ExperimentDeleteDialog
          folder={exp}
          allFolders={allFolders}
          onCancel={() => setDeleteOpen(false)}
          onDeleted={(parentId) => {
            setDeleteOpen(false);
            void onDeleted(parentId);
          }}
        />
      ) : null}
      {expanded
        ? node.children.map((child) => (
            <FolderTreeRows
              key={child.folder.id}
              node={child}
              depth={depth + 1}
              allFolders={allFolders}
              onOpen={onOpen}
              onDeleted={onDeleted}
            />
          ))
        : null}
    </>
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
                {folderPathLabel(e) || e.name}
              </option>
            ))}
          </select>
          <button type="button" disabled={!assetId || !target || busy} className={btn} onClick={() => void assign()}>
            Add to folder
          </button>
          {msg ? <p className="text-[12px] text-white/50">{msg}</p> : null}
        </div>
      )}
    </Panel>
  );
}
