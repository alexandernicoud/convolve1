/**
 * T0-C3B — Guided Experiment UI:
 *  - GuidedResearchOverviewCard (main left-area objective, active subject, dominant primary CTA)
 *  - GuidedWorkflowSidebar (compact right-side 5-stage vertical workflow overview + mobile collapse)
 *  - AttachGuidedPlanDialog (explicit opt-in for existing independent experiments)
 */
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  Circle,
  Compass,
  Database,
  Loader2,
  Pencil,
  RotateCcw,
  SkipForward,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { GuidedPlanTemplateId, GuidedStageId } from "@/lib/api";
import {
  GUIDED_PLAN_TEMPLATES,
  type GuidedAction,
  type GuidedStageResolution,
  type GuidedStageStatus,
  type ResolvedGuidedPlan,
} from "@/features/research/laboratory";
import { ResearchArtifactPicker } from "@/features/research/ResearchArtifactPicker";
import type { ResearchDatasetChoice, ResearchModelChoice } from "@/features/research/artifactIdentity";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { workspaceSurface } from "@/features/workspace";
import { btnSm, cx } from "../components/primitives";

function statusLabel(status: GuidedStageStatus): string {
  switch (status) {
    case "completed":
      return "Completed";
    case "in_progress":
      return "In progress";
    case "ready":
      return "Ready";
    case "needs_attention":
      return "Needs attention";
    case "optional":
      return "Optional";
    case "skipped":
      return "Skipped";
    default:
      return "Not started";
  }
}

function StageStatusGlyph({ stage }: { stage: GuidedStageResolution }) {
  if (stage.status === "completed") {
    return (
      <span
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#A6ECC8]/40 bg-[#A6ECC8]/15 text-[#A6ECC8]"
        aria-label="Completed"
      >
        <Check className="h-3 w-3" />
      </span>
    );
  }
  if (stage.status === "in_progress") {
    return (
      <span
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#A6ECC8]/50 bg-[#A6ECC8]/15 text-[#A6ECC8]"
        aria-label="In progress"
      >
        <Loader2 className="h-3 w-3 animate-spin" />
      </span>
    );
  }
  if (stage.status === "needs_attention") {
    return (
      <span
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#FCD34D]/50 bg-[#FCD34D]/10 text-[#FCD34D]"
        aria-label="Needs attention"
      >
        <AlertTriangle className="h-3 w-3" />
      </span>
    );
  }
  if (stage.isCurrent) {
    return (
      <span
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#A6ECC8] bg-[#A6ECC8]/15 font-digits text-[11px] font-semibold text-[#A6ECC8]"
        aria-label="Current stage"
      >
        {stage.order}
      </span>
    );
  }
  if (stage.status === "skipped") {
    return (
      <span
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/35"
        aria-label="Skipped"
      >
        <SkipForward className="h-2.5 w-2.5" />
      </span>
    );
  }
  return (
    <span
      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414] font-digits text-[11px] text-[#FAFAFA]/45"
      aria-label={statusLabel(stage.status)}
    >
      {stage.status === "optional" ? <Circle className="h-2.5 w-2.5" /> : stage.order}
    </span>
  );
}

function ActionTrigger({
  action,
  dest,
  onCommand,
  variant = "secondary",
}: {
  action: GuidedAction;
  dest: (path: string) => string;
  onCommand: (cmd: NonNullable<GuidedAction["command"]>) => void;
  variant?: "primary" | "secondary" | "inline";
}) {
  const cls =
    variant === "primary"
      ? "inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#FAFAFA] px-4 text-[13px] font-semibold text-[#050505] transition hover:bg-white/90"
      : variant === "inline"
        ? "inline-flex items-center gap-1 rounded-full border border-[#A6ECC8]/45 bg-[#A6ECC8]/10 px-3 py-1 text-[12px] font-medium text-[#A6ECC8] transition hover:bg-[#A6ECC8]/15"
        : btnSm;

  if (action.command) {
    return (
      <button type="button" className={cls} onClick={() => onCommand(action.command!)}>
        {action.label}
        {variant !== "secondary" ? <ArrowRight className="h-3.5 w-3.5" aria-hidden /> : null}
      </button>
    );
  }
  return (
    <Link to={dest(action.href)} className={cls}>
      {action.label}
      {variant !== "secondary" ? <ArrowRight className="h-3.5 w-3.5" aria-hidden /> : null}
    </Link>
  );
}

