import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Loader2, Play, RotateCcw, Search } from "lucide-react";
import { BalancedRows, ComparisonMeter, ReferenceScale, WarningNote, WorkspaceInfo, fieldSubtle, workspaceSurface } from "@/features/workspace";
import { improveApi, internalModelsApi, type ImproveExperiment, type ImproveSession, type InternalModel } from "@/lib/api";
import { RunCost } from "@/components/RunCostHint";
import { btn, btnSm, cx, EmptyState, surface } from "@/features/review/components/primitives";
import { labelingTag, modelListLabel } from "@/features/review/lib/naming";
import { LazyResearchArtifactPicker, resolveInternalModel } from "@/features/research";
import { fmtInt, fmtNum, fmtPct, MISSING } from "@/lib/viz/format";
import { ToolIntro } from "@/components/workspace/ToolUI";
import { VARIANT_COPY, type Variant, type VariantKey } from "./variants";
import { useImproveNav } from "./improveNav";
import { scopedPath } from "@/features/research/pilotRoutes";
import { changeLines, experimentTitle, VERDICT_COPY } from "./workspace";

export function Shell({ children, intro, className }: { children: React.ReactNode; intro?: React.ReactNode; className?: string }) {
  return (
    <div className={cx("mx-auto w-full max-w-[90rem] space-y-4 pb-12", className)}>
      {intro ?? (
        <div data-help="improve-why">
          <ToolIntro>Diagnose a model, test one controlled change at a time against it, and keep only what clearly helps.</ToolIntro>
        </div>
      )}
      {children}
    </div>
  );
}

export function Fact({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11.5px] text-white/40">{k}</dt>
      <dd className="truncate text-white/80">{v}</dd>
    </div>
  );
}

// ---------------------------------------------------------------- model selection

export function modelName(
  m: Pick<
    InternalModel,
    | "display_name"
    | "auto_name"
    | "name"
    | "model_id"
    | "symbols"
    | "timeframe"
    | "kind"
    | "take_profit_fraction"
    | "stop_loss_fraction"
    | "horizon_bars"
  >,
): string {
  return modelListLabel(m);
}

function stocks(symbols?: string | null): string | null {
  if (!symbols) return null;
  const list = symbols.split(/[,\s]+/).filter(Boolean);
  return list.length > 3 ? `${list.slice(0, 3).join(", ")} +${list.length - 3}` : list.join(", ");
}

export const TIMEFRAME: Record<string, string> = { "1d": "Daily", "1wk": "Weekly", "1mo": "Monthly", "1h": "Hourly" };

function created(at: InternalModel["created_at"]): string | null {
  if (at == null) return null;
  const ms = typeof at === "number" ? (at < 1e12 ? at * 1000 : at) : Date.parse(at);
  return Number.isFinite(ms) ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null;
}

/** A quick read of the recorded train/validation accuracy; the full Model Health runs once a model is opened. */
function quickHealth(m: InternalModel): { text: string; tone: "ok" | "warn" | "muted" } {
  const tr = m.metrics?.accuracy;
  const va = m.metrics?.val_accuracy;
  if (va == null) return { text: "No validation metrics recorded", tone: "muted" };
  if (tr != null && tr - va > 0.1) return { text: `Validation ${fmtPct(va, 1)} · train–val gap ${fmtPct(tr - va, 0)}`, tone: "warn" };
  return { text: `Validation accuracy ${fmtPct(va, 1)}`, tone: "ok" };
}

