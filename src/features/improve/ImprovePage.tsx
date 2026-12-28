import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowRight, ChevronDown, FlaskConical, Loader2 } from "lucide-react";
import {
  improveApi,
  internalModelsApi,
  reviewApi,
  trainerApi,
  type ImproveExperiment,
  type ImproveSession,
  type InternalModel,
  type ReviewModel,
  type TrainerArchitecture,
  type TrainingSession,
} from "@/lib/api";
import {
  confirmRun,
  chargeRunCredits,
  resolveRunStartAccepted,
  resolveRunStartConflict,
  resolveRunStartRejected,
} from "@/state/creditsStore";
import {
  duplicateSubmissionRunId,
  isDuplicateSubmission,
  isOperationPayloadMismatch,
  operationConflictFromError,
  OperationConflictNotice,
  type OperationConflictState,
} from "@/features/reliability";
import { ApiError } from "@/lib/api";
import { useRunsStore } from "@/state/runsStore";
import { btn, btnPrimary, btnSm, Caveat, cx, EmptyState, StatusPill, surface } from "@/features/review/components/primitives";
import { findingBadge, type Finding } from "@/features/research/findings";
import { modelHealth, skillVerdict } from "@/features/trainer/health";
import { fmtNum, fmtPct, MISSING } from "@/lib/viz/format";
import { baselineFromSession, buildVariant, experimentPayload, nextReplicate, pricingFor, selectionStatus, VARIANT_COPY, type Variant, type VariantKey } from "./variants";
import { byGroup, experimentTitle, isActive } from "./workspace";
import { ACTION_TITLE, PURPOSES, recommend, type Recommendation } from "./recommend";
import { Fact, ModelPicker, modelName, NoiseStrip, ResultsTable, Shell, TIMEFRAME } from "./ImproveParts";
import { ExperimentCard, RunningCard } from "./ExperimentCard";
import { ConfigureExperiment } from "./ConfigureExperiment";
import { useImproveNav } from "./improveNav";
import { OptionCard, WarningNote } from "@/features/workspace/fields";
import { BalancedRows, ComparisonMeter, ReferenceScale, workspaceSurface } from "@/features/workspace";
import { NextRequiredProvider, NextRequiredTarget } from "@/features/workspace/nextRequired";
import {
  ExperimentContextBar,
  parseExperimentId,
  rememberRunExperimentOrigin,
  withExperimentDestination,
} from "@/features/research/laboratory";
import { ImproveAssist } from "./pilot/improveAssistance";
import { useConfigurationGuidance } from "@/features/workflow/guidance/controller";
import { FixtureMonitor, terminalPreviewActive, usePreviewOffer, useTerminalPreview } from "@/features/workflow/guidance/preview";
import { recordedFacts } from "@/features/workflow/guidance/terminal";
import { computationWatch, improveWaiting } from "@/features/workflow/guidance/topics";
import { useWorkflowPage } from "@/features/workflow/provider";
import { WorkflowCue } from "@/features/workflow/navigator";
import { ExperimentAssign } from "@/features/review/components/ExperimentAssign";
import { experimentMemberModels, InheritedArtifactStatus, pickBySelectionPriority } from "@/features/research";
import { ResultActionBar } from "@/features/research/ResultActionBar";

const ORIGIN_LABEL: Record<string, string> = {
  backtest: "a backtest",
  analysis: "an analysis",
  trainer: "training results",
  "model-health": "Model Health",
  "search-hub": "Search Hub",
};

const POLL_MS = 5000;

function parseModel(p: string | null): { kind: "trained" | "uploaded" | null; id: string | null } {
  if (!p) return { kind: null, id: null };
  const [kind, ...rest] = p.split(":");
  const id = rest.join(":");
  return kind === "trained" || kind === "uploaded" ? { kind, id: id || null } : { kind: null, id: null };
}

type Tab = "running" | "awaiting" | "completed" | "kept" | "archived" | "failed";

