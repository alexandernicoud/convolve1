import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { TrainingSession } from "@/lib/api";
import { downloadText, fmtClock, fmtDateTime, fmtDuration, fmtInt, fmtNum, fmtPct, isFiniteNum, MISSING, toCsv } from "@/lib/viz/format";
import { cx } from "@/features/review/components/primitives";
import { SplitPreviewView } from "@/features/trainer/SplitPreview";
import { SELECTION_NAME, stoppingText } from "@/features/trainer/evaluation";
import { epochField } from "@/features/trainer/epochFields";
import { isProtocol2 } from "@/features/trainer/EvaluationPanels";
import { elapsedSeconds, fmtPhaseSeconds, marketLabel, timingRows } from "@/features/trainer/lib";
import { fmtSci, runCompute } from "@/features/trainer/compute";
import {
  OPTIMIZER_LABEL,
  RESEARCH_RETENTION_LABEL,
  SCHEDULE_LABEL,
  type ResearchRetention,
} from "@/features/trainer/options";
import { PilotInfo } from "./PilotInfo";
import { checkpointView, finalEpochRow, formatEpochMetric, pilotSessionPath, sessionMethodology } from "./resultsModel";
import { BalancedRows } from "./PilotLayout";

const surface = "rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2.5";

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  if (!rows.length) return null;
  return (
    <dl>
      {rows.map(([k, v]) => (
        <div key={k} className="flex min-w-0 items-baseline justify-between gap-3 border-t border-[#2E2E2E] py-1 first:border-t-0">
          <dt className="text-[12px] text-[#FAFAFA]/45">{k}</dt>
          <dd className="min-w-0 break-words text-right text-[12.5px] leading-snug text-[#FAFAFA]/90">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Group({ title, info, children }: { title: string; info?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex h-full flex-col rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2.5">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-[13px] font-medium text-[#FAFAFA]">{title}</h3>
        {info}
      </div>
      <div className="flex-1">{children}</div>
    </section>
  );
}

function keep(pairs: [string, ReactNode | null | undefined | false][]): [string, ReactNode][] {
  return pairs.filter((p): p is [string, ReactNode] => p[1] != null && p[1] !== false && p[1] !== "");
}

function ClassMix({ label, counts: mix }: { label: string; counts?: Record<string, number> | null }) {
  if (!mix) return null;
  const n0 = mix["0"] ?? 0;
  const n1 = mix["1"] ?? 0;
  const n = n0 + n1;
  if (!n) return null;
  return (
    <div className="mt-2">
      <p className="text-[11px] text-[#FAFAFA]/40">{label}</p>
      <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-[#2A2A2A]" role="img" aria-label={`${label}: ${fmtInt(n0)} label 0, ${fmtInt(n1)} label 1`}>
        <div className="h-full bg-[#FAFAFA]/70" style={{ width: `${(n0 / n) * 100}%` }} />
        <div className="h-full bg-[#A6ECC8]" style={{ width: `${(n1 / n) * 100}%` }} />
      </div>
    </div>
  );
}

function counts(m?: Record<string, number> | null) {
  if (!m || !Object.keys(m).length) return null;
  return Object.entries(m)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `label ${k}: ${fmtInt(v)}`)
    .join(" · ");
}

function describeOptimizer(o: NonNullable<TrainingSession["architecture"]>["optimizer"]): string | null {
  if (!o) return null;
  if (typeof o === "string") return o;
  const parts = [`${OPTIMIZER_LABEL[o.name] ?? o.name}, learning rate ${o.learning_rate}`];
  if (o.weight_decay) parts.push(`weight decay ${o.weight_decay}`);
  if (o.momentum) parts.push(`momentum ${o.momentum}`);
  if (o.clipnorm) parts.push(`gradient norm clipped at ${o.clipnorm}`);
  return parts.join(", ");
}

const EPOCH_CSV_COLUMNS = [
  "epoch", "loss", "accuracy", "val_loss", "val_accuracy", "val_balanced_accuracy", "val_precision", "val_recall", "val_f1",
  "val_auc", "val_pr_auc", "val_tp", "val_fp", "val_tn", "val_fn", "val_positive_predictions", "val_positive_rate",
  "val_asv", "val_asv_gross", "val_signal_return_gross", "val_signal_return_net", "val_signal_costs", "val_positive_signals",
  "val_econ_positive_signals", "val_econ_negative_signals", "val_econ_breakeven_signals", "val_signal_tp", "val_signal_sl",
  "val_signal_timeout", "val_asf", "val_nse", "val_incremental_asv", "val_vtr", "val_vtr_total_return", "val_vtr_initial_equity",
  "val_vtr_final_equity", "val_vtr_executed_trades", "val_vtr_winning_trades", "val_vtr_losing_trades", "val_vtr_breakeven_trades",
  "val_vtr_expired_trades", "val_vtr_avg_trade_return", "val_vtr_profit_factor", "val_vtr_max_drawdown", "val_vtr_sharpe",
  "val_vtr_avg_exposure", "val_vtr_signals_generated", "val_vtr_signals_skipped", "val_incremental_vtr", "learning_rate", "timestamp",
] as const;

function Configuration({ session }: { session: TrainingSession }) {
  const c = session.config;
  const opts = session.options;
  const setup = session.training_setup;
  const opt = opts?.optimizer;
  const cp = checkpointView(session);
  const test = session.evaluation?.test;
  const method = setup?.validation_method ?? c?.validation_method;
  const validation =
    method === "chronological"
      ? `Most recent period${setup?.val_period ? ` (${setup.val_period.join(" to ")})` : ""}${
          isFiniteNum(setup?.purged_overlapping_train_samples) ? `; ${fmtInt(setup?.purged_overlapping_train_samples)} overlapping training charts left out` : ""
        }`
      : method === "random" || c
        ? method === "random"
          ? "Random sample"
          : null
        : null;
  const exp = session.experiment;
  const econ = opts?.economic_costs;
  const exec = opts?.execution;

  return (
    <section>
      <h2 className="text-[14px] font-semibold text-[#FAFAFA]">Recorded configuration</h2>
      <p className="mt-1 mb-2 text-[12.5px] leading-snug text-[#FAFAFA]/50">
        {isProtocol2(session)
          ? "Taken from this run's recorded configuration. Missing fields are omitted, not filled with today's defaults."
          : "This run predates Trainer 2.0. Only the settings that were stored with it are shown."}
      </p>
      <BalancedRows min={260} gap={8}>
        <Group title="Dataset">
          <Facts
            rows={keep([
              ["Name", session.dataset?.name],
              ["Dataset id", session.dataset?.id],
              ["Images", isFiniteNum(session.dataset?.image_count) ? fmtInt(session.dataset.image_count) : null],
              ["Market", marketLabel(session.dataset?.market)],
              ["Training labels", counts(session.train_label_counts)],
              ["Validation labels", counts(session.val_label_counts)],
              ["Test labels", counts(session.test_label_counts)],
            ])}
          />
          <Allocation session={session} />
          <ClassMix label="Training labels" counts={session.train_label_counts} />
          <ClassMix label="Validation labels" counts={session.val_label_counts} />
        </Group>
        <Group title="Model">
          <Facts
            rows={keep([
              ["Model name", session.model_name],
              ["Architecture", session.architecture?.family ?? session.model?.architecture ?? c?.architecture],
              ["Architecture id", session.architecture?.id ?? c?.architecture],
              ["Parameters", isFiniteNum(session.model?.parameters) ? fmtInt(session.model?.parameters) : isFiniteNum(session.architecture?.total_params) ? fmtInt(session.architecture?.total_params) : null],
              ["Trainable parameters", isFiniteNum(session.model?.trainable_parameters) ? fmtInt(session.model?.trainable_parameters) : null],
              ["Image size", c?.image_size ? `${c.image_size[0]} × ${c.image_size[1]} px` : null],
              ["Input pipeline", c?.input_pipeline],
              ["Loss", session.architecture?.loss],
              ["Configuration", c ? (c.use_standard_config ? "Standard" : "Custom") : null],
              ["Protocol", session.trainer_protocol ?? c?.trainer_protocol],
            ])}
          />
        </Group>
        <Group title="Training parameters">
          <Facts
            rows={keep([
              ["Batch size", c?.batch_size],
              ["Maximum epochs", c?.epochs],
              ["Epochs completed", session.summary?.epochs_trained ?? session.epochs_completed],
              ["Random seed", c?.random_seed],
              ["Class weighting", opts ? (opts.class_weighting === "balanced" ? "Balanced (training loss only)" : "None") : null],
              ["Augmentation", opts ? (opts.augmentation?.length ? opts.augmentation.join(", ").replace(/_/g, " ") : "None") : null],
              ["Prediction threshold", session.prediction_threshold ?? opts?.prediction_threshold],
              ["Selection", cp.protocol2 ? `${cp.direction === "max" ? "Highest" : "Lowest"} ${SELECTION_NAME[cp.selectionKey] ?? cp.selectionLabel}` : null],
              [
                "Starting weights",
                opts?.transfer
                  ? opts.transfer.mode === "scratch"
                    ? "Random (from scratch)"
                    : opts.transfer.mode === "frozen"
                      ? "ImageNet, frozen"
                      : `ImageNet, last ${opts.transfer.trainable_layers ?? "—"} layers fine-tuned`
                  : null,
              ],
              ["Resumed", setup?.resumed_from_epoch ? `From the checkpoint after epoch ${setup.resumed_from_epoch}` : null],
              ["Hardware", setup?.device ? `${setup.device}${setup.precision && setup.precision !== "float32" ? ` · ${setup.precision}` : ""}` : null],
            ])}
          />
        </Group>
        <Group title="Optimizer">
          <Facts
            rows={keep([
              ["Recorded optimizer", describeOptimizer(session.architecture?.optimizer) ?? (opt ? `${OPTIMIZER_LABEL[opt.name] ?? opt.name} · learning rate ${opt.learning_rate}` : null)],
              ["Weight decay", opt && "weight_decay" in opt && opt.weight_decay != null ? String(opt.weight_decay) : null],
              ["Momentum", opt && "momentum" in opt && opt.momentum != null ? String(opt.momentum) : null],
            ])}
          />
          {!describeOptimizer(session.architecture?.optimizer) && !opt ? <p className="text-[14px] text-[#FAFAFA]/45">Not recorded for this run.</p> : null}
        </Group>
        <Group title="Learning-rate schedule">
          <Facts
            rows={keep([
              [
                "Schedule",
                session.architecture?.lr_schedule
                  ? SCHEDULE_LABEL[session.architecture.lr_schedule.name] ?? session.architecture.lr_schedule.name
                  : opts?.lr_schedule
                    ? SCHEDULE_LABEL[opts.lr_schedule.name] ?? opts.lr_schedule.name
                    : null,
              ],
            ])}
          />
          {!session.architecture?.lr_schedule && !opts?.lr_schedule ? <p className="text-[14px] text-[#FAFAFA]/45">Not recorded for this run.</p> : null}
        </Group>
        <Group title="Early stopping">
          <Facts
            rows={keep([
              [
                "Enabled",
                session.architecture?.early_stopping
                  ? session.architecture.early_stopping.enabled === false
                    ? "Off"
                    : "On"
                  : opts?.early_stopping
                    ? opts.early_stopping.enabled
                      ? "On"
                      : "Off"
                    : null,
              ],
              ["Monitor", session.architecture?.early_stopping?.monitor ? SELECTION_NAME[session.architecture.early_stopping.monitor] ?? session.architecture.early_stopping.monitor : null],
              ["Patience", session.architecture?.early_stopping?.patience ?? opts?.early_stopping?.patience],
              ["Minimum delta", session.architecture?.early_stopping?.min_delta ?? opts?.early_stopping?.min_delta],
              [
                "Restore best weights",
                session.architecture?.early_stopping ? (session.architecture.early_stopping.restore_best_weights ? "Yes" : "No") : null,
              ],
            ])}
          />
          {!session.architecture?.early_stopping && !opts?.early_stopping ? (
            <p className="text-[14px] text-[#FAFAFA]/45">Not recorded for this run.</p>
          ) : null}
        </Group>
        <Group title="Validation">
          <Facts
            rows={keep([
              ["Method", validation ?? method],
              ["Validation source", opts?.validation_source],
              ["Validation dataset", opts?.validation_dataset_id],
              ["Validation fraction", isFiniteNum(c?.val_split) ? fmtPct(c?.val_split, 0) : null],
              ["Training images", isFiniteNum(session.train_samples) ? fmtInt(session.train_samples) : null],
              ["Validation images", isFiniteNum(session.val_samples) ? fmtInt(session.val_samples) : null],
              [
                "Test images",
                isFiniteNum(session.test_samples) && (session.test_samples ?? 0) > 0
                  ? `${fmtInt(session.test_samples)} · ${test?.status === "reserved_not_evaluated" ? "reserved, not scored" : "scored once at the end"}`
                  : null,
              ],
              ["Test fraction", isFiniteNum(c?.test_fraction) ? fmtPct(c.test_fraction, 0) : isFiniteNum(opts?.test_fraction) ? fmtPct(opts.test_fraction, 0) : null],
              ["Evaluate test", c?.evaluate_test != null ? (c.evaluate_test ? "Yes" : "No") : opts?.evaluate_test != null ? (opts.evaluate_test ? "Yes" : "No") : null],
              ["Purge overlapping windows", opts ? (opts.purge_chart_windows ? "On" : "Off") : null],
              ["Embargo bars", opts?.embargo_bars],
              ["Label horizon", c?.label_horizon_bars != null ? `${c.label_horizon_bars} bars${c.label_timeframe ? ` · ${c.label_timeframe}` : ""}` : null],
              ["Label horizon source", c?.label_horizon_source],
            ])}
          />
        </Group>
        {(econ || exec || cp.methodology === "economic") && (
          <Group title="Economic settings">
            <Facts
              rows={keep([
                ["Commission", econ?.commission_pct != null ? String(econ.commission_pct) : null],
                ["Slippage", econ?.slippage_pct != null ? String(econ.slippage_pct) : null],
                ["Starting capital", exec?.starting_capital],
                ["Position size", exec?.position_size_pct],
                ["Max exposure", exec?.max_exposure_pct],
                ["Max concurrent positions", exec?.max_concurrent_positions],
                ["Max trades per day", exec?.max_trades_per_day],
              ])}
            />
            {!econ && !exec ? <p className="text-[14px] text-[#FAFAFA]/45">No execution or cost settings were recorded.</p> : null}
          </Group>
        )}
        {(opts?.research_retention || session.research) && (
          <Group title="Research retention">
            <Facts
              rows={keep([
                [
                  "Retention",
                  RESEARCH_RETENTION_LABEL[(opts?.research_retention || session.research?.retention || "standard") as ResearchRetention] ||
                    opts?.research_retention ||
                    session.research?.retention,
                ],
                ["Criteria", (opts?.research_criteria || session.research?.criteria || []).join(", ") || null],
                ["Primary metric", session.research?.primary_metric],
              ])}
            />
          </Group>
        )}
        {exp ? (
          <Group title="Experiment">
            <Facts
              rows={keep([
                ["Preset", exp.preset],
                ["Origin", exp.origin],
                ["Origin kind", exp.origin_kind],
                ["Variant", exp.variant_key],
                ["Replicate", exp.replicate],
                ["Selection record", exp.selection],
                ["Changed fields", exp.changed?.length ? exp.changed.join(", ") : null],
                [
                  "Parent run",
                  exp.parent_run_id ? (
                    <Link className="underline-offset-2 hover:underline" to={pilotSessionPath(exp.parent_run_id)}>
                      {exp.parent_run_id}
                    </Link>
                  ) : null,
                ],
                [
                  "Anchor run",
                  exp.anchor_run_id && exp.anchor_run_id !== exp.parent_run_id ? (
                    <Link className="underline-offset-2 hover:underline" to={pilotSessionPath(exp.anchor_run_id)}>
                      {exp.anchor_run_id}
                    </Link>
                  ) : null,
                ],
              ])}
            />
          </Group>
        ) : null}
      </BalancedRows>
    </section>
  );
}

function Architecture({ session }: { session: TrainingSession }) {
  const arch = session.architecture;
  const params = session.model?.parameters ?? arch?.total_params;
  const es = arch?.early_stopping;
  const reg = arch?.regularization;
  return (
    <section className={surface}>
      <h2 className="text-[17px] font-semibold text-[#FAFAFA]">Architecture</h2>
      <p className="mt-1.5 text-[13.5px] text-[#FAFAFA]/55">
        {arch ? `${arch.family}${isFiniteNum(params) ? ` · ${fmtInt(params)} parameters` : ""}` : "Architecture was not stored with this run."}
      </p>
      {arch?.stages?.length && !arch.layers?.length ? (
        <ol className="mt-4 space-y-1.5 text-[14px]">
          {arch.stages.map((s) => (
            <li key={s} className="border-t border-[#2E2E2E] pt-1.5 text-[#FAFAFA]/80">
              {s}
            </li>
          ))}
        </ol>
      ) : null}
      {arch?.layers?.length && isFiniteNum(params) && params > 0 ? (
        <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-[#2A2A2A]" role="img" aria-label="Parameter share by layer">
          {arch.layers.filter((l) => l.params > 0).map((l) => (
            <div key={l.name} title={`${l.name}: ${fmtInt(l.params)}`} className="h-full bg-[#FAFAFA]/70" style={{ width: `${(l.params / params) * 100}%` }} />
          ))}
        </div>
      ) : null}
      {arch?.layers?.length ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-[13px] text-[#FAFAFA]/60">Layer table</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left text-[14px]">
            <thead>
              <tr className="text-[13px] text-[#FAFAFA]/45">
                <th className="py-2 font-medium">Layer</th>
                <th className="py-2 font-medium">Output shape</th>
                <th className="py-2 text-right font-medium">Parameters</th>
              </tr>
            </thead>
            <tbody>
              {arch.layers.map((l, i) => (
                <tr key={i} className="border-t border-[#2E2E2E]">
                  <td className="py-2 text-[#FAFAFA]/85">
                    {l.name}
                    {l.activation ? <span className="ml-2 text-[#FAFAFA]/40">{l.activation}</span> : null}
                  </td>
                  <td className="py-2 font-digits tabular-nums text-[#FAFAFA]/60">{l.shape ? l.shape.join(" × ") : MISSING}</td>
                  <td className="py-2 text-right font-digits tabular-nums text-[#FAFAFA]/60">{l.params ? fmtInt(l.params) : MISSING}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </details>
      ) : null}
      {arch ? (
        <p className="mt-4 text-[13.5px] leading-relaxed text-[#FAFAFA]/55">
          Loss {arch.loss}; optimizer {describeOptimizer(arch.optimizer) ?? "not recorded"}
          {arch.lr_schedule && arch.lr_schedule.name !== "constant" ? `; learning rate ${SCHEDULE_LABEL[arch.lr_schedule.name]?.toLowerCase() ?? arch.lr_schedule.name}` : ""}
          {reg && (reg.dropout != null || reg.l2) ? `; ${[reg.dropout != null ? `dropout ${reg.dropout}` : null, reg.l2 ? `L2 ${reg.l2}` : null].filter(Boolean).join(", ")}` : ""}
          .{" "}
          {es
            ? es.enabled === false
              ? `No early stopping; the best ${SELECTION_NAME[es.monitor] ?? es.monitor} epoch is kept.`
              : `Early stopping monitors ${SELECTION_NAME[es.monitor] ?? es.monitor} with patience ${es.patience} and restores the best weights.`
            : null}
        </p>
      ) : null}
    </section>
  );
}

function Allocation({ session }: { session: TrainingSession }) {
  const plan = session.split;
  const parts = plan
    ? (["train", "val", "test"] as const)
        .filter((k) => plan.partitions[k])
        .map((k) => ({ key: k, n: plan.partitions[k]!.samples }))
    : [
        { key: "train" as const, n: session.train_samples ?? 0 },
        { key: "val" as const, n: session.val_samples ?? 0 },
        { key: "test" as const, n: session.test_samples ?? 0 },
      ].filter((p) => p.n > 0);
  const excluded = plan?.excluded_total ?? 0;
  const total = parts.reduce((s, p) => s + p.n, 0) + excluded;
  if (!total) return null;
  const swatch: Record<string, string> = {
    train: "bg-[#A6ECC8]",
    val: "bg-[#FAFAFA]/45",
    test: "bg-[#6B6B6B]",
    excluded: "bg-[repeating-linear-gradient(135deg,#3a3a3a_0_3px,#1f1f1f_3px_6px)]",
  };
  const label: Record<string, string> = { train: "Training", val: "Validation", test: "Test", excluded: "Purged" };
  const bars = [...parts, ...(excluded ? [{ key: "excluded", n: excluded }] : [])];
  return (
    <div className="mb-4">
      <div className="flex h-2.5 overflow-hidden rounded-full bg-[#141414]" role="img" aria-label={bars.map((p) => `${label[p.key]} ${fmtInt(p.n)}`).join(", ")}>
        {bars.map((p) => (
          <div key={p.key} className={cx("h-full", swatch[p.key])} style={{ width: `${(p.n / total) * 100}%` }} />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-[#FAFAFA]/60">
        {bars.map((p) => (
          <li key={p.key} className="flex items-center gap-1.5">
            <span className={cx("h-2 w-2 rounded-full", swatch[p.key])} />
            {label[p.key]} <span className="font-digits tabular-nums text-[#FAFAFA]/45">{fmtInt(p.n)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Split({ session }: { session: TrainingSession }) {
  const c = session.config;
  return (
    <section className={surface} data-help="train-split-recorded">
      <h2 className="text-[17px] font-semibold text-[#FAFAFA]">Data split</h2>
      <p className="mt-1.5 mb-4 max-w-3xl text-[13.5px] leading-relaxed text-[#FAFAFA]/55">
        {session.split
          ? "Recorded when training started. This is the stored partition plan, not a new preview. The exact chart lists are stored with the run."
          : "A full split plan was not stored. Counts below are the recorded sample totals only."}
      </p>
      <Allocation session={session} />
      {session.split ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-[13px] text-[#FAFAFA]/60">Recorded split plan</summary>
          <div className="mt-2">
        <SplitPreviewView
          data={{
            ok: true,
            plan: session.split,
            label_window: {
              label_horizon_bars: c?.label_horizon_bars,
              label_timeframe: c?.label_timeframe,
              label_horizon_source: c?.label_horizon_source ?? null,
            },
          }}
          loading={false}
          error={null}
        />
          </div>
        </details>
      ) : null}
    </section>
  );
}

function Diagnostics({ session }: { session: TrainingSession }) {
  const r = session.reproducibility;
  const model = session.model;
  const env = (r?.environment ?? {}) as Record<string, unknown>;
  const opts = session.options;
  const stop = stoppingText(session);
  const short = (s?: string | null) => (s ? `${s.slice(0, 12)}…` : null);
  if (!r && !model && !stop) return null;
  return (
    <section className={surface} data-help="train-diagnostics">
      <details>
      <summary className="cursor-pointer text-[15px] font-semibold text-[#FAFAFA]">Diagnostics</summary>
      <p className="mt-3 mb-3 text-[13px] text-[#FAFAFA]/55">How the run ended, what was trained, and what is needed to reproduce it.</p>
      <Facts
        rows={keep([
          ["Stopped because", stop],
          [
            "Kept epoch",
            session.checkpoint_selection?.status === "no_eligible_checkpoint" || session.summary?.saved_weights_are_fallback
              ? `Epoch ${session.summary?.saved_weights_epoch ?? session.checkpoint_selection?.fallback_epoch ?? "—"} (fallback recovery weights; no eligible checkpoint)`
              : session.best_epoch
                ? `${session.best_epoch} (best ${checkpointView(session).selectionLabel})`
                : null,
          ],
          ["Forward pass", isFiniteNum(model?.forward_gflops) ? `${fmtNum(model?.forward_gflops, 2)} GFLOPs per image` : null],
          ["Deterministic operations", r ? (r.op_determinism ? "On" : "Off") : opts ? (opts.deterministic_ops ? "On" : "Off") : null],
          ["Random seed", r?.random_seed],
          ["Seeded", r?.seeded?.length ? r.seeded.join(", ") : null],
          ["Sample order", r?.sample_order],
          ["Software", env.tensorflow ? `TensorFlow ${String(env.tensorflow)} · Keras ${String(env.keras ?? "?")}` : null],
          ["Device", env.device ? `${String(env.device)}${env.machine ? ` · ${String(env.machine)}` : ""}` : null],
          ["Dataset manifest", short(session.split?.manifest_sha256)],
          ["Weights fingerprint", short(r?.weights_sha256)],
        ])}
      />
      {r ? (
        <p className="mt-3 text-[13px] leading-relaxed text-[#FAFAFA]/50">
          Same dataset manifest, settings, seed, software and hardware reproduce the same weights fingerprint. A different CPU type or a GPU can change the last decimal places.
        </p>
      ) : null}
      </details>
    </section>
  );
}

function EpochLog({ session, message }: { session: TrainingSession; message?: string }) {
  const [open, setOpen] = useState(false);
  const rows = useMemo(() => [...(session.history ?? [])].sort((a, b) => b.epoch - a.epoch), [session.history]);
  const chronological = useMemo(() => [...(session.history ?? [])].sort((a, b) => a.epoch - b.epoch), [session.history]);
  const economic = sessionMethodology(session) === "economic";
  const hasV2 = rows.some((r) => isFiniteNum(r.val_auc) || isFiniteNum(r.learning_rate) || isFiniteNum(r.val_precision));
  const saved = session.summary?.saved_weights_epoch ?? session.best_epoch;
  const exportCsv = () => {
    if (!chronological.length) return;
    downloadText(
      `training_${session.run_id}_epochs.csv`,
      toCsv(
        chronological as unknown as Record<string, unknown>[],
        EPOCH_CSV_COLUMNS.map((key) => ({ key })),
      ),
    );
  };
  return (
    <section className={surface}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[17px] font-semibold text-[#FAFAFA]">Epoch log</h2>
          {message ? <p className="mt-1 text-[13px] text-[#FAFAFA]/45">Latest message: {message}</p> : null}
        </div>
        <div className="flex items-center gap-3">
          {chronological.length ? (
            <button type="button" onClick={exportCsv} className="rounded-lg border border-[#2E2E2E] px-3 py-1.5 text-[13px] text-[#FAFAFA]/75 hover:text-[#FAFAFA]">
              Download metrics CSV
            </button>
          ) : null}
          <button type="button" onClick={() => setOpen((v) => !v)} className="text-[13px] text-[#FAFAFA]/50 hover:text-[#FAFAFA]" aria-expanded={open}>
            {open ? "Hide" : "Show"}
          </button>
        </div>
      </div>
      {open ? (
        <div className="mt-4 overflow-x-auto">
          {rows.length ? (
            <div className="max-h-[28rem] overflow-y-auto">
              <table className="w-full min-w-[720px] text-left font-digits text-[13px] tabular-nums">
                <thead className="sticky top-0 bg-[#0D0D0D] text-[13px] text-[#FAFAFA]/45">
                  <tr>
                    <th className="py-2 font-medium">Epoch</th>
                    <th className="py-2 font-medium">Finished</th>
                    <th className="py-2 text-right font-medium">Loss</th>
                    <th className="py-2 text-right font-medium">Val. loss</th>
                    {economic ? (
                      <>
                        <th className="py-2 text-right font-medium">Precision</th>
                        <th className="py-2 text-right font-medium">Pos.</th>
                        <th className="py-2 text-right font-medium">NSE</th>
                        <th className="py-2 text-right font-medium">ASV</th>
                        <th className="py-2 text-right font-medium">VTR</th>
                        <th className="py-2 text-right font-medium">Trades</th>
                        <th className="py-2 text-right font-medium">LR</th>
                      </>
                    ) : hasV2 ? (
                      <>
                        <th className="py-2 text-right font-medium">Acc.</th>
                        <th className="py-2 text-right font-medium">Bal. acc.</th>
                        <th className="py-2 text-right font-medium">Precision</th>
                        <th className="py-2 text-right font-medium">Recall</th>
                        <th className="py-2 text-right font-medium">ROC-AUC</th>
                        <th className="py-2 text-right font-medium">LR</th>
                      </>
                    ) : (
                      <th className="py-2 text-right font-medium">Val. acc.</th>
                    )}
                  </tr>
                </thead>
                <tbody className="text-[#FAFAFA]/75">
                  {rows.map((r) => (
                    <tr key={r.epoch} className={cx("border-t border-[#2E2E2E]", r.epoch === saved && "text-[#FAFAFA]")}>
                      <td className="py-1.5">
                        {r.epoch}
                        {r.epoch === saved ? <span className="ml-2 font-sans text-[12px] text-[#FAFAFA]/80">selected</span> : null}
                        {r.epoch === session.best_epoch && r.epoch !== saved ? <span className="ml-2 font-sans text-[12px] text-[#FAFAFA]/40">best</span> : null}
                      </td>
                      <td className="py-1.5 text-[#FAFAFA]/45">{r.timestamp ? new Date(r.timestamp * 1000).toLocaleTimeString("en-GB") : MISSING}</td>
                      <td className="py-1.5 text-right">{fmtNum(r.loss, 4)}</td>
                      <td className="py-1.5 text-right">{fmtNum(r.val_loss, 4)}</td>
                      {economic ? (
                        <>
                          <td className="py-1.5 text-right">{fmtPct(r.val_precision, 1)}</td>
                          <td className="py-1.5 text-right">{isFiniteNum(r.val_positive_predictions) ? fmtInt(r.val_positive_predictions) : MISSING}</td>
                          <td className="py-1.5 text-right">{isFiniteNum(r.val_nse) ? fmtPct(r.val_nse, 2) : MISSING}</td>
                          <td className="py-1.5 text-right">{isFiniteNum(r.val_asv) ? `${fmtNum(r.val_asv * 100, 1)}%` : MISSING}</td>
                          <td className="py-1.5 text-right">{isFiniteNum(r.val_vtr) ? `${fmtNum(r.val_vtr * 100, 1)}%` : MISSING}</td>
                          <td className="py-1.5 text-right">{isFiniteNum(r.val_vtr_executed_trades) ? fmtInt(r.val_vtr_executed_trades) : MISSING}</td>
                          <td className="py-1.5 text-right">{isFiniteNum(r.learning_rate) ? r.learning_rate.toExponential(2) : MISSING}</td>
                        </>
                      ) : hasV2 ? (
                        <>
                          <td className="py-1.5 text-right">{fmtPct(r.val_accuracy, 1)}</td>
                          <td className="py-1.5 text-right">{fmtPct(r.val_balanced_accuracy, 1)}</td>
                          <td className="py-1.5 text-right">{fmtPct(r.val_precision, 1)}</td>
                          <td className="py-1.5 text-right">{fmtPct(r.val_recall, 1)}</td>
                          <td className="py-1.5 text-right">{fmtNum(r.val_auc, 3)}</td>
                          <td className="py-1.5 text-right">{isFiniteNum(r.learning_rate) ? r.learning_rate.toExponential(2) : MISSING}</td>
                        </>
                      ) : (
                        <td className="py-1.5 text-right">{fmtPct(r.val_accuracy, 1)}</td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-[14px] text-[#FAFAFA]/45">No epochs recorded.</p>
          )}
        </div>
      ) : null}
    </section>
  );
}

function Runtime({ session }: { session: TrainingSession }) {
  const elapsed = elapsedSeconds(session, Date.now() / 1000);
  const rows = session.timings ? timingRows(session.timings) : [];
  const t = session.timings;
  const measured = t && isFiniteNum(t.measured_seconds) ? t.measured_seconds : rows.reduce((sum, r) => sum + r.seconds, 0);
  const compute = runCompute(session);
  const last = finalEpochRow(session);
  const cp = checkpointView(session);
  const finalFields: [string, string][] = [];
  if (last) {
    const keys: [string, string][] = [
      ["loss", "Training loss"],
      ["accuracy", "Training accuracy"],
      ["val_loss", "Validation loss"],
      ["val_accuracy", "Validation accuracy"],
      ["val_label_1_recall", "Validation recall (label 1)"],
      ["val_precision", "Validation precision"],
      ["val_asv", "ASV"],
      ["val_vtr", "VTR"],
      ["val_positive_signals", "Positive signals"],
      ["val_nse", "Net expectancy"],
      ["val_vtr_executed_trades", "Executed trades"],
      ["val_vtr_max_drawdown", "Max drawdown"],
      ["val_vtr_profit_factor", "Profit factor"],
    ];
    for (const [key, label] of keys) {
      const raw = epochField(last, key);
      if (isFiniteNum(raw)) finalFields.push([label, formatEpochMetric(key, raw)]);
    }
  }
  const facts = [
    null,
    t && isFiniteNum(t.train_images_per_second) ? `${fmtNum(t.train_images_per_second, 1)} training images/s` : null,
    t && isFiniteNum(t.cpu_utilization) && isFiniteNum(t.cpu_count) ? `${fmtNum(t.cpu_utilization, 1)} of ${t.cpu_count} CPU cores busy on average` : null,
    t && isFiniteNum(t.peak_rss_mb) ? `Peak memory ${fmtInt(t.peak_rss_mb)} MB` : null,
    t && isFiniteNum(t.model_file_mb) ? `Model file ${fmtNum(t.model_file_mb, 1)} MB` : null,
  ].filter(Boolean);
  return (
    <section className={surface} data-help="train-timings">
      <div className="flex items-center gap-2">
        <h2 className="text-[14px] font-semibold text-[#FAFAFA]">Runtime</h2>
        <PilotInfo label="About runtime figures">
          <p>Wall clock is the recorded start time to the recorded finish time. It is not the sum of the phase timers.</p>
          <p>Phase shares use only phases that were measured for this run. They are not a percentage of wall-clock duration.</p>
          <p>Training FLOPs are an estimate. The final-epoch row is the last completed epoch, which is the saved checkpoint only when the two epochs match.</p>
        </PilotInfo>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-4">
        <div>
          <p className="text-[12px] text-[#FAFAFA]/50">Wall clock</p>
          <p className="mt-1 font-digits text-[22px] font-semibold tabular-nums text-[#FAFAFA]">{elapsed != null ? fmtClock(elapsed) : MISSING}</p>
        </div>
        <div>
          <p className="text-[12px] text-[#FAFAFA]/50">Measured phases</p>
          <p className="mt-1 font-digits text-[22px] font-semibold tabular-nums text-[#FAFAFA]">
            {measured > 0 ? fmtClock(measured) : MISSING}
          </p>
        </div>
        <div>
          <p className="text-[12px] text-[#FAFAFA]/50">Epoch timestamp gap</p>
          <p className="mt-1 font-digits text-[22px] font-semibold tabular-nums text-[#FAFAFA]">
            {isFiniteNum(session.mean_epoch_seconds) ? fmtDuration(session.mean_epoch_seconds) : MISSING}
          </p>
          <p className="mt-1 text-[11px] leading-snug text-[#FAFAFA]/40">Mean gap between recorded epoch-end timestamps.</p>
        </div>
        {t && isFiniteNum(t.epoch_seconds_median) ? (
          <div>
            <p className="text-[12px] text-[#FAFAFA]/50">Instrumented epoch</p>
            <p className="mt-1 font-digits text-[22px] font-semibold tabular-nums text-[#FAFAFA]">{fmtDuration(t.epoch_seconds_median)}</p>
            <p className="mt-1 text-[11px] leading-snug text-[#FAFAFA]/40">Median of the runner’s per-epoch timers.</p>
          </div>
        ) : null}
        <div>
          <p className="text-[13px] text-[#FAFAFA]/50">Started</p>
          <p className="mt-1 text-[15px] text-[#FAFAFA]/85">{session.started_at ? fmtDateTime(session.started_at) : MISSING}</p>
        </div>
        <div>
          <p className="text-[13px] text-[#FAFAFA]/50">Finished</p>
          <p className="mt-1 text-[15px] text-[#FAFAFA]/85">{session.finished_at ? fmtDateTime(session.finished_at) : MISSING}</p>
        </div>
      </div>
      {rows.length ? (
        <div className="mt-3">
          {elapsed != null && measured > 0 && Math.abs(elapsed - measured) > Math.max(30, elapsed * 0.15) ? (
            <p className="mb-2 text-[12.5px] leading-snug text-amber-100/80">
              Recorded phases sum to {fmtClock(measured)}. Wall-clock duration is {fmtClock(elapsed)}. The difference is not assigned to a recorded phase. The bar below is a share of measured phase time only, not of wall-clock duration.
            </p>
          ) : (
            <p className="mb-2 text-[12px] text-[#FAFAFA]/40">Phase bars are shares of measured phase time, not of wall-clock duration.</p>
          )}
          <div className="flex h-2 overflow-hidden rounded-full bg-[#141414]" role="img" aria-label="Share of measured phase time">
            {rows.map((r) => (
              <span key={r.key} title={`${r.label}: ${fmtPhaseSeconds(r.seconds)}`} className="h-full border-l border-black first:border-l-0" style={{ width: `${r.share * 100}%`, background: r.largest ? "rgba(250,250,250,0.85)" : "rgba(250,250,250,0.28)" }} />
            ))}
          </div>
          <table className="mt-2 w-full text-[12.5px]">
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t border-[#2E2E2E]">
                  <td className="py-1 text-[#FAFAFA]/80" title={r.detail}>
                    {r.label}
                    <span className="ml-2 hidden text-[11px] text-[#FAFAFA]/40 lg:inline">{r.detail}</span>
                  </td>
                  <td className="py-1 text-right font-digits tabular-nums text-[#FAFAFA]/70">{fmtPhaseSeconds(r.seconds)}</td>
                  <td className="w-14 py-1 text-right font-digits tabular-nums text-[#FAFAFA]/45" title="Share of measured phase time">{fmtPct(r.share, r.share < 0.01 ? 1 : 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {facts.length ? <p className="mt-2 text-[13px] text-[#FAFAFA]/45">{facts.join(" · ")}.</p> : null}
        </div>
      ) : (
        <p className="mt-4 text-[13.5px] text-[#FAFAFA]/45">Phase timings were not recorded for this run.</p>
      )}
      <div className="mt-3 grid gap-3 border-t border-[#2E2E2E] pt-3 sm:grid-cols-2 lg:grid-cols-4" data-help="train-computation">
        {[
          ["Training images processed", compute.imagesProcessed != null ? fmtInt(compute.imagesProcessed) : MISSING],
          ["Optimizer steps", compute.optimizerSteps != null ? fmtInt(compute.optimizerSteps) : MISSING],
          ["Parameter updates", compute.parameterUpdates != null ? fmtSci(compute.parameterUpdates) : MISSING],
          ["Training FLOPs (estimate)", compute.trainingFlopsEstimate != null ? fmtSci(compute.trainingFlopsEstimate) : MISSING],
        ].map(([k, v]) => (
          <div key={k}>
            <p className="text-[13px] text-[#FAFAFA]/50">{k}</p>
            <p className="mt-1 font-digits text-[20px] font-semibold tabular-nums text-[#FAFAFA]">{v}</p>
          </div>
        ))}
      </div>
      {compute.learningRate ? (
        <p className="mt-3 text-[13px] text-[#FAFAFA]/45">
          Learning rate {fmtSci(compute.learningRate.value)} · {compute.learningRate.source}
          {compute.forwardFlops != null
            ? ` · forward ${fmtNum(compute.forwardFlops / 1e9, compute.forwardFlops / 1e9 < 10 ? 3 : 1)} GFLOPs per image (${compute.forwardFlopsSource === "measured" ? "counted from the saved model" : "from the layer shapes"})`
            : ""}
        </p>
      ) : null}
      {last ? (
        <div className="mt-3 border-t border-[#2E2E2E] pt-3">
          <h3 className="text-[14px] font-medium text-[#FAFAFA]">
            Final epoch {last.epoch}
            {cp.finalIsSaved ? " · this is the saved checkpoint" : " · not the saved checkpoint"}
          </h3>
          <Facts rows={finalFields} />
        </div>
      ) : null}
    </section>
  );
}

function Summary({ session }: { session: TrainingSession }) {
  const elapsed = elapsedSeconds(session, Date.now() / 1000);
  const images = session.dataset?.image_count;
  const params = session.model?.parameters ?? session.architecture?.total_params;
  const size = session.config?.image_size;
  const items: [string, string][] = [];
  if (isFiniteNum(images)) items.push(["Source images", fmtInt(images)]);
  if (isFiniteNum(params)) items.push(["Parameters", fmtInt(params)]);
  if (size && size.length >= 2) items.push(["Image", `${size[0]} × ${size[1]}`]);
  if (elapsed != null) items.push(["Wall clock", fmtClock(elapsed)]);
  if (!items.length) return null;
  return (
    <section className="overflow-hidden rounded-xl border border-[#2E2E2E] bg-[#0D0D0D]" aria-label="Configuration summary" data-config-summary="">
      <div className="grid" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
        {items.map(([label, value]) => (
          <div key={label} className="min-w-0 border-r border-[#2E2E2E] px-3 py-2 last:border-r-0">
            <p className="truncate text-[12px] leading-none text-[#FAFAFA]/50">{label}</p>
            <p className="mt-1.5 font-digits text-[22px] font-semibold leading-none tabular-nums text-[#FAFAFA]">{value}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

export function TrainerPilotProvenance({ session, message }: { session: TrainingSession; message?: string }) {
  return (
    <div className="space-y-2" role="tabpanel" id="results-panel-configuration" aria-labelledby="results-tab-configuration">
      <Summary session={session} />
      <Configuration session={session} />
      <BalancedRows min={320} gap={8}>
        <Architecture session={session} />
        <Split session={session} />
      </BalancedRows>
      <Runtime session={session} />
      <Diagnostics session={session} />
      <EpochLog session={session} message={message} />
    </div>
  );
}