export function ModelPicker({
  onPick,
  pilot = false,
  experimentId = null,
}: {
  onPick: (runId: string) => void;
  pilot?: boolean;
  experimentId?: string | null;
}) {
  const [models, setModels] = useState<InternalModel[] | null>(null);
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(9);
  const [technical, setTechnical] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  useEffect(() => {
    internalModelsApi.list().then(({ models }) => setModels(models)).catch(() => setModels([]));
  }, []);
  const trained = useMemo(
    () =>
      (models ?? [])
        .filter((m) => m.kind === "trained" && m.training_run_id && m.lifecycle !== "archived" && !m.archived)
        .sort((a, b) => Number(b.created_at ?? 0) - Number(a.created_at ?? 0)),
    [models],
  );
  const match = (m: InternalModel) => {
    const s = q.trim().toLowerCase();
    if (!s) return true;
    return [modelName(m), m.symbols, m.timeframe, ...(m.tags ?? []), technical ? m.training_run_id : null].some((x) => x?.toLowerCase().includes(s));
  };
  const originals = trained.filter((m) => m.lifecycle !== "candidate" && match(m));
  const candidates = trained.filter((m) => m.lifecycle === "candidate" && match(m));

  const researchPicker = (
    <LazyResearchArtifactPicker
      open={libraryOpen}
      onOpenChange={setLibraryOpen}
      category="model"
      initialExperimentId={experimentId}
      title="Select source model for Improve"
      description="Only Convolve-trained models with a recorded training run can be improved. Experiment membership does not change methodology inheritance."
      eligibility={(item) => {
        if (item.category !== "model") return { ok: false, reason: "Not a model." };
        if (!item.trainingRunId) {
          return { ok: false, reason: "Improve needs a Convolve-trained model with a recorded training run." };
        }
        const matched = resolveInternalModel(trained, item);
        if (!matched?.training_run_id) {
          return { ok: false, reason: "Not available as an Improve source model in this workspace." };
        }
        return { ok: true };
      }}
      onSelect={(item) => {
        if (item.category !== "model") return;
        const matched = resolveInternalModel(trained, item);
        const runId = matched?.training_run_id ?? item.trainingRunId;
        if (runId) onPick(runId);
      }}
      emptyLabel="No Improve-compatible models found."
    />
  );

  if (pilot) {
    return (
      <>
        <PilotLibrary
          models={models}
          trained={trained}
          originals={originals}
          candidates={candidates}
          q={q}
          setQ={setQ}
          limit={limit}
          setLimit={setLimit}
          technical={technical}
          setTechnical={setTechnical}
          onPick={onPick}
          onBrowseLibrary={() => setLibraryOpen(true)}
        />
        {researchPicker}
      </>
    );
  }

  return (
    <Shell
      className={pilot ? "cv-workspace" : undefined}
      intro={
        <div data-help="improve-why">
          <ToolIntro>
            Select a trained model. Convolve will diagnose its weaknesses and help you test improvements through controlled experiments.
          </ToolIntro>
        </div>
      }
    >
      {!models ? (
        <p className="flex items-center gap-2 text-[13px] text-white/45">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading your models…
        </p>
      ) : !trained.length ? (
        <EmptyState
          title="No trained models yet"
          body="Train a model first. Improve then diagnoses it and runs controlled experiments against it."
          action={<Link to={scopedPath(pilot, "/tools/trainer")} className={btn}>Open the Trainer</Link>}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <label className="relative w-full max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/35" aria-hidden />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search by name, stock or tag"
                aria-label="Search models"
                className="h-10 w-full rounded-xl border border-white/15 bg-white/[0.03] pl-9 pr-3 text-[14px] text-white placeholder:text-white/35 focus:border-white/35 focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-2 text-[12.5px] text-white/45">
              <input type="checkbox" checked={technical} onChange={(e) => setTechnical(e.target.checked)} /> Show technical details
            </label>
            <button type="button" className={cx(btnSm)} onClick={() => setLibraryOpen(true)}>
              Browse research library
            </button>
          </div>
          {researchPicker}

          <section aria-label="Your models">
            <p className="mb-3 text-[12px] uppercase tracking-wide text-white/40">{q ? `${originals.length} matching models` : "Recent models"}</p>
            {originals.length ? (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {originals.slice(0, limit).map((m) => (
                  <ModelCard key={m.model_id} m={m} technical={technical} cta="Improve Model" onPick={onPick} />
                ))}
              </div>
            ) : (
              <p className="text-[13px] text-white/45">No models match “{q}”.</p>
            )}
            {originals.length > limit ? (
              <button type="button" className={cx(btnSm, "mt-3")} onClick={() => setLimit((n) => n + 12)}>
                Show more ({originals.length - limit})
              </button>
            ) : null}
          </section>

          {candidates.length ? (
            <details className="group">
              <summary className="cursor-pointer text-[12.5px] text-white/45 hover:text-white/75">
                Undecided experiments ({candidates.length}): open their original model's workspace
              </summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {candidates.slice(0, 12).map((m) => (
                  <ModelCard key={m.model_id} m={m} technical={technical} cta="Open workspace" onPick={onPick} />
                ))}
              </div>
            </details>
          ) : null}
        </>
      )}
    </Shell>
  );
}

