import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { datasetsApi, internalModelsApi, type DatasetListItem, type InternalModel } from "@/lib/api";
import { lifecycleSuffix } from "@/lib/modelLifecycle";
import { fmtInt, isFiniteNum } from "@/lib/viz/format";
import { datasetListLabel, modelListLabel } from "@/features/review/lib/naming";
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
import { KeyValueGrid, OptionCard, WarningNote, fieldClass } from "@/features/workspace/fields";
import { MetricStrip } from "@/features/workspace/metrics";
import { WorkspaceInfo } from "@/features/workspace/info";
import { BalancedRows, configGridClass, configOverviewClass, workspaceSurface } from "@/features/workspace/layout";
import { AnalysisAssistance, analysisAssistance } from "./analysisAssistance";
import { InterpretationView } from "./InterpretationView";
import { useWorkflowPage } from "@/features/workflow/provider";
import { WorkflowCue } from "@/features/workflow/navigator";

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
  useWorkflowPage({
    instrument: "analyse",
    formAsset: model ? { kind: model.kind === "trained" ? "run" : "model", id: model.id } : null,
    requirement: model ? null : { label: "Select a compatible model.", to: "/tools/trainer" },
    evidence: null,
  });
  const sessionId = sp.get("session");
  const imageId = sp.get("image");
  const [view, setView] = useState<ViewId>(routeSession ? "interpret" : "configure");
  const [module, setModule] = useState<ModuleId>("atlas");
  const [method, setMethod] = useState<Method>("gradcam");
  const [models, setModels] = useState<InternalModel[]>([]);
  const [datasets, setDatasets] = useState<DatasetListItem[]>([]);
  const [context, setContext] = useState<LabContext | null>(null);
  const [ctxErr, setCtxErr] = useState<string | null>(null);
  const [findings, setFindings] = useState<Finding[]>([]);

  const patch = useCallback((changes: Record<string, string | null>, replace = false) => {
    setSp((cur) => {
      const next = new URLSearchParams(cur);
      for (const [k, v] of Object.entries(changes)) (v == null ? next.delete(k) : next.set(k, v));
      return next;
    }, { replace });
  }, [setSp]);

  useEffect(() => {
    internalModelsApi.list().then(({ models: rows }) => setModels(rows)).catch(() => {});
    datasetsApi.list().then(({ datasets: rows }) => setDatasets(rows)).catch(() => {});
  }, []);

  useEffect(() => {
    const tr = sp.get("trainer_run");
    if (tr && !model) patch({ trainer_run: null, model: `trained:${tr}` }, true);
  }, [sp, model, patch]);

  useEffect(() => {
    if (routeSession && sp.get("session") !== routeSession) patch({ session: routeSession }, true);
  }, [routeSession, sp, patch]);

  useEffect(() => {
    if (!sessionId || !model) return;
    if (routeSession === sessionId) return;
    navigate({ pathname: `${PILOT}/runs/${encodeURIComponent(sessionId)}`, search: location.search }, { replace: true });
  }, [sessionId, routeSession, model, navigate, location.search]);

  useEffect(() => {
    if (!sessionId || model) return;
    labApi.session(sessionId).then(({ session }) => patch({ model: `${session.model.kind}:${session.model.id}`, dataset: session.dataset_id }, true)).catch(() => setCtxErr("This analysis session was not found or belongs to another account."));
  }, [sessionId, model, patch]);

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
      if (!ref.dataset_id && c.default_dataset_id) patch({ dataset: c.default_dataset_id }, true);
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

  const session = useLabSession(sessionId);
  const succeededKey = session.jobs.filter((j) => j.status === "succeeded").map((j) => j.job_id).sort().join(",");

  useEffect(() => {
    if (!sessionId) {
      setFindings([]);
      return;
    }
    let alive = true;
    labApi.findings(sessionId).then((d) => alive && setFindings(d.findings)).catch(() => alive && setFindings([]));
    return () => {
      alive = false;
    };
  }, [sessionId, succeededKey]);

  const run = useCallback(async (kind: ExperimentKind, params: Record<string, unknown>, into?: string | null) => {
    if (!ref) return undefined;
    const res = await labApi.submit(ref, { session_id: into ?? sessionId, kind, params });
    if (res.session_id !== sessionId) patch({ session: res.session_id }, true);
    else await session.refresh();
    return res.session_id;
  }, [ref, sessionId, patch, session]);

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
  const improveTo = model ? improveLink(model.kind, model.id, sessionId, null) : null;
  const backtestTo = model ? (model.kind === "trained" ? `/tools/backtester?modelRunId=${encodeURIComponent(model.id)}` : `/tools/backtester?modelId=${encodeURIComponent(model.id)}`) : null;
  const assistance = analysisAssistance({
    title: context ? `${model?.id ?? "Analysis"}` : "Analysis",
    subtitle: context?.dataset ? `${context.dataset.n_images.toLocaleString()} charts · ${context.model.input_size.join(" × ")}` : "Choose a model and a dataset",
    focus: view === "investigate" ? module : view,
    findings,
    improveTo,
    backtestTo,
    onOpen: openModule,
  });

  const views: { id: ViewId; label: string }[] = [
    { id: "configure", label: "Configuration" },
    { id: "interpret", label: "Interpret" },
    { id: "investigate", label: "Investigate" },
    { id: "findings", label: "Findings" },
    { id: "record", label: "Record" },
  ];

  return (
    <div className="pb-8 font-sans text-[#FAFAFA]">
      <div className="mb-4 flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
        <nav className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {model && context?.dataset ? (
            <AiPromptButton className={link} fileName={`convolve_analysis_${model.id.slice(0, 12)}_ai_prompt`} collect={() => collectAnalysis({ sessionId, context, model })} />
          ) : null}
        </nav>
      </div>
      <AnalysisAssistance context={assistance} />
      {context && (view === "configure" || view === "record") ? <ContextMetrics context={context} /> : null}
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
          selectedModel={selectedModel}
          datasetId={datasetId}
          trainingDataset={trainingDataset}
          context={context}
          method={method}
          onMethod={setMethod}
          onModel={(value) => patch({ model: value, dataset: null, session: null, image: null })}
          onDataset={(value) => patch({ dataset: value, session: null, image: null })}
          onInspect={() => ready && setView("interpret")}
        />
      ) : (
        <LabCtx.Provider value={shared}>
          {view === "interpret" ? (
            <InterpretationView imageId={imageId} onSelect={(id) => patch({ image: id }, !imageId)} method={method} onMethod={setMethod} />
          ) : null}
          {view === "investigate" ? <Investigate module={module} onModule={setModule} /> : null}
          {view === "findings" ? <FindingsPanel findings={findings} onOpen={openModule} /> : null}
          {view === "record" ? <RecordPanel context={context} sessionId={sessionId} jobs={session.jobs} /> : null}
        </LabCtx.Provider>
      )}
    </div>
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
    <section className={`${workspaceSurface} mb-4 px-4 py-3`}>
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
  models, datasets, selectedModel, datasetId, trainingDataset, context, method, onMethod, onModel, onDataset, onInspect,
}: {
  models: InternalModel[];
  datasets: DatasetListItem[];
  selectedModel: string;
  datasetId: string | null;
  trainingDataset: string | null;
  context: LabContext | null;
  method: Method;
  onMethod: (m: Method) => void;
  onModel: (v: string | null) => void;
  onDataset: (v: string | null) => void;
  onInspect: () => void;
}) {
  const noConv = context != null && context.model.conv_layers.length === 0;
  return (
    <div className={configGridClass}>
      <div className="space-y-3">
        <ConfigSection index="01" title="Model" description="A trained or uploaded network. The lab reads its file; it does not retrain it.">
          <WorkflowCue active={!selectedModel}>Select a compatible model.</WorkflowCue>
          <select className={fieldClass} value={selectedModel} onChange={(e) => onModel(e.target.value || null)} aria-label="Model">
            <option value="">Select a model…</option>
            {selectedModel && !models.some((m) => modelKey(m) === selectedModel) ? <option value={selectedModel}>{selectedModel}</option> : null}
            {models.map((m) => (
              <option key={modelKey(m)} value={modelKey(m)}>
                {m.kind === "trained" ? "Trained" : "Uploaded"} · {modelListLabel(m)}{m.symbols ? ` · ${m.symbols}` : ""}{lifecycleSuffix(m)}
              </option>
            ))}
          </select>
        </ConfigSection>
        <ConfigSection index="02" title="Analysis data" description="Charts in the format this model was trained to read. The training dataset is selected when one is recorded.">
          <select className={fieldClass} value={datasetId ?? ""} disabled={!selectedModel} onChange={(e) => onDataset(e.target.value || null)} aria-label="Dataset">
            <option value="">{selectedModel ? "Select a dataset…" : "Select a model first"}</option>
            {datasetId && !datasets.some((d) => d.dataset_id === datasetId) ? <option value={datasetId}>{datasetId}</option> : null}
            {datasets.map((d) => (
              <option key={d.dataset_id} value={d.dataset_id}>
                {datasetListLabel(d)}{d.dataset_id === trainingDataset ? " · trained on this" : ""}
              </option>
            ))}
          </select>
          {context && !context.dataset ? <div className="mt-3"><WarningNote>This model has no recorded training dataset. Pick charts in the same format. A file that can be selected is not automatically compatible.</WarningNote></div> : null}
          {context?.dataset && !context.dataset.layout.verified ? <div className="mt-3"><WarningNote>Chart layout is assumed, not verified as a Convolve generator dataset. Time is left to right and price is bottom to top only when that layout holds.</WarningNote></div> : null}
          {context?.dataset && context.dataset.split.status === "unknown" ? <div className="mt-3"><WarningNote>Validation membership is unknown, so training and held-out charts cannot be separated.</WarningNote></div> : null}
        </ConfigSection>
        <ConfigSection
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
        <ConfigSection index="04" title="Experiments" description="Multi-image experiments stay in Investigate. Each one keeps its own sample size, seed, layer and filters, and starts only from its own action.">
          <p className="text-[13px] text-[#FAFAFA]/55">There is no single analysis price on this page. Single-chart maps and experiment jobs use the existing lab billing gate when a computation actually starts.</p>
          <button type="button" disabled={!context?.dataset} onClick={onInspect} className="mt-3 inline-flex items-center gap-2 rounded-full bg-[#FAFAFA] px-4 py-2 text-[13.5px] font-semibold text-black disabled:opacity-40">
            Inspect charts <ArrowRight className="h-3.5 w-3.5" />
          </button>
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
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Experiments">
        {MODULES.map((item) => (
          <button key={item.id} type="button" aria-selected={module === item.id} onClick={() => onModule(item.id)} className={`rounded-full border px-3 py-1 text-[13px] ${module === item.id ? "border-[#FAFAFA]/70 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/55"}`}>
            {item.label}
          </button>
        ))}
      </div>
      <p className="text-[12.5px] text-[#FAFAFA]/45">These are the existing experiments. Starting one uses the sample size and seed in that form. It does not start by itself.</p>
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
    return <p className={`${workspaceSurface} px-4 py-6 text-[13px] text-[#FAFAFA]/55`}>Findings appear after an experiment in this session completes. They are fixed rules over those results, not a model score.</p>;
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
              ["Session", sessionId ?? "Created on the first experiment"],
            ]}
          />
        </div>
        {d?.split.note ? <p className="mt-3 text-[12.5px] leading-relaxed text-[#FAFAFA]/45">{d.split.note}</p> : null}
      </section>
      <section className={`${workspaceSurface} p-4 xl:col-span-2`}>
        <h2 className="text-[13px] font-medium">Experiments in this session</h2>
        {latest.length === 0 ? <p className="mt-2 text-[13px] text-[#FAFAFA]/50">None yet. Single-chart maps are not stored as experiments.</p> : (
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
