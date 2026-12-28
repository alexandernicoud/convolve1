import type { ReactNode } from "react";
import { ArrowDown, Check, ClipboardCheck, Loader2, Play } from "lucide-react";
import { RunCost, RunCostHint } from "@/components/RunCostHint";
import { cx } from "@/features/review/components/primitives";
import {
  ECONOMIC_SELECTION,
  OPTIMIZER_LABEL,
  RESEARCH_RETENTION_LABEL,
  SCHEDULE_LABEL,
  SELECTION_LABEL,
  THRESHOLD_DEPENDENT,
  optionsProblem,
} from "@/features/trainer/options";
import { STANDARD, type TrainerConfigState } from "@/features/trainer/state";
import { OperationConflictNotice, SubmissionUncertainty } from "@/features/reliability";
import { fmtInt } from "@/lib/viz/format";

function Block({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-t border-[#2E2E2E] px-5 py-4 first:border-t-0">
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <h3 className="text-[12.5px] font-medium uppercase tracking-[0.08em] text-[#FAFAFA]/45">{title}</h3>
        {action}
      </div>
      {children}
    </div>
  );
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-[3px]">
      <dt className="shrink-0 text-[13px] text-[#FAFAFA]/50">{k}</dt>
      <dd className="min-w-0 break-words text-right font-digits text-[13.5px] tabular-nums text-[#FAFAFA]/90">{v}</dd>
    </div>
  );
}

const SEGMENT = {
  train: { label: "Training", swatch: "bg-[#FAFAFA]" },
  val: { label: "Validation", swatch: "bg-[#A6ECC8]" },
  test: { label: "Test", swatch: "bg-[#6B6B6B]" },
  excluded: {
    label: "Purged",
    swatch: "bg-[repeating-linear-gradient(135deg,#3a3a3a_0_3px,#1f1f1f_3px_6px)]",
  },
} as const;
type SegmentKey = keyof typeof SEGMENT;