function ModelCard({ m, technical, cta, onPick }: { m: InternalModel; technical: boolean; cta: string; onPick: (id: string) => void }) {
  const h = quickHealth(m);
  const meta = [stocks(m.symbols), m.timeframe ? TIMEFRAME[m.timeframe] ?? m.timeframe : null, created(m.created_at)].filter(Boolean);
  return (
    <button
      type="button"
      onClick={() => onPick(m.training_run_id!)}
      className={cx(
        surface,
        "convolve-press group flex flex-col items-start gap-2 p-4 text-left transition hover:border-white/30 hover:bg-white/[0.04] focus:outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--convolve-focus-ring)]",
      )}
    >
      <div className="flex w-full items-start justify-between gap-2">
        <p className="min-w-0 truncate text-[15px] font-medium text-white">{modelName(m)}</p>
        {m.lifecycle === "kept" ? <span className="shrink-0 rounded-full border border-white/15 px-2 py-0.5 text-[11px] text-white/55">Kept from Improve</span> : null}
      </div>
      <p className="truncate text-[12.5px] text-white/50">{meta.join(" · ") || "Market details not recorded"}</p>
      <p className={cx("text-[12.5px]", h.tone === "warn" ? "text-amber-200/80" : h.tone === "ok" ? "text-white/65" : "text-white/35")}>{h.text}</p>
      {technical ? <p className="font-digits text-[11px] text-white/35">{m.training_run_id}</p> : null}
      <span className="accent-text mt-1 inline-flex items-center gap-1 text-[13px] font-medium text-white/85 group-hover:text-white">
        {cta} <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
      </span>
    </button>
  );
}

const ARCHITECTURE_NAME: Record<string, string> = {
  "convolve-cnn-v1": "Convolve standard CNN",
  "convolve-cnn-compact-v1": "Compact",
  "convolve-cnn-balanced-v1": "Balanced (experimental)",
  "convolve-cnn-deep-v1": "Higher capacity (experimental)",
  "convolve-cnn-dense32-v1": "v1 with a 32-unit dense layer (experimental)",
  "convolve-cnn-gap-v1": "Regularized GAP CNN (experimental)",
  "convolve-resnet18-v1": "ResNet18-style (experimental)",
  "convolve-efficientnet-b0-v1": "EfficientNet-B0 (experimental)",
};

const MONITOR_NAME: Record<string, string> = {
  val_loss: "validation loss",
  val_accuracy: "validation accuracy",
  val_auc: "validation ROC-AUC",
  loss: "training loss",
  accuracy: "training accuracy",
};

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function unitInterval(value: unknown): number | null {
  const n = finite(value);
  return n != null && n >= 0 && n <= 1 ? n : null;
}

function architectureName(id?: string | null): string | null {
  if (!id) return null;
  return ARCHITECTURE_NAME[id] ?? id;
}

function variantLabel(key?: string | null): string | null {
  if (!key) return null;
  return key in VARIANT_COPY ? VARIANT_COPY[key as VariantKey].label : key;
}

