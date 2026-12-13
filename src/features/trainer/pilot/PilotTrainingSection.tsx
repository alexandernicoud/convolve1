import { useState, type ReactNode } from "react";
import { NumericInput } from "@/components/forms/NumericInput";
import { cx } from "@/features/review/components/primitives";
import { type OptimizerSettings, type ScheduleSettings, type SelectionMetric } from "@/lib/api";
import {
  ASV_DESCRIPTION,
  ASV_SHORT,
  ECONOMIC_SELECTION,
  ECONOMIC_SELECTION_METRICS,
  ML_SELECTION_METRICS,
  MONITOR_LABEL,
  OPTIMIZER_DEFAULTS,
  OPTIMIZER_LABEL,
  SCHEDULE_DEFAULTS,
  SCHEDULE_LABEL,
  SECTION_COPY,
  SELECTION_LABEL,
  THRESHOLD_DEPENDENT,
  VTR_DESCRIPTION,
  VTR_SHORT,
  type SectionId,
} from "@/features/trainer/options";
import { STANDARD, type TrainerConfigState } from "@/features/trainer/state";
import { PilotChoice, PilotNumField, PilotWarning, pilotField, pilotHint, pilotLabel } from "./PilotFields";
import { PilotInfo } from "./PilotInfo";
import { PilotGroup, PilotSection } from "./PilotSection";

type GroupId = "selection" | "regularization" | "optimizer" | "schedule" | "architecture" | "imbalance" | "augmentation";

