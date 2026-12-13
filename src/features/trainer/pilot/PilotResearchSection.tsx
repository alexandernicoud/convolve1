import type { SelectionMetric } from "@/lib/api";
import {
  ECONOMIC_SELECTION,
  ECONOMIC_SELECTION_METRICS,
  ML_SELECTION_METRICS,
  RESEARCH_CRITERION_LABEL,
  RESEARCH_RETENTION_LABEL,
  SECTION_COPY,
  SELECTION_LABEL,
  type ResearchRetention,
} from "@/features/trainer/options";
import type { TrainerConfigState } from "@/features/trainer/state";
import { PilotChoice, PilotNumField, PilotWarning, pilotHint, pilotLabel } from "./PilotFields";
import { PilotInfo } from "./PilotInfo";
import { PilotSection } from "./PilotSection";

const RETENTION_DETAIL: Record<ResearchRetention, string> = {
  standard: "Keep only the primary selected checkpoint.",
  research_efficient: "Keep the best checkpoint for each research criterion.",
  research_full: "Keep weights for every completed epoch.",
};

export function PilotResearchSection({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts, isEconomic, asvSelectionAllowed, vtrSelectionAllowed, effSeed, effEpochs } = s;
  const researchOn = opts.research_retention !== "standard";
  const extraCriteria = opts.research_criteria.filter((m) => m !== opts.selection_metric);
  const needsCosts =
    (opts.research_criteria.some((m) => ECONOMIC_SELECTION.has(m)) || ECONOMIC_SELECTION.has(opts.selection_metric)) && !isEconomic;

  const setRetention = (next: ResearchRetention) =>
    patchOpts({
      research_retention: next,
      ...(next !== "standard" && opts.early_stopping.enabled
        ? { early_stopping: { ...opts.early_stopping, enabled: false } }
        : {}),
    });

  return (
    <PilotSection
      id="pilot-research"
      index="05"
      title="Scientific Research Mode"
      prominent
      help="train-adv-research"
      description="Retain several checkpoints from one training trajectory so you can compare selection criteria afterwards."
      aside={
        <span className={researchOn ? "text-[13px] text-[#FAFAFA]" : "text-[13px] text-[#FAFAFA]/45"}>
          {RESEARCH_RETENTION_LABEL[opts.research_retention]}
        </span>
      }
      info={
        <PilotInfo label="About Scientific Research Mode">
          <p>{SECTION_COPY.research.effect}</p>
          <p className="text-[#FAFAFA]/55">{SECTION_COPY.research.cost}</p>
        </PilotInfo>
      }
    >
      <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label="Retention mode">
        {(Object.keys(RESEARCH_RETENTION_LABEL) as ResearchRetention[]).map((m) => (
          <PilotChoice
            key={m}
            type="radio"
            name="pilot_research_retention"
            checked={opts.research_retention === m}
            onChange={() => setRetention(m)}
            title={RESEARCH_RETENTION_LABEL[m]}
            detail={RETENTION_DETAIL[m]}
          />
        ))}
      </div>

      {researchOn ? (
        <div className="space-y-5">
          <PilotWarning>
            Research findings on validation are not independent out-of-sample evidence. The primary saved model still follows{" "}
            {SELECTION_LABEL[opts.selection_metric]}.
          </PilotWarning>
          <p className={pilotHint}>
            One training trajectory; multiple selection criteria. Research weights are NPZ-only (not full .keras per epoch).
            Recommended research defaults applied when enabling research: early stopping off
            {opts.early_stopping.enabled ? " (you have turned it back on)" : ""}. Learning-rate schedule remains independent
            (default validation BCE if reduce-on-plateau). Seed {effSeed}; deterministic ops follow protocol 2.
          </p>

          <fieldset>
            <legend className={pilotLabel}>Additional research criteria</legend>
            <p className="mb-3 mt-1 text-[13px] text-[#FAFAFA]/45">
              Primary criterion ({RESEARCH_CRITERION_LABEL[opts.selection_metric]}) is always retained.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {([...ML_SELECTION_METRICS, ...ECONOMIC_SELECTION_METRICS] as SelectionMetric[])
                .filter((m) => m !== opts.selection_metric)
                .map((m) => {
                  const checked = opts.research_criteria.includes(m);
                  const econBlocked =
                    ECONOMIC_SELECTION.has(m) &&
                    !(
                      (m === "val_asv" && asvSelectionAllowed) ||
                      (m === "val_vtr" && vtrSelectionAllowed) ||
                      (opts.validation_source === "external_dataset" && opts.validation_dataset_id)
                    );
                  return (
                    <PilotChoice
                      key={m}
                      type="checkbox"
                      checked={checked}
                      disabled={econBlocked && !checked}
                      onChange={(next) =>
                        patchOpts({
                          research_criteria: next ? [...opts.research_criteria, m] : opts.research_criteria.filter((x) => x !== m),
                        })
                      }
                      title={
                        <>
                          {RESEARCH_CRITERION_LABEL[m]}
                          {ECONOMIC_SELECTION.has(m) ? <span className="text-[#FAFAFA]/45"> · economic</span> : null}
                        </>
                      }
                      detail={econBlocked && !checked ? "Needs a separate chronological validation dataset" : undefined}
                    />
                  );
                })}
            </div>
          </fieldset>

          {needsCosts ? (
            <div className="space-y-3 rounded-lg border border-[#2E2E2E] px-3.5 py-3.5">
              <p className="text-[13.5px] font-medium text-[#FAFAFA]/80">Costs for economic research criteria</p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <PilotNumField
                  label="Commission (% per side)"
                  min={0}
                  max={10}
                  value={opts.economic_costs.commission_pct}
                  onChange={(v) => {
                    if (v == null) return;
                    patchOpts({ economic_costs: { ...opts.economic_costs, commission_pct: v } });
                  }}
                />
                <PilotNumField
                  label="Slippage (% per side)"
                  min={0}
                  max={10}
                  value={opts.economic_costs.slippage_pct}
                  onChange={(v) => {
                    if (v == null) return;
                    patchOpts({ economic_costs: { ...opts.economic_costs, slippage_pct: v } });
                  }}
                />
                {opts.research_criteria.includes("val_vtr") || opts.selection_metric === "val_vtr" ? (
                  <>
                    <PilotNumField
                      label="Initial capital"
                      min={1}
                      max={1e9}
                      value={opts.execution.starting_capital}
                      onChange={(v) => {
                        if (v == null) return;
                        patchOpts({ execution: { ...opts.execution, starting_capital: v } });
                      }}
                    />
                    <PilotNumField
                      label="Position size (% equity)"
                      min={0.1}
                      max={100}
                      value={opts.execution.position_size_pct}
                      onChange={(v) => {
                        if (v == null) return;
                        patchOpts({ execution: { ...opts.execution, position_size_pct: v } });
                      }}
                    />
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="rounded-lg border border-[#2E2E2E] bg-[#141414]/60 px-3.5 py-3">
            <p className="text-[13px] font-medium text-[#FAFAFA]/70">Storage estimate</p>
            <p className="mt-1 text-[13px] leading-relaxed text-[#FAFAFA]/55">
              Scales with architecture ×{" "}
              <span className="font-digits tabular-nums text-[#FAFAFA]/85">
                {opts.research_retention === "research_full"
                  ? `up to ${effEpochs} epochs`
                  : `up to ${1 + extraCriteria.length} distinct best checkpoints`}
              </span>{" "}
              plus validation predictions each epoch. Exact size depends on completed epochs and shared references.
            </p>
          </div>
        </div>
      ) : (
        <p className={pilotHint}>Standard retention keeps only the primary selected checkpoint (existing behaviour).</p>
      )}
    </PilotSection>
  );
}