function AllocationBar({ parts }: { parts: { key: SegmentKey; n: number }[] }) {
  const total = parts.reduce((s, p) => s + p.n, 0);
  if (!total) return null;
  return (
    <div>
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[#141414]" role="img" aria-label={parts.map((p) => `${SEGMENT[p.key].label} ${fmtInt(p.n)}`).join(", ")}>
        {parts
          .filter((p) => p.n > 0)
          .map((p) => (
            <div key={p.key} className={cx("h-full first:rounded-l-full last:rounded-r-full", SEGMENT[p.key].swatch)} style={{ width: `${(p.n / total) * 100}%` }} />
          ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-1.5 text-[12.5px] text-[#FAFAFA]/60">
            <span className={cx("h-2 w-2 rounded-full", SEGMENT[p.key].swatch)} aria-hidden />
            {SEGMENT[p.key].label}
            <span className="font-digits tabular-nums text-[#FAFAFA]/40">{Math.round((p.n / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Live summary of the run as configured. The train action is the column footer. */
export function TrainerPilotOverview({
  s,
  onJump,
  actions = true,
}: {
  s: TrainerConfigState;
  onJump: (sectionId: string) => void;
  actions?: boolean;
}) {
  const {
    config,
    opts,
    isEconomic,
    selectedArch,
    previewArch,
    effEpochs,
    effValSplit,
    trainingDataset,
    datasetCardMeta,
    splitPreview,
    splitCountsText,
    experimentFolderId,
  } = s;

  const plan = splitPreview.data?.ok ? splitPreview.data.plan : undefined;
  const external = opts.validation_source === "external_dataset";
  const n = (k: "train" | "val" | "test") => plan?.partitions[k]?.samples ?? 0;

  const researchOn = opts.research_retention !== "standard";
  const criteriaCount = researchOn ? 1 + opts.research_criteria.filter((m) => m !== opts.selection_metric).length : 1;
  const usesCosts = isEconomic || ECONOMIC_SELECTION.has(opts.selection_metric);

  return (
    <aside aria-label="Run overview" className="overflow-hidden rounded-2xl border border-[#2E2E2E] bg-[#0D0D0D]">
      <Block title="Dataset">
        {trainingDataset ? (
          <>
            <p className="mb-3 break-words text-[14px] text-[#FAFAFA]">
              {datasetCardMeta?.name ?? `dataset ${trainingDataset.dataset_id.slice(-8)}`}
            </p>
            {plan ? (
              <>
                <dl className="mb-3 grid grid-cols-4 gap-2">
                  {(
                    [
                      ["Train", n("train")],
                      ["Val", n("val")],
                      ["Test", n("test")],
                      ["Purged", plan.excluded_total],
                    ] as const
                  ).map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-[12px] text-[#FAFAFA]/45">{k}</dt>
                      <dd className="font-digits text-[15px] tabular-nums text-[#FAFAFA]">{fmtInt(v)}</dd>
                    </div>
                  ))}
                </dl>
                <AllocationBar
                  parts={[
                    { key: "train", n: n("train") },
                    ...(external ? [] : [{ key: "val" as const, n: n("val") }]),
                    ...(n("test") ? [{ key: "test" as const, n: n("test") }] : []),
                    ...(plan.excluded_total ? [{ key: "excluded" as const, n: plan.excluded_total }] : []),
                  ]}
                />
                {external ? (
                  <p className="mt-2.5 text-[12.5px] leading-relaxed text-[#FAFAFA]/55">
                    Validation uses a separate dataset ({fmtInt(n("val"))} charts), so it is not a share of the training
                    charts above. The bar shows the training dataset only.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="flex items-center gap-2 text-[13px] text-[#FAFAFA]/55">
                {splitPreview.loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
                {external && !opts.validation_dataset_id
                  ? "Choose a validation dataset to see the split."
                  : splitCountsText === "—"
                    ? `${fmtInt(trainingDataset.summary.total_images)} charts`
                    : splitCountsText}
              </p>
            )}
          </>
        ) : config.folder_name ? (
          <p className="truncate text-[13px] text-[#FAFAFA]/65">Server folder · split computed when training starts</p>
        ) : (
          <p className="text-[13px] text-[#FAFAFA]/50">No training dataset selected yet.</p>
        )}
      </Block>

      <Block title="Model">
        <dl>
          <Row k="Network" v={selectedArch?.label ?? "Original (v1)"} />
          <Row
            k="Size"
            v={`${previewArch.totalParams != null ? `${fmtInt(previewArch.totalParams)} params · ` : ""}${previewArch.input[0]} × ${previewArch.input[1]} px`}
          />
          <Row k="Epochs" v={`up to ${effEpochs}`} />
          <Row k="Batch" v={config.use_standard_config ? STANDARD.batch : config.batch_size ?? "—"} />
          <Row k="Optimizer" v={OPTIMIZER_LABEL[opts.optimizer.name]} />
          <Row k="Learning rate" v={`${opts.optimizer.learning_rate} · ${SCHEDULE_LABEL[opts.lr_schedule.name].toLowerCase()}`} />
          <Row k="Hardware" v={config.accelerator === "gpu" ? "GPU" : "CPU"} />
        </dl>
      </Block>

      <Block title="Evaluation objective">
        <p className="text-[14px] text-[#FAFAFA]">{SELECTION_LABEL[opts.selection_metric] ?? opts.selection_metric}</p>
        <p className="mt-0.5 text-[13px] text-[#FAFAFA]/50">
          {isEconomic ? "Economic Training" : "ML Training"} · loss is binary cross-entropy
        </p>
        <dl className="mt-2">
          <Row
            k="Validation"
            v={
              external
                ? "Separate chronological dataset"
                : `${opts.validation_method === "chronological" ? "Most recent" : "Random"} ${Math.round(effValSplit * 100)}%`
            }
          />
          {THRESHOLD_DEPENDENT.has(opts.selection_metric) ? <Row k="Threshold" v={opts.prediction_threshold} /> : null}
          {usesCosts ? (
            <Row k="Costs / side" v={`${opts.economic_costs.commission_pct}% + ${opts.economic_costs.slippage_pct}%`} />
          ) : null}
          {opts.selection_metric === "val_vtr" ? (
            <Row k="VTR capital" v={`${fmtInt(opts.execution.starting_capital)} · ${opts.execution.position_size_pct}% / position`} />
          ) : null}
        </dl>
      </Block>

      <Block
        title="Scientific research"
        action={
          <button
            type="button"
            onClick={() => onJump("pilot-research")}
            className="inline-flex items-center gap-1 text-[12.5px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]"
          >
            Settings <ArrowDown className="h-3 w-3" aria-hidden />
          </button>
        }
      >
        <p className="text-[14px] text-[#FAFAFA]">{RESEARCH_RETENTION_LABEL[opts.research_retention]}</p>
        <p className="mt-0.5 text-[13px] text-[#FAFAFA]/50">
          {researchOn
            ? `${criteriaCount} selection ${criteriaCount === 1 ? "criterion" : "criteria"} retained on one trajectory`
            : "Primary checkpoint only"}
        </p>
      </Block>

      <Block
        title="Experiment"
        action={
          <button
            type="button"
            onClick={() => onJump("pilot-experiment")}
            className="inline-flex items-center gap-1 text-[12.5px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]"
          >
            Change <ArrowDown className="h-3 w-3" aria-hidden />
          </button>
        }
      >
        <p className="text-[13px] text-[#FAFAFA]/70">{experimentFolderId ? "Assigned to an experiment folder" : "Not assigned"}</p>
      </Block>

      {actions ? <TrainerRunActions s={s} /> : null}
    </aside>
  );
}

/** Review and train controls. Desktop keeps them at the foot of the overview. Narrower layouts place this after the fields. */
export function TrainerRunActions({ s, framed = false }: { s: TrainerConfigState; framed?: boolean }) {
  const {
    opts,
    isEconomic,
    selectedArch,
    splitPreview,
    splitRefused,
    economicBlockedReason,
    validateConfig,
    pricingParams,
    reviewing,
    setReviewing,
    starting,
    openReview,
    handleStartTraining,
    operationConflict,
    clearOperationConflict,
    resultsPath,
  } = s;
  const problem =
    validateConfig() ||
    optionsProblem(opts, selectedArch) ||
    economicBlockedReason ||
    (splitRefused ? splitPreview.data?.error || "This split cannot be built for the dataset; change the validation settings." : null);
  return (
    <div className={framed ? "rounded-2xl border border-[#2E2E2E] bg-[#0D0D0D] px-5 py-4" : "border-t border-[#2E2E2E] bg-[#141414]/60 px-5 py-4"} data-tour="train-run">
      <div className="mb-3 space-y-2 empty:hidden">
        <SubmissionUncertainty tool="trainer" resultsPath={resultsPath} />
        <OperationConflictNotice
          conflict={operationConflict}
          existingRunHref={operationConflict?.existingRunId ? resultsPath(operationConflict.existingRunId) : null}
          onRetryFresh={() => void handleStartTraining(true)}
          onDismiss={clearOperationConflict}
          busy={starting}
        />
      </div>
      <div className="mb-3" aria-live="polite">
        {problem ? (
          <p className="rounded-lg border border-amber-300/25 bg-amber-300/[0.05] px-3 py-2 text-[13px] leading-relaxed text-amber-100/90">
            {problem}
          </p>
        ) : (
          <p className="flex items-center gap-2 text-[13.5px] text-[#FAFAFA]/80">
            <Check className="h-4 w-4" aria-hidden /> {reviewing ? "Reviewed — ready to train" : "Ready for review"}
          </p>
        )}
      </div>
      {reviewing ? (
        <>
          <button
            type="button"
            data-help="train-run"
            onClick={() => void handleStartTraining()}
            disabled={starting || splitRefused || (splitPreview.loading && !splitPreview.data)}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-[#FAFAFA] px-5 py-3 text-[14px] font-semibold text-black transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-45"
          >
            {starting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
            {starting ? (
              "Starting…"
            ) : (
              <>
                Train model <RunCost tool="trainer" params={pricingParams} />
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => setReviewing(false)}
            className="mt-2 w-full rounded-full px-5 py-2 text-[13px] text-[#FAFAFA]/60 transition hover:text-[#FAFAFA]"
          >
            Change settings
          </button>
        </>
      ) : (
        <button
          type="button"
          data-help="train-review-open"
          onClick={openReview}
          disabled={starting}
          className="flex w-full items-center justify-center gap-2 rounded-full bg-[#FAFAFA] px-5 py-3 text-[14px] font-semibold text-black transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-45"
        >
          <ClipboardCheck className="h-4 w-4" aria-hidden />
          Review run <RunCost tool="trainer" params={pricingParams} />
        </button>
      )}
      <RunCostHint tool="trainer" params={pricingParams} className="mt-2 text-center" />
    </div>
  );
}
