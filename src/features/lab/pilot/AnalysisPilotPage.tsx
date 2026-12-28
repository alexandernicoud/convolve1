import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { datasetsApi, internalModelsApi, type DatasetListItem, type InternalModel } from "@/lib/api";
import { lifecycleSuffix } from "@/lib/modelLifecycle";
import { fmtInt, isFiniteNum } from "@/lib/viz/format";
import { datasetListLabel, modelListLabel } from "@/features/review/lib/naming";
import { InheritedArtifactStatus, LazyResearchArtifactPicker, ResultActionBar, analysisModelParam, experimentMemberModels, pickBySelectionPriority, resolveInternalModel } from "@/features/research";
import { useAdminAccess } from "@/features/admin/useIsAdmin";
import AiPromptButton from "@/features/aiPrompt/AiPromptButton";
import { collectAnalysis } from "@/features/aiPrompt/collect";
import { labApi, type ExperimentKind, type Finding, type LabContext, type LabJob, type Method, type ModelKind, type ModelRef } from "@/features/lab/api";
import { LabCtx, type LabShared } from "@/features/lab/components";
import { improveLink } from "@/features/lab/diagnostics";
import AtlasView from "@/features/lab/AtlasView";
import SensitivityView from "@/features/lab/SensitivityView";
import FeaturesView from "@/features/lab/FeaturesView";
import RepresentationView from "@/features/lab/RepresentationView";
import DiagnosticsView from "@/features/lab/DiagnosticsView";
import { METHOD_GUIDE } from "@/features/lab/ImageExplorer";
import { formatMeasurement, groupFindings, MODULE_LABEL, TAB_FOR_KIND } from "@/features/lab/lib";
import { useLabSession } from "@/features/lab/useLabSession";
import { ConfigSection } from "@/features/workspace/section";
import { KeyValueGrid, OptionCard, WarningNote, fieldClass, fieldSubtle } from "@/features/workspace/fields";
import { MetricStrip } from "@/features/workspace/metrics";
import { WorkspaceInfo } from "@/features/workspace/info";
import { BalancedRows, configGridClass, configOverviewClass, workspaceSurface } from "@/features/workspace/layout";
import { NextRequiredProvider, NextRequiredTarget } from "@/features/workspace/nextRequired";
import { AnalysisAssistance, analysisAssistance } from "./analysisAssistance";
import { InterpretationView } from "./InterpretationView";
import { useConfigurationGuidance } from "@/features/workflow/guidance/controller";
import { FixtureMonitor, usePreviewOffer } from "@/features/workflow/guidance/preview";
import { terminalPreviewActive, useTerminalPreview } from "@/features/workflow/guidance/preview";
import { recordedFacts } from "@/features/workflow/guidance/terminal";
import { analysisWaiting, computationWatch } from "@/features/workflow/guidance/topics";
import { researchDestination } from "@/features/workflow/continuity";
import { observationNote, observeAttribution } from "@/features/workflow/evidence";
import { WorkflowCue } from "@/features/workflow/navigator";
import { ResultObservation, UseAsCurrentResearch } from "@/features/workflow/observation";
import { ExperimentAssign } from "@/features/review/components/ExperimentAssign";
import { useWorkflowPage } from "@/features/workflow/provider";
import { refreshOverview, useOverviewRecord } from "@/features/workflow/overviewCache";
import { useAuth } from "@/context/AuthContext";
import {
  ExperimentContextBar,
  rememberRunExperimentOrigin,
  resolveInstrumentExperimentId,
  withExperimentDestination,
} from "@/features/research/laboratory";

const PILOT = "/tools/analysis";
const link = "text-[13px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]";

type ViewId = "configure" | "interpret" | "investigate" | "findings" | "record";
type ModuleId = "atlas" | "sensitivity" | "features" | "representation" | "diagnostics";

const MODULES: { id: ModuleId; kind: ExperimentKind; label: string }[] = [
  { id: "atlas", kind: "atlas", label: "Attention atlas" },
  { id: "sensitivity", kind: "sensitivity", label: "Sensitivity" },
  { id: "features", kind: "features", label: "Features" },
  { id: "representation", kind: "embedding", label: "Representation" },
  { id: "diagnostics", kind: "stability", label: "Diagnostics" },
];

const METHODS: { id: Method; title: string }[] = [
  { id: "gradcam", title: "Grad-CAM" },
  { id: "saliency", title: "Saliency" },
  { id: "smoothgrad", title: "SmoothGrad" },
  { id: "occlusion", title: "Occlusion" },
  { id: "activations", title: "Feature maps" },
];

const modelKey = (m: InternalModel) => `${m.kind}:${m.kind === "trained" ? m.training_run_id ?? m.model_id : m.model_id}`;

function parseModel(v: string | null): { kind: ModelKind; id: string } | null {
  if (!v) return null;
  const i = v.indexOf(":");
  const kind = v.slice(0, i);
  const id = v.slice(i + 1);
  return (kind === "trained" || kind === "uploaded") && id ? { kind, id } : null;
}

