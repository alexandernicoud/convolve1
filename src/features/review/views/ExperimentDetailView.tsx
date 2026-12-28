import { ArrowLeft, ArrowUpRight, Link2, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { ExperimentSavedComparison, ReviewDataset, ReviewModel, ReviewRun } from "@/lib/api";
import { reviewApi } from "@/lib/api";
import {
  MAX_COMPARE_MODELS,
  buildExperimentAnalytics,
  displayCounts,
  resolveGuidedPlan,
  withExperimentDestination,
  type GuidedAction,
  type MetricRef,
  type ScopeMode,
} from "@/features/research/laboratory";
import { ResearchArtifactPicker } from "@/features/research/ResearchArtifactPicker";
import { ExpandableCollection, workspaceSurface } from "@/features/workspace";
import { ServiceRecovery } from "@/features/reliability";
import { classifyServiceFailure } from "@/lib/serviceFailure";
import { useReview } from "../ReviewContext";
import type { Graph } from "../lib/graph";
import { formatRelative, int } from "../lib/format";
import { TOOL_LABELS } from "../lib/naming";
import { datasetOrganizationId } from "../lib/datasetOrg";
import { useRunRoute } from "../components/assets";
import { buildLogicalDatasets } from "@/features/research/laboratory/logicalIdentity";
import { scopedPath } from "@/features/research/pilotRoutes";
import { useResearchPilot } from "@/features/research/pilotScope";
import { ExperimentCreatePanel } from "../components/ExperimentCreate";
import { btn, btnSm, Chip, cx, Panel, StatusPill, surface } from "../components/primitives";
import { ExperimentComparisonWorkspace } from "../experiment/ExperimentComparisonWorkspace";
import {
  CompactPerformance,
  CoverageStrip,
  DevelopmentSection,
  FindingsSection,
  LeadersSection,
  ModelsMatrix,
  PerformancePanel,
} from "../experiment/ExperimentScientificPanels";
import { ExperimentEntryExperience } from "../experiment/ExperimentEntryExperience";
import {
  AttachGuidedPlanDialog,
  GuidedResearchOverviewCard,
  GuidedWorkflowSidebar,
} from "../experiment/GuidedResearchPanel";
import { ExperimentDeleteDialog } from "../components/ExperimentDeleteDialog";
import { resolveExperimentMaturity } from "@/features/research/laboratory";

type MemberFilter = "all" | "datasets" | "training" | "models" | "backtests" | "analysis" | "other";
type WorkspaceTab = "overview" | "models" | "performance" | "comparisons" | "inventory" | "notes";

export function ExperimentDetailView({ experimentId, onBack }: { experimentId: string; onBack: () => void }) {
  const { data, names, reload, graph } = useReview();
  const navigate = useNavigate();
  const [, setParams] = useSearchParams();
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
  const [scopeMode, setScopeMode] = useState<ScopeMode>("direct");
  const [tab, setTab] = useState<WorkspaceTab>("overview");
  const [selectedBacktests, setSelectedBacktests] = useState<Record<string, string>>({});
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
  const [showLineage, setShowLineage] = useState(false);
  const [organiseOpen, setOrganiseOpen] = useState(false);
  const [subfolderCreateOpen, setSubfolderCreateOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [attachPlanOpen, setAttachPlanOpen] = useState(false);
  const [guidedPicker, setGuidedPicker] = useState<"dataset" | "model" | null>(null);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [savedComparisons, setSavedComparisons] = useState<ExperimentSavedComparison[]>([]);

  const exp = useMemo(
    () => (data?.experiments ?? []).find((e) => e.id === experimentId) ?? null,
    [data, experimentId],
  );
  const childFolders = useMemo(
    () => (data?.experiments ?? []).filter((e) => e.parent_id === experimentId && !e.archived),
    [data, experimentId],
  );
  const openFolder = (id: string) =>
    setParams((p) => {
      p.set("tab", "experiments");
      p.set("experiment", id);
      return p;
    });

  useEffect(() => {
    setTab("overview");
    setSelectedBacktests({});
    setSelectedModelIds([]);
    setShowLineage(false);
    setAnalyticsError(null);
    setScopeMode("direct");
    setSavedComparisons([]);
  }, [experimentId]);

  useEffect(() => {
    if (!exp?.guided_plan) {
      setSavedComparisons([]);
      return;
    }
    let alive = true;
    void reviewApi
      .listExperimentComparisons(experimentId)
      .then((res) => {
        if (alive) setSavedComparisons(res.comparisons ?? []);
      })
      .catch(() => {
        /* Preserve empty list on transient failure; never fabricate completion from bare counts. */
      });
    return () => {
      alive = false;
    };
  }, [experimentId, exp?.guided_plan, exp?.saved_comparisons_count]);

  const toggleModelSelection = (modelId: string) => {
    setSelectedModelIds((prev) => {
      if (prev.includes(modelId)) return prev.filter((id) => id !== modelId);
      if (prev.length >= MAX_COMPARE_MODELS) return prev;
      return [...prev, modelId];
    });
  };

  const analyticsResult = useMemo(() => {
    if (!data || !exp) return { analytics: null as ReturnType<typeof buildExperimentAnalytics>, error: null as string | null };
    try {
      return {
        analytics: buildExperimentAnalytics(data, experimentId, {
          scopeMode,
          selectedBacktests,
          modelTitle: (id) => names.model.get(id) || id.slice(0, 8),
          runTitle: (id) => names.run.get(id) || id.slice(0, 8),
        }),
        error: null,
      };
    } catch (e) {
      return { analytics: null, error: e instanceof Error ? e.message : "Analytics failed" };
    }
  }, [data, exp, experimentId, scopeMode, selectedBacktests, names.model, names.run]);
  const analytics = analyticsResult.analytics;
  useEffect(() => {
    setAnalyticsError(analyticsResult.error);
  }, [analyticsResult.error]);

  const members = useMemo(() => {
    if (!data || !exp) return { runs: [] as ReviewRun[], models: [] as ReviewModel[], datasets: [] as ReviewDataset[] };
    const scopeIds =
      scopeMode === "recursive" && exp.scope_folder_ids?.length ? new Set(exp.scope_folder_ids) : new Set([exp.id]);
    const folders = (data.experiments ?? []).filter((e) => scopeIds.has(e.id));
    const runSet = new Set<string>();
    const modelSet = new Set<string>();
    const dsSet = new Set<string>();
    for (const f of folders.length ? folders : [exp]) {
      const ids = f.expanded_member_ids ?? f.member_ids ?? { model: [], dataset: [], run: [] };
      for (const id of ids.run) runSet.add(id);
      for (const id of ids.model) modelSet.add(id);
      for (const id of ids.dataset) dsSet.add(id);
    }
    const directDsSet = new Set<string>();
    for (const f of folders.length ? folders : [exp]) {
      for (const id of f.member_ids?.dataset ?? []) directDsSet.add(id);
    }
    const datasets = data.datasets.filter((d) => {
      const org = datasetOrganizationId(d);
      const isTest = d.kind === "test" || Boolean(d.testdata_run_id);
      return (
        (org != null && dsSet.has(org)) ||
        dsSet.has(d.id) ||
        (d.dataset_id != null && dsSet.has(d.dataset_id)) ||
        (!isTest && d.generator_run_id != null && (dsSet.has(d.generator_run_id) || runSet.has(d.generator_run_id))) ||
        (isTest && d.testdata_run_id != null && runSet.has(d.testdata_run_id))
      );
    });
    return {
      runs: data.runs.filter((r) => runSet.has(r.id)),
      models: data.models.filter((m) => modelSet.has(m.id)),
      datasets,
      directDsSet,
    };
  }, [data, exp, scopeMode]);

  const lineageLines = useMemo(() => buildLineageLines(members, graph, names), [members, graph, names]);
  const logicalDatasets = useMemo(() => buildLogicalDatasets(members.datasets), [members.datasets]);
  const logicalDatasetCount = logicalDatasets.length;

  const resolvedPlan = useMemo(() => {
    if (!data || !exp?.guided_plan) return null;
    return resolveGuidedPlan({
      folder: exp,
      plan: exp.guided_plan,
      overview: data,
      analytics,
      scopeMode,
      savedComparisons,
      savedComparisonsCount: exp.saved_comparisons_count ?? 0,
    });
  }, [data, exp, analytics, scopeMode, savedComparisons]);

  const handleGuidedCommand = (cmd: NonNullable<GuidedAction["command"]>) => {
    if (cmd === "pick_dataset") setGuidedPicker("dataset");
    else if (cmd === "pick_model") setGuidedPicker("model");
    else if (cmd === "open_comparisons") setTab("comparisons");
    else if (cmd === "open_models") setTab("models");
    else if (cmd === "open_performance") setTab("performance");
    else if (cmd === "open_inventory") setTab("inventory");
  };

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

  const filteredLogicalDatasets =
    filter === "all" || filter === "datasets"
      ? logicalDatasets
          .filter((d) => matchText(`${d.title} ${d.preferredDatasetId ?? ""} ${d.generatorRunId ?? ""} ${d.symbols ?? ""} ${d.kind}`))
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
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

  const shown = displayCounts(exp, scopeMode);
  const listedDatasets = members.datasets.length;
  const listedModels = members.models.length;
  const listedRuns = members.runs.length;
  const unresolvedDatasets = Math.max(0, shown.datasets - logicalDatasetCount);
  const multiRepDatasets = Math.max(0, listedDatasets - logicalDatasetCount);
  const membershipNoteParts: string[] = [];
  if (shown.datasets !== logicalDatasetCount || shown.models !== listedModels || shown.runs !== listedRuns) {
    membershipNoteParts.push(
      `Folder links ${int(shown.datasets)} ds · ${int(shown.models)} model · ${int(shown.runs)} run · Resolved ${int(logicalDatasetCount)} logical ds (${int(listedDatasets)} rows) · ${int(listedModels)} models · ${int(listedRuns)} runs`,
    );
    if (unresolvedDatasets > 0) {
      membershipNoteParts.push(`${int(unresolvedDatasets)} unresolved dataset link${unresolvedDatasets === 1 ? "" : "s"}`);
    }
    if (multiRepDatasets > 0) {
      membershipNoteParts.push(`${int(multiRepDatasets)} alternate storage row${multiRepDatasets === 1 ? "" : "s"} (archive ↔ extracted)`);
    }
  }
  const membershipNote = membershipNoteParts.length ? membershipNoteParts.join(" · ") : null;
  const path = exp.path?.length ? exp.path : [{ id: exp.id, name: exp.name }];
  const searching = Boolean(q.trim());

  const openMetric = (ref: MetricRef) => {
    if (ref.evaluationKind === "backtest") {
      const run = data.runs.find((r) => r.id === ref.evaluationId);
      if (run) {
        navigate(routeFor(run));
        return;
      }
    }
    navigate(dest(`/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${ref.modelId}`)}`));
  };

  const tabs: { id: WorkspaceTab; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "models", label: "Models" },
    { id: "performance", label: "Performance" },
    { id: "comparisons", label: "Comparisons" },
    { id: "inventory", label: "Research inventory" },
    { id: "notes", label: "Notes" },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} onClick={onBack}>
          <ArrowLeft className="h-4 w-4" /> Experiments
        </button>
        <nav aria-label="Folder path" className="flex min-w-0 flex-wrap items-center gap-1 text-[13px] text-white/50">
          {path.map((node, i) => (
            <span key={node.id} className="inline-flex items-center gap-1">
              {i > 0 ? <span className="text-white/25">/</span> : null}
              {node.id === exp.id ? (
                <span className="truncate text-white/80">{node.name}</span>
              ) : (
                <button type="button" className="truncate hover:text-white" onClick={() => openFolder(node.id)}>
                  {node.name}
                </button>
              )}
            </span>
          ))}
        </nav>
        {exp.archived ? <span className="rounded border border-white/15 px-2 py-0.5 text-[12px] text-white/50">Archived</span> : null}
      </div>

      <section className={cx(surface, "space-y-3 px-5 py-4")}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            {nameDraft !== null ? (
              <input
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                className="h-9 w-full max-w-xl rounded-lg border border-white/20 bg-black px-3 text-[18px] font-semibold text-white focus:outline-none"
              />
            ) : (
              <h1 className="text-[20px] font-semibold tracking-tight text-white">{exp.name}</h1>
            )}
            {descDraft !== null ? (
              <textarea
                value={descDraft}
                onChange={(e) => setDescDraft(e.target.value)}
                rows={2}
                className="w-full max-w-2xl rounded-lg border border-white/15 bg-black px-3 py-2 text-[13px] text-white focus:outline-none"
              />
            ) : (
              <p className="max-w-2xl text-[13px] text-white/50">{exp.description || "No description yet."}</p>
            )}
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-white/55">
              <span>Last activity {formatRelative(exp.last_activity_at ?? exp.updated_at)}</span>
              <span aria-hidden>·</span>
              <span>
                {scopeMode === "direct" ? "Direct" : "Recursive"} membership · {int(shown.datasets)}{" "}
                {shown.datasets === 1 ? "dataset" : "datasets"} · {int(shown.models)}{" "}
                {shown.models === 1 ? "model" : "models"} · {int(shown.runs)} {shown.runs === 1 ? "run" : "runs"}
              </span>
              <button
                type="button"
                className="rounded border border-white/15 px-2 py-0.5 text-[12px] text-white/70 hover:text-white"
                onClick={() => setScopeMode((m) => (m === "direct" ? "recursive" : "direct"))}
              >
                Show {scopeMode === "direct" ? "recursive" : "direct"}
              </button>
            </div>
            {membershipNote ? <p className="max-w-3xl text-[12px] leading-snug text-white/45">{membershipNote}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {nameDraft !== null || descDraft !== null ? (
              <>
                <button
                  type="button"
                  className="inline-flex min-h-9 items-center rounded-full bg-white px-4 text-[13px] font-semibold text-[#050505]"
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
                  className={btnSm}
                  onClick={() => {
                    setNameDraft(null);
                    setDescDraft(null);
                  }}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button type="button" className={btnSm} onClick={() => setTab("models")}>
                  Open models
                </button>
                <div className="relative">
                  <button type="button" className={btnSm} aria-expanded={organiseOpen} onClick={() => setOrganiseOpen((v) => !v)}>
                    Organise
                  </button>
                  {organiseOpen ? (
                    <div className="absolute right-0 z-20 mt-1 w-52 rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.5)]">
                      <button
                        type="button"
                        className="flex w-full rounded-lg px-2.5 py-2 text-left text-[13px] text-[#FAFAFA]/85 hover:bg-[#141414]"
                        onClick={() => {
                          setOrganiseOpen(false);
                          setSubfolderCreateOpen(true);
                        }}
                      >
                        New subfolder
                      </button>
                      <button
                        type="button"
                        className="mt-1 flex w-full rounded-lg px-2.5 py-2 text-left text-[13px] text-[#FAFAFA]/80 hover:bg-[#141414]"
                        onClick={() => {
                          setOrganiseOpen(false);
                          setNameDraft(exp.name);
                          setDescDraft(exp.description ?? "");
                        }}
                      >
                        Edit identity
                      </button>
                      <button
                        type="button"
                        className="flex w-full rounded-lg px-2.5 py-2 text-left text-[13px] text-[#FAFAFA]/80 hover:bg-[#141414]"
                        disabled={busy}
                        onClick={() => {
                          setOrganiseOpen(false);
                          void saveMeta({ archived: !exp.archived });
                        }}
                      >
                        {exp.archived ? "Unarchive" : "Archive folder"}
                      </button>
                      <button
                        type="button"
                        className="flex w-full rounded-lg px-2.5 py-2 text-left text-[13px] text-[#FCA5A5] hover:bg-[#141414]"
                        disabled={busy}
                        onClick={() => {
                          setOrganiseOpen(false);
                          setDeleteOpen(true);
                        }}
                      >
                        Delete folder…
                      </button>
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
        {error ? <p className="text-[13px] text-red-300/80">{error}</p> : null}
      </section>

      <ExperimentCreatePanel
        open={subfolderCreateOpen}
        parentId={exp.id}
        parentName={exp.name}
        initialMode="independent"
        onClose={() => setSubfolderCreateOpen(false)}
        onCreated={async (id) => {
          await reload();
          openFolder(id);
        }}
      />

      {deleteOpen ? (
        <ExperimentDeleteDialog
          folder={exp}
          allFolders={data.experiments ?? []}
          onCancel={() => setDeleteOpen(false)}
          onDeleted={(parentId) => {
            setDeleteOpen(false);
            void (async () => {
              await reload();
              if (parentId) openFolder(parentId);
              else onBack();
            })();
          }}
        />
      ) : null}

      <AttachGuidedPlanDialog
        open={attachPlanOpen}
        onOpenChange={setAttachPlanOpen}
        experimentId={exp.id}
        experimentName={exp.name}
        onAttach={async ({ template_id, objective, active_dataset_id, active_model_id, datasetOrgId }) => {
          setError(null);
          try {
            if (datasetOrgId) {
              await reviewApi.addExperimentMember(exp.id, { kind: "dataset", asset_id: datasetOrgId }).catch(() => null);
            }
            if (active_model_id) {
              await reviewApi.addExperimentMember(exp.id, { kind: "model", asset_id: active_model_id }).catch(() => null);
            }
            await reviewApi.saveExperimentPlan(exp.id, {
              template_id,
              objective,
              active_dataset_id,
              active_model_id,
            });
            await reload();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not attach guided plan");
          }
        }}
      />

      <ResearchArtifactPicker
        open={guidedPicker === "dataset"}
        onOpenChange={(v) => !v && setGuidedPicker(null)}
        category="dataset"
        datasetIntent="training"
        title="Select active training dataset"
        description="Link or switch the active training dataset for this guided plan. Independent test sets remain reserved for Backtester."
        initialExperimentId={exp.id}
        selectedKey={exp.guided_plan?.active_dataset_id ?? null}
        onSelect={(item) => {
          if (item.category !== "dataset" || !exp.guided_plan) return;
          setGuidedPicker(null);
          void (async () => {
            setError(null);
            try {
              const canonicalId = item.datasetId || item.generatorRunId || item.overviewId;
              const orgId = item.orgIds[0] || canonicalId;
              if (orgId) {
                await reviewApi.addExperimentMember(exp.id, { kind: "dataset", asset_id: orgId }).catch(() => null);
              }
              await reviewApi.saveExperimentPlan(exp.id, {
                template_id: exp.guided_plan!.template_id,
                active_dataset_id: canonicalId,
              });
              await reload();
            } catch (err) {
              setError(err instanceof Error ? err.message : "Could not update active dataset");
            }
          })();
        }}
      />

      <ResearchArtifactPicker
        open={guidedPicker === "model"}
        onOpenChange={(v) => !v && setGuidedPicker(null)}
        category="model"
        title="Select active model"
        description="Choose the active research subject for evaluation, comparison, and iteration."
        initialExperimentId={exp.id}
        selectedKey={exp.guided_plan?.active_model_id ?? null}
        onSelect={(item) => {
          if (item.category !== "model" || !exp.guided_plan) return;
          setGuidedPicker(null);
          void (async () => {
            setError(null);
            try {
              await reviewApi.addExperimentMember(exp.id, { kind: "model", asset_id: item.modelId }).catch(() => null);
              await reviewApi.saveExperimentPlan(exp.id, {
                template_id: exp.guided_plan!.template_id,
                active_model_id: item.modelId,
              });
              await reload();
            } catch (err) {
              setError(err instanceof Error ? err.message : "Could not update active model");
            }
          })();
        }}
      />

      {childFolders.length ? (
        <Panel title={`Subfolders · ${childFolders.length}`} bodyClassName="px-0 pb-1">
          <ul>
            {childFolders.map((child) => {
              const c = displayCounts(child, "direct");
              return (
                <li key={child.id}>
                  <button
                    type="button"
                    onClick={() => openFolder(child.id)}
                    className="flex w-full items-center justify-between gap-3 border-t border-white/[0.06] px-5 py-2.5 text-left hover:bg-white/[0.03]"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] font-medium text-white">{child.name}</span>
                      <span className="mt-0.5 block text-[12px] text-white/40">
                        Direct {c.total} · Recursive {displayCounts(child, "recursive").total}
                      </span>
                    </span>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-white/35" />
                  </button>
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : null}

      <div className="flex flex-wrap gap-1 border-b border-white/10 pb-px" role="tablist" aria-label="Experiment sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={cx(
              "rounded-t-md px-3 py-2 text-[13px]",
              tab === t.id ? "bg-white/[0.06] text-white" : "text-white/50 hover:text-white/80",
            )}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {selectedModelIds.length > 0 && tab !== "comparisons" ? (
        <div
          className={cx(
            workspaceSurface,
            "flex flex-wrap items-center gap-2 px-3 py-2 text-[13px] text-white/70",
          )}
        >
          <span>
            {selectedModelIds.length} model{selectedModelIds.length === 1 ? "" : "s"} selected
            {selectedModelIds.length >= MAX_COMPARE_MODELS ? ` (max ${MAX_COMPARE_MODELS})` : ""}
          </span>
          <button type="button" className={btn} onClick={() => setTab("comparisons")}>
            Open comparison
          </button>
          <button type="button" className={btnSm} onClick={() => setSelectedModelIds([])}>
            Clear
          </button>
          {tab !== "models" ? (
            <button type="button" className={btnSm} onClick={() => setTab("models")}>
              Adjust selection
            </button>
          ) : null}
        </div>
      ) : null}

      {tab === "overview" ? (
        <div className="space-y-4">
          {analyticsError ? (
            <ServiceRecovery
              compact
              failure={classifyServiceFailure(new Error(analyticsError))}
              operation="Experiment analytics"
              configurationPreserved
              onRetry={() => void reload()}
            />
          ) : null}
          {(() => {
            const maturity = resolveExperimentMaturity({
              folder: exp,
              analytics,
              scopeMode,
              overviewAvailable: Boolean(data) && !analyticsError,
            });
            const showScience = maturity !== "empty" && maturity !== "unavailable" && (analytics?.models.length ?? 0) > 0;

            const scienceBlocks =
              showScience && analytics ? (
                <>
                  <CoverageStrip analytics={analytics} />
                  <LeadersSection analytics={analytics} onOpenMetric={openMetric} />
                  <CompactPerformance analytics={analytics} onOpenPerformance={() => setTab("performance")} />
                  {analytics.models.length > 1 ? (
                    <div className={cx(workspaceSurface, "flex flex-wrap items-center gap-2 px-4 py-3")}>
                      <p className="flex-1 text-[13px] text-white/70">
                        Compare models with explicit evaluation attribution (up to {MAX_COMPARE_MODELS}).
                      </p>
                      <button
                        type="button"
                        className="inline-flex min-h-11 items-center rounded-full bg-white px-4 text-[13px] font-semibold text-[#050505]"
                        onClick={() => {
                          if (!selectedModelIds.length && analytics.models.length) {
                            setSelectedModelIds(analytics.models.slice(0, MAX_COMPARE_MODELS).map((m) => m.modelId));
                          }
                          setTab("comparisons");
                        }}
                      >
                        {selectedModelIds.length ? "Open comparison" : "Compare models"}
                      </button>
                    </div>
                  ) : null}
                  <details className={cx(workspaceSurface, "group px-4 py-3")}>
                    <summary className="cursor-pointer list-none text-[13px] font-medium text-white marker:content-none [&::-webkit-details-marker]:hidden">
                      <span className="inline-flex items-center gap-2">
                        Technical details
                        <span className="text-[12px] font-normal text-white/45">findings, development, lineage</span>
                      </span>
                    </summary>
                    <div className="mt-3 space-y-4 border-t border-white/[0.06] pt-3">
                      <FindingsSection analytics={analytics} />
                      <DevelopmentSection analytics={analytics} />
                      <div className="flex flex-wrap gap-2">
                        <Link
                          className={btn}
                          to={dest(
                            `/tools/run-log?tab=lineage&experiment=${encodeURIComponent(exp.id)}${
                              analytics.models.length === 1
                                ? `&focus=${encodeURIComponent(`model:${analytics.models[0]!.modelId}`)}`
                                : selectedModelIds.length === 1
                                  ? `&focus=${encodeURIComponent(`model:${selectedModelIds[0]!}`)}`
                                  : ""
                            }`,
                          )}
                        >
                          Open lineage graph
                        </Link>
                        <button type="button" className={btn} onClick={() => setShowLineage((v) => !v)}>
                          {showLineage ? "Hide member links" : "Show member links"}
                        </button>
                      </div>
                      {showLineage ? (
                        lineageLines.length === 0 ? (
                          <p className="text-[13px] text-white/45">No recorded links among current members yet.</p>
                        ) : (
                          <ExpandableCollection
                            id="overview-lineage"
                            title="Member links"
                            count={lineageLines.length}
                            persistenceScope={`exp:${exp.id}`}
                            preview="none"
                            items={lineageLines.map((line) => (
                              <div key={line.key} className="flex items-start gap-2 px-4 py-2.5 text-[12.5px] leading-snug text-white/70">
                                <Link2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white/35" />
                                <span>
                                  <span className="text-white">{line.from}</span>
                                  <span className="text-white/40"> → {line.relation} → </span>
                                  <span className="text-white">{line.to}</span>
                                  {line.missing ? <span className="text-[#FCD34D]"> · unavailable</span> : null}
                                </span>
                              </div>
                            ))}
                          />
                        )
                      ) : null}
                    </div>
                  </details>
                </>
              ) : showScience && !analyticsError ? (
                <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/55")}>Preparing experiment analytics…</p>
              ) : analytics && maturity !== "empty" ? (
                <details className={cx(workspaceSurface, "group px-4 py-3")}>
                  <summary className="cursor-pointer list-none text-[13px] font-medium text-white marker:content-none [&::-webkit-details-marker]:hidden">
                    Technical details
                    <span className="ml-2 text-[12px] font-normal text-white/45">findings when available</span>
                  </summary>
                  <div className="mt-3 space-y-4 border-t border-white/[0.06] pt-3">
                    <FindingsSection analytics={analytics} />
                  </div>
                </details>
              ) : null;

            // Guided experiment layout: main scientific content left + compact vertical 5-stage workflow right.
            if (resolvedPlan && exp.guided_plan) {
              const plan = exp.guided_plan;
              return (
                <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
                  <div className="min-w-0 space-y-4">
                    <GuidedResearchOverviewCard
                      resolved={resolvedPlan}
                      dest={dest}
                      compact={showScience}
                      onCommand={handleGuidedCommand}
                      onSaveObjective={async (next) => {
                        setError(null);
                        try {
                          await reviewApi.saveExperimentPlan(exp.id, {
                            template_id: plan.template_id,
                            objective: next,
                          });
                          await reload();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : "Could not save research objective");
                        }
                      }}
                    />
                    {scienceBlocks}
                  </div>
                  <GuidedWorkflowSidebar
                    resolved={resolvedPlan}
                    dest={dest}
                    onCommand={handleGuidedCommand}
                    onToggleSkip={async (stageId, skip) => {
                      setError(null);
                      try {
                        const prev = new Set(plan.skipped_stages ?? []);
                        if (skip) prev.add(stageId);
                        else prev.delete(stageId);
                        await reviewApi.saveExperimentPlan(exp.id, {
                          template_id: plan.template_id,
                          skipped_stages: Array.from(prev),
                        });
                        await reload();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : "Could not update skipped stages");
                      }
                    }}
                    onLeaveGuided={async () => {
                      setError(null);
                      try {
                        await reviewApi.deleteExperimentPlan(exp.id);
                        await reload();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : "Could not leave guided mode");
                      }
                    }}
                  />
                </div>
              );
            }

            // Independent experiment layout (default for existing experiments without a guided plan).
            const entry = (
              <ExperimentEntryExperience
                folder={exp}
                analytics={analytics}
                scopeMode={scopeMode}
                overviewAvailable={Boolean(data) && !analyticsError}
                dest={dest}
                compact={showScience}
                onEditIdentity={() => {
                  setNameDraft(exp.name);
                  setDescDraft(exp.description ?? "");
                }}
                onOpenTab={(t) => setTab(t === "inventory" ? "inventory" : t)}
                onAttachPlan={() => setAttachPlanOpen(true)}
              />
            );
            return (
              <>
                {entry}
                {scienceBlocks}
              </>
            );
          })()}
        </div>
      ) : null}

      {tab === "models" ? (
        analytics ? (
          <ModelsMatrix
            analytics={analytics}
            experimentId={exp.id}
            dest={dest}
            selectedModelIds={selectedModelIds}
            onToggleModel={toggleModelSelection}
            onOpenComparison={() => setTab("comparisons")}
            onSelectBacktest={(modelId, runId) =>
              setSelectedBacktests((prev) => {
                const next = { ...prev };
                if (!runId) delete next[modelId];
                else next[modelId] = runId;
                return next;
              })
            }
          />
        ) : (
          <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/45")}>Model analytics unavailable.</p>
        )
      ) : null}

      {tab === "comparisons" ? (
        analytics && data ? (
          <ExperimentComparisonWorkspace
            experimentId={exp.id}
            overview={data}
            analytics={analytics}
            scopeMode={scopeMode}
            selectedModelIds={selectedModelIds}
            selectedBacktests={selectedBacktests}
            onChangeSelection={setSelectedModelIds}
            onSelectBacktest={(modelId, runId) =>
              setSelectedBacktests((prev) => {
                const next = { ...prev };
                if (!runId) delete next[modelId];
                else next[modelId] = runId;
                return next;
              })
            }
            dest={dest}
            onComparisonsChanged={setSavedComparisons}
          />
        ) : (
          <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/45")}>
            Comparison workspace requires experiment analytics. Inventory and notes remain available.
          </p>
        )
      ) : null}

      {tab === "performance" ? (
        analytics ? (
          <PerformancePanel analytics={analytics} scopeMode={scopeMode} />
        ) : (
          <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/45")}>Performance analytics unavailable.</p>
        )
      ) : null}

      {tab === "notes" ? (
        <Panel title="Research notes">
          {notesDraft !== null ? (
            <div className="space-y-2">
              <textarea
                value={notesDraft}
                onChange={(e) => setNotesDraft(e.target.value)}
                rows={12}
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
      ) : null}

      {tab === "inventory" ? (
        <div className="space-y-4">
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

          {(filter === "all" || filter === "datasets") && (filteredLogicalDatasets.length || !searching) ? (
            <MemberCollection
              id="datasets"
              title="Datasets"
              scope={exp.id}
              forceExpanded={searching}
              count={filteredLogicalDatasets.length}
              membershipCount={shown.datasets}
              rows={filteredLogicalDatasets.map((ld) => {
                const isTest = ld.kind === "test" || Boolean(ld.testdataRunId);
                const hasExtracted = ld.representations.some((r) => r.representation === "extracted");
                const hasArchive = ld.representations.some((r) => r.representation === "archive");
                const repLabel =
                  hasExtracted && hasArchive
                    ? "Extracted + archive"
                    : hasExtracted
                      ? "Extracted"
                      : hasArchive
                        ? "ZIP archive"
                        : null;
                const directKeys = ld.representations.flatMap((r) =>
                  [r.datasetId, r.organizationId, r.overviewId, !isTest ? r.generatorRunId : null].filter(Boolean) as string[],
                );
                const directAssetId = directKeys.find((k) => members.directDsSet?.has(k)) ?? null;
                const membershipLabel = directAssetId
                  ? "Direct member"
                  : isTest
                    ? "Inherited from Test Data run"
                    : ld.generatorRunId
                      ? "Inherited from Generator run"
                      : "Inherited";
                return {
                  key: ld.logicalId,
                  title: ld.title,
                  meta: [
                    isTest ? "Independent test dataset" : ld.kind === "training" ? "Training dataset" : ld.kind,
                    ld.symbols,
                    ld.totalImages != null ? `${int(ld.totalImages)} charts` : null,
                    repLabel,
                    membershipLabel,
                  ]
                    .filter(Boolean)
                    .join(" · "),
                  sub: formatRelative(ld.createdAt),
                  onOpen: () =>
                    navigate(
                      dest(
                        `/tools/run-log?tab=datasets&inspect=${encodeURIComponent(`dataset:${ld.primaryOverviewId}`)}&experiment=${encodeURIComponent(exp.id)}`,
                      ),
                    ),
                  onRemove: directAssetId ? () => void removeMember("dataset", directAssetId) : undefined,
                };
              })}
            />
          ) : null}

          {(filter === "all" || filter === "models") && (filteredModels.length || !searching) ? (
            <MemberCollection
              id="models"
              title="Models & research checkpoints"
              scope={exp.id}
              forceExpanded={searching}
              count={filteredModels.length}
              membershipCount={shown.models}
              rows={filteredModels.map((m) => {
                const directModel = (exp.member_ids?.model ?? []).includes(m.id);
                return {
                  key: m.id,
                  title: names.model.get(m.id) || m.id,
                  meta: [
                    m.research_derived ? "Materialised checkpoint" : m.methodology_card || m.source,
                    directModel ? "Direct member" : "Inherited from Training run",
                  ].join(" · "),
                  sub: formatRelative(m.created_at),
                  onOpen: () =>
                    navigate(
                      dest(
                        `/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${m.id}`)}&experiment=${encodeURIComponent(exp.id)}`,
                      ),
                    ),
                  onRemove: directModel ? () => void removeMember("model", m.id) : undefined,
                  onCompare: () => toggleModelSelection(m.id),
                  compareActive: selectedModelIds.includes(m.id),
                };
              })}
            />
          ) : null}

          {filter !== "datasets" && filter !== "models" && (filteredRuns.length || !searching) ? (
            <MemberCollection
              id="runs"
              title="Research runs"
              scope={exp.id}
              forceExpanded={searching}
              count={filteredRuns.length}
              membershipCount={shown.runs}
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
                onOpen: () => navigate(withExperimentDestination(routeFor(r), exp.id)),
                onRemove: () => void removeMember("run", r.id),
              }))}
            />
          ) : null}

          {!filteredLogicalDatasets.length && !filteredRuns.length && !filteredModels.length ? (
            <div className={cx(surface, "px-5 py-8 text-[14px] text-white/55")}>
              No members match this filter. Assign assets from the Experiments list, or launch new runs with this folder as
              the research destination.
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MemberCollection({
  id,
  title,
  scope,
  forceExpanded,
  count,
  membershipCount,
  rows,
}: {
  id: string;
  title: string;
  scope: string;
  forceExpanded: boolean;
  count: number;
  membershipCount: number;
  rows: {
    key: string;
    title: string;
    meta: ReactNode;
    sub?: string;
    onOpen: () => void;
    onRemove?: () => void;
    onCompare?: () => void;
    compareActive?: boolean;
  }[];
}) {
  return (
    <ExpandableCollection
      id={id}
      title={title}
      count={count}
      forceExpanded={forceExpanded}
      persistenceScope={`exp:${scope}:inventory`}
      preview="none"
      aside={
        membershipCount !== count ? (
          <span className="text-[11.5px] text-white/45" title="Folder membership vs resolved library rows">
            membership {membershipCount}
          </span>
        ) : null
      }
      empty={<span className="text-white/55">No listed artifacts in this section.</span>}
      items={rows.map((row) => (
        <div key={row.key} className="flex items-center gap-2 px-4 py-3">
          <button type="button" onClick={row.onOpen} className="min-w-0 flex-1 text-left hover:opacity-90">
            <div className="truncate text-[14px] font-medium text-white">{row.title}</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12.5px] text-white/55">
              {row.meta}
              {row.sub ? <span>· {row.sub}</span> : null}
            </div>
          </button>
          {row.onCompare ? (
            <button
              type="button"
              className={btnSm}
              title={row.compareActive ? "Remove from comparison" : "Add to comparison"}
              onClick={row.onCompare}
            >
              {row.compareActive ? "Selected" : "Compare"}
            </button>
          ) : null}
          <button type="button" className={btnSm} title="Open" onClick={row.onOpen}>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
          {row.onRemove ? (
            <button
              type="button"
              className={btnSm}
              title="Remove from experiment (keeps artifact)"
              onClick={row.onRemove}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      ))}
    />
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