function SectionInfo({ id }: { id: SectionId }) {
  const copy = SECTION_COPY[id];
  return (
    <PilotInfo label={`About ${copy.title.toLowerCase()}`}>
      <p>{copy.effect}</p>
      <p className="text-[#FAFAFA]/55">{copy.cost}</p>
    </PilotInfo>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{children}</div>;
}

function CostFields({ s, help }: { s: TrainerConfigState; help?: boolean }) {
  const { opts, patchOpts } = s;
  return (
    <>
      <PilotNumField
        label="Commission (% per side)"
        help={help ? "train-econ-commission" : undefined}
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
        help={help ? "train-econ-slippage" : undefined}
        min={0}
        max={10}
        value={opts.economic_costs.slippage_pct}
        onChange={(v) => {
          if (v == null) return;
          patchOpts({ economic_costs: { ...opts.economic_costs, slippage_pct: v } });
        }}
      />
    </>
  );
}

function EvaluationGroupBody({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts, isEconomic, asvSelectionAllowed, vtrSelectionAllowed } = s;

  if (!isEconomic) {
    return (
      <>
        <label className="block" data-help="train-selection-metric">
          <span className={pilotLabel}>Checkpoint selection metric</span>
          <select
            value={opts.selection_metric}
            onChange={(e) => patchOpts({ selection_metric: e.target.value as SelectionMetric })}
            className={pilotField}
          >
            {ML_SELECTION_METRICS.map((m) => (
              <option key={m} value={m}>
                {SELECTION_LABEL[m] ?? m}
              </option>
            ))}
          </select>
        </label>
        {THRESHOLD_DEPENDENT.has(opts.selection_metric) ? (
          <div className="sm:w-1/2">
            <PilotNumField
              label="Prediction threshold"
              help="train-prediction-threshold"
              min={0}
              max={1}
              value={opts.prediction_threshold}
              onChange={(v) => {
                if (v == null) return;
                patchOpts({ prediction_threshold: v });
              }}
            />
          </div>
        ) : null}
        <p className={pilotHint}>Training still minimises binary cross-entropy. ASV and VTR are available under Economic Training.</p>
      </>
    );
  }

  return (
    <>
      <div className="grid gap-2 sm:grid-cols-2">
        {ECONOMIC_SELECTION_METRICS.map((m) => {
          const blocked = (m === "val_asv" && !asvSelectionAllowed) || (m === "val_vtr" && !vtrSelectionAllowed);
          const active = opts.selection_metric === m;
          return (
            <button
              key={m}
              type="button"
              disabled={blocked}
              aria-pressed={active}
              onClick={() => patchOpts({ selection_metric: m })}
              className={cx(
                "rounded-lg border px-3.5 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-40",
                active ? "border-[#FAFAFA]/70 bg-[#FAFAFA]/[0.04]" : "border-[#2E2E2E] hover:border-[#FAFAFA]/25",
              )}
            >
              <p className="text-[14px] font-medium text-[#FAFAFA]">{m === "val_asv" ? "Annualised Signal Value" : "Validation Trading Return"}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-[#FAFAFA]/50">{m === "val_asv" ? ASV_SHORT : VTR_SHORT}</p>
              {blocked ? <p className="mt-1.5 text-[12.5px] text-amber-100/75">Not available for this validation dataset</p> : null}
            </button>
          );
        })}
      </div>
      <PilotWarning>Neither metric is independent out-of-sample evidence. Training still minimises binary cross-entropy.</PilotWarning>
      <Grid>
        <PilotNumField
          label="Positive prediction threshold"
          help="train-prediction-threshold"
          min={0}
          max={1}
          value={opts.prediction_threshold}
          onChange={(v) => {
            if (v == null) return;
            patchOpts({ prediction_threshold: v });
          }}
        />
      </Grid>
      <Grid>
        <CostFields s={s} help />
      </Grid>
      <p className={pilotHint}>
        Estimated round-trip ≈ 2 × (commission + slippage) / 100. ASV applies this as a constant per signal; VTR applies the same
        per-side percentages inside the Backtester fill model.
      </p>
      {opts.selection_metric === "val_vtr" ? (
        <div className="space-y-3 rounded-lg border border-[#2E2E2E] px-3.5 py-3.5">
          <p className="text-[13.5px] font-medium text-[#FAFAFA]/80">VTR execution settings</p>
          <Grid>
            <PilotNumField
              label="Initial capital"
              help="train-vtr-capital"
              min={1}
              max={1e9}
              value={opts.execution.starting_capital}
              onChange={(v) => {
                if (v == null) return;
                patchOpts({ execution: { ...opts.execution, starting_capital: v } });
              }}
            />
            <PilotNumField
              label="Position size (% of equity)"
              help="train-vtr-position"
              min={0.1}
              max={100}
              value={opts.execution.position_size_pct}
              onChange={(v) => {
                if (v == null) return;
                patchOpts({ execution: { ...opts.execution, position_size_pct: v } });
              }}
            />
            <PilotNumField
              label="Max concurrent positions"
              help="train-vtr-max-positions"
              min={1}
              max={500}
              integer
              value={opts.execution.max_concurrent_positions}
              onChange={(v) => {
                if (v == null) return;
                patchOpts({ execution: { ...opts.execution, max_concurrent_positions: v } });
              }}
            />
            <PilotNumField
              label="Max exposure (%)"
              help="train-vtr-exposure"
              min={0.1}
              max={100}
              value={opts.execution.max_exposure_pct}
              onChange={(v) => {
                if (v == null) return;
                patchOpts({ execution: { ...opts.execution, max_exposure_pct: v } });
              }}
            />
          </Grid>
          <p className={pilotHint}>TP, SL and horizon are inherited from the validation dataset labels. {VTR_DESCRIPTION}</p>
        </div>
      ) : (
        <p className={pilotHint}>{ASV_DESCRIPTION}</p>
      )}
    </>
  );
}

function EarlyStoppingBody({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts, isEconomic } = s;
  const es = opts.early_stopping;
  return (
    <>
      <PilotChoice
        type="checkbox"
        checked={es.enabled}
        onChange={(checked) => patchOpts({ early_stopping: { ...es, enabled: checked } })}
        title="Stop early when the early-stopping monitor stops improving"
      />
      <Grid>
        <label className="block">
          <span className={pilotLabel}>Early-stopping monitor</span>
          <select
            value={es.monitor}
            disabled={!es.enabled}
            onChange={(e) => patchOpts({ early_stopping: { ...es, monitor: e.target.value as SelectionMetric } })}
            className={pilotField}
          >
            {(isEconomic
              ? ([...ML_SELECTION_METRICS, ...ECONOMIC_SELECTION_METRICS] as SelectionMetric[])
              : (ML_SELECTION_METRICS as SelectionMetric[])
            ).map((m) => (
              <option key={m} value={m}>
                {MONITOR_LABEL[m]}
              </option>
            ))}
          </select>
        </label>
        <PilotNumField
          label="Patience (epochs)"
          min={1}
          max={100}
          step={1}
          integer
          disabled={!es.enabled}
          value={es.patience}
          onChange={(v) => {
            if (v == null) return;
            patchOpts({ early_stopping: { ...es, patience: Math.round(v) } });
          }}
        />
        <PilotNumField
          label="Minimum improvement"
          min={0}
          max={1}
          disabled={!es.enabled}
          value={es.min_delta}
          onChange={(v) => {
            if (v == null) return;
            patchOpts({ early_stopping: { ...es, min_delta: v } });
          }}
        />
      </Grid>
      <p className={pilotHint}>
        Turn early stopping off to run every configured epoch. Checkpoint selection still keeps the best epoch by the selection
        metric.
      </p>
    </>
  );
}

function OptimizerBody({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts, setOptimizer } = s;
  return (
    <>
      <label className="block">
        <span className={pilotLabel}>Optimizer</span>
        <select
          value={opts.optimizer.name}
          onChange={(e) => patchOpts({ optimizer: { ...OPTIMIZER_DEFAULTS[e.target.value as OptimizerSettings["name"]] } })}
          className={pilotField}
        >
          {(Object.keys(OPTIMIZER_LABEL) as OptimizerSettings["name"][]).map((n) => (
            <option key={n} value={n}>
              {OPTIMIZER_LABEL[n]}
            </option>
          ))}
        </select>
      </label>
      <Grid>
        <PilotNumField
          label="Learning rate"
          min={0.000001}
          max={1}
          value={opts.optimizer.learning_rate}
          onChange={(v) => {
            if (v == null) return;
            setOptimizer({ learning_rate: v });
          }}
        />
        {opts.optimizer.name === "adamw" ? (
          <PilotNumField
            label="Weight decay"
            min={0}
            max={0.5}
            value={opts.optimizer.weight_decay}
            onChange={(v) => {
              if (v == null) return;
              setOptimizer({ weight_decay: v });
            }}
          />
        ) : null}
        {opts.optimizer.name === "sgd" ? (
          <PilotNumField
            label="Momentum"
            min={0}
            max={0.999}
            value={opts.optimizer.momentum}
            onChange={(v) => {
              if (v == null) return;
              setOptimizer({ momentum: v });
            }}
          />
        ) : null}
        <PilotNumField
          label="Gradient clipping (norm)"
          min={0.001}
          max={100}
          placeholder="Off"
          emptyAs="null"
          value={opts.optimizer.clipnorm ?? null}
          onChange={(v) => setOptimizer({ clipnorm: v ?? undefined })}
        />
      </Grid>
      {opts.optimizer.name === "sgd" ? (
        <p className={pilotHint}>SGD usually needs a higher learning rate than Adam; 0.01 with momentum 0.9 is the starting point.</p>
      ) : null}
    </>
  );
}

function ScheduleBody({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts, setSchedule } = s;
  const sch = opts.lr_schedule;
  const cosine = sch.name === "cosine" || sch.name === "warmup_cosine";
  return (
    <>
      <label className="block">
        <span className={pilotLabel}>Schedule</span>
        <select
          value={sch.name}
          onChange={(e) => patchOpts({ lr_schedule: { ...SCHEDULE_DEFAULTS[e.target.value as ScheduleSettings["name"]] } })}
          className={pilotField}
        >
          {(Object.keys(SCHEDULE_LABEL) as ScheduleSettings["name"][]).map((n) => (
            <option key={n} value={n}>
              {SCHEDULE_LABEL[n]}
            </option>
          ))}
        </select>
      </label>
      {sch.name !== "constant" ? (
        <Grid>
          {sch.name === "reduce_on_plateau" ? (
            <>
              <label className="block">
                <span className={pilotLabel}>Schedule monitor</span>
                <select
                  value={sch.monitor ?? "val_loss"}
                  onChange={(e) => setSchedule({ monitor: e.target.value as SelectionMetric })}
                  className={pilotField}
                >
                  {(Object.keys(MONITOR_LABEL) as SelectionMetric[]).map((m) => (
                    <option key={m} value={m}>
                      {MONITOR_LABEL[m]}
                    </option>
                  ))}
                </select>
              </label>
              <PilotNumField
                label="Reduction factor"
                min={0.05}
                max={0.95}
                value={sch.factor}
                onChange={(v) => {
                  if (v == null) return;
                  setSchedule({ factor: v });
                }}
              />
              <PilotNumField
                label="Plateau patience (epochs)"
                min={1}
                max={50}
                step={1}
                integer
                value={sch.patience}
                onChange={(v) => {
                  if (v == null) return;
                  setSchedule({ patience: Math.round(v) });
                }}
              />
            </>
          ) : null}
          {sch.name === "warmup_cosine" ? (
            <PilotNumField
              label="Warmup epochs"
              min={1}
              max={50}
              step={1}
              integer
              value={sch.warmup_epochs}
              onChange={(v) => {
                if (v == null) return;
                setSchedule({ warmup_epochs: Math.round(v) });
              }}
            />
          ) : null}
          {cosine ? (
            <PilotNumField
              label="Final rate (fraction of start)"
              min={0}
              max={1}
              value={sch.alpha}
              onChange={(v) => {
                if (v == null) return;
                setSchedule({ alpha: v });
              }}
            />
          ) : null}
        </Grid>
      ) : null}
      {cosine ? (
        <p className={pilotHint}>
          Cosine schedules are planned over the maximum epochs; when early stopping ends the run sooner, the rate has not reached
          its final value.
        </p>
      ) : null}
    </>
  );
}

function RegularizationBody({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts, selectedArch } = s;
  return (
    <>
      <Grid>
        <PilotNumField
          label="Dropout before the output"
          min={0}
          max={0.8}
          emptyAs="null"
          placeholder={`Network default (${selectedArch?.default_dropout ?? 0})`}
          value={opts.dropout}
          onChange={(v) => patchOpts({ dropout: v })}
        />
        <PilotNumField
          label="L2 penalty on weights"
          min={0}
          max={0.1}
          value={opts.l2}
          onChange={(v) => {
            if (v == null) return;
            patchOpts({ l2: v });
          }}
        />
      </Grid>
      {opts.optimizer.name === "adamw" && (opts.optimizer.weight_decay ?? 0) > 0 && opts.l2 > 0 ? (
        <PilotWarning>AdamW weight decay and an L2 penalty both shrink the weights; set one of them to 0.</PilotWarning>
      ) : opts.optimizer.name === "adamw" ? (
        <p className={pilotHint}>AdamW already applies weight decay; add an L2 penalty only with weight decay set to 0.</p>
      ) : null}
      <p className={pilotHint}>Starting weights (transfer learning) are set under Model.</p>
    </>
  );
}

function ImbalanceBody({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts } = s;
  return (
    <div className="grid gap-2">
      {(
        [
          ["none", "Natural label mix (default)", "Every chart counts once."],
          ["balanced", "Balanced class weights", "Charts of the rarer label count more in the training loss."],
        ] as const
      ).map(([value, title, text]) => (
        <PilotChoice
          key={value}
          type="radio"
          name="pilot_class_weighting"
          checked={opts.class_weighting === value}
          onChange={() => patchOpts({ class_weighting: value })}
          title={title}
          detail={text}
        />
      ))}
    </div>
  );
}

function AugmentationBody({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts, augmentations } = s;
  if (!augmentations.length) return <p className={pilotHint}>Augmentation options load with the Trainer catalog.</p>;
  return (
    <div className="grid gap-2">
      {augmentations.map((a) => (
        <PilotChoice
          key={a.id}
          type="checkbox"
          disabled={!a.allowed}
          checked={opts.augmentation.includes(a.id)}
          onChange={(checked) =>
            patchOpts({
              augmentation: checked ? [...opts.augmentation, a.id] : opts.augmentation.filter((x) => x !== a.id),
            })
          }
          title={
            <>
              {a.label}
              {a.allowed ? "" : <span className="text-[#FAFAFA]/45"> · not offered</span>}
            </>
          }
          detail={a.detail}
        />
      ))}
    </div>
  );
}

const HYPERPARAMS = [
  ["Image height (px)", "image_height", { min: 32, max: 1024, integer: true }],
  ["Image width (px)", "image_width", { min: 32, max: 1024, integer: true }],
  ["Batch size", "batch_size", { min: 1, integer: true }],
  ["Maximum epochs", "epochs", { min: 1, integer: true }],
] as const;

export function PilotTrainingSection({ s }: { s: TrainerConfigState }) {
  const { config, setConfig, opts, isEconomic, changed, effSeed, augmentations, selectedArch } = s;
  const [open, setOpen] = useState<Set<GroupId>>(() => new Set());
  const toggle = (id: GroupId) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const external = opts.validation_source === "external_dataset";

  const opt = opts.optimizer;
  const sch = opts.lr_schedule;
  const es = opts.early_stopping;
  const augLabels = opts.augmentation.map((id) => augmentations.find((a) => a.id === id)?.label ?? id.replace(/_/g, " "));

  const summaries: Record<GroupId, string> = {
    selection: [
      SELECTION_LABEL[opts.selection_metric] ?? opts.selection_metric,
      THRESHOLD_DEPENDENT.has(opts.selection_metric) ? `threshold ${opts.prediction_threshold}` : null,
      isEconomic || ECONOMIC_SELECTION.has(opts.selection_metric)
        ? `costs ${opts.economic_costs.commission_pct}% + ${opts.economic_costs.slippage_pct}% / side`
        : null,
    ]
      .filter(Boolean)
      .join(" · "),
    regularization: es.enabled
      ? `${MONITOR_LABEL[es.monitor]} · patience ${es.patience}${es.min_delta ? ` · min Δ ${es.min_delta}` : ""}`
      : "Off · every configured epoch runs",
    optimizer: [
      OPTIMIZER_LABEL[opt.name],
      `LR ${opt.learning_rate}`,
      opt.name === "adamw" ? `weight decay ${opt.weight_decay}` : null,
      opt.name === "sgd" ? `momentum ${opt.momentum}` : null,
      opt.clipnorm ? `clip ${opt.clipnorm}` : null,
    ]
      .filter(Boolean)
      .join(" · "),
    schedule: [
      SCHEDULE_LABEL[sch.name],
      sch.name === "reduce_on_plateau"
        ? `${sch.monitor ? MONITOR_LABEL[sch.monitor as SelectionMetric] : "—"} · ×${sch.factor} after ${sch.patience}`
        : null,
      sch.name === "warmup_cosine" ? `${sch.warmup_epochs} warmup epochs` : null,
      sch.name === "cosine" || sch.name === "warmup_cosine" ? `final ${sch.alpha}` : null,
    ]
      .filter(Boolean)
      .join(" · "),
    architecture: `Dropout ${opts.dropout ?? `default (${selectedArch?.default_dropout ?? 0})`} · L2 ${opts.l2}`,
    imbalance: opts.class_weighting === "balanced" ? "Balanced class weights" : "Natural label mix",
    augmentation: augLabels.length ? augLabels.join(", ") : "None",
  };

  const groups: { id: GroupId; title: string; help: string; body: ReactNode }[] = [
    { id: "selection", title: "Evaluation and checkpoint selection", help: "train-adv-selection", body: <EvaluationGroupBody s={s} /> },
    { id: "regularization", title: "Early stopping", help: "train-adv-early-stopping", body: <EarlyStoppingBody s={s} /> },
    { id: "optimizer", title: "Optimizer", help: "train-adv-optimizer", body: <OptimizerBody s={s} /> },
    { id: "schedule", title: "Learning-rate schedule", help: "train-adv-schedule", body: <ScheduleBody s={s} /> },
    { id: "architecture", title: "Regularization", help: "train-adv-architecture", body: <RegularizationBody s={s} /> },
    { id: "imbalance", title: "Class weighting", help: "train-adv-imbalance", body: <ImbalanceBody s={s} /> },
    { id: "augmentation", title: "Augmentation", help: "train-adv-augmentation", body: <AugmentationBody s={s} /> },
  ];

  const architectureChanged = opts.dropout != null || opts.l2 > 0;

  return (
    <PilotSection
      id="pilot-training"
      index="04"
      title="Training configuration"
      description="Image size, batch and epochs, then how checkpoints are selected and how the optimizer learns."
      help="train-advanced"
    >
      <div data-tour="train-config" data-help="train-standard" className="space-y-3">
        <PilotChoice
          type="checkbox"
          checked={config.use_standard_config}
          onChange={(checked) => setConfig({ ...config, use_standard_config: checked })}
          title="Standard configuration"
          detail={
            <span className="font-digits tabular-nums">
              {STANDARD.image} × {STANDARD.image} px · batch {STANDARD.batch} · up to {STANDARD.epochs} epochs
              {external ? "" : ` · ${Math.round(STANDARD.val_split * 100)}% validation`} · seed {STANDARD.seed}
            </span>
          }
        />
        {!config.use_standard_config ? (
          <div className="grid grid-cols-2 gap-4 rounded-xl border border-[#2E2E2E] bg-[#141414]/50 p-4 lg:grid-cols-3">
            {HYPERPARAMS.map(([label, key, attrs]) => (
              <div key={key} data-help={`train-${key}`}>
                <label className={pilotLabel}>{label}</label>
                <NumericInput
                  value={config[key]}
                  min={attrs.min}
                  max={"max" in attrs ? attrs.max : undefined}
                  integer={attrs.integer}
                  emptyAs="restore"
                  onChange={(v) => {
                    if (v == null) return;
                    setConfig({ ...config, [key]: v });
                  }}
                  className={pilotField}
                />
              </div>
            ))}
            {!external ? (
              <div data-help="train-val_split">
                <label className={pilotLabel}>Validation split</label>
                <NumericInput
                  value={config.val_split}
                  min={0.05}
                  max={0.45}
                  emptyAs="restore"
                  onChange={(v) => {
                    if (v == null) return;
                    setConfig({ ...config, val_split: v });
                  }}
                  className={pilotField}
                />
              </div>
            ) : null}
            <div data-help="train-random_seed">
              <label className={pilotLabel}>Random seed</label>
              <NumericInput
                value={effSeed}
                integer
                emptyAs="restore"
                onChange={(v) => {
                  if (v == null) return;
                  setConfig({ ...config, random_seed: Math.round(v) });
                }}
                className={pilotField}
              />
            </div>
          </div>
        ) : null}
        <p className={pilotHint} data-help="train-adv-reproducibility">
          {config.use_standard_config
            ? `The standard configuration always uses seed ${STANDARD.seed}. Untick it to choose another seed.`
            : "Train twice with different seeds to see how much results move by chance alone."}{" "}
          <SectionInfo id="reproducibility" />
        </p>
      </div>

      <div className="border-t border-[#2E2E2E] pt-2">
        <p className="pt-3 text-[13px] font-medium text-[#FAFAFA]/55">Advanced</p>
        {groups.map((g) => (
          <PilotGroup
            key={g.id}
            title={g.title}
            summary={summaries[g.id]}
            changed={g.id === "architecture" ? architectureChanged : changed.has(g.id)}
            open={open.has(g.id)}
            onToggle={() => toggle(g.id)}
            help={g.help}
            info={<SectionInfo id={g.id} />}
          >
            {g.body}
          </PilotGroup>
        ))}
      </div>
    </PilotSection>
  );
}