function PilotLibrary({
  models,
  trained,
  originals,
  candidates,
  q,
  setQ,
  limit,
  setLimit,
  technical,
  setTechnical,
  onPick,
  onBrowseLibrary,
}: {
  models: InternalModel[] | null;
  trained: InternalModel[];
  originals: InternalModel[];
  candidates: InternalModel[];
  q: string;
  setQ: (q: string) => void;
  limit: number;
  setLimit: (fn: (n: number) => number) => void;
  technical: boolean;
  setTechnical: (v: boolean) => void;
  onPick: (runId: string) => void;
  onBrowseLibrary: () => void;
}) {
  return (
    <Shell className="cv-workspace" intro={<></>}>
      {!models ? (
        <p className="flex items-center gap-2 text-[13px] text-[#FAFAFA]/55">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading models
        </p>
      ) : !trained.length ? (
        <div className={cx(workspaceSurface, "flex flex-wrap items-center justify-between gap-3 px-4 py-3")}>
          <p className="text-[13px] text-[#FAFAFA]/70">No trained models yet. Train a model, then improve it here.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={fieldSubtle} onClick={onBrowseLibrary}>
              Browse research library
            </button>
            <Link to={scopedPath(true, "/tools/trainer")} className={fieldSubtle}>
              Open the Trainer
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <label className="relative min-w-[16rem] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#FAFAFA]/35" aria-hidden />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search by name, stock or tag"
                aria-label="Search models"
                className="h-10 w-full rounded-lg border border-[#2E2E2E] bg-[#141414] pl-9 pr-3 text-[14px] text-[#FAFAFA] placeholder:text-[#FAFAFA]/35 focus:border-[#FAFAFA]/45 focus:outline-none focus:ring-1 focus:ring-[#FAFAFA]/25"
              />
            </label>
            <label className="flex items-center gap-2 text-[13px] text-[#FAFAFA]/70">
              <input type="checkbox" checked={technical} onChange={(e) => setTechnical(e.target.checked)} /> Show technical details
            </label>
            <button type="button" className={fieldSubtle} onClick={onBrowseLibrary}>
              Browse research library
            </button>
            <span className="inline-flex items-center gap-1.5 text-[13px] text-[#FAFAFA]/55">
              {q ? `${originals.length} matching` : `${originals.length} models`}
              <WorkspaceInfo label="How to read these measurements">
                Validation accuracy is the share of validation charts classified correctly. It is not a model quality score. ROC-AUC is drawn against the 0.5 chance reference only when that value was recorded. Precision has no universal reference, so it is shown as the recorded number. The saved epoch follows the recorded monitor, often validation loss.
              </WorkspaceInfo>
            </span>
          </div>

          <section aria-label="Your models">
            {originals.length ? (
              <BalancedRows min={320} max={3} gap={12}>
                {originals.slice(0, limit).map((m) => (
                  <LibraryCard key={m.model_id} m={m} library={trained} technical={technical} cta="Improve" onPick={onPick} />
                ))}
              </BalancedRows>
            ) : (
              <p className="text-[13px] text-[#FAFAFA]/55">No models match “{q}”.</p>
            )}
            {originals.length > limit ? (
              <button type="button" className={cx(fieldSubtle, "mt-3")} onClick={() => setLimit((n) => n + 12)}>
                Show more ({originals.length - limit})
              </button>
            ) : null}
          </section>

          {candidates.length ? (
            <section aria-label="Undecided experiments">
              <p className="mb-3 text-[13px] text-[#FAFAFA]/70">Undecided experiments. Opening one returns to its original model.</p>
              <BalancedRows min={320} max={3} gap={12}>
                {candidates.slice(0, 12).map((m) => (
                  <LibraryCard key={m.model_id} m={m} library={trained} technical={technical} cta="Open workspace" onPick={onPick} />
                ))}
              </BalancedRows>
            </section>
          ) : null}
        </>
      )}
    </Shell>
  );
}