export default function ImprovePage({ pilot = false }: { pilot?: boolean }) {
  const { home, train, trainerHome } = useImproveNav();
  const [sp, setSp] = useSearchParams();
  const model = parseModel(sp.get("model"));
  const preset = sp.get("preset");
  const asAnchor = sp.get("anchor") === "self";
  const [overviewModels, setOverviewModels] = useState<ReviewModel[]>([]);
  const runId = model.kind === "trained" ? model.id : null;
  useWorkflowPage({
    instrument: "improve",
    formAsset: runId ? { kind: "run", id: runId } : null,
    requirement: runId ? null : { label: "Select a trained model.", to: "/tools/trainer" },
    evidence: null,
  });
  // A backtest origin must survive in-page links and the switch to the original model.
  const [stickyBacktest, setStickyBacktest] = useState<string | null>(null);
  const param = sp.get("from");
  useEffect(() => {
    if (param?.startsWith("backtest:")) setStickyBacktest(param);
  }, [param]);
  const from = stickyBacktest ?? param;

  const [ws, setWs] = useState<ImproveSession | null>(null);
  const [redirectedFrom, setRedirectedFrom] = useState<string | null>(null);
  const [session, setSession] = useState<TrainingSession | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [archs, setArchs] = useState<TrainerArchitecture[]>([]);
  const [library, setLibrary] = useState<InternalModel[]>([]);
  const [libraryReady, setLibraryReady] = useState(false);
  const [inheritedImproveCancelled, setInheritedImproveCancelled] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [operationConflict, setOperationConflict] = useState<{ variant: Variant; conflict: OperationConflictState } | null>(null);
  const [config, setConfig] = useState<Variant | null>(null);
  const [experimentFolderId, setExperimentFolderId] = useState(
    () => parseExperimentId(sp.get("experiment")) || parseExperimentId(sp.get("experiment_folder_id")) || "",
  );
  const [tab, setTab] = useState<Tab | null>(null);
  const experimentsRef = useRef<HTMLElement>(null);
  const exploreRef = useRef<HTMLElement>(null);

  useEffect(() => {
    trainerApi.getCatalog().then((c) => setArchs(c.architectures ?? [])).catch(() => setArchs([]));
    internalModelsApi.list().then(({ models }) => { setLibrary(models); setLibraryReady(true); }).catch(() => { setLibrary([]); setLibraryReady(true); });
    reviewApi.getOverview().then((record) => setOverviewModels(record.models ?? [])).catch(() => setOverviewModels([]));
  }, []);

  useEffect(() => {
    const exp = parseExperimentId(sp.get("experiment")) || parseExperimentId(sp.get("experiment_folder_id"));
    if (exp) setExperimentFolderId((prev) => prev || exp);
  }, [sp]);

  useEffect(() => {
    if (model.kind || inheritedImproveCancelled) return;
    const raw = sp.get("modelRunId") || sp.get("modelId") || sp.get("trainer_run");
    if (raw) {
      if (library.length === 0) return;
      const matched = library.find((m) => m.model_id === raw || m.training_run_id === raw);
      if (matched?.kind === "uploaded") {
        setSp((cur) => {
          const n = new URLSearchParams(cur);
          n.set("model", `uploaded:${matched.model_id}`);
          return n;
        }, { replace: true });
        return;
      }
      const trainedId = matched?.training_run_id || raw;
      setSp((cur) => {
        const n = new URLSearchParams(cur);
        n.set("model", `trained:${trainedId}`);
        return n;
      }, { replace: true });
      return;
    }
    if (!experimentFolderId || library.length === 0) return;
    const experiment = experimentMemberModels(library, overviewModels, experimentFolderId).filter(
      (m) => m.kind === "trained" && m.training_run_id && m.lifecycle !== "candidate",
    );
    const pick = pickBySelectionPriority({ experiment, library: [] });
    if (pick?.item.training_run_id) {
      setSp((cur) => {
        if (cur.get("model") || cur.get("modelRunId") || cur.get("modelId")) return cur;
        const n = new URLSearchParams(cur);
        n.set("model", `trained:${pick.item.training_run_id}`);
        return n;
      }, { replace: true });
    }
  }, [model.kind, sp, library, experimentFolderId, overviewModels, setSp, inheritedImproveCancelled]);

  const refresh = useCallback(async () => {
    if (!runId) return;
    try {
      const next = await improveApi.session(runId, asAnchor);
      setWs(next);
      setLoadError(null);
      if (next.opened_from_variant && next.anchor.run_id !== runId) {
        // Never silently treat a variant as the baseline: open the original's workspace and say so.
        setRedirectedFrom(runId);
        setSp(
          (cur) => {
            const n = new URLSearchParams(cur);
            n.set("model", `trained:${next.anchor.run_id}`);
            n.delete("anchor");
            return n;
          },
          { replace: true },
        );
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load the model");
    }
  }, [runId, asAnchor, setSp]);

  useEffect(() => {
    setWs(null);
    setTab(null);
    void refresh();
  }, [refresh]);

  const anchorId = ws?.anchor.run_id ?? null;
  useEffect(() => {
    setSession(null);
    if (!anchorId) return;
    trainerApi
      .getProgress(anchorId)
      .then((r) => (r.session ? setSession(r.session) : setLoadError("The original model has no recorded session.")))
      .catch((e) => setLoadError(e instanceof Error ? e.message : "Could not load the original model"));
  }, [anchorId]);

  const active = ws ? isActive(ws.experiments) : false;
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(t);
  }, [active, refresh]);

  const archLabel = useCallback((id: string) => archs.find((a) => a.id === id)?.label ?? id, [archs]);
  const baseline = useMemo(() => (session ? baselineFromSession(session, `${anchorId}.keras`) : null), [session, anchorId]);
  const variantFor = useCallback(
    (key: VariantKey) => (baseline ? buildVariant(key, baseline.request, archLabel, nextReplicate(key, ws?.experiments ?? [])) : null),
    [baseline, archLabel, ws],
  );
  const findings = useMemo(() => (session && anchorId ? modelHealth(session, anchorId) : []), [session, anchorId]);
  const rec = useMemo(
    () =>
      ws && baseline
        ? recommend({ findings, experiments: ws.experiments, noise: ws.noise, available: (k) => !!variantFor(k)?.available, preset })
        : null,
    [ws, baseline, findings, variantFor, preset],
  );

  const cost = (v: Variant) => pricingFor(v.request, session?.dataset?.image_count ?? null);

  const launch = async (v: Variant, forceFreshOperation = false) => {
    if (!anchorId || !baseline || launching) return;
    setLaunchError(null);
    setOperationConflict(null);
    const requestPayload = {
      ...v.request,
      experiment: experimentPayload(v, anchorId, from),
      ...(experimentFolderId ? { experiment_folder_id: experimentFolderId } : {}),
    };
    // The credit confirmation is its own modal; close the configuration first so it is not blocked.
    setConfig(null);
    if (
      !(await confirmRun("trainer", cost(v), {
        payload: requestPayload as unknown as Record<string, unknown>,
        forceFreshOperation,
      }))
    ) {
      setConfig(v);
      return;
    }
    setLaunching(true);
    try {
      const res = await trainerApi.run(requestPayload);
      rememberRunExperimentOrigin(res.run_id, experimentFolderId);
      resolveRunStartAccepted("trainer", res.run_id, train(res.run_id));
      chargeRunCredits("trainer");
      if (res.experiment_assignment?.status === "failed" && typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem(
            `convolve:assignment:${res.run_id}`,
            JSON.stringify(res.experiment_assignment),
          );
        } catch {
          /* ignore */
        }
      }
      useRunsStore.getState().registerRun({
        id: res.run_id,
        tool: "trainer",
        status: "running",
        progress: 0,
        stage: "starting",
        message: `Improve: ${VARIANT_COPY[v.key].label}`,
        route: train(res.run_id),
      });
      await refresh();
      setTab("running");
      experimentsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      const dupId = duplicateSubmissionRunId(e);
      if (isDuplicateSubmission(e) && dupId) {
        rememberRunExperimentOrigin(dupId, experimentFolderId);
        resolveRunStartAccepted("trainer", dupId, train(dupId));
        chargeRunCredits("trainer");
        useRunsStore.getState().registerRun({
          id: dupId,
          tool: "trainer",
          status: "running",
          progress: 0,
          stage: "starting",
          message: `Improve: reconnecting…`,
          route: train(dupId),
        });
        await refresh();
        setTab("running");
        return;
      }
      if (isOperationPayloadMismatch(e)) {
        const conflict = operationConflictFromError(e);
        resolveRunStartConflict("trainer", conflict?.existingRunId);
        if (conflict) setOperationConflict({ variant: v, conflict });
        setLaunchError(null);
        return;
      }
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        resolveRunStartRejected("trainer");
      }
      setLaunchError(e instanceof Error ? e.message : "Could not start the run");
      setConfig(v);
    } finally {
      setLaunching(false);
    }
  };

  const liveExperiment = ws?.experiments.find((item) => item.group === "running" || item.group === "queued") ?? null;
  const improveStatus = loadError && liveExperiment
    ? "uncertain"
    : !liveExperiment
      ? null
      : liveExperiment.group === "queued"
        ? "queued"
        : "running";
  const improveChange = liveExperiment?.changed?.[0]
    ? `${liveExperiment.changed[0].label}: ${String(liveExperiment.changed[0].from)} → ${String(liveExperiment.changed[0].to)}`
    : null;
  const location = useLocation();
  const watchedImprove = useRef<string | null>(null);
  if (liveExperiment) watchedImprove.current = liveExperiment.run_id;
  const settled = watchedImprove.current
    ? ws?.experiments.find((item) => item.run_id === watchedImprove.current && item.group !== "running" && item.group !== "queued") ?? null
    : null;
  const settledStatus: "failed" | "cancelled" | "interrupted" | "succeeded" | null = settled?.group === "failed" || settled?.status === "failed"
    ? "failed"
    : settled?.status === "cancelled"
      ? "cancelled"
      : settled?.status === "interrupted"
        ? "interrupted"
        : settled
          ? "succeeded"
          : null;
  const change = settled?.changed?.[0]
    ? `${settled.changed[0].label}: ${String(settled.changed[0].from)} → ${String(settled.changed[0].to)}`
    : improveChange;
  const auc = settled?.metrics?.roc_auc;
  const terminal = settled && settledStatus
    ? {
        runId: settled.run_id,
        instrument: "improve" as const,
        status: settledStatus,
        identity: change || settled.variant_key || "Improvement variant",
        artifactReady: settledStatus === "succeeded",
        facts: recordedFacts([
          { label: "Change", value: change },
          { label: "Validation ROC-AUC", value: typeof auc === "number" && Number.isFinite(auc) ? auc.toFixed(3) : null },
          { label: "Recorded verdict", value: settled.verdict?.verdict && settled.verdict.verdict !== "pending" ? settled.verdict.verdict.split("_").join(" ") : null },
        ]),
        detail: settledStatus === "failed" ? null : settled.decision?.decision === "kept" ? "This variant was kept in a separate decision. This dialog does not promote it." : settled.decision?.decision === "discarded" ? "This variant was discarded in a separate decision." : "This variant has not been accepted or discarded.",
        preview: terminalPreviewActive(location.search, "improve"),
        primary: { label: "Compare research variants", href: runId ? `/tools/improve?model=${encodeURIComponent(`trained:${runId}`)}` : "/tools/improve", kind: "inspect" as const },
        secondary: [],
      }
    : null;
  const preview = usePreviewOffer("improve");
  const terminalPreview = useTerminalPreview("improve");
  useConfigurationGuidance((terminal ? null : terminalPreview) ?? (terminal ? null : preview) ?? {
    active: Boolean(pilot && (improveStatus === "running" || improveStatus === "queued" || (!launching && !config && model.kind !== "uploaded" && !liveExperiment))),
    items: pilot && liveExperiment && (improveStatus === "running" || improveStatus === "queued")
      ? improveWaiting({
          runId: liveExperiment.run_id,
          label: liveExperiment.variant_key,
          change: improveChange,
        })
      : !pilot || model.kind === "uploaded"
        ? []
        : !runId
          ? [
              {
                id: "improve.model",
                instrument: "improve",
                contextKey: "none",
                priority: 1,
                purpose: "Improvement needs a recorded training run.",
                headline: "Select a source model",
                explanation: "A comparison needs a model trained in Convolve, with its dataset and settings recorded. Opening this page does not create a variant.",
                primaryLabel: "Select a model",
                primaryTarget: "improve-model",
              },
            ]
          : session
            ? [
                {
                  id: "improve.compare",
                  instrument: "improve",
                  contextKey: runId,
                  priority: 4,
                  purpose: "Variants stay on the recorded methodology.",
                  headline: "Variants use the original methodology",
                  explanation: "Each variant keeps the recorded settings of this model so the comparison is one change at a time. This page does not diagnose a weakness, and nothing is trained until you start a run.",
                  primaryLabel: "Review the variants",
                  primaryTarget: "explore",
                },
              ]
            : [],
    computation: pilot && liveExperiment && improveStatus
      ? computationWatch(improveStatus, liveExperiment.run_id)
      : pilot && settled && settledStatus
        ? computationWatch(settledStatus, settled.run_id)
        : null,
    terminal,
  });

  if (model.kind === "uploaded") {
    return (
      <Shell className={pilot ? "cv-workspace" : undefined} intro={pilot ? <></> : undefined}>
        {pilot ? <ImproveAssist findings={[]} recommendation={null} /> : null}
        <EmptyState
          title="Improve needs a model trained in Convolve"
          body="An uploaded .keras file does not record the dataset, split and settings it was trained with, so no controlled comparison can be built. Train a model on your dataset first, then improve it from its results."
          action={<Link to={trainerHome} className={btn}>Open the Trainer</Link>}
        />
      </Shell>
    );
  }

  if (!runId) {
    const inheritedId = sp.get("modelRunId") || sp.get("modelId") || sp.get("trainer_run") || (sp.get("model")?.includes(":") ? null : sp.get("model"));
    const inheritedPending = Boolean(inheritedId) && !libraryReady && !inheritedImproveCancelled;
    const inheritedFailed = Boolean(inheritedId) && libraryReady && !runId && !inheritedImproveCancelled;
    return (
      <NextRequiredProvider steps={[{ id: "model", done: false, pending: inheritedPending }]}>
        {preview ? <FixtureMonitor /> : null}
        {pilot ? <ImproveAssist findings={[]} recommendation={null} /> : null}
        {pilot && !inheritedPending ? <WorkflowCue active>Select a trained model.</WorkflowCue> : null}
        <NextRequiredTarget id="model">
        <div id="improve-model">
          {inheritedPending ? (
            <InheritedArtifactStatus
              loading
              loadingText="Loading your trained model..."
              onChooseAnother={() => {
                setInheritedImproveCancelled(true);
                setSp((cur) => {
                  const n = new URLSearchParams(cur);
                  n.delete("model");
                  n.delete("modelRunId");
                  n.delete("modelId");
                  n.delete("trainer_run");
                  return n;
                }, { replace: true });
              }}
            />
          ) : inheritedFailed ? (
            <InheritedArtifactStatus
              loading={false}
              error="The selected model could not be retrieved."
              loadingText="Loading your trained model..."
              onRetry={() => {
                setLibraryReady(false);
                internalModelsApi.list().then(({ models }) => { setLibrary(models); setLibraryReady(true); }).catch(() => { setLibrary([]); setLibraryReady(true); });
              }}
              onChooseAnother={() => {
                setInheritedImproveCancelled(true);
                setSp((cur) => {
                  const n = new URLSearchParams(cur);
                  n.delete("model");
                  n.delete("modelRunId");
                  n.delete("modelId");
                  n.delete("trainer_run");
                  return n;
                }, { replace: true });
              }}
            />
          ) : (
          <ModelPicker
            pilot={pilot}
            experimentId={experimentFolderId || null}
            onPick={(id) => setSp({ model: `trained:${id}` })}
          />
          )}
        </div>
        </NextRequiredTarget>
      </NextRequiredProvider>
    );
  }

  if (loadError && !ws) {
    return (
      <Shell className={pilot ? "cv-workspace" : undefined} intro={pilot ? <></> : undefined}>
        <EmptyState title="Model not available" body={loadError} action={<Link to={home} className={btn}>Choose another model</Link>} />
      </Shell>
    );
  }
  if (!ws || !session || !baseline || !rec) {
    return (
      <Shell className={pilot ? "cv-workspace" : undefined} intro={pilot ? <></> : undefined}>
        {pilot ? null : (
          <div className="grid gap-4 lg:grid-cols-2" aria-busy>
            <div className={cx(surface, "h-64 animate-pulse")} />
            <div className={cx(surface, "h-64 animate-pulse")} />
          </div>
        )}
        {runId ? (
          <div className="mb-3 flex justify-end">
            <ExperimentAssign placement="header" kind="run" assetId={runId} />
          </div>
        ) : null}
        <p className={cx("flex items-center gap-2 text-[13px]", pilot ? "text-[#FAFAFA]/55" : "text-white/45")}>
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Diagnosing the model
        </p>
      </Shell>
    );
  }

  const groups = byGroup(ws.experiments);
  const status = selectionStatus({ experiment: (ws.anchor.experiment ?? null) as TrainingSession["experiment"] });
  const originKind = from?.split(":")[0] ?? "";
  const blocked = baseline.problems.length > 0;
  const seedVariant = variantFor("seed");
  const lib = library.find((m) => m.training_run_id === anchorId);
  const originalName = lib ? modelName(lib) : (ws.anchor.display_name ?? ws.anchor.name ?? "Original model").replace(/\.keras$/i, "");
  const redirected = redirectedFrom ? ws.experiments.find((e) => e.run_id === redirectedFrom) : null;
  const validation = `${fmtPct(session.config?.val_split ?? 0.2, 0)} of charts, ${session.config?.validation_method ?? "chronological"} split`;
  const configure = (k: VariantKey) => {
    const v = variantFor(k);
    if (v) setConfig(v);
  };

  const finished = ws.experiments.filter((e) => e.group === "awaiting_decision" || e.group === "kept" || e.group === "archived");
  const lists: Record<Tab, ImproveExperiment[]> = {
    running: [...groups.running, ...groups.queued],
    awaiting: groups.awaiting_decision,
    completed: finished,
    kept: groups.kept,
    archived: groups.archived,
    failed: groups.failed,
  };
  const current: Tab = tab ?? (lists.awaiting.length ? "awaiting" : lists.running.length ? "running" : "completed");
  const tabs: { id: Tab; label: string }[] = [
    { id: "running", label: "Running" },
    { id: "awaiting", label: "Awaiting decision" },
    { id: "completed", label: "Completed" },
    { id: "kept", label: "Kept" },
    { id: "archived", label: "Archived" },
    ...(lists.failed.length ? [{ id: "failed" as Tab, label: "Failed" }] : []),
  ];

  return (
    <NextRequiredProvider steps={[{ id: "model", done: Boolean(runId) }]}>
    <Shell className={pilot ? "cv-workspace" : undefined} intro={pilot ? <></> : undefined}>
      {preview ? <FixtureMonitor /> : null}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <ExperimentContextBar experimentFolderId={experimentFolderId || null} pilot={pilot} className="min-w-0 flex-1" />
        {runId ? <ExperimentAssign placement="header" kind="run" assetId={runId} /> : null}
        {lists.kept[0] ? (
          <ResultActionBar
            primary={{
              id: "backtest-improved",
              label: "Backtest improved model",
              to: withExperimentDestination(`/tools/backtester?modelRunId=${encodeURIComponent(lists.kept[0].run_id)}`, experimentFolderId || null),
            }}
          />
        ) : null}
      </div>
      {pilot ? <ImproveAssist modelName={originalName} findings={findings} recommendation={rec} variant={variantFor(rec.key)} /> : null}
      {redirectedFrom ? (
        <div className={cx(surface, "flex flex-wrap items-center justify-between gap-3 p-4 text-[13px] text-white/75")}>
          <p className="text-[13px]">
            <span className="text-white/90">{redirected ? experimentTitle(redirected, VARIANT_COPY) : "That model"}</span> is an experiment. Experiments are always
            compared with their original model, so this is the original's workspace.
          </p>
          {redirected?.lifecycle === "kept" ? (
            <Link className={btnSm} to={`${home}?model=${encodeURIComponent(`trained:${redirectedFrom}`)}&anchor=self`}>
              Start a new session with this kept model as the original
            </Link>
          ) : null}
        </div>
      ) : null}

      {baseline?.notes?.length ? (
        <div className="rounded-xl border border-white/[0.1] bg-white/[0.02] px-4 py-3 text-[12.5px] leading-relaxed text-white/55">
          {baseline.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      ) : null}
      {session?.training_methodology === "economic" ||
      session?.selection_metric?.name === "val_asv" ||
      session?.selection_metric?.name === "val_vtr" ? (
        pilot ? (
          <WarningNote>
            Improve inherits Economic Training settings (selection metric {session.selection_metric?.name}, threshold, costs and validation dataset where recorded). Variants will not silently revert to validation-loss checkpoint selection.
          </WarningNote>
        ) : (
          <p className="text-[12.5px] text-white/50">
            Improve inherits Economic Training settings (selection metric {session.selection_metric?.name}, threshold, costs
            and validation dataset where recorded). Variants will not silently revert to validation-loss checkpoint selection.
          </p>
        )
      ) : null}

      {/* 1 · Selected model and diagnosis */}
      <div className={cx("grid gap-4", pilot ? "items-start lg:grid-cols-2" : "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]")}>
        <OriginalPanel
          pilot={pilot}
          name={originalName}
          lib={lib}
          ws={ws}
          session={session}
          archLabel={archLabel}
          findings={findings}
          anchorId={anchorId!}
          status={status}
          validation={validation}
          asAnchor={asAnchor}
        />
        <NextRequiredTarget id="cta">
        <RecommendationPanel
          pilot={pilot}
          rec={rec}
          blocked={blocked}
          launching={launching}
          onConfigure={() => configure(rec.key)}
          onAlternative={configure}
          onExplore={() => exploreRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
        />
        </NextRequiredTarget>
      </div>

      {blocked || ws.selection.status === "test_results" || originKind === "backtest" ? (
        <div className="rounded-xl border border-amber-300/20 bg-amber-300/[0.04] px-4 py-3 text-[12.5px] leading-relaxed text-amber-100/80">
          {baseline.problems.map((p) => (
            <p key={p} className="text-[12.5px] flex gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> {p} Experiments cannot be started for this model.
            </p>
          ))}
          {ws.selection.status === "test_results" ? (
            <p className="text-[12.5px]">
              A backtest result was inspected while designing experiments in this session. A later backtest on overlapping dates is research evaluation, not independent
              confirmation.
            </p>
          ) : originKind === "backtest" ? (
            <p className="text-[12.5px]">You came here from a backtest. Experiments you design now are informed by that test; confirm improvements on a later test period.</p>
          ) : null}
        </div>
      ) : null}

      {/* 2 · My experiments */}
      <section ref={experimentsRef} className={cx(pilot ? workspaceSurface : surface, "scroll-mt-24 p-5")} data-help="improve-decision">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[17px] font-medium text-white">My experiments</h2>
            <p className={cx("mt-0.5", pilot ? "text-[13px] text-[#FAFAFA]/55" : "text-[12.5px] text-white/45")}>Each result is compared with the original. Nothing is kept or archived until you confirm.</p>
          </div>
          {active ? (
            <span className="flex items-center gap-1.5 text-[12px] text-white/45">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> updating automatically
            </span>
          ) : null}
        </div>

        <div className="mt-4 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Experiment status">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={current === t.id}
              onClick={() => setTab(t.id)}
              className={cx(
                "convolve-press shrink-0 rounded-full border px-3 py-1 transition",
                pilot ? "text-[13px]" : "text-[12.5px]",
                current === t.id
                  ? pilot
                    ? "border-[#FAFAFA]/70 font-medium text-[#FAFAFA]"
                    : "accent-btn border-transparent font-medium"
                  : lists[t.id].length
                    ? "border-white/20 text-white/75 hover:border-white/40"
                    : "border-white/[0.07] text-white/35",
              )}
            >
              {t.label} · {lists[t.id].length}
            </button>
          ))}
        </div>

        <div className="mt-4">
          <NoiseStrip pilot={pilot} ws={ws} seed={seedVariant} cost={seedVariant ? cost(seedVariant) : null} launching={launching} blocked={blocked} onConfigure={setConfig} />
        </div>

        <div key={current} className="animate-fade-in mt-4">
          {!lists[current].length ? (
            pilot ? (
              <p className="text-[13px] text-[#FAFAFA]/55">
                {ws.experiments.length
                  ? `No ${tabs.find((t) => t.id === current)?.label.toLowerCase()} experiments.`
                  : "No experiments yet. Start with the recommended experiment above; its result will appear here."}
              </p>
            ) : (
              <p className="rounded-xl border border-dashed border-white/[0.1] px-4 py-6 text-center text-[13px] text-white/45">
                {ws.experiments.length
                  ? `No ${tabs.find((t) => t.id === current)?.label.toLowerCase()} experiments.`
                  : "No experiments yet. Start with the recommended experiment above; its result will appear here."}
              </p>
            )
          ) : current === "running" ? (
            pilot ? (
              <div data-computation-progress>
              <BalancedRows min={320} max={2} gap={12}>
                {lists.running.map((e) => (
                  <RunningCard key={e.run_id} e={e} pilot />
                ))}
              </BalancedRows>
              </div>
            ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {lists.running.map((e) => (
                <RunningCard key={e.run_id} e={e} />
              ))}
            </div>
            )
          ) : current === "failed" ? (
            <ul className="divide-y divide-white/[0.06]">
              {lists.failed.map((e) => (
                <li key={e.run_id} className="flex items-center justify-between gap-3 py-2.5">
                  <Link to={train(e.run_id)} className="truncate text-[14px] text-white/80 hover:underline">
                    {experimentTitle(e, VARIANT_COPY)}
                  </Link>
                  <StatusPill status={e.status} />
                </li>
              ))}
            </ul>
          ) : pilot ? (
            <BalancedRows min={340} max={2} gap={12}>
              {lists[current].map((e) => {
                const k = (e.variant_key as VariantKey | null) ?? null;
                return (
                  <ExperimentCard
                    key={e.run_id}
                    e={e}
                    ws={ws}
                    pilot
                    experimentFolderId={experimentFolderId || null}
                    busy={launching || blocked}
                    onDone={() => void refresh()}
                    onSeedOriginal={() => seedVariant && setConfig(seedVariant)}
                    onRepeat={k && k in VARIANT_COPY ? () => configure(k) : null}
                  />
                );
              })}
            </BalancedRows>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {lists[current].map((e) => {
                const k = (e.variant_key as VariantKey | null) ?? null;
                return (
                  <ExperimentCard
                    key={e.run_id}
                    e={e}
                    ws={ws}
                    experimentFolderId={experimentFolderId || null}
                    busy={launching || blocked}
                    onDone={() => void refresh()}
                    onSeedOriginal={() => seedVariant && setConfig(seedVariant)}
                    onRepeat={k && k in VARIANT_COPY ? () => configure(k) : null}
                  />
                );
              })}
            </div>
          )}
        </div>
        {launchError && !config ? <p className="mt-3 text-[13px] text-red-300">{launchError}</p> : null}
      </section>

      {/* 3 · Explore more experiments */}
      <section ref={exploreRef} className="scroll-mt-24 space-y-3" data-help="improve-variants" id="explore">
        <div>
          <h2 className="text-[17px] font-medium text-white">Explore more experiments</h2>
          <p className="mt-0.5 max-w-3xl text-[12.5px] text-white/45">
            {pilot
              ? "A suggested experiment follows a recorded finding. The other presets are available investigations, not a diagnosis. The comparison lists every parameter a preset changes."
              : "Each changes one thing and keeps the dataset, split and every other setting identical. Prefer a few motivated experiments: trying many and picking the best number overfits to the validation data."}
          </p>
        </div>
        {pilot ? (
          <BalancedRows min={280} max={3} gap={12}>
            {PURPOSES.map((p) => (
              <div key={p.id} className={cx(workspaceSurface, "flex h-full flex-col p-4")}>
                <p className="text-[15px] font-medium text-[#FAFAFA]">{p.title}</p>
                <p className="mt-1 text-[13px] leading-relaxed text-[#FAFAFA]/60">{p.blurb}</p>
                <div className="mt-3 space-y-2">
                  {p.keys.map((k) => {
                    const v = variantFor(k)!;
                    const runs = ws.experiments.filter((e) => e.variant_key === k && e.group !== "failed").length;
                    const isRec = rec.key === k;
                    const kind = isRec ? (rec.kind === "exploratory" ? "Available" : "Suggested by evidence") : runs ? "Previously run" : "Available";
                    return (
                      <OptionCard
                        key={k}
                        type="radio"
                        name="improve-preset"
                        checked={config?.key === k}
                        disabled={!v.available || launching || blocked}
                        onChange={(on) => {
                          if (on) setConfig(v);
                        }}
                        title={`${VARIANT_COPY[k].label} · ${kind}`}
                        detail={v.available ? `${v.changed.join(" · ") || "Same settings, new seed"}${runs ? ` · run ${runs}× in this session` : ""}` : v.reason}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </BalancedRows>
        ) : null}
        {pilot ? null : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {PURPOSES.map((p) => (
            <div key={p.id} className={cx(surface, "flex flex-col p-4")}>
              <p className="text-[14.5px] font-medium text-white">{p.title}</p>
              <p className="mt-0.5 text-[12px] leading-relaxed text-white/45">{p.blurb}</p>
              <ul className="mt-3 space-y-2">
                {p.keys.map((k) => {
                  const v = variantFor(k)!;
                  const runs = ws.experiments.filter((e) => e.variant_key === k && e.group !== "failed").length;
                  const isRec = rec.key === k;
                  return (
                    <li key={k} className={cx("rounded-lg border px-3 py-2.5", isRec ? "border-[rgba(var(--convolve-accent-rgb),0.45)] bg-white/[0.03]" : "border-white/[0.07]")}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[13.5px] text-white/90">
                            {VARIANT_COPY[k].label}
                            {isRec ? <span className="accent-text ml-2 text-[11px] font-medium">Recommended</span> : null}
                          </p>
                          <p className="mt-0.5 text-[12px] leading-relaxed text-white/45">
                            {v.available ? v.changed.join(" · ") || "Same settings" : v.reason}
                          </p>
                          {runs ? <p className="mt-0.5 text-[11.5px] text-white/40">Run {runs}× in this session</p> : null}
                        </div>
                        {v.available ? (
                          <button type="button" className={cx(btnSm, "shrink-0")} disabled={launching || blocked} onClick={() => setConfig(v)}>
                            {runs ? "Repeat" : "Configure"}
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>}
      </section>

      {/* 4 · Advanced research details */}
      <details className={cx(pilot ? workspaceSurface : surface, "group p-5")} data-help="improve-advanced">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
          <span>
            <span className="block text-[15px] font-medium text-white">Advanced research details</span>
            <span className="block text-[12.5px] text-white/45">Full metrics table, seed evidence, provenance, selection history and integrity notes</span>
          </span>
          <ChevronDown className="h-4 w-4 text-white/50 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="mt-5 space-y-6">
          <ResultsTable ws={ws} />
          <div className="grid gap-5 md:grid-cols-2">
            <div className="text-[12.5px]">
              <p className="text-[14px] font-medium text-white">Seed evidence</p>
              <p className="text-[12.5px] mt-1 text-white/60">
                {ws.noise.baseline_runs} of {ws.noise.required} required runs of the original settings
                {ws.noise.seed_sd != null ? ` · ROC-AUC seed spread ${fmtNum(ws.noise.seed_sd, 3)}` : ""}.
              </p>
              <ul className="mt-1 font-digits text-[11.5px] text-white/40">
                {ws.noise.baseline_run_ids.map((id) => (
                  <li key={id}>{id}</li>
                ))}
              </ul>
            </div>
            <div className="text-[12.5px]">
              <p className="text-[14px] font-medium text-white">Provenance</p>
              <dl className="mt-1 space-y-0.5 text-white/60">
                <div>
                  Original run: <span className="font-digits text-white/75">{anchorId}</span>
                </div>
                <div>
                  Dataset: <span className="text-white/75">{session.dataset?.name || session.dataset?.id || MISSING}</span>
                </div>
                <div>Session: <span className="font-digits text-white/75">{ws.session_id}</span></div>
                <div>
                  {status.label}. {status.detail}
                </div>
                {from && ORIGIN_LABEL[originKind] ? <div>Opened from {ORIGIN_LABEL[originKind]}; recorded with every experiment you launch.</div> : null}
              </dl>
            </div>
            <div className="text-[12.5px]">
              <p className="text-[14px] font-medium text-white">Test-set selection history</p>
              {ws.selection.history?.length ? (
                <ul className="mt-1 space-y-0.5 text-white/60">
                  {ws.selection.history.map((h, i) => (
                    <li key={i}>
                      {h.kind}: {h.first_decision ?? "?"} to {h.last_decision ?? "?"}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12.5px] mt-1 text-white/50">No test results were inspected in this session; experiments are selected on validation data only.</p>
              )}
            </div>
            <div className="text-[12.5px]">
              <p className="text-[14px] font-medium text-white">Integrity notes</p>
              <ul className="mt-1 space-y-1 text-white/60">
                {[...baseline.problems, ...baseline.notes].map((n) => (
                  <li key={n}>{n}</li>
                ))}
                <li>Every experiment uses the original's dataset and validation split; verdicts use validation ROC-AUC with a seed-noise and sampling margin.</li>
                <li>Validation improvements are not trading results. Confirm a kept model with a backtest on a later, untouched period.</li>
              </ul>
            </div>
          </div>
        </div>
      </details>

      {operationConflict ? (
        <OperationConflictNotice
          conflict={operationConflict.conflict}
          existingRunHref={
            operationConflict.conflict.existingRunId ? train(operationConflict.conflict.existingRunId) : null
          }
          onRetryFresh={() => void launch(operationConflict.variant, true)}
          onDismiss={() => setOperationConflict(null)}
          busy={launching}
        />
      ) : null}

      <ConfigureExperiment
        variant={config}
        base={baseline.request}
        pricing={config ? cost(config) : null}
        originalName={originalName}
        datasetName={session.dataset?.name ?? (lib?.symbols ? `Same ${lib.symbols} charts` : (session.dataset?.id ?? MISSING))}
        validation={validation}
        recommendation={rec}
        archLabel={archLabel}
        launching={launching}
        error={launchError}
        pilot={pilot}
        experimentFolderId={experimentFolderId}
        onExperimentFolderId={setExperimentFolderId}
        sourceRunId={anchorId}
        onClose={() => {
          setConfig(null);
          setLaunchError(null);
        }}
        onRun={(v) => void launch(v)}
      />
    </Shell>
    </NextRequiredProvider>
  );
}

const SEVERITY_DOT: Record<string, string> = {
  problem: "bg-red-300/80",
  warning: "bg-amber-300/80",
  info: "bg-white/40",
  ok: "bg-emerald-300/70",
};

function OriginalPanel({
  pilot = false,
  name,
  lib,
  ws,
  session,
  archLabel,
  findings,
  anchorId,
  status,
  validation,
  asAnchor,
}: {
  pilot?: boolean;
  name: string;
  lib: InternalModel | undefined;
  ws: ImproveSession;
  session: TrainingSession;
  archLabel: (id: string) => string;
  findings: Finding[];
  anchorId: string;
  status: ReturnType<typeof selectionStatus>;
  validation: string;
  asAnchor: boolean;
}) {
  const { home, train } = useImproveNav();
  const skill = skillVerdict(findings);
  const issues = findings.filter((f) => f.severity === "problem" || f.severity === "warning").slice(0, 3);
  const a = ws.anchor.metrics;
  const meta = [
    lib?.symbols?.split(/[,\s]+/).filter(Boolean).slice(0, 4).join(", "),
    lib?.timeframe ? TIMEFRAME[lib.timeframe] ?? lib.timeframe : null,
    session.dataset?.name,
  ].filter(Boolean);
  if (pilot) {
    const saved = session.summary?.saved_weights_metrics;
    const trainAcc = typeof saved?.accuracy === "number" ? saved.accuracy : null;
    const valAcc = typeof a?.val_accuracy === "number" ? a.val_accuracy : typeof saved?.val_accuracy === "number" ? saved.val_accuracy : null;
    const gap = typeof a?.train_val_gap === "number" ? a.train_val_gap : trainAcc != null && valAcc != null ? trainAcc - valAcc : null;
    const partition = session.evaluation?.validation;
    const evaluated = partition != null && partition.status !== "reserved_not_evaluated";
    const precision = evaluated && typeof partition.precision === "number" ? partition.precision : null;
    const baselineAcc =
      (evaluated && typeof partition.baseline?.accuracy === "number" ? partition.baseline.accuracy : null) ??
      (typeof a?.majority_share === "number" ? a.majority_share : null);
    const prAuc = typeof a?.pr_auc === "number" ? a.pr_auc : null;
    const prReference = evaluated && typeof partition?.pr_auc_no_skill === "number" ? partition.pr_auc_no_skill : null;
    const roc = typeof a?.roc_auc === "number" ? a.roc_auc : null;
    const balanced = typeof a?.balanced_accuracy === "number" ? a.balanced_accuracy : null;
    const monitor = session.stopping?.monitor || session.checkpoint_selection?.metric || session.selection_metric?.name || null;
    const monitorLabel: Record<string, string> = {
      val_loss: "validation loss",
      val_accuracy: "validation accuracy",
      val_auc: "validation ROC-AUC",
      loss: "training loss",
      accuracy: "training accuracy",
    };
    const datasetName = session.dataset?.name || session.dataset?.id || null;
    const methodology = session.training_methodology === "economic" ? "Economic methodology" : session.training_methodology === "ml" ? "ML methodology" : session.training_methodology || null;
    const unit = (value: number | null) => value != null && value >= 0 && value <= 1;
    return (
      <section className={cx(workspaceSurface, "flex h-full flex-col p-5")} data-help="improve-anchor">
        <div className="flex items-start justify-between gap-3">
          <p className="text-[13px] text-[#FAFAFA]/55">{asAnchor ? "Original model · new session" : "Original model · fixed reference"}</p>
          <Link to={home} className="shrink-0 text-[13px] text-[#FAFAFA]/60 hover:text-[#FAFAFA]">
            Change model
          </Link>
        </div>
        <h2 className="mt-1 text-[20px] font-medium leading-tight text-[#FAFAFA]">{name}</h2>
        {meta.length ? <p className="mt-1 text-[13px] leading-relaxed text-[#FAFAFA]/70">{meta.join(" · ")}</p> : null}
        <p className="mt-1 text-[13px] leading-relaxed text-[#FAFAFA]/70">
          {[
            archLabel(session.config?.architecture ?? "convolve-cnn-v1"),
            datasetName ? `dataset ${datasetName}` : null,
            validation,
            methodology,
            monitor ? `saved on ${monitorLabel[monitor] ?? monitor}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>

        <div className="mt-4 space-y-3">
          {unit(trainAcc) && unit(valAcc) ? (
            <div className="space-y-2">
              <ComparisonMeter label="Training accuracy" value={trainAcc!} />
              <ComparisonMeter label="Validation accuracy" value={valAcc!} tone="mint" />
            </div>
          ) : unit(valAcc) ? (
            <ComparisonMeter label="Validation accuracy" value={valAcc!} tone="mint" />
          ) : null}
          {gap != null ? (
            <p className={cx("text-[13px]", gap > 0.1 ? "text-[#FCD34D]" : "text-[#FAFAFA]/70")}>
              Train − validation {fmtPct(gap, 1)}. Accuracy is the share of charts classified correctly, not a quality score.
              {baselineAcc != null ? ` Majority-label accuracy on this validation set is ${fmtPct(baselineAcc, 1)}.` : ""}
            </p>
          ) : (
            <p className="text-[13px] text-[#FAFAFA]/70">Accuracy is the share of charts classified correctly, not a quality score.</p>
          )}
          {gap != null && gap > 0.1 ? <WarningNote>Training accuracy exceeds validation by {fmtPct(gap, 1)}.</WarningNote> : null}
          {unit(roc) ? (
            <div>
              <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
                <span className="text-[#FAFAFA]/70">Validation ROC-AUC</span>
                <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtNum(roc, 3)}</span>
              </div>
              <ReferenceScale value={roc!} referenceLabel="Chance 0.5" referenceTitle="A ranking with no information scores 0.5" />
            </div>
          ) : (
            <p className="text-[13px] text-[#FAFAFA]/55">Validation ROC-AUC was not recorded.</p>
          )}
          {unit(balanced) ? (
            <div>
              <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
                <span className="text-[#FAFAFA]/70">Validation balanced accuracy</span>
                <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtPct(balanced!, 1)}</span>
              </div>
              <ReferenceScale value={balanced!} referenceLabel="Chance 0.5" referenceTitle="Balanced accuracy of a chance classifier is 0.5" />
            </div>
          ) : null}
          {prAuc != null && prReference != null && unit(prAuc) && unit(prReference) ? (
            <div>
              <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
                <span className="text-[#FAFAFA]/70">Validation PR-AUC</span>
                <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtNum(prAuc, 3)}</span>
              </div>
              <ReferenceScale value={prAuc} reference={prReference} referenceLabel={`No-skill ${fmtNum(prReference, 3)}`} referenceTitle="Recorded no-skill PR-AUC for this label mix" />
            </div>
          ) : prAuc != null ? (
            <p className="text-[13px] text-[#FAFAFA]/70">
              Validation PR-AUC <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtNum(prAuc, 3)}</span>. No-skill reference was not recorded.
            </p>
          ) : null}
          {precision != null ? (
            <p className="text-[13px] text-[#FAFAFA]/70">
              Validation precision <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtPct(precision, 1)}</span>. Precision depends on the label mix, so it has no universal reference.
            </p>
          ) : null}
          {a?.val_loss != null || a?.log_loss != null ? (
            <p className="text-[13px] text-[#FAFAFA]/70">
              {a?.val_loss != null ? <>Validation loss <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtNum(a.val_loss, 3)}</span></> : null}
              {a?.val_loss != null && a?.log_loss != null ? " · " : null}
              {a?.log_loss != null ? <>Log loss <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtNum(a.log_loss, 3)}</span></> : null}
              . Loss is not on a 0–1 scale.
            </p>
          ) : null}
        </div>

        <div className="mt-4 rounded-lg border border-[#2E2E2E] bg-[#141414] p-3.5" data-help="model-health">
          <p className="text-[14px] font-medium text-[#FAFAFA]">Model Health</p>
          <p className="mt-1 text-[14px] text-[#FAFAFA]/85">{skill.headline}</p>
          {issues.length ? (
            <ul className="mt-2 space-y-1.5">
              {issues.map((f) => (
                <li key={f.id} className="flex items-start gap-2 text-[13px]">
                  <span className={cx("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", SEVERITY_DOT[f.severity])} aria-hidden />
                  <span className="min-w-0 text-[#FAFAFA]/80">
                    {f.title}
                    {findingBadge(f) ? <span className="ml-1.5 text-[#FAFAFA]/45">· {findingBadge(f)}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-[13px] text-[#FAFAFA]/60">No problems or warnings in the recorded training run.</p>
          )}
          <Link to={train(anchorId)} className="mt-2.5 inline-flex items-center gap-1 text-[13px] text-[#FAFAFA]/65 hover:text-[#FAFAFA]">
            Full Model Health and training results <ArrowRight className="h-3 w-3" aria-hidden />
          </Link>
        </div>
        <p className="mt-3 text-[13px] text-[#FAFAFA]/55">
          {status.label}. Metrics are the recorded validation results, not an independent test. Every experiment in this session is compared with this model; it is never replaced automatically.
        </p>
      </section>
    );
  }
  return (
    <section className={cx(surface, "flex flex-col p-5")} data-help="improve-anchor">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11.5px] uppercase tracking-wide text-white/40">{asAnchor ? "Original model · new session" : "Original model · fixed reference"}</p>
          <h2 className="mt-1 text-[20px] font-medium leading-tight text-white">{name}</h2>
          {meta.length ? <p className="mt-0.5 truncate text-[12.5px] text-white/50">{meta.join(" · ")}</p> : null}
        </div>
        <Link to={home} className="shrink-0 text-[12.5px] text-white/45 hover:text-white/80">
          Change model
        </Link>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-[13px] sm:grid-cols-4">
        <Fact k="Validation ROC-AUC" v={fmtNum(a?.roc_auc, 3)} />
        <Fact k="Balanced accuracy" v={fmtNum(a?.balanced_accuracy, 3)} />
        <Fact k="Train − val gap" v={a?.train_val_gap == null ? MISSING : fmtPct(a.train_val_gap, 1)} />
        <Fact k="Architecture" v={archLabel(session.config?.architecture ?? "convolve-cnn-v1")} />
      </dl>

      <div className="mt-4 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5" data-help="model-health">
        <p className="text-[12px] uppercase tracking-wide text-white/40">Model Health</p>
        <p className="mt-1 text-[14px] font-medium text-white">{skill.headline}</p>
        {issues.length ? (
          <ul className="mt-2 space-y-1.5">
            {issues.map((f) => (
              <li key={f.id} className="flex items-start gap-2 text-[12.5px]">
                <span className={cx("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", SEVERITY_DOT[f.severity])} aria-hidden />
                <span className="min-w-0 text-white/75">
                  {f.title}
                  {findingBadge(f) ? <span className="ml-1.5 text-white/40">· {findingBadge(f)}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[12.5px] text-white/55">No problems or warnings in the recorded training run.</p>
        )}
        <Link to={train(anchorId)} className="mt-2.5 inline-flex items-center gap-1 text-[12.5px] text-white/55 hover:text-white">
          Full Model Health and training results <ArrowRight className="h-3 w-3" aria-hidden />
        </Link>
      </div>
      <p className="mt-3 text-[12px] text-white/40">{status.label}. Every experiment in this session is compared with this model; it is never replaced automatically.</p>
    </section>
  );
}

const KIND_LABEL: Record<Recommendation["kind"], string> = {
  diagnosis: "Based on Model Health",
  evidence: "Needed to judge your results",
  exploratory: "Exploratory",
  done: "Strengthen the evidence",
};

function RecommendationPanel({
  pilot = false,
  rec,
  blocked,
  launching,
  onConfigure,
  onAlternative,
  onExplore,
}: {
  pilot?: boolean;
  rec: Recommendation;
  blocked: boolean;
  launching: boolean;
  onConfigure: () => void;
  onAlternative: (k: VariantKey) => void;
  onExplore: () => void;
}) {
  return (
    <section
      className={cx(
        pilot ? workspaceSurface : cx(surface, "border-[rgba(var(--convolve-accent-rgb),0.35)]"),
        "relative flex flex-col overflow-hidden p-5",
      )}
      data-help="improve-recommendation"
      aria-label="Recommended next experiment"
    >
      {pilot ? null : <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-[rgba(var(--convolve-accent-rgb),0.08)] to-transparent" aria-hidden />}
      <div className={cx("relative flex flex-wrap items-center gap-2", pilot ? "text-[13px] text-[#FAFAFA]/55" : "text-[11.5px] uppercase tracking-wide text-white/45")}>
        <FlaskConical className="h-4 w-4 text-[#FAFAFA]/70" aria-hidden /> Recommended next experiment
        <span className={cx("rounded-full border px-2 py-px", pilot ? "border-[#2E2E2E] text-[13px] text-[#FAFAFA]/70" : "border-white/15 text-[10.5px] normal-case tracking-normal text-white/55")}>{KIND_LABEL[rec.kind]}</span>
      </div>
      <h2 className="relative mt-2 text-[22px] font-medium leading-tight text-white">{rec.title}</h2>

      <div className="relative mt-4 space-y-3 text-[13px] leading-relaxed">
        {rec.observed ? (
          <div>
            <p className={cx("font-medium", pilot ? "text-[13px] text-[#FAFAFA]/55" : "text-[11.5px] uppercase tracking-wide text-white/40")}>
              Observed{rec.evidence ? <span className={cx("ml-1.5", pilot ? "text-[#FAFAFA]/45" : "normal-case tracking-normal text-white/35")}>· {rec.evidence}</span> : null}
            </p>
            <p className="text-[13.5px] mt-0.5 text-white/75">{rec.observed}</p>
          </div>
        ) : null}
        <div>
          <p className={cx("font-medium", pilot ? "text-[13px] text-[#FAFAFA]/55" : "text-[11.5px] uppercase tracking-wide text-white/40")}>{rec.key === "seed" ? "Why" : "Why it may help · hypothesis"}</p>
          <p className="text-[13.5px] mt-0.5 text-white/75">{rec.hypothesis}</p>
        </div>
        {rec.key !== "seed" ? <p className={cx(pilot ? "text-[13px] text-[#FAFAFA]/55" : "text-[12px] text-white/40")}>An experiment tests this; it does not guarantee an improvement.</p> : null}
      </div>

      <div className={cx("relative flex flex-wrap items-center gap-2", pilot ? "pt-4" : "mt-auto pt-5")}>
        <button type="button" className={cx(btnPrimary, "h-10 px-5")} disabled={blocked || launching} onClick={onConfigure}>
          Configure Recommended Experiment <ArrowRight className="h-4 w-4" aria-hidden />
        </button>
        <button type="button" className={cx(btn, "h-10")} onClick={onExplore}>
          Explore All Experiments
        </button>
      </div>
      {rec.alternatives.length ? (
        <p className={cx("relative mt-3", pilot ? "text-[13px] text-[#FAFAFA]/55" : "text-[12px] text-white/45")}>
          Also tests this:{" "}
          {rec.alternatives.map((k, i) => (
            <span key={k}>
              {i ? ", " : ""}
              <button type="button" className="text-white/70 underline-offset-2 hover:text-white hover:underline" disabled={blocked} onClick={() => onAlternative(k)}>
                {ACTION_TITLE[k].replace(/^Test /, "")}
              </button>
            </span>
          ))}
        </p>
      ) : null}
    </section>
  );
}