function clock(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function AnalysisPilotPage() {
  return <AnalysisWorkspace />;
}

export function AnalysisPilotSessionPage() {
  return <AnalysisPilotPage />;
}

function AnalysisWorkspace() {
  const { sessionId: routeSession } = useParams();
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const model = parseModel(sp.get("model"));
  const datasetId = sp.get("dataset");
  const sessionId = routeSession || sp.get("session");
  const imageId = sp.get("image");
  const [view, setView] = useState<ViewId>(routeSession ? "interpret" : "configure");
  const [method, setMethod] = useState<Method>("gradcam");
  const configuring = view === "configure" && !routeSession && !sessionId;
  const session = useLabSession(sessionId);
  const preview = usePreviewOffer("analysis");
  const terminalPreview = useTerminalPreview("analysis");
  const jobs = [...session.jobs].sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0));
  const liveJob = jobs[0] ?? null;
  const jobLive = Boolean(liveJob && (liveJob.status === "queued" || liveJob.status === "running"));
  const visibleKind = method === "gradcam" ? "atlas" : method === "activations" ? "features" : method === "saliency" || method === "smoothgrad" || method === "occlusion" ? "sensitivity" : null;
  const recordedJob = jobLive
    ? null
    : (visibleKind ? jobs.find((job) => job.kind === visibleKind && job.status === "succeeded" && job.has_result) : undefined)
      ?? jobs.find((job) => job.status === "succeeded" && job.has_result)
      ?? jobs.find((job) => job.status === "succeeded" || job.status === "failed" || job.status === "cancelled" || job.status === "interrupted")
      ?? null;
  const analysisJob = jobLive ? liveJob : recordedJob;
  const jobStatus = session.error
    ? "uncertain"
    : jobLive && liveJob
      ? liveJob.status
      : recordedJob && (recordedJob.status === "succeeded" || recordedJob.status === "failed" || recordedJob.status === "cancelled" || recordedJob.status === "interrupted")
        ? recordedJob.status
        : null;
  const analysisObservation = analysisJob?.has_result
    ? observeAttribution({
        assetId: analysisJob.job_id || sessionId || analysisJob.kind,
        kind: analysisJob.kind,
        hasResult: true,
        inspectHref: researchDestination(location.pathname, location.search) || location.pathname,
      })
    : null;
  useWorkflowPage({
    instrument: "analyse",
    formAsset: model ? { kind: model.kind === "trained" ? "run" : "model", id: model.id } : sessionId ? { kind: "run", id: sessionId } : null,
    requirement: model ? null : { label: "Select a compatible model.", to: "/tools/trainer" },
    evidence: null,
    observation: analysisObservation,
  });
  const analysisTerminal = analysisJob && sessionId && (jobStatus === "succeeded" || jobStatus === "failed" || jobStatus === "cancelled" || jobStatus === "interrupted")
    ? {
        runId: analysisJob.job_id || sessionId,
        instrument: "analyse" as const,
        status: jobStatus,
        identity: MODULE_LABEL[analysisJob.kind] || "Analysis",
        artifactReady: jobStatus === "succeeded" && analysisJob.has_result,
        facts: recordedFacts([
          { label: "Instrument", value: MODULE_LABEL[analysisJob.kind] || null },
          { label: "Recorded progress", value: typeof analysisJob.progress === "number" && Number.isFinite(analysisJob.progress) ? `${Math.round(analysisJob.progress <= 1 ? analysisJob.progress * 100 : analysisJob.progress)}%` : null },
        ]),
        detail: jobStatus === "failed" ? analysisJob.message ?? null : null,
        preview: terminalPreviewActive(location.search, "analysis"),
        observation: observationNote(analysisObservation),
        primary: { label: jobStatus === "succeeded" ? "Inspect analysis findings" : "Review this job", href: researchDestination(location.pathname, location.search) || location.pathname, kind: "inspect" as const },
        secondary: [],
      }
    : null;
  useConfigurationGuidance((analysisTerminal ? null : terminalPreview) ?? (analysisTerminal ? null : preview) ?? {
    active: jobLive || configuring,
    items: jobLive && liveJob
      ? analysisWaiting({
          runId: liveJob.job_id,
          kind: liveJob.kind,
          label: MODULE_LABEL[liveJob.kind],
          progress: typeof liveJob.progress === "number" ? liveJob.progress : null,
        })
      : !configuring
      ? []
      : !model
        ? [
            {
              id: "analysis.model",
              instrument: "analyse",
              contextKey: "none",
              priority: 1,
              purpose: "Analysis needs a model.",
              headline: "Select a model",
              explanation: "The lab reads a trained or uploaded network. No model is selected, and no analysis has been computed.",
              primaryLabel: "Select a model",
              primaryTarget: "analysis-model",
            },
          ]
        : !datasetId
          ? [
              {
                id: "analysis.data",
                instrument: "analyse",
                contextKey: model.id,
                priority: 1,
                purpose: "Analysis needs charts.",
                headline: "Select analysis data",
                explanation: "This model has no analysis dataset selected. A dataset that can be chosen is not proof the charts match the model, and nothing is computed by selecting one.",
                primaryLabel: "Select a dataset",
                primaryTarget: "analysis-dataset",
              },
            ]
          : [
              {
                id: "analysis.method",
                instrument: "analyse",
                contextKey: `${model.id}:${datasetId}`,
                priority: 4,
                purpose: "A method choice is not a result.",
                headline: "No analysis has been run",
                explanation: "Attribution, features, sensitivity and representation describe a chart only after you inspect one. Choosing a method does not show what the model learned.",
                primaryLabel: "Review the methods",
                primaryTarget: "analysis-method",
              },
            ],
    computation: jobStatus && sessionId ? computationWatch(jobStatus, analysisJob?.job_id || sessionId) : null,
    terminal: analysisTerminal,
  });
  const [module, setModule] = useState<ModuleId>("atlas");
  const [models, setModels] = useState<InternalModel[]>([]);
  const [datasets, setDatasets] = useState<DatasetListItem[]>([]);
  const [modelsReady, setModelsReady] = useState(false);
  const [datasetsReady, setDatasetsReady] = useState(false);
  const [inheritedModelCancelled, setInheritedModelCancelled] = useState(false);
  const [inheritedDatasetCancelled, setInheritedDatasetCancelled] = useState(false);
  const [context, setContext] = useState<LabContext | null>(null);
  const [ctxErr, setCtxErr] = useState<string | null>(null);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [sessionExperimentId, setSessionExperimentId] = useState<string | null>(null);
  const { user } = useAuth();
  const overview = useOverviewRecord();
  const originatingExperimentId =
    resolveInstrumentExperimentId({ search: sp, runId: sessionId }) || sessionExperimentId;

  const patch = useCallback((changes: Record<string, string | null>, replace = false) => {
    setSp((cur) => {
      const next = new URLSearchParams(cur);
      for (const [k, v] of Object.entries(changes)) (v == null ? next.delete(k) : next.set(k, v));
      return next;
    }, { replace });
  }, [setSp]);

  useEffect(() => {
    internalModelsApi.list().then(({ models: rows }) => { setModels(rows); setModelsReady(true); }).catch(() => setModelsReady(true));
    datasetsApi.list().then(({ datasets: rows }) => { setDatasets(rows); setDatasetsReady(true); }).catch(() => setDatasetsReady(true));
    if (user?.id) void refreshOverview(user.id);
  }, [user?.id]);

  useEffect(() => {
    if (inheritedModelCancelled) return;
    const tr = sp.get("trainer_run") || sp.get("modelRunId");
    if (tr && !model) patch({ trainer_run: null, modelRunId: null, model: `trained:${tr}` }, true);
  }, [sp, model, patch, inheritedModelCancelled]);

  useEffect(() => {
    if (model || inheritedModelCancelled) return;
    const raw = sp.get("modelId") || sp.get("model");
    if (!raw) return;
    if (raw.startsWith("trained:") || raw.startsWith("uploaded:")) return;
    if (models.length === 0) return;
    const matched = models.find((m) => m.model_id === raw || m.training_run_id === raw);
    if (matched) patch({ model: analysisModelParam(matched) }, true);
    else patch({ model: `trained:${raw}` }, true);
  }, [sp, model, models, patch, inheritedModelCancelled]);

  useEffect(() => {
    if (model || sessionId) return;
    if (sp.get("model") || sp.get("modelRunId") || sp.get("trainer_run") || sp.get("modelId")) return;
    const experimentId = resolveInstrumentExperimentId({ search: sp });
    const experiment = experimentMemberModels(models, overview.data?.models, experimentId).filter(
      (m) => m.kind === "trained" && m.lifecycle !== "candidate",
    );
    const pick = pickBySelectionPriority({ experiment, library: [] });
    if (pick) patch({ model: analysisModelParam(pick.item) }, true);
  }, [model, sessionId, sp, models, overview.data?.models, patch]);

  useEffect(() => {
    if (routeSession && sp.get("session") !== routeSession) patch({ session: routeSession }, true);
  }, [routeSession, sp, patch]);

  useEffect(() => {
    if (!sessionId || !model) return;
    if (routeSession === sessionId) return;
    navigate({ pathname: `${PILOT}/runs/${encodeURIComponent(sessionId)}`, search: location.search }, { replace: true });
  }, [sessionId, routeSession, model, navigate, location.search]);

  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    labApi
      .session(sessionId)
      .then(({ session: s }) => {
        if (!alive) return;
        if (s.experiment_folder_id) setSessionExperimentId(s.experiment_folder_id);
        if (!model) {
          patch(
            {
              model: `${s.model.kind}:${s.model.id}`,
              dataset: s.dataset_id,
              ...(s.experiment_folder_id && !sp.get("experiment") ? { experiment: s.experiment_folder_id } : {}),
            },
            true,
          );
        }
      })
      .catch(() => {
        if (alive && !model) setCtxErr("This analysis session was not found or belongs to another account.");
      });
    return () => {
      alive = false;
    };
  }, [sessionId, model, patch, sp]);

  const modelKind = model?.kind ?? null;
  const modelId = model?.id ?? null;
  const ref: ModelRef | null = useMemo(
    () => (modelKind && modelId ? { model_kind: modelKind, model_id: modelId, dataset_id: datasetId } : null),
    [modelKind, modelId, datasetId],
  );

  useEffect(() => {
    if (!ref) {
      setContext(null);
      return;
    }
    let alive = true;
    labApi.context(ref).then((c) => {
      if (!alive) return;
      setContext(c);
      setCtxErr(null);
      if (c.default_dataset_id) {
        setSp((cur) => {
          if (cur.get("dataset")) return cur;
          const next = new URLSearchParams(cur);
          next.set("dataset", c.default_dataset_id!);
          return next;
        }, { replace: true });
      }
    }).catch((e) => alive && (setContext(null), setCtxErr(e instanceof Error ? e.message : "Could not load this model"))).finally(() => undefined);
    return () => {
      alive = false;
    };
  }, [ref, patch]);

  useEffect(() => {
    if (!model || !datasetId || sessionId) return;
    let alive = true;
    labApi.sessions({ model_kind: model.kind, model_id: model.id }).then(({ sessions }) => {
      const hit = sessions.find((s) => s.dataset_id === datasetId);
      if (alive && hit) patch({ session: hit.session_id }, true);
    }).catch(() => {});
    return () => {
      alive = false;
    };
  }, [modelKind, modelId, datasetId, sessionId, patch]);

  const succeededKey = session.jobs.filter((j) => j.status === "succeeded").map((j) => j.job_id).sort().join(",");

  useEffect(() => {
    if (!sessionId) {
      setFindings([]);
      return;
    }
    let alive = true;
    labApi.findings(sessionId).then((d) => alive && setFindings(d.findings)).catch(() => alive && setFindings([]));
    if (succeededKey && user?.id) void refreshOverview(user.id);
    return () => {
      alive = false;
    };
  }, [sessionId, succeededKey, user?.id]);

  const run = useCallback(async (kind: ExperimentKind, params: Record<string, unknown>, into?: string | null) => {
    if (!ref) return undefined;
    const res = await labApi.submit(ref, {
      session_id: into ?? sessionId,
      kind,
      params,
      experiment_folder_id: originatingExperimentId || undefined,
    });
    if (originatingExperimentId) rememberRunExperimentOrigin(res.session_id, originatingExperimentId);
    if (res.session_id !== sessionId) patch({ session: res.session_id }, true);
    else await session.refresh();
    return res.session_id;
  }, [ref, sessionId, patch, session, originatingExperimentId]);

  const openModule = (name: string) => {
    const tab = TAB_FOR_KIND[name as ExperimentKind] ?? name;
    if (tab === "explorer") {
      setView("interpret");
      return;
    }
    if (tab === "findings") {
      setView("findings");
      return;
    }
    const hit = MODULES.find((item) => item.id === tab);
    if (hit) {
      setModule(hit.id);
      setView("investigate");
    }
  };

  const shared: LabShared | null = ref && context ? {
    ref,
    context,
    sessionId,
    session,
    run,
    cancel: async (jobId: string) => {
      if (sessionId) await labApi.cancel(sessionId, jobId).catch(() => {});
      await session.refresh();
    },
    openImage: (id: string) => {
      setView("interpret");
      patch({ image: id });
    },
    goTab: openModule,
  } : null;

  const ready = Boolean(context?.dataset);
  const selectedModel = model ? `${model.kind}:${model.id}` : "";
  const trainingDataset = context?.default_dataset_id ?? null;
  const selectedModelRow = useMemo(
    () => (selectedModel ? models.find((m) => modelKey(m) === selectedModel) ?? null : null),
    [models, selectedModel],
  );
  const selectedDatasetRow = useMemo(
    () => (datasetId ? datasets.find((d) => d.dataset_id === datasetId) ?? null : null),
    [datasets, datasetId],
  );
  const modelTitle = selectedModelRow ? modelListLabel(selectedModelRow) : model?.id ?? "Analysis";
  const datasetTitle = selectedDatasetRow ? datasetListLabel(selectedDatasetRow) : context?.dataset?.id ?? null;
  const isIndependentTestDataset = Boolean(
    selectedDatasetRow && selectedDatasetRow.kind === "test" && datasetId && datasetId !== trainingDataset,
  );
  const datasetRoleLabel = !datasetId
    ? null
    : isIndependentTestDataset
      ? "Independent test dataset"
      : datasetId === trainingDataset || selectedDatasetRow?.kind === "training"
        ? "Training dataset (not an independent test)"
        : "Dataset (role unverified)";

  const existingBacktest = useMemo(() => {
    if (!model || !overview.data?.runs?.length) return null;
    const matches = overview.data.runs.filter((r) => {
      if (r.tool !== "backtester") return false;
      if (r.status !== "succeeded" && r.status !== "completed") return false;
      if (model.kind === "trained") {
        return r.links?.trainer_run_id === model.id || r.links?.model_id === model.id;
      }
      return r.links?.model_id === model.id;
    });
    if (!matches.length) return null;
    matches.sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0));
    return matches[0];
  }, [model, overview]);

  const rawImproveTo = model ? improveLink(model.kind, model.id, sessionId, null) : null;
  const improveTo = rawImproveTo ? withExperimentDestination(rawImproveTo, originatingExperimentId) : null;

  const backtestTo = useMemo(() => {
    if (!model) return null;
    const params = new URLSearchParams();
    if (model.kind === "trained") params.set("modelRunId", model.id);
    else params.set("modelId", model.id);
    if (isIndependentTestDataset && datasetId) {
      params.set("datasetId", datasetId);
    } else if (datasetId) {
      params.set("from", "analysis");
      params.set("analysisDatasetRole", "non_test");
    }
    return withExperimentDestination(`/tools/backtester?${params.toString()}`, originatingExperimentId);
  }, [model, isIndependentTestDataset, datasetId, originatingExperimentId]);

  const existingBacktestTo = existingBacktest
    ? withExperimentDestination(`/tools/backtester/runs/${encodeURIComponent(existingBacktest.id)}`, originatingExperimentId)
    : null;

  const assistance = analysisAssistance({
    title: context ? modelTitle : "Analysis",
    subtitle: context?.dataset ? `${context.dataset.n_images.toLocaleString()} charts · ${context.model.input_size.join(" × ")}` : "Choose a model and a dataset",
    focus: view === "investigate" ? module : view,
    findings,
    improveTo,
    backtestTo,
    onOpen: openModule,
  });

  const completedJobCount = session.jobs.filter((j) => j.status === "succeeded").length;
  const views: { id: ViewId; label: string }[] = [
    { id: "interpret", label: "Chart inspection" },
    { id: "investigate", label: "Investigations" },
    { id: "findings", label: findings.length > 0 ? `Findings (${findings.length})` : "Findings" },
    { id: "record", label: "Technical record" },
    { id: "configure", label: "Setup" },
  ];

  return (
    <NextRequiredProvider steps={[
      { id: "model", done: Boolean(selectedModelRow), pending: Boolean(selectedModel && !selectedModelRow && !inheritedModelCancelled && !modelsReady) },
      { id: "dataset", done: Boolean(datasetId), pending: Boolean(datasetId && !selectedDatasetRow && !inheritedDatasetCancelled && !datasetsReady) },
    ]}>
    <div className="pb-8 font-sans text-[#FAFAFA]">
      {preview ? <FixtureMonitor /> : null}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <ExperimentContextBar experimentFolderId={originatingExperimentId} runId={sessionId} className="min-w-0 flex-1" />
        <nav className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {sessionId ? (
            <ExperimentAssign
              placement="header"
              kind="run"
              assetId={sessionId}
              onChanged={() => {
                if (user?.id) void refreshOverview(user.id);
              }}
            />
          ) : null}
        </nav>
      </div>
      <AnalysisAssistance context={assistance} />

      {ready && context && view !== "configure" ? (
        <section aria-label="Analysis overview and next action" className={`${workspaceSurface} mb-4 p-4`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-[16px] font-semibold tracking-[-0.02em] text-[#FAFAFA]">{modelTitle}</h2>
                {selectedModelRow?.kind ? (
                  <span className="rounded-full border border-[#2E2E2E] bg-[#141414] px-2 py-0.5 text-[11px] text-[#FAFAFA]/70">
                    {selectedModelRow.kind === "trained" ? "Trained model" : "Uploaded model"}
                  </span>
                ) : null}
                {datasetRoleLabel ? (
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] ${
                      isIndependentTestDataset
                        ? "border-[#A6ECC8]/35 bg-[#A6ECC8]/10 text-[#A6ECC8]"
                        : "border-[#FCD34D]/35 bg-[#FCD34D]/10 text-[#FCD34D]"
                    }`}
                  >
                    {datasetRoleLabel}
                  </span>
                ) : null}
              </div>
              <p className="text-[12.5px] text-[#FAFAFA]/65">
                {[
                  datasetTitle ? `Dataset: ${datasetTitle}` : null,
                  context.dataset ? `${fmtInt(context.dataset.n_images)} charts` : null,
                  context.dataset?.date_range ? `${context.dataset.date_range[0]} → ${context.dataset.date_range[1]}` : null,
                  `${context.model.input_size.join("×")} px · ${context.model.head}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {findings.length > 0 ? (
                <p className="text-[12.5px] text-[#FAFAFA]/80">
                  <span className="text-[#A6ECC8]">{findings.length} recorded {findings.length === 1 ? "finding" : "findings"}:</span>{" "}
                  {findings[0].title}
                </p>
              ) : (
                <p className="text-[12.5px] text-[#FAFAFA]/55">
                  {completedJobCount > 0
                    ? `${completedJobCount} investigation ${completedJobCount === 1 ? "job" : "jobs"} completed. Inspect single-chart attributions below or run another investigation module.`
                    : "Inspect single-chart attributions below or run batch investigations (Attention atlas, Diagnostics, Sensitivity) to record model behaviour."}
                </p>
              )}
            </div>

            <ResultActionBar
              secondary={[
                ...(existingBacktestTo ? [{ id: "view-bt", label: "View existing backtest", to: existingBacktestTo }] : []),
                ...(backtestTo ? [{ id: "backtest", label: existingBacktestTo ? "New backtest" : "Continue evaluation", to: backtestTo }] : []),
              ]}
              overflowExtra={
                <>
                  {sessionId ? <UseAsCurrentResearch asset={{ kind: "run", id: sessionId }} /> : null}
                  {model && context?.dataset ? (
                    <AiPromptButton className={link} fileName={`convolve_analysis_${model.id.slice(0, 12)}_ai_prompt`} collect={() => collectAnalysis({ sessionId, context, model })} />
                  ) : null}
                </>
              }
              primary={improveTo ? { id: "improve", label: "Improve model", to: improveTo } : backtestTo ? { id: "evaluate", label: "Continue evaluation", to: backtestTo } : null}
            />
          </div>
        </section>
      ) : null}

      {context && view === "configure" ? <ContextMetrics context={context} /> : null}
      <JobStrip jobs={session.jobs} onCancel={(id) => void shared?.cancel(id)} />
      {ctxErr ? <div className="mb-3"><WarningNote>{ctxErr}</WarningNote></div> : null}

      <div className="mb-4 flex flex-wrap gap-1.5" role="tablist" aria-label="Analysis">
        {views.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={view === item.id}
            disabled={!ready && item.id !== "configure"}
            onClick={() => setView(item.id)}
            className={`rounded-full border px-3 py-1 text-[13px] disabled:opacity-35 ${view === item.id ? "border-[#FAFAFA]/70 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/55"}`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {view === "configure" || !ready || !shared ? (
        <Configure
          models={models}
          datasets={datasets}
          modelsReady={modelsReady}
          datasetsReady={datasetsReady}
          inheritedModelCancelled={inheritedModelCancelled}
          inheritedDatasetCancelled={inheritedDatasetCancelled}
          onRetryInheritedModel={() => {
            setModelsReady(false);
            internalModelsApi.list().then(({ models: rows }) => { setModels(rows); setModelsReady(true); }).catch(() => setModelsReady(true));
          }}
          onRetryInheritedDataset={() => {
            setDatasetsReady(false);
            datasetsApi.list().then(({ datasets: rows }) => { setDatasets(rows); setDatasetsReady(true); }).catch(() => setDatasetsReady(true));
          }}
          onCancelInheritedModel={() => {
            setInheritedModelCancelled(true);
            patch({ model: null, trainer_run: null, modelRunId: null, modelId: null }, true);
          }}
          onCancelInheritedDataset={() => {
            setInheritedDatasetCancelled(true);
            patch({ dataset: null }, true);
          }}
          selectedModel={selectedModel}
          datasetId={datasetId}
          trainingDataset={trainingDataset}
          context={context}
          method={method}
          experimentId={originatingExperimentId}
          onMethod={setMethod}
          onModel={(value) => patch({ model: value, dataset: null, session: null, image: null })}
          onDataset={(value) => patch({ dataset: value, session: null, image: null })}
          onInspect={() => ready && setView("interpret")}
        />
      ) : (
        <LabCtx.Provider value={shared}>
          {view === "interpret" ? (
            <div className="space-y-3">
              <ResultObservation observation={analysisObservation} />
              <InterpretationView imageId={imageId} onSelect={(id) => patch({ image: id }, !imageId)} method={method} onMethod={setMethod} />
            </div>
          ) : null}
          {view === "investigate" ? <Investigate module={module} onModule={setModule} /> : null}
          {view === "findings" ? <FindingsPanel findings={findings} onOpen={openModule} /> : null}
          {view === "record" ? <RecordPanel context={context} sessionId={sessionId} jobs={session.jobs} /> : null}
        </LabCtx.Provider>
      )}
    </div>
    </NextRequiredProvider>
  );
}

function ContextMetrics({ context }: { context: LabContext }) {
  const d = context.dataset;
  const labels = d ? Object.entries(d.labels).map(([, v]) => fmtInt(v)).join(" / ") : "—";
  return (
    <div className="mb-4">
      <MetricStrip
        label="Analysis context"
        metrics={[
          { id: "input", label: "Input", value: context.model.input_size.join(" × "), note: "px, RGB" },
          { id: "head", label: "Output", value: context.model.head === "sigmoid" ? "Sigmoid" : "Softmax", note: `${context.model.n_classes} classes` },
          { id: "images", label: "Charts", value: d ? fmtInt(d.n_images) : "—", note: d?.truncated ? "First 20,000 indexed" : d ? "Indexed" : "No dataset", unavailable: d ? undefined : "missing" },
          { id: "labels", label: "Labels", value: d ? labels : "—", note: d ? "Label 0 / label 1" : undefined, unavailable: d ? undefined : "missing" },
        ]}
      />
    </div>
  );
}

function JobStrip({ jobs, onCancel }: { jobs: LabJob[]; onCancel: (id: string) => void }) {
  const newest = [...jobs].sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))[0];
  if (!newest || newest.status === "succeeded") return null;
  const live = newest.status === "queued" || newest.status === "running";
  const elapsed = typeof newest.started_at === "number"
    ? clock((typeof newest.finished_at === "number" ? newest.finished_at : Date.now() / 1000) - newest.started_at)
    : "—";
  const pct = isFiniteNum(newest.progress) ? `${Math.round(newest.progress * 100)}%` : "—";
  return (
    <section data-computation-progress className={`${workspaceSurface} mb-4 px-4 py-3`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[13px] text-[#FAFAFA]/80">{MODULE_LABEL[newest.kind]} · {newest.status}</p>
          <p className="mt-1 text-[12.5px] text-[#FAFAFA]/50">{newest.message || (live ? "Working…" : "No further detail was recorded.")}</p>
        </div>
        <div className="flex items-center gap-4 font-digits text-[13px] text-[#FAFAFA]/70">
          <span>Progress {pct}</span>
          <span>Elapsed {elapsed}</span>
          {live ? (
            <button type="button" onClick={() => onCancel(newest.job_id)} className="rounded-full border border-[#2E2E2E] px-3 py-1 font-sans text-[12.5px]">Cancel</button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function Configure({
  models, datasets, modelsReady, datasetsReady, inheritedModelCancelled, inheritedDatasetCancelled, onCancelInheritedModel, onCancelInheritedDataset, onRetryInheritedModel, onRetryInheritedDataset, selectedModel, datasetId, trainingDataset, context, method, onMethod, onModel, onDataset, onInspect, experimentId,
}: {
  models: InternalModel[];
  datasets: DatasetListItem[];
  modelsReady: boolean;
  datasetsReady: boolean;
  inheritedModelCancelled: boolean;
  inheritedDatasetCancelled: boolean;
  onCancelInheritedModel: () => void;
  onCancelInheritedDataset: () => void;
  onRetryInheritedModel: () => void;
  onRetryInheritedDataset: () => void;
  selectedModel: string;
  datasetId: string | null;
  trainingDataset: string | null;
  context: LabContext | null;
  method: Method;
  experimentId: string | null;
  onMethod: (m: Method) => void;
  onModel: (v: string | null) => void;
  onDataset: (v: string | null) => void;
  onInspect: () => void;
}) {
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [datasetPickerOpen, setDatasetPickerOpen] = useState(false);
  const noConv = context != null && context.model.conv_layers.length === 0;
  const selectedModelRow = models.find((m) => modelKey(m) === selectedModel) ?? null;
  const selectedDatasetRow = datasetId ? datasets.find((d) => d.dataset_id === datasetId) ?? null : null;
  const modelInspectHref = selectedModelRow
    ? `/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${selectedModelRow.model_id}`)}`
    : null;
  const datasetKnownIds = useMemo(() => new Set(datasets.map((d) => d.dataset_id)), [datasets]);

  return (
    <div className={configGridClass}>
      <div className="space-y-3">
        <NextRequiredTarget id="model">
        <ConfigSection tour="lab-select" index="01" title="Model" description="A trained or uploaded network. The lab reads its file; it does not retrain it.">
          {selectedModel && !selectedModelRow && !inheritedModelCancelled && !modelsReady ? (
            <InheritedArtifactStatus loading loadingText="Loading your trained model..." onChooseAnother={onCancelInheritedModel} />
          ) : selectedModel && !selectedModelRow && modelsReady && !inheritedModelCancelled ? (
            <InheritedArtifactStatus
              loading={false}
              error="The selected model could not be retrieved."
              loadingText="Loading your trained model..."
              onRetry={onRetryInheritedModel}
              onChooseAnother={onCancelInheritedModel}
            />
          ) : (
          <>
          <WorkflowCue active={!selectedModel}>Select a compatible model.</WorkflowCue>
          {selectedModelRow ? (
            <div className="mb-3 rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-3">
              <p className="truncate text-[14px] font-medium text-[#FAFAFA]">{modelListLabel(selectedModelRow)}</p>
              <p className="mt-0.5 truncate text-[12.5px] text-[#FAFAFA]/55">
                {[
                  selectedModelRow.kind === "trained" ? "Trained" : "Uploaded",
                  selectedModelRow.symbols,
                  selectedModelRow.timeframe ? String(selectedModelRow.timeframe).toUpperCase() : null,
                  selectedModelRow.setup?.architecture,
                  selectedModelRow.image_dimension ? `${selectedModelRow.image_dimension} px` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                <button type="button" className="text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]" onClick={() => setModelPickerOpen(true)}>
                  Change model
                </button>
                {modelInspectHref ? (
                  <Link to={modelInspectHref} className="text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]">
                    Inspect in Search Hub
                  </Link>
                ) : null}
              </div>
            </div>
          ) : null}
          <select id="analysis-model" className={fieldClass} value={selectedModel} onChange={(e) => onModel(e.target.value || null)} aria-label="Model">
            <option value="">Select a model…</option>
            {selectedModel && !models.some((m) => modelKey(m) === selectedModel) ? <option value={selectedModel}>{selectedModel}</option> : null}
            {models.map((m) => (
              <option key={modelKey(m)} value={modelKey(m)}>
                {m.kind === "trained" ? "Trained" : "Uploaded"} · {modelListLabel(m)}{m.symbols ? ` · ${m.symbols}` : ""}{lifecycleSuffix(m)}
              </option>
            ))}
          </select>
          <button type="button" className={`${fieldSubtle} mt-2`} onClick={() => setModelPickerOpen(true)}>
            Browse research library
          </button>
          <LazyResearchArtifactPicker
            open={modelPickerOpen}
            onOpenChange={setModelPickerOpen}
            category="model"
            title="Select analysis model"
            description="Favorites and experiments organise research. They do not change Analysis eligibility. Selection does not start a computation."
            selectedKey={selectedModelRow?.model_id}
            selectedKeys={[selectedModelRow?.model_id, selectedModelRow?.training_run_id, selectedModel].filter(Boolean) as string[]}
            initialExperimentId={experimentId}
            eligibility={(item) => {
              if (item.category !== "model") return { ok: false, reason: "Not a model." };
              const matched = resolveInternalModel(models, item);
              if (!matched) return { ok: false, reason: "Not available as an Analysis model in this workspace." };
              return { ok: true };
            }}
            onSelect={(item) => {
              if (item.category !== "model") return;
              const matched = resolveInternalModel(models, item);
              if (matched) onModel(analysisModelParam(matched));
            }}
            emptyLabel="No compatible models found."
          />
          </>
          )}
        </ConfigSection>
        </NextRequiredTarget>
        <NextRequiredTarget id="dataset">
        <ConfigSection index="02" title="Analysis data" description="Charts in the format this model was trained to read. The training dataset is selected when one is recorded.">
          {datasetId && !selectedDatasetRow && !inheritedDatasetCancelled && !datasetsReady ? (
            <InheritedArtifactStatus loading loadingText="Retrieving the selected test dataset..." detail={datasetId} onChooseAnother={onCancelInheritedDataset} />
          ) : datasetId && !selectedDatasetRow && datasetsReady && !inheritedDatasetCancelled ? (
            <InheritedArtifactStatus loading={false} error="The selected dataset could not be retrieved." loadingText="Retrieving the selected test dataset..." onRetry={onRetryInheritedDataset} onChooseAnother={onCancelInheritedDataset} />
          ) : selectedDatasetRow ? (
            <div className="mb-3 rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-3">
              <p className="truncate text-[14px] font-medium text-[#FAFAFA]">{datasetListLabel(selectedDatasetRow)}</p>
              <p className="mt-0.5 truncate text-[12.5px] text-[#FAFAFA]/55">
                {[
                  selectedDatasetRow.symbols,
                  selectedDatasetRow.timeframe ? String(selectedDatasetRow.timeframe).toUpperCase() : null,
                  selectedDatasetRow.total_images != null ? `${selectedDatasetRow.total_images.toLocaleString("en-US")} charts` : null,
                  selectedDatasetRow.dataset_id === trainingDataset ? "training dataset" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <button type="button" className="mt-2 text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]" onClick={() => setDatasetPickerOpen(true)} disabled={!selectedModel}>
                Change dataset
              </button>
            </div>
          ) : null}
          {!(datasetId && !selectedDatasetRow && !inheritedDatasetCancelled) ? (
          <>
          <select id="analysis-dataset" className={fieldClass} value={datasetId ?? ""} disabled={!selectedModel} onChange={(e) => onDataset(e.target.value || null)} aria-label="Dataset">
            <option value="">{selectedModel ? "Select a dataset…" : "Select a model first"}</option>
            {datasetId && !datasets.some((d) => d.dataset_id === datasetId) ? <option value={datasetId}>{datasetId}</option> : null}
            {datasets.map((d) => (
              <option key={d.dataset_id} value={d.dataset_id}>
                {datasetListLabel(d)}{d.dataset_id === trainingDataset ? " · trained on this" : ""}
              </option>
            ))}
          </select>
          <button type="button" className={`${fieldSubtle} mt-2`} disabled={!selectedModel} onClick={() => setDatasetPickerOpen(true)}>
            Browse research library
          </button>
          </>
          ) : null}
          <LazyResearchArtifactPicker
            open={datasetPickerOpen}
            onOpenChange={setDatasetPickerOpen}
            category="dataset"
            title="Select analysis dataset"
            description="Registered chart folders the model can read. Experiment membership does not prove chart compatibility."
            selectedKey={datasetId}
            initialExperimentId={experimentId}
            eligibility={(item) => {
              if (item.category !== "dataset") return { ok: false, reason: "Not a dataset." };
              if (!item.datasetId) return { ok: false, reason: "Archive only — extract or import before Analysis can use it." };
              if (datasetKnownIds.size > 0 && !datasetKnownIds.has(item.datasetId)) {
                return { ok: false, reason: "Not in the Analysis dataset list for this account." };
              }
              return { ok: true };
            }}
            onSelect={(item) => {
              if (item.category !== "dataset" || !item.datasetId) return;
              onDataset(item.datasetId);
            }}
            emptyLabel="No compatible datasets found."
          />
          {context && !context.dataset ? <div className="mt-3"><WarningNote>This model has no recorded training dataset. Pick charts in the same format. A file that can be selected is not automatically compatible.</WarningNote></div> : null}
          {context?.dataset && !context.dataset.layout.verified ? <div className="mt-3"><WarningNote>Chart layout is assumed, not verified as a Convolve generator dataset. Time is left to right and price is bottom to top only when that layout holds.</WarningNote></div> : null}
          {context?.dataset && context.dataset.split.status === "unknown" ? <div className="mt-3"><WarningNote>Validation membership is unknown, so training and held-out charts cannot be separated.</WarningNote></div> : null}
        </ConfigSection>
        </NextRequiredTarget>
        <ConfigSection
          id="analysis-method"
          index="03"
          title="Interpretation method"
          description="Choosing a method does not compute it. Maps run when you inspect a chart."
          info={<WorkspaceInfo label="Methods"><p>These are the methods the lab already computes. Nothing else is offered.</p></WorkspaceInfo>}
        >
          <BalancedRows min={240} gap={8} max={3}>
            {METHODS.map((item) => (
              <OptionCard
                key={item.id}
                type="radio"
                name="analysis-method"
                checked={method === item.id}
                disabled={noConv && (item.id === "gradcam" || item.id === "activations")}
                onChange={() => onMethod(item.id)}
                title={item.title}
                detail={METHOD_GUIDE[item.id].what}
              />
            ))}
          </BalancedRows>
          {noConv ? <WarningNote>This model reports no convolutional layer. Grad-CAM and feature maps stay disabled.</WarningNote> : null}
        </ConfigSection>
        <ConfigSection tour="lab-modules" index="04" title="Analysis modules" description="Multi-image analysis runs live in Investigate. Each module keeps its own sample size, seed, layer and filters, and runs only when launched explicitly.">
          <p className="text-[13px] text-[#FAFAFA]/55">There is no single analysis price on this page. Single-chart maps and multi-image analysis runs use the existing lab billing gate when computation starts.</p>
          <NextRequiredTarget id="cta">
          <button type="button" disabled={!context?.dataset} onClick={onInspect} className="mt-3 inline-flex items-center gap-2 rounded-full bg-[#FAFAFA] px-4 py-2 text-[13.5px] font-semibold text-black disabled:opacity-40">
            Inspect charts <ArrowRight className="h-3.5 w-3.5" />
          </button>
          </NextRequiredTarget>
        </ConfigSection>
      </div>
      <aside className={configOverviewClass}>
        <div className={`${workspaceSurface} p-4`}>
        <h2 className="text-[13px] font-medium">Readiness</h2>
        {context ? (
          <div className="mt-3">
            <KeyValueGrid
              cols={2}
              rows={[
                ["Input", `${context.model.input_size.join(" × ")} px`],
                ["Preprocess", "RGB · AREA · ÷255"],
                ["Head", context.model.head],
                ["Classes", String(context.model.n_classes)],
                ["Default layer", context.model.default_layer || "—"],
                ["Conv layers", String(context.model.conv_layers.length)],
                ["Charts", context.dataset ? fmtInt(context.dataset.n_images) : "—"],
                ["Split", context.dataset?.split.status ?? "—"],
              ]}
            />
            <p className="mt-3 text-[12.5px] leading-relaxed text-[#FAFAFA]/45">No attribution map is shown here. A map appears after you inspect a chart, computed for that chart only.</p>
          </div>
        ) : (
          <p className="mt-3 text-[13px] text-[#FAFAFA]/50">{selectedModel && !context ? "Reading this model…" : "Select a model to read its input size, head and layers."}</p>
        )}
        </div>
      </aside>
    </div>
  );
}

function Investigate({ module, onModule }: { module: ModuleId; onModule: (id: ModuleId) => void }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Analysis modules">
        {MODULES.map((item) => (
          <button key={item.id} type="button" aria-selected={module === item.id} onClick={() => onModule(item.id)} className={`rounded-full border px-3 py-1 text-[13px] ${module === item.id ? "border-[#FAFAFA]/70 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/55"}`}>
            {item.label}
          </button>
        ))}
      </div>
      <p className="text-[12.5px] text-[#FAFAFA]/45">Select an analysis module below. Starting a run uses the sample size and seed in that form and never starts automatically.</p>
      {module === "atlas" ? <AtlasView pilot /> : null}
      {module === "sensitivity" ? <SensitivityView pilot /> : null}
      {module === "features" ? <FeaturesView pilot /> : null}
      {module === "representation" ? <RepresentationView pilot /> : null}
      {module === "diagnostics" ? <DiagnosticsView pilot /> : null}
    </div>
  );
}

function FindingsPanel({ findings, onOpen }: { findings: Finding[]; onOpen: (module: string) => void }) {
  if (!findings.length) {
    return <p className={`${workspaceSurface} px-4 py-6 text-[13px] text-[#FAFAFA]/55`}>Findings appear after an analysis run in this session completes. They are deterministic checks over those results, not a model score.</p>;
  }
  const groups = groupFindings(findings);
  return (
    <div className="space-y-4">
      {groups.map((group) => (
        <section key={group.status}>
          <h2 className="mb-2 text-[13px] font-medium capitalize text-[#FAFAFA]/70">{group.status}</h2>
          <BalancedRows min={280} gap={8} max={2}>
            {group.items.map((finding) => (
              <article key={finding.id} className={`${workspaceSurface} flex h-full flex-col p-4`}>
                <div className="flex items-start justify-between gap-3">
                  <h3 className="text-[15px] font-medium leading-snug">{finding.title}</h3>
                  <span className="shrink-0 text-[12px] capitalize text-[#FAFAFA]/50">{finding.status}</span>
                </div>
                <p className="mt-2 text-[13px] leading-relaxed text-[#FAFAFA]/70">{finding.observation}</p>
                {finding.measurement ? (
                  <p className="mt-3 font-digits text-[22px] text-[#FAFAFA]">{formatMeasurement(finding.measurement, finding.measurement.value)}</p>
                ) : null}
                {finding.limitations[0] ? <p className="mt-2 text-[12.5px] leading-relaxed text-[#FAFAFA]/45">{finding.limitations[0]}</p> : null}
                <button type="button" onClick={() => onOpen(finding.module)} className="mt-3 self-start text-[13px] text-[#FAFAFA]/70 underline-offset-2 hover:underline">
                  Open {MODULE_LABEL[finding.module]}
                </button>
              </article>
            ))}
          </BalancedRows>
        </section>
      ))}
    </div>
  );
}

function RecordPanel({ context, sessionId, jobs }: { context: LabContext; sessionId: string | null; jobs: LabJob[] }) {
  const d = context.dataset;
  const latest = [...jobs].sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0));
  return (
    <div className="grid gap-3 xl:grid-cols-2">
      <section className={`${workspaceSurface} p-4`}>
        <h2 className="text-[13px] font-medium">Analysed model</h2>
        <div className="mt-3">
          <KeyValueGrid
            cols={2}
            rows={[
              ["Kind", context.model.kind],
              ["Id", context.model.id],
              ["Input", context.model.input_size.join(" × ")],
              ["Head", `${context.model.head} · ${context.model.n_classes}`],
              ["Preprocess", context.model.preprocessing || "—"],
              ["Fingerprint", context.model.fingerprint],
              ["Default layer", context.model.default_layer || "—"],
              ["Penultimate", String(context.model.penultimate_dim)],
            ]}
          />
        </div>
      </section>
      <section className={`${workspaceSurface} p-4`}>
        <h2 className="text-[13px] font-medium">Dataset</h2>
        <div className="mt-3">
          <KeyValueGrid
            cols={2}
            rows={[
              ["Dataset", d?.id ?? "—"],
              ["Charts", d ? fmtInt(d.n_images) : "—"],
              ["Window", d?.date_range ? `${d.date_range[0]} → ${d.date_range[1]}` : "—"],
              ["Split", d ? `${d.split.status}${d.split.n_validation != null ? ` · ${fmtInt(d.split.n_validation)}` : ""}` : "—"],
              ["Layout", d ? (d.layout.verified ? "Verified generator" : "Not verified") : "—"],
              ["Session", sessionId ?? "Created on the first analysis run"],
            ]}
          />
        </div>
        {d?.split.note ? <p className="mt-3 text-[12.5px] leading-relaxed text-[#FAFAFA]/45">{d.split.note}</p> : null}
      </section>
      <section className={`${workspaceSurface} p-4 xl:col-span-2`}>
        <h2 className="text-[13px] font-medium">Analysis runs in this session</h2>
        {latest.length === 0 ? <p className="mt-2 text-[13px] text-[#FAFAFA]/50">None yet. Single-chart maps are not stored as multi-image runs.</p> : (
          <ul className="mt-3 divide-y divide-[#2E2E2E]">
            {latest.map((job) => (
              <li key={job.job_id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-[13px]">
                <span>{MODULE_LABEL[job.kind]}</span>
                <span className="text-[#FAFAFA]/55">{job.status}{job.message ? ` · ${job.message}` : ""}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