function LibraryCard({
  m,
  library,
  technical,
  cta,
  onPick,
}: {
  m: InternalModel;
  library: InternalModel[];
  technical: boolean;
  cta: string;
  onPick: (id: string) => void;
}) {
  const { train } = useImproveNav();
  const title = modelName(m);
  const opaqueTitle = /^lab_\d{8}_\d{6}_[a-f0-9]+$/i.test(title) || /^\d{8}_\d{6}_[a-f0-9]+$/i.test(title);
  const metrics = m.metrics ?? {};
  const trainAcc = unitInterval(metrics.accuracy);
  const valAcc = unitInterval(metrics.val_accuracy);
  const gap = trainAcc != null && valAcc != null ? trainAcc - valAcc : null;
  const valAuc = unitInterval(metrics.val_auc);
  const trainAuc = unitInterval(metrics.auc);
  const auc = valAuc ?? trainAuc;
  const aucLabel = valAuc != null ? "Validation ROC-AUC" : "Training ROC-AUC";
  const valBalanced = unitInterval(metrics.val_balanced_accuracy);
  const trainBalanced = unitInterval(metrics.balanced_accuracy);
  const balanced = valBalanced ?? trainBalanced;
  const balancedLabel = valBalanced != null ? "Validation balanced accuracy" : "Training balanced accuracy";
  const precision = finite(metrics.val_precision) ?? finite(metrics.precision);
  const precisionLabel = finite(metrics.val_precision) != null ? "Validation precision" : "Training precision";
  const prAuc = finite(metrics.val_pr_auc) ?? finite(metrics.pr_auc);
  const prLabel = finite(metrics.val_pr_auc) != null ? "Validation PR-AUC" : "Training PR-AUC";
  const valRecall = finite(metrics.val_recall);
  const labelRecall = finite(metrics.val_label_1_recall) ?? finite(metrics.label_1_recall);
  const labelRecallName = finite(metrics.val_label_1_recall) != null ? "Validation label-1 recall" : "Label-1 recall";
  const f1 = finite(metrics.val_f1);
  const valLoss = finite(metrics.val_loss);
  const trainLoss = finite(metrics.loss);
  const hasValidation = [metrics.val_accuracy, metrics.val_auc, metrics.val_pr_auc, metrics.val_balanced_accuracy, metrics.val_precision, metrics.val_loss, metrics.val_recall, metrics.val_f1].some(
    (v) => typeof v === "number",
  );
  const parentId = m.improve?.parent_run_id;
  const parent = parentId ? library.find((item) => item.training_run_id === parentId || item.model_id === parentId) : undefined;
  const change = variantLabel(m.improve?.variant_key);
  const monitor = m.setup?.selection_monitor;
  const split = finite(m.setup?.val_split);
  const method = typeof m.setup?.validation_method === "string" ? m.setup.validation_method : null;
  const config = [
    stocks(m.symbols),
    m.timeframe ? TIMEFRAME[m.timeframe] ?? m.timeframe : null,
    labelingTag(m.take_profit_fraction, m.stop_loss_fraction, m.horizon_bars),
    architectureName(m.setup?.architecture),
    m.image_dimension ? `${m.image_dimension} px` : null,
    finite(metrics.epochs_trained) != null ? `${finite(metrics.epochs_trained)} epochs` : null,
    split != null || method ? [split != null ? `${fmtPct(split, 0)} held out` : null, method].filter(Boolean).join(" ") : null,
    monitor ? `saved on ${MONITOR_NAME[monitor] ?? monitor}` : null,
  ].filter(Boolean);
  const recorded = (value: number) => (unitInterval(value) != null ? fmtPct(value, 1) : fmtNum(value, 3));
  const numbers: [string, string][] = [];
  if (precision != null) numbers.push([precisionLabel, recorded(precision)]);
  if (prAuc != null) numbers.push([prLabel, fmtNum(prAuc, 3)]);
  if (valRecall != null) numbers.push(["Validation recall", recorded(valRecall)]);
  if (labelRecall != null && (valRecall == null || Math.abs(valRecall - labelRecall) > 1e-6)) {
    numbers.push([labelRecallName, recorded(labelRecall)]);
  }
  if (f1 != null) numbers.push(["Validation F1", recorded(f1)]);
  if (valLoss != null) numbers.push(["Validation loss", fmtNum(valLoss, 3)]);
  if (trainLoss != null) numbers.push(["Training loss", fmtNum(trainLoss, 3)]);

  return (
    <article className={cx(workspaceSurface, "flex h-full flex-col p-4")}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[13px] text-[#FAFAFA]/55">Trainer</p>
        {m.lifecycle === "kept" ? (
          <span className="shrink-0 text-[13px] text-[#FAFAFA]/80">Kept{m.improve?.preferred ? " · preferred" : ""}</span>
        ) : m.lifecycle === "candidate" ? (
          <span className="shrink-0 text-[13px] text-[#FCD34D]">Undecided</span>
        ) : null}
      </div>
      <h2 className="mt-1 line-clamp-2 text-[16px] font-medium leading-snug text-[#FAFAFA]" title={title}>
        {opaqueTitle ? "Trainer model" : title}
      </h2>
      <p className="mt-1 text-[13px] leading-relaxed text-[#FAFAFA]/70">{config.length ? config.join(" · ") : "Instrument and configuration were not recorded with this model."}</p>
      {created(m.created_at) ? <p className="mt-1 text-[13px] text-[#FAFAFA]/45">{created(m.created_at)}</p> : null}
      {technical ? <p className="mt-1 font-digits text-[13px] text-[#FAFAFA]/45">{m.training_run_id}</p> : null}

      {parentId ? (
        <div className="mt-3 flex items-start gap-2 text-[13px] leading-snug text-[#FAFAFA]/75" aria-label="Experiment lineage">
          <span className="min-w-0 flex-1 rounded-md border border-[#2E2E2E] bg-[#141414] px-2 py-1" title={technical ? parentId : undefined}>
            {parent ? modelName(parent) : "Original model"}
          </span>
          <ArrowRight className="mt-1.5 h-3.5 w-3.5 shrink-0 text-[#FAFAFA]/55" aria-hidden />
          <span className="min-w-0 flex-1 rounded-md border border-[#2E2E2E] px-2 py-1">{change ?? "Experiment"}</span>
        </div>
      ) : null}

      <div className="mt-3 space-y-3">
        {trainAcc != null && valAcc != null ? (
          <div className="space-y-2">
            <ComparisonMeter label="Training accuracy" value={trainAcc} />
            <ComparisonMeter label="Validation accuracy" value={valAcc} tone="mint" />
            <p className={cx("text-[13px]", gap != null && gap > 0.1 ? "text-[#FCD34D]" : "text-[#FAFAFA]/70")}>
              Train − validation {fmtPct(gap ?? 0, 1)}
            </p>
          </div>
        ) : valAcc != null ? (
          <div className="space-y-2">
            <ComparisonMeter label="Validation accuracy" value={valAcc} tone="mint" />
            <p className="text-[13px] text-[#FAFAFA]/70">Training accuracy was not recorded.</p>
          </div>
        ) : trainAcc != null ? (
          <p className="text-[13px] text-[#FAFAFA]/70">Training accuracy {fmtPct(trainAcc, 1)}. Validation accuracy was not recorded.</p>
        ) : null}

        {auc != null ? (
          <div>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
              <span className="text-[#FAFAFA]/70">{aucLabel}</span>
              <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtNum(auc, 3)}</span>
            </div>
            <ReferenceScale value={auc} referenceLabel="Chance 0.5" referenceTitle="A ranking with no information scores 0.5" />
          </div>
        ) : null}

        {balanced != null ? (
          <div>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
              <span className="text-[#FAFAFA]/70">{balancedLabel}</span>
              <span className="font-digits tabular-nums text-[#FAFAFA]">{fmtPct(balanced, 1)}</span>
            </div>
            <ReferenceScale value={balanced} referenceLabel="Chance 0.5" referenceTitle="Balanced accuracy of a chance classifier is 0.5" />
          </div>
        ) : null}

        {numbers.length ? (
          <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">
            {numbers.map(([label, value], index) => (
              <span key={label}>
                {index ? " · " : null}
                {label} <span className="font-digits tabular-nums text-[#FAFAFA]">{value}</span>
              </span>
            ))}
          </p>
        ) : null}

        {gap != null && gap > 0.1 ? (
          <WarningNote>Training accuracy exceeds validation by {fmtPct(gap, 1)}.</WarningNote>
        ) : null}
        {!hasValidation ? <WarningNote>No validation metrics were recorded for this model.</WarningNote> : null}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
        <Link to={train(m.training_run_id!)} className={fieldSubtle}>
          Inspect
        </Link>
        <button
          type="button"
          onClick={() => onPick(m.training_run_id!)}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#FAFAFA] px-3 text-[13px] font-medium text-[#08090b] transition hover:bg-white"
        >
          {cta} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------- evidence

export function NoiseStrip({
  ws,
  seed,
  cost,
  launching,
  blocked,
  onConfigure,
  pilot = false,
}: {
  ws: ImproveSession;
  seed: Variant | null;
  cost: Record<string, unknown> | null;
  launching: boolean;
  blocked: boolean;
  onConfigure: (v: Variant) => void;
  pilot?: boolean;
}) {
  const n = ws.noise;
  return (
    <div className={cx("flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3", pilot ? "border border-[#2E2E2E] bg-[#141414]" : "border border-white/[0.08] bg-white/[0.02]")} data-help="improve-noise">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex gap-1" aria-hidden>
          {Array.from({ length: Math.max(n.required, n.baseline_runs) }, (_, i) => (
            <span key={i} className={cx("h-2 w-5 rounded-full", i < n.baseline_runs ? "bg-white/70" : "bg-white/[0.1]")} />
          ))}
        </div>
        <p className="min-w-0 text-[13px] text-white/70">
          {n.sufficient ? (
            <>
              Seed evidence complete: {n.baseline_runs} runs of the original settings (ROC-AUC spread {fmtNum(n.seed_sd, 3)}).
            </>
          ) : (
            <>
              Seed evidence: {n.baseline_runs} of {n.required} runs of the original settings. Until there are {n.required}, no experiment can be called clearly better or worse.
            </>
          )}
        </p>
      </div>
      {seed?.available && !n.sufficient ? (
        <button type="button" className={btnSm} disabled={launching || blocked} onClick={() => onConfigure(seed)}>
          <Play className="h-3.5 w-3.5" aria-hidden /> Add seed run {cost ? <RunCost tool="trainer" params={cost} /> : null}
        </button>
      ) : null}
    </div>
  );
}

const TONE: Record<string, string> = {
  good: "border-emerald-300/30 bg-emerald-300/[0.06] text-emerald-200",
  bad: "border-red-300/30 bg-red-300/[0.05] text-red-200",
  neutral: "border-white/20 text-white/75",
  muted: "border-white/10 text-white/50",
};

export function VerdictBadge({ e, label, tone }: { e?: Pick<ImproveExperiment, "verdict">; label?: string; tone?: string }) {
  const c = e ? VERDICT_COPY[e.verdict.verdict] ?? VERDICT_COPY.pending : null;
  return <span className={cx("inline-flex shrink-0 rounded-full border px-2.5 py-0.5 text-[12px]", TONE[tone ?? c?.tone ?? "muted"])}>{label ?? c?.label}</span>;
}

export const delta = (d: number | null | undefined, digits: number, higherBetter: boolean) => {
  if (d == null || Math.abs(d) < 10 ** -digits) return null;
  const good = higherBetter ? d > 0 : d < 0;
  return (
    <span className={cx("ml-1 text-[11px]", good ? "text-emerald-300/80" : "text-red-300/80")}>
      {d > 0 ? "+" : ""}
      {d.toFixed(digits)}
    </span>
  );
};

export function RestoreButton({ runId, onDone }: { runId: string; onDone: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!confirm)
    return (
      <button type="button" className={btnSm} onClick={() => setConfirm(true)}>
        <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Restore
      </button>
    );
  return (
    <span className="flex flex-wrap items-center gap-2 text-[12.5px] text-white/65">
      Back to awaiting decision?
      <button
        type="button"
        className={btnSm}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await improveApi.decide(runId, "restore");
            onDone();
          } finally {
            setBusy(false);
            setConfirm(false);
          }
        }}
      >
        Confirm
      </button>
      <button type="button" className={btnSm} onClick={() => setConfirm(false)}>
        Cancel
      </button>
    </span>
  );
}

