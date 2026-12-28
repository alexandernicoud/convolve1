import { Compass, Database, FolderPlus, Layers, Plus, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { reviewApi, type GuidedPlanTemplateId } from "@/lib/api";
import { GUIDED_PLAN_TEMPLATES } from "@/features/research/laboratory";
import { ResearchArtifactPicker } from "@/features/research/ResearchArtifactPicker";
import type { ResearchDatasetChoice, ResearchModelChoice } from "@/features/research/artifactIdentity";
import { btnSm, cx, surface } from "./primitives";

export type ExperimentCreationMode = "guided" | "independent";

const TEMPLATE_LABELS: Partial<Record<GuidedPlanTemplateId, string>> = {
  new_model: "Develop a new model",
  existing_dataset: "Begin with an existing dataset",
  existing_model: "Investigate an existing model",
};

/**
 * Balanced full-width creation panel rendered above the workspace collection.
 * Keeps ResearchArtifactPicker as the single modal (no nested dialogs) and
 * eliminates the empty whitespace caused by placing a tall form in a flex header.
 */
export function ExperimentCreatePanel({
  open,
  onClose,
  onCreated,
  parentId,
  parentName,
  initialMode,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: string) => void | Promise<void>;
  parentId?: string | null;
  parentName?: string | null;
  initialMode?: ExperimentCreationMode;
}) {
  const defaultMode: ExperimentCreationMode = initialMode ?? (parentId ? "independent" : "guided");
  const [mode, setMode] = useState<ExperimentCreationMode>(defaultMode);
  const [templateId, setTemplateId] = useState<GuidedPlanTemplateId>("new_model");
  const [name, setName] = useState("");
  const [objective, setObjective] = useState("");
  const [description, setDescription] = useState("");
  const [pickedDataset, setPickedDataset] = useState<ResearchDatasetChoice | null>(null);
  const [pickedModel, setPickedModel] = useState<ResearchModelChoice | null>(null);
  const [pickerOpen, setPickerOpen] = useState<"dataset" | "model" | null>(null);
  const datasetTriggerRef = useRef<HTMLButtonElement>(null);
  const modelTriggerRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode ?? (parentId ? "independent" : "guided"));
    setError(null);
    const id = window.requestAnimationFrame(() => nameInputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open, initialMode, parentId]);

  const reset = () => {
    setName("");
    setObjective("");
    setDescription("");
    setPickedDataset(null);
    setPickedModel(null);
    setTemplateId("new_model");
    setMode(initialMode ?? (parentId ? "independent" : "guided"));
    setPickerOpen(null);
    setError(null);
  };

  const handleCancel = () => {
    reset();
    onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const cleanObjective = objective.trim() || undefined;
      const cleanDesc = description.trim() || cleanObjective || undefined;

      const initialMembers: { kind: "model" | "dataset" | "run"; asset_id: string }[] = [];
      let activeDatasetId: string | undefined;
      let activeModelId: string | undefined;

      if (mode === "guided") {
        if (templateId === "existing_dataset" && pickedDataset) {
          activeDatasetId = pickedDataset.datasetId || pickedDataset.generatorRunId || pickedDataset.overviewId;
          const orgId = pickedDataset.orgIds[0] || activeDatasetId;
          if (orgId) initialMembers.push({ kind: "dataset", asset_id: orgId });
        }
        if (templateId === "existing_model" && pickedModel) {
          activeModelId = pickedModel.modelId;
          initialMembers.push({ kind: "model", asset_id: pickedModel.modelId });
        }
      }

      const row = await reviewApi.createExperiment({
        name: name.trim() || (parentId ? "Untitled folder" : "Untitled experiment"),
        description: cleanDesc,
        parent_id: parentId || undefined,
        guided_plan:
          mode === "guided"
            ? {
                template_id: templateId,
                objective: cleanObjective ?? null,
                active_dataset_id: activeDatasetId ?? null,
                active_model_id: activeModelId ?? null,
              }
            : undefined,
        initial_members: initialMembers.length ? initialMembers : undefined,
      });

      reset();
      onClose();
      await onCreated(row.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create experiment");
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <>
      <form
        onSubmit={(e) => void submit(e)}
        aria-label={parentId ? "Create subfolder" : "Create experiment"}
        className={cx(surface, "w-full border border-[#2E2E2E] bg-[#0D0D0D] px-5 py-4")}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#2E2E2E] pb-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight text-[#FAFAFA]">
              {parentId
                ? parentName
                  ? `New subfolder in ${parentName}`
                  : "New subfolder"
                : "Create experiment"}
            </h2>
            <p className="mt-0.5 text-[12px] text-[#FAFAFA]/55">
              {parentId
                ? "Nested folder inside this experiment hierarchy. Membership links artifacts without copying files."
                : "All runs launched from this experiment will automatically record here."}
            </p>
          </div>
          <button
            type="button"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#FAFAFA]/55 transition hover:bg-white/[0.06] hover:text-[#FAFAFA]"
            aria-label="Cancel experiment creation"
            onClick={handleCancel}
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left column: Mode + Identity */}
          <div className="space-y-4 lg:col-span-6">
            <div className="space-y-1.5">
              <span className="text-[12px] font-medium text-[#FAFAFA]/60">Research structure</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Experiment mode">
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "guided"}
                  onClick={() => setMode("guided")}
                  className={cx(
                    "rounded-xl border px-3.5 py-3 text-left transition",
                    mode === "guided"
                      ? "border-[#A6ECC8]/60 bg-[#A6ECC8]/[0.07]"
                      : "border-[#2E2E2E] bg-[#141414]/60 hover:border-white/25",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#FAFAFA]">
                      <Compass className="h-3.5 w-3.5 text-[#A6ECC8]" aria-hidden />
                      Guided research
                    </span>
                    <span className="rounded-full bg-[#A6ECC8]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#A6ECC8]">
                      Recommended
                    </span>
                  </div>
                  <p className="mt-1 text-[11.5px] leading-snug text-[#FAFAFA]/60">
                    Structured research plan with evidence-based progress and recommended next actions.
                  </p>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "independent"}
                  onClick={() => setMode("independent")}
                  className={cx(
                    "rounded-xl border px-3.5 py-3 text-left transition",
                    mode === "independent"
                      ? "border-[#FAFAFA]/55 bg-white/[0.05]"
                      : "border-[#2E2E2E] bg-[#141414]/60 hover:border-white/25",
                  )}
                >
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#FAFAFA]">
                    <Layers className="h-3.5 w-3.5 text-[#FAFAFA]/65" aria-hidden />
                    Independent research
                  </span>
                  <p className="mt-1 text-[11.5px] leading-snug text-[#FAFAFA]/60">
                    Flexible workspace whose organisation and progression are controlled by you.
                  </p>
                </button>
              </div>
            </div>

            <label className="block space-y-1.5">
              <span className="text-[12.5px] text-[#FAFAFA]/65">
                {parentId ? "Subfolder name" : "Experiment name"}
              </span>
              <input
                ref={nameInputRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={parentId ? "e.g. Checkpoint methodology" : "e.g. NVDA visual pattern baseline"}
                className="h-10 w-full rounded-lg border border-[#2E2E2E] bg-[#050505] px-3 text-[13.5px] text-[#FAFAFA] placeholder:text-[#FAFAFA]/30 focus:border-white/35 focus:outline-none"
              />
            </label>

            {mode === "guided" ? (
              <label className="block space-y-1.5">
                <span className="text-[12.5px] text-[#FAFAFA]/65">Research objective (optional)</span>
                <textarea
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  rows={2}
                  placeholder="e.g. Investigate whether visual AI identifies repeatable setups in NVDA across 2024–2026."
                  className="w-full rounded-lg border border-[#2E2E2E] bg-[#050505] px-3 py-2 text-[13px] text-[#FAFAFA] placeholder:text-[#FAFAFA]/30 focus:border-white/35 focus:outline-none"
                />
              </label>
            ) : (
              <label className="block space-y-1.5">
                <span className="text-[12.5px] text-[#FAFAFA]/65">Research objective or note (optional)</span>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  placeholder="Optional scope note for this workspace"
                  className="w-full rounded-lg border border-[#2E2E2E] bg-[#050505] px-3 py-2 text-[13px] text-[#FAFAFA] placeholder:text-[#FAFAFA]/30 focus:border-white/35 focus:outline-none"
                />
              </label>
            )}
          </div>

          {/* Right column: Starting template & artifact selection (or Independent workspace overview) */}
          <div className="space-y-3 lg:col-span-6">
            {mode === "guided" ? (
              <>
                <div className="space-y-1.5">
                  <span className="text-[12px] font-medium text-[#FAFAFA]/60">Starting template</span>
                  <div className="grid grid-cols-1 gap-2">
                    {GUIDED_PLAN_TEMPLATES.map((tpl) => {
                      const active = templateId === tpl.id;
                      const displayTitle = TEMPLATE_LABELS[tpl.id] ?? tpl.title;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => setTemplateId(tpl.id)}
                          className={cx(
                            "rounded-xl border px-3.5 py-2.5 text-left transition",
                            active
                              ? "border-[#A6ECC8]/50 bg-[#A6ECC8]/[0.06]"
                              : "border-[#2E2E2E] bg-[#141414]/70 hover:border-white/25",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-medium text-[#FAFAFA]">{displayTitle}</span>
                            <span className="text-[11px] text-[#FAFAFA]/45">{tpl.tagline}</span>
                          </div>
                          <p className="mt-0.5 text-[11.5px] leading-snug text-[#FAFAFA]/55">{tpl.summary}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {templateId === "existing_dataset" ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-[12px] font-medium text-[#FAFAFA]/85">Starting training dataset</p>
                      <p className="truncate text-[11.5px] text-[#FAFAFA]/55">
                        {pickedDataset
                          ? `${pickedDataset.title}${pickedDataset.subtitle ? ` · ${pickedDataset.subtitle}` : ""}`
                          : "Optional — choose a training dataset now or inside the experiment."}
                      </p>
                    </div>
                    <button
                      ref={datasetTriggerRef}
                      type="button"
                      className={btnSm}
                      onClick={() => setPickerOpen("dataset")}
                    >
                      <Database className="h-3.5 w-3.5" aria-hidden />
                      {pickedDataset ? "Change dataset" : "Choose dataset"}
                    </button>
                  </div>
                ) : null}

                {templateId === "existing_model" ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-[12px] font-medium text-[#FAFAFA]/85">Starting model</p>
                      <p className="truncate text-[11.5px] text-[#FAFAFA]/55">
                        {pickedModel
                          ? `${pickedModel.title}${pickedModel.subtitle ? ` · ${pickedModel.subtitle}` : ""}`
                          : "Optional — choose an existing model now or inside the experiment."}
                      </p>
                    </div>
                    <button
                      ref={modelTriggerRef}
                      type="button"
                      className={btnSm}
                      onClick={() => setPickerOpen("model")}
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden />
                      {pickedModel ? "Change model" : "Choose model"}
                    </button>
                  </div>
                ) : null}
              </>
            ) : (
              <div className="flex h-full flex-col justify-between rounded-xl border border-[#2E2E2E] bg-[#141414]/60 p-4">
                <div className="space-y-2">
                  <p className="text-[13px] font-medium text-[#FAFAFA]">Independent workspace</p>
                  <p className="text-[12.5px] leading-relaxed text-[#FAFAFA]/60">
                    Use any instrument in any order. Runs started from this folder automatically belong to it, and you can link existing datasets, models, runs, or nested subfolders without copying files.
                  </p>
                  <p className="text-[12px] text-[#FAFAFA]/45">
                    You can attach a guided research plan later from inside the experiment if needed.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {error ? <p className="mt-3 text-[13px] text-[#FCA5A5]">{error}</p> : null}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#2E2E2E] pt-3">
          <p className="text-[11.5px] text-[#FAFAFA]/45">
            Creates the workspace only — does not launch computations or spend credits.
          </p>
          <div className="flex items-center gap-2">
            <button type="button" className={btnSm} onClick={handleCancel}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#FAFAFA] px-4 text-[13.5px] font-semibold text-[#050505] transition hover:bg-white/90 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" aria-hidden />
              {busy
                ? "Creating…"
                : parentId
                  ? "Create subfolder"
                  : mode === "guided"
                    ? "Create guided experiment"
                    : "Create experiment"}
            </button>
          </div>
        </div>
      </form>

      <ResearchArtifactPicker
        open={pickerOpen === "dataset"}
        onOpenChange={(v) => !v && setPickerOpen(null)}
        category="dataset"
        datasetIntent="training"
        title="Select starting training dataset"
        description="Choose a training dataset you own. Files are linked without copying, and independent test sets remain reserved for Backtester."
        selectedKey={pickedDataset?.key ?? null}
        returnFocusRef={datasetTriggerRef}
        onSelect={(item) => {
          if (item.category === "dataset") setPickedDataset(item);
          setPickerOpen(null);
        }}
      />
      <ResearchArtifactPicker
        open={pickerOpen === "model"}
        onOpenChange={(v) => !v && setPickerOpen(null)}
        category="model"
        title="Select starting model"
        description="Choose an existing registered model to inspect and evaluate without retraining."
        selectedKey={pickedModel?.key ?? null}
        returnFocusRef={modelTriggerRef}
        onSelect={(item) => {
          if (item.category === "model") setPickedModel(item);
          setPickerOpen(null);
        }}
      />
    </>
  );
}

export function NewExperimentButton({
  onClick,
  onCreated,
  parentId,
  label = "New Experiment",
}: {
  onClick?: () => void;
  onCreated?: (id: string) => void | Promise<void>;
  parentId?: string | null;
  label?: string;
}) {
  const [open, setOpen] = useState(false);

  if (onClick) {
    return (
      <button
        type="button"
        className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#FAFAFA] px-4 text-[13.5px] font-semibold text-[#050505] transition hover:bg-white/90"
        onClick={onClick}
      >
        <FolderPlus className="h-4 w-4" aria-hidden />
        {label}
      </button>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#FAFAFA] px-4 text-[13.5px] font-semibold text-[#050505] transition hover:bg-white/90"
        onClick={() => setOpen(true)}
      >
        <FolderPlus className="h-4 w-4" aria-hidden />
        {label}
      </button>
    );
  }

  return (
    <ExperimentCreatePanel
      open={open}
      parentId={parentId}
      onClose={() => setOpen(false)}
      onCreated={(id) => onCreated?.(id)}
    />
  );
}