/** Main left-area guided header: objective, active subject chips, single dominant CTA. */
export function GuidedResearchOverviewCard({
  resolved,
  dest,
  onCommand,
  onSaveObjective,
  compact = false,
}: {
  resolved: ResolvedGuidedPlan;
  dest: (path: string) => string;
  onCommand: (cmd: NonNullable<GuidedAction["command"]>) => void;
  onSaveObjective: (next: string | null) => Promise<void>;
  compact?: boolean;
}) {
  const [editingObj, setEditingObj] = useState(false);
  const [objDraft, setObjDraft] = useState(resolved.plan.objective ?? "");
  const [saving, setSaving] = useState(false);

  const saveObj = async () => {
    setSaving(true);
    try {
      await onSaveObjective(objDraft.trim() || null);
      setEditingObj(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className={cx(workspaceSurface, compact ? "space-y-3 p-4" : "space-y-4 p-4 sm:p-5")}
      aria-label="Guided research focus"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#FAFAFA]/50">
            <span className="inline-flex items-center gap-1 font-medium text-[#A6ECC8]">
              <Compass className="h-3.5 w-3.5" aria-hidden />
              Guided plan
            </span>
            <span>·</span>
            <span>{resolved.template.title}</span>
            {resolved.currentStage ? (
              <>
                <span>·</span>
                <span className="text-[#FAFAFA]/75">
                  Stage {resolved.currentStage.order}: {resolved.currentStage.title}
                </span>
              </>
            ) : null}
          </div>

          {!editingObj ? (
            <div className="flex items-start gap-2">
              <p className="text-[14px] leading-snug text-[#FAFAFA]/90">
                {resolved.plan.objective || "Add a brief research objective to anchor your experiment iterations."}
              </p>
              <button
                type="button"
                onClick={() => {
                  setObjDraft(resolved.plan.objective ?? "");
                  setEditingObj(true);
                }}
                className="mt-0.5 shrink-0 rounded p-1 text-[#FAFAFA]/40 hover:bg-white/[0.05] hover:text-[#FAFAFA]"
                aria-label="Edit research objective"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="mt-1 space-y-2">
              <textarea
                value={objDraft}
                onChange={(e) => setObjDraft(e.target.value)}
                rows={2}
                placeholder="Describe what you are investigating in this experiment…"
                className="w-full rounded-lg border border-white/15 bg-black px-3 py-2 text-[13px] text-white placeholder:text-white/30 focus:border-white/35 focus:outline-none"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveObj()}
                  className="rounded-full bg-[#FAFAFA] px-3 py-1 text-[12px] font-semibold text-[#050505] disabled:opacity-50"
                >
                  {saving ? "Saving…" : "Save objective"}
                </button>
                <button type="button" className={btnSm} onClick={() => setEditingObj(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Active research subjects (explicit picker controls — never silently guessing!) */}
      <div className="flex flex-wrap items-center gap-2 border-t border-[#262626] pt-3 text-[12px]">
        <button
          type="button"
          onClick={() => onCommand("pick_dataset")}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2E2E2E] bg-[#141414] px-2.5 py-1.5 text-left transition hover:border-white/25"
        >
          <Database className="h-3.5 w-3.5 shrink-0 text-[#FAFAFA]/50" />
          <span className="text-[#FAFAFA]/45">Dataset:</span>
          <span className="max-w-[180px] truncate font-medium text-[#FAFAFA]">
            {resolved.activeDataset
              ? resolved.activeDataset.title
              : resolved.ambiguousDatasets
                ? "Select dataset…"
                : "None selected"}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onCommand("pick_model")}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2E2E2E] bg-[#141414] px-2.5 py-1.5 text-left transition hover:border-white/25"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#FAFAFA]/50" />
          <span className="text-[#FAFAFA]/45">Active model:</span>
          <span className="max-w-[180px] truncate font-medium text-[#FAFAFA]">
            {resolved.activeModel
              ? resolved.activeModel.title
              : resolved.ambiguousModels
                ? "Select model…"
                : "None yet"}
          </span>
        </button>
      </div>

      {/* Single dominant Primary CTA + concise secondary alternatives */}
      <div className="flex flex-wrap items-center gap-2">
        <ActionTrigger action={resolved.primaryCta} dest={dest} onCommand={onCommand} variant="primary" />
        {resolved.secondaryCtas.map((a) => (
          <ActionTrigger key={a.id} action={a} dest={dest} onCommand={onCommand} variant="secondary" />
        ))}
      </div>

      {resolved.currentStage?.evidence?.missing ? (
        <p className="text-[12px] leading-snug text-[#FAFAFA]/70">
          <span className="font-medium text-[#FAFAFA]/85">Still required: </span>
          {resolved.currentStage.evidence.missing}
        </p>
      ) : null}

      {resolved.primaryCta.note ? (
        <p className="text-[12px] leading-snug text-[#FAFAFA]/50">{resolved.primaryCta.note}</p>
      ) : null}

      {resolved.completionBoundaryNote ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#262626] bg-[#111111] px-3 py-2 text-[11.5px] text-[#FAFAFA]/60">
          <p className="flex-1 leading-snug">{resolved.completionBoundaryNote}</p>
          {resolved.manualDeployHref ? (
            <Link to={dest(resolved.manualDeployHref)} className="shrink-0 text-[#FAFAFA]/70 underline-offset-2 hover:text-[#FAFAFA] hover:underline">
              Manual Deploy config
            </Link>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** Right-side vertical 5-stage workflow overview (collapsible on < xl viewports). */
export function GuidedWorkflowSidebar({
  resolved,
  dest,
  onCommand,
  onToggleSkip,
  onLeaveGuided,
}: {
  resolved: ResolvedGuidedPlan;
  dest: (path: string) => string;
  onCommand: (cmd: NonNullable<GuidedAction["command"]>) => void;
  onToggleSkip: (stageId: GuidedStageId, skip: boolean) => Promise<void>;
  onLeaveGuided: () => Promise<void>;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [busyStage, setBusyStage] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  const completedCount = resolved.stages.filter((s) => s.status === "completed").length;

  const renderStages = () => (
    <ol className="space-y-2" aria-label="Guided research stages">
      {resolved.stages.map((stage) => {
        const isSkipped = stage.status === "skipped";
        const isFutureLocked = stage.status === "not_started";
        return (
          <li
            key={stage.id}
            className={cx(
              "rounded-lg border px-3 py-2.5 transition",
              stage.isCurrent
                ? "border-[#A6ECC8]/50 bg-[#A6ECC8]/[0.05]"
                : stage.status === "needs_attention"
                  ? "border-[#FCD34D]/35 bg-[#FCD34D]/[0.04]"
                  : "border-[#242424] bg-[#0D0D0D]",
              isFutureLocked && "opacity-70",
            )}
          >
            <div className="flex items-start gap-2.5">
              <StageStatusGlyph stage={stage} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={cx(
                      "text-[13px] font-medium",
                      stage.isCurrent ? "text-[#FAFAFA]" : isFutureLocked ? "text-[#FAFAFA]/60" : "text-[#FAFAFA]/90",
                    )}
                  >
                    {stage.title}
                  </span>
                  <span
                    className={cx(
                      "text-[11px]",
                      stage.status === "completed"
                        ? "text-[#A6ECC8]/80"
                        : stage.status === "needs_attention"
                          ? "text-[#FCD34D]"
                          : stage.isCurrent
                            ? "text-[#A6ECC8]"
                            : "text-[#FAFAFA]/40",
                    )}
                  >
                    {statusLabel(stage.status)}
                  </span>
                </div>

                <p className="mt-0.5 text-[11.5px] leading-snug text-[#FAFAFA]/50">{stage.description}</p>

                {stage.evidence ? (
                  <div className="mt-1.5 space-y-1 border-t border-white/[0.06] pt-1.5 text-[11.5px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="font-medium text-[#FAFAFA]/80">{stage.evidence.summary}</p>
                      {stage.evidence.outcome ? (
                        <span
                          className={cx(
                            "rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                            stage.evidence.outcome === "improvement_demonstrated"
                              ? "border-[#A6ECC8]/40 bg-[#A6ECC8]/10 text-[#A6ECC8]"
                              : stage.evidence.outcome === "no_improvement"
                                ? "border-[#FCA5A5]/35 bg-[#FCA5A5]/10 text-[#FCA5A5]"
                                : "border-[#FCD34D]/35 bg-[#FCD34D]/10 text-[#FCD34D]",
                          )}
                        >
                          {stage.evidence.outcome === "improvement_demonstrated"
                            ? "Improvement demonstrated"
                            : stage.evidence.outcome === "no_improvement"
                              ? "No demonstrated improvement"
                              : "Inconclusive"}
                        </span>
                      ) : null}
                    </div>
                    {stage.evidence.facts.length > 0 ? (
                      <p className="text-[#FAFAFA]/50">{stage.evidence.facts.join(" · ")}</p>
                    ) : null}
                    {stage.evidence.missing ? (
                      <p className="text-[11px] leading-snug text-[#FAFAFA]/70">
                        <span className="font-medium text-[#FAFAFA]/80">Missing: </span>
                        {stage.evidence.missing}
                      </p>
                    ) : null}
                    {stage.evidence.warning ? (
                      <p className="text-[11px] leading-snug text-[#FCD34D]/85">{stage.evidence.warning}</p>
                    ) : null}
                  </div>
                ) : null}

                {/* Contextual stage action (future stages without prerequisites are NOT clickable) */}
                {stage.action && !isFutureLocked && !isSkipped ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <ActionTrigger
                      action={stage.action}
                      dest={dest}
                      onCommand={onCommand}
                      variant={stage.isCurrent ? "inline" : "secondary"}
                    />
                  </div>
                ) : null}

                {/* Optional skip / restore controls for Compare & Improve */}
                {stage.skippable ? (
                  <div className="mt-1.5">
                    <button
                      type="button"
                      disabled={busyStage === stage.id}
                      onClick={async () => {
                        setBusyStage(stage.id);
                        try {
                          await onToggleSkip(stage.id, !isSkipped);
                        } finally {
                          setBusyStage(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[11px] text-[#FAFAFA]/40 hover:text-[#FAFAFA]/75"
                    >
                      {isSkipped ? (
                        <>
                          <RotateCcw className="h-3 w-3" /> Restore stage
                        </>
                      ) : (
                        <>
                          <SkipForward className="h-3 w-3" /> Skip for now
                        </>
                      )}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );

  return (
    <aside className={cx(workspaceSurface, "p-3.5 sm:p-4")} aria-label="Research plan">
      {/* Header + mobile toggle */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-[13px] font-semibold text-[#FAFAFA]">Research plan</h2>
          <p className="text-[11.5px] text-[#FAFAFA]/45">
            {completedCount} of {resolved.stages.length} stages with recorded evidence
          </p>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen((v) => !v)}
          aria-expanded={mobileOpen}
          className="inline-flex items-center gap-1 rounded-md border border-[#2E2E2E] px-2 py-1 text-[11.5px] text-[#FAFAFA]/70 xl:hidden"
        >
          {mobileOpen ? "Hide plan" : "Show plan"}
          <ChevronDown className={cx("h-3.5 w-3.5 transition-transform", mobileOpen && "rotate-180")} />
        </button>
      </div>

      <div className={cx("mt-3", mobileOpen ? "block" : "hidden xl:block")}>
        {renderStages()}

        <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#262626] pt-2.5 text-[11.5px]">
          <span className="text-[#FAFAFA]/40">Progress derives from recorded artifacts.</span>
          {!confirmLeave ? (
            <button
              type="button"
              onClick={() => setConfirmLeave(true)}
              className="shrink-0 text-[#FAFAFA]/50 hover:text-[#FAFAFA]"
            >
              Leave guided mode
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={leaving}
                onClick={async () => {
                  setLeaving(true);
                  try {
                    await onLeaveGuided();
                    setConfirmLeave(false);
                  } finally {
                    setLeaving(false);
                  }
                }}
                className="rounded border border-white/25 bg-white/10 px-2 py-0.5 text-[11px] font-medium text-[#FAFAFA]"
              >
                {leaving ? "Leaving…" : "Confirm"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmLeave(false)}
                className="text-[11px] text-[#FAFAFA]/45 hover:text-[#FAFAFA]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
        {confirmLeave ? (
          <p className="mt-1.5 text-[11px] text-[#FAFAFA]/50">
            Leaving guided mode removes only the plan overlay. All datasets, models, evaluations, and saved comparisons stay intact.
          </p>
        ) : null}
      </div>
    </aside>
  );
}

/** Dialog for attaching a guided research plan to an existing independent experiment. */
export function AttachGuidedPlanDialog({
  open,
  onOpenChange,
  experimentId,
  experimentName,
  onAttach,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  experimentId: string;
  experimentName: string;
  onAttach: (args: {
    template_id: GuidedPlanTemplateId;
    objective: string | null;
    active_dataset_id: string | null;
    active_model_id: string | null;
    datasetOrgId: string | null;
  }) => Promise<void>;
}) {
  const [templateId, setTemplateId] = useState<GuidedPlanTemplateId>("new_model");
  const [objective, setObjective] = useState("");
  const [pickedDataset, setPickedDataset] = useState<ResearchDatasetChoice | null>(null);
  const [pickedModel, setPickedModel] = useState<ResearchModelChoice | null>(null);
  const [picker, setPicker] = useState<"dataset" | "model" | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const dsId =
        templateId === "existing_dataset" && pickedDataset
          ? pickedDataset.datasetId || pickedDataset.generatorRunId || pickedDataset.overviewId
          : null;
      const dsOrgId =
        templateId === "existing_dataset" && pickedDataset
          ? pickedDataset.orgIds[0] || dsId
          : null;
      const mdlId = templateId === "existing_model" && pickedModel ? pickedModel.modelId : null;
      await onAttach({
        template_id: templateId,
        objective: objective.trim() || null,
        active_dataset_id: dsId,
        active_model_id: mdlId,
        datasetOrgId: dsOrgId,
      });
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-lg border-[#2E2E2E] bg-[#0D0D0D] text-[#FAFAFA]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold">Attach guided research plan</DialogTitle>
            <DialogDescription className="text-[12.5px] text-[#FAFAFA]/55">
              Add a structured 5-stage plan to <strong className="text-[#FAFAFA]/85">{experimentName}</strong>. Existing research in this folder will be inspected automatically without copying or modifying artifacts.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 pt-1">
            <div className="space-y-1.5">
              {GUIDED_PLAN_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setTemplateId(tpl.id)}
                  className={cx(
                    "w-full rounded-lg border px-3 py-2 text-left transition",
                    templateId === tpl.id
                      ? "border-[#A6ECC8]/50 bg-[#A6ECC8]/[0.07]"
                      : "border-[#262626] bg-[#141414] hover:border-white/25",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-[#FAFAFA]">{tpl.title}</span>
                    <span className="text-[11px] text-[#FAFAFA]/45">{tpl.tagline}</span>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-[#FAFAFA]/55">{tpl.summary}</p>
                </button>
              ))}
            </div>

            {templateId === "existing_dataset" ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[#262626] bg-[#141414] px-3 py-2">
                <span className="truncate text-[12px] text-[#FAFAFA]/75">
                  {pickedDataset ? pickedDataset.title : "Optional starting dataset"}
                </span>
                <button type="button" className={btnSm} onClick={() => setPicker("dataset")}>
                  {pickedDataset ? "Change" : "Choose dataset"}
                </button>
              </div>
            ) : null}

            {templateId === "existing_model" ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[#262626] bg-[#141414] px-3 py-2">
                <span className="truncate text-[12px] text-[#FAFAFA]/75">
                  {pickedModel ? pickedModel.title : "Optional starting model"}
                </span>
                <button type="button" className={btnSm} onClick={() => setPicker("model")}>
                  {pickedModel ? "Change" : "Choose model"}
                </button>
              </div>
            ) : null}

            <label className="block space-y-1">
              <span className="text-[12px] text-[#FAFAFA]/55">Research objective (optional)</span>
              <textarea
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                rows={2}
                placeholder="e.g. Compare CNN architectures on NVDA daily charts."
                className="w-full rounded-lg border border-white/15 bg-black px-3 py-2 text-[13px] text-white placeholder:text-white/30 focus:outline-none"
              />
            </label>

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className={btnSm} onClick={() => onOpenChange(false)}>
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void submit()}
                className="rounded-full bg-[#FAFAFA] px-4 py-1.5 text-[13px] font-semibold text-[#050505] disabled:opacity-50"
              >
                {busy ? "Attaching…" : "Attach plan"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ResearchArtifactPicker
        open={picker === "dataset"}
        onOpenChange={(v) => !v && setPicker(null)}
        category="dataset"
        datasetIntent="training"
        title="Select training dataset for guided plan"
        description="Choose a training dataset you own. Independent test sets remain reserved for Backtester."
        initialExperimentId={experimentId}
        selectedKey={pickedDataset?.key ?? null}
        onSelect={(item) => {
          if (item.category === "dataset") setPickedDataset(item);
          setPicker(null);
        }}
      />
      <ResearchArtifactPicker
        open={picker === "model"}
        onOpenChange={(v) => !v && setPicker(null)}
        category="model"
        title="Select model for guided plan"
        initialExperimentId={experimentId}
        selectedKey={pickedModel?.key ?? null}
        onSelect={(item) => {
          if (item.category === "model") setPickedModel(item);
          setPicker(null);
        }}
      />
    </>
  );
}