// ---------------------------------------------------------------- advanced

export function ResultsTable({ ws }: { ws: ImproveSession }) {
  const { train } = useImproveNav();
  const done = ws.experiments.filter((e) => e.metrics && e.group !== "failed");
  const a = ws.anchor.metrics;
  return (
    <section data-help="improve-results">
      <p className="text-[14px] font-medium text-white">All results against the original (validation)</p>
      <p className="mt-0.5 text-[12.5px] text-white/45">Same validation charts for every controlled row. Differences are always relative to the original model.</p>
      {!done.length ? (
        <p className="mt-3 text-[13px] text-white/45">No completed experiments yet.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[980px] text-[13px]">
            <thead>
              <tr className="border-b border-white/[0.08] text-left text-[12px] text-white/45">
                <th className="py-2 pr-3 font-normal">Model</th>
                <th className="py-2 pr-3 font-normal">Verdict</th>
                <th className="py-2 pr-3 text-right font-normal">ROC-AUC</th>
                <th className="py-2 pr-3 text-right font-normal">PR-AUC</th>
                <th className="py-2 pr-3 text-right font-normal">Bal. acc.</th>
                <th className="py-2 pr-3 text-right font-normal">Log loss</th>
                <th className="py-2 pr-3 text-right font-normal">Val loss</th>
                <th className="py-2 pr-3 text-right font-normal">Train − val</th>
                <th className="py-2 pr-3 text-right font-normal">Saved epoch</th>
                <th className="py-2 text-right font-normal">Parameters</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-white/[0.05] align-top">
                <td className="py-2.5 pr-3">
                  <p className="text-[13px] text-white/85">Original</p>
                  <p className="font-digits text-[11.5px] text-white/35">{ws.anchor.run_id}</p>
                </td>
                <td className="py-2.5 pr-3 text-[12px] text-white/45">baseline</td>
                <Cells m={a} />
              </tr>
              {done.map((e) => (
                <tr key={e.run_id} className={cx("border-b border-white/[0.05] align-top", e.lifecycle === "archived" && "opacity-55")}>
                  <td className="max-w-[300px] py-2.5 pr-3">
                    <Link className="text-white/85 hover:underline" to={train(e.run_id)}>
                      {experimentTitle(e, VARIANT_COPY)}
                    </Link>
                    <p className="truncate text-[11.5px] text-white/40">{changeLines(e).join("; ") || "—"}</p>
                    <p className="font-digits text-[11px] text-white/30">{e.run_id}</p>
                  </td>
                  <td className="py-2.5 pr-3">
                    <VerdictBadge e={e} />
                  </td>
                  <Cells m={e.metrics} d={e.deltas} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Cells({ m, d }: { m: ImproveSession["anchor"]["metrics"]; d?: ImproveExperiment["deltas"] }) {
  const cell = "py-2.5 pr-3 text-right font-digits tabular-nums text-white/80";
  return (
    <>
      <td className={cell}>{fmtNum(m?.roc_auc, 3)}{delta(d?.roc_auc, 3, true)}</td>
      <td className={cell}>{fmtNum(m?.pr_auc, 3)}{delta(d?.pr_auc, 3, true)}</td>
      <td className={cell}>{fmtNum(m?.balanced_accuracy, 3)}{delta(d?.balanced_accuracy, 3, true)}</td>
      <td className={cell}>{fmtNum(m?.log_loss, 3)}{delta(d?.log_loss, 3, false)}</td>
      <td className={cell}>{fmtNum(m?.val_loss, 3)}{delta(d?.val_loss, 3, false)}</td>
      <td className={cell}>{m?.train_val_gap == null ? MISSING : fmtPct(m.train_val_gap, 1)}</td>
      <td className={cell}>{m?.saved_epoch ?? MISSING} / {m?.epochs_trained ?? MISSING}</td>
      <td className="py-2.5 text-right font-digits tabular-nums text-white/70">{fmtInt(m?.parameters)}</td>
    </>
  );
}
