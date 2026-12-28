import { useState } from "react";
import type { PartitionMetrics, TrainingSession } from "@/lib/api";
import { fmtInt, fmtNum, isFiniteNum } from "@/lib/viz/format";
import { cx } from "@/features/review/components/primitives";
import { histogramShares } from "@/features/trainer/evaluation";
import { PilotInfo } from "./PilotInfo";
import { PilotWarning } from "./PilotFields";
import { PilotCurveSet } from "./PilotResultsCharts";
import { BalancedRows, focusRing } from "./PilotLayout";
import { trainingObservation } from "@/features/workflow/evidence";
import { ResultObservation } from "@/features/workflow/observation";
import { ComponentErrorBoundary } from "@/features/reliability/ErrorBoundary";
import {
  baselineTag,
  checkpointView,
  economicFigures,
  findings,
  fmtMetricCell,
  groupedMetricRows,
  selectionName,
  validationCaveat,
  type EconFigure,
} from "./resultsModel";

const surface = "rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2.5";

function labelMix(counts?: Record<string, number> | null) {
  if (!counts) return null;
  const n0 = counts["0"] ?? 0;
  const n1 = counts["1"] ?? 0;
  const n = n0 + n1;
  return n ? `${fmtInt(n0)} / ${fmtInt(n1)} (${fmtInt(Math.round((n1 / n) * 100))}% label 1)` : null;
}

function ConfusionMatrix({ m }: { m: PartitionMetrics }) {
  const cm = m.confusion_matrix?.rows_true_cols_pred;
  if (!cm || cm.length !== 2) return null;
  const names = [
    ["True negative", "False positive"],
    ["False negative", "True positive"],
  ];
  const threshold = isFiniteNum(m.threshold) ? m.threshold : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-2 flex items-center gap-2 text-[13px]">
        <h3 className="font-medium text-[#FAFAFA]">Confusion matrix</h3>
        <PilotInfo label="How to read the confusion matrix">
          <p>Rows are the actual label. Columns are the predicted label{threshold == null ? ". The threshold for this matrix was not recorded." : ` at threshold ${threshold}.`} Counts are charts, not percentages. A true negative is actual 0 predicted 0. A false positive is actual 0 predicted 1. A false negative is actual 1 predicted 0. A true positive is actual 1 predicted 1.</p>
        </PilotInfo>
        <span className="text-[#FAFAFA]/45">· {threshold == null ? "Threshold not recorded" : `Threshold ${threshold}`}</span>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center [container-type:size]">
        <div
          className="grid gap-1.5"
          style={{ width: "min(100cqw, 100cqh)", height: "min(100cqw, 100cqh)", gridTemplateColumns: "1.25rem 1fr 1fr", gridTemplateRows: "0.9rem 0.9rem 1fr 1fr" }}
          data-confusion-matrix=""
        >
          <span className="col-start-2 col-span-2 text-center text-[11px] font-medium tracking-wide text-[#FAFAFA]/45">Predicted</span>
          <span className="col-start-2 text-center font-digits text-[12px] text-[#FAFAFA]/55">0</span>
          <span className="col-start-3 text-center font-digits text-[12px] text-[#FAFAFA]/55">1</span>
          <span className="col-start-1 row-start-3 row-span-2 flex items-center justify-center text-[11px] font-medium tracking-wide text-[#FAFAFA]/45" style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}>
            Actual
          </span>
          {cm.map((row, i) =>
            row.map((count, j) => {
              const correct = i === j;
              return (
                <div
                  key={`${i}-${j}`}
                  className={cx(
                    "flex min-h-0 flex-col items-center justify-center rounded-lg border bg-black px-1",
                    correct ? "border-[#FAFAFA]/45" : "border-[#2E2E2E]",
                  )}
                  style={{ gridColumn: j + 2, gridRow: i + 3 }}
                >
                  <p className="font-digits text-[28px] font-semibold leading-none tabular-nums text-[#FAFAFA]">{fmtInt(count)}</p>
                  <p className="mt-1 text-center text-[11px] leading-tight text-[#FAFAFA]/50">{names[i]?.[j]}</p>
                </div>
              );
            }),
          )}
        </div>
      </div>
    </div>
  );
}

function ProbabilityHistogram({ m }: { m: PartitionMetrics }) {
  const h = m.probability_histogram;
  if (!h) return null;
  const bins = histogramShares(h);
  const max = Math.max(0.0001, ...bins.flatMap((b) => [b.label0, b.label1]));
  const threshold = isFiniteNum(m.threshold) ? m.threshold : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <h3 className="font-medium text-[#FAFAFA]">Prediction probabilities</h3>
        <PilotInfo label="About the probability histogram">
          <p>
            Each bar is one recorded bin of the predicted probability of label 1. Heights are the share of that true label falling in the bin, so unequal class sizes stay comparable. The distribution is not smoothed. {threshold == null ? "No threshold line is drawn because this histogram did not record one." : "The line is the recorded classification threshold."}
          </p>
        </PilotInfo>
        <span className="text-[12px] text-[#FAFAFA]/50">
          Label 1
          {isFiniteNum(m.mean_probability) ? ` · mean ${fmtNum(m.mean_probability, 3)}` : ""}
          {threshold == null ? " · threshold not recorded" : ` · threshold ${threshold}`}
        </span>
      </div>
      <div className="relative min-h-[160px] flex-1" role="img" aria-label="Probability histogram per true label" data-histogram-plot="">
        <div className="absolute inset-x-0 bottom-0 top-0 flex items-end gap-[3px]">
          {bins.map((b, i) => {
            const n0 = h.label_0[i] ?? 0;
            const n1 = h.label_1[i] ?? 0;
            return (
              <div
                key={b.from}
                className="flex h-full flex-1 items-end gap-px"
                title={`${b.from.toFixed(2)}–${b.to.toFixed(2)}: label 0 ${n0} charts (${Math.round(b.label0 * 100)}%), label 1 ${n1} charts (${Math.round(b.label1 * 100)}%)`}
              >
                <span className="flex-1 rounded-t-sm bg-[#FAFAFA]/85" style={{ height: `${(b.label0 / max) * 100}%` }} />
                <span className="flex-1 rounded-t-sm bg-[#A6ECC8]/80" style={{ height: `${(b.label1 / max) * 100}%` }} />
              </div>
            );
          })}
        </div>
        {threshold != null ? (
          <div
            className="pointer-events-none absolute bottom-0 top-0 border-l border-[#FAFAFA]/50"
            style={{ left: `${Math.min(100, Math.max(0, threshold * 100))}%` }}
            aria-hidden
          />
        ) : null}
      </div>
      <div className="mt-1 flex justify-between font-digits text-[12px] tabular-nums text-[#FAFAFA]/45">
        <span>0</span>
        <span>{threshold == null ? "" : threshold}</span>
        <span>1</span>
      </div>
      <p className="mt-1.5 flex flex-wrap gap-3 text-[12px] text-[#FAFAFA]/55">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-sm bg-[#FAFAFA]/85" /> True label 0
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-sm bg-[#A6ECC8]/80" /> True label 1
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 border-l border-[#FAFAFA]/50" /> Threshold
        </span>
      </p>
    </div>
  );
}

function MetricTables({ m }: { m: PartitionMetrics }) {
  const groups = groupedMetricRows(m);
  return (
    <div className="space-y-2">
      {groups.map((g) => (
        <div key={g.id}>
          <h3 className="mb-1 text-[11px] font-medium uppercase tracking-[0.08em] text-[#FAFAFA]/40">{g.title}</h3>
          <div>
            <table className="w-full table-fixed text-left text-[12px]">
              <colgroup>
                <col className="w-[44%]" />
                <col className="w-[32%]" />
                <col className="w-[24%]" />
              </colgroup>
              <thead>
                <tr className="text-[13px] text-[#FAFAFA]/45">
                  <th className="py-1 font-medium">Metric</th>
                  <th className="py-1 text-right font-medium">Model</th>
                  <th className="py-1 text-right font-medium">Baseline</th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map((r) => {
                  const tag = baselineTag(r, m);
                  const undefinedCell = r.model == null && r.undefinedReason;
                  return (
                    <tr key={r.key} className="border-t border-[#2E2E2E]">
                      <td className="truncate py-1 text-[#FAFAFA]/80" title={r.label}>{r.label}</td>
                      <td className="whitespace-nowrap py-1 text-right font-digits tabular-nums text-[#FAFAFA]" title={r.undefinedReason || tag?.title}>
                        {undefinedCell ? <span className="text-[#FAFAFA]/45">Undefined</span> : fmtMetricCell(r, r.model)}
                        {tag ? (
                          <span
                            className={cx(
                              "ml-1.5 text-[10px]",
                              tag.tone === "positive" ? "text-[#6EE7B7]" : tag.tone === "negative" ? "text-[#FCA5A5]" : "text-[#FAFAFA]/40",
                            )}
                          >
                            {tag.text}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-1 text-right font-digits tabular-nums text-[#FAFAFA]/55" title={r.baselineNote}>{fmtMetricCell(r, r.baseline)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      <details className="text-[12px] text-[#FAFAFA]/55">
        <summary className={cx(focusRing, "cursor-pointer rounded-sm")}>Baseline definitions</summary>
        <ul className="mt-1 space-y-1">
          {groups.flatMap((g) => g.rows).filter((r) => r.baselineNote || r.undefinedReason).map((r) => (
            <li key={r.key}>
              <span className="text-[#FAFAFA]/75">{r.label}.</span> {r.undefinedReason || r.baselineNote}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function EvalStrip({ m }: { m: PartitionMetrics }) {
  const want = ["accuracy", "balanced_accuracy", "roc_auc", "pr_auc"];
  const rows = groupedMetricRows(m).flatMap((g) => g.rows).filter((r) => want.includes(r.key));
  if (!rows.length) return null;
  return (
    <section className="overflow-hidden rounded-xl border border-[#2E2E2E] bg-[#0D0D0D]" aria-label="Evaluation metrics" data-eval-strip="">
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 148px), 1fr))" }}>
        {rows.map((r) => (
          <div key={r.key} className="min-w-0 border-b border-r border-[#2E2E2E] px-3 py-2">
            <p className="truncate text-[12px] leading-none text-[#FAFAFA]/55">{r.label}</p>
            <p className="mt-1.5 font-digits text-[24px] font-semibold leading-none tabular-nums text-[#FAFAFA]" title={r.undefinedReason}>
              {r.model == null ? "—" : fmtMetricCell(r, r.model)}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

function EconomicBlock({ session }: { session: TrainingSession }) {
  const cp = checkpointView(session);
  const figures = economicFigures(session, cp);
  const opts = session.options;
  const costs = opts?.economic_costs;
  const exec = opts?.execution;
  const threshold = session.prediction_threshold ?? opts?.prediction_threshold;
  const showSettings = !!(costs || exec || isFiniteNum(threshold));
  if (!figures.length && cp.methodology !== "economic" && !showSettings) return null;
  const settingRows: [string, string][] = [];
  if (isFiniteNum(threshold)) settingRows.push(["Prediction threshold", String(threshold)]);
  if (costs?.commission_pct != null) settingRows.push(["Commission", String(costs.commission_pct)]);
  if (costs?.slippage_pct != null) settingRows.push(["Slippage", String(costs.slippage_pct)]);
  if (exec?.starting_capital != null) settingRows.push(["Starting capital", String(exec.starting_capital)]);
  if (exec?.position_size_pct != null) settingRows.push(["Position size", String(exec.position_size_pct)]);
  if (exec?.max_exposure_pct != null) settingRows.push(["Max exposure", String(exec.max_exposure_pct)]);
  if (exec?.max_concurrent_positions != null) settingRows.push(["Max concurrent positions", String(exec.max_concurrent_positions)]);
  if (exec?.max_trades_per_day != null) settingRows.push(["Max trades per day", String(exec.max_trades_per_day)]);
  return (
    <section className={surface}>
      <div className="flex items-center gap-2">
        <h2 className="text-[17px] font-semibold text-[#FAFAFA]">Economic evaluation</h2>
        <PilotInfo label="What these economic figures are">
          <p>These numbers describe the saved epoch on the validation data used for checkpoint selection.</p>
          <p>They are not an independent backtest. ASV and VTR are different measurements and are not interchangeable.</p>
        </PilotInfo>
      </div>
      <p className="mt-1.5 max-w-3xl text-[13.5px] leading-relaxed text-[#FAFAFA]/55">
        Saved epoch {cp.savedEpoch ?? "—"} · validation period. Not an independent backtest return.
      </p>
      {figures.length ? (
        <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-3">
          {figures.map((f: EconFigure) => (
            <div key={f.id}>
              <p className="text-[12.5px] text-[#FAFAFA]/55">{f.label}</p>
              <p className={cx("mt-1 font-digits text-[24px] font-semibold leading-none tabular-nums", f.tone === "negative" ? "text-[#FCA5A5]" : "text-[#FAFAFA]")} title={f.note}>
                {f.value}
              </p>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-4 text-[14px] text-[#FAFAFA]/55">No economic metrics were recorded at the saved epoch.</p>
      )}
      {settingRows.length ? (
        <dl className="mt-6 grid gap-3 border-t border-[#2E2E2E] pt-4 sm:grid-cols-2 lg:grid-cols-3">
          {settingRows.map(([k, v]) => (
            <div key={k}>
              <dt className="text-[13px] text-[#FAFAFA]/45">{k}</dt>
              <dd className="mt-0.5 font-digits text-[15px] tabular-nums text-[#FAFAFA]/85">{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

export function TrainerPilotEvaluation({ session, runId }: { session: TrainingSession; runId: string }) {
  const ev = session.evaluation;
  const parts = (["validation", "test"] as const).filter((k) => ev?.[k]);
  const [part, setPart] = useState<(typeof parts)[number]>(parts.includes("validation") ? "validation" : parts[0] ?? "validation");
  const active = parts.includes(part) ? part : parts[0];
  const m = active ? (ev?.[active] as PartitionMetrics | undefined) : undefined;
  const reserved = m?.status === "reserved_not_evaluated";
  const scoredTest = active === "test" && m && !reserved;
  const observation = trainingObservation(session, runId);

  return (
    <div className="space-y-2" role="tabpanel" id="results-panel-evaluation" aria-labelledby="results-tab-evaluation" data-help="train-evaluation">
      <section>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold text-[#FAFAFA]">{active === "test" ? "Test evaluation" : "Validation evaluation"}</h2>
            <PilotInfo label="How this evaluation was scored">
              <p>Scored once after training with the weights the run kept (best {selectionName(session)}). Validation and test are not combined.</p>
              <p>{validationCaveat(session)}</p>
              <p>These are classification metrics. They do not measure profitability. Accuracy above 50% alone is not evidence of skill.</p>
              {ev?.threshold_note ? <p>{ev.threshold_note}</p> : null}
            </PilotInfo>
          </div>
          {parts.length > 1 ? (
            <div role="radiogroup" aria-label="Evaluated partition" className="inline-flex rounded-lg border border-[#2E2E2E] bg-[#141414] p-0.5">
              {parts.map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={active === p}
                  onClick={() => setPart(p)}
                  className={cx(
                    cx("rounded-md px-3 py-1 text-[13px]", focusRing),
                    active === p ? "bg-[#FAFAFA] text-black" : "text-[#FAFAFA]/60 hover:text-[#FAFAFA]",
                  )}
                >
                  {p === "validation" ? "Validation" : "Test"}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-[13px] text-[#FAFAFA]/50">{active === "test" ? "Test period" : "Validation"}</p>
          )}
        </div>

        {!m ? (
          <p className="mt-5 text-[14px] text-[#FAFAFA]/55">This run has no recorded partition evaluation.</p>
        ) : reserved ? (
          <div className="mt-5 space-y-2 text-[14px] leading-relaxed text-[#FAFAFA]/70" data-help="train-test-status">
            <p>
              {fmtInt(m.n)} charts from the latest period are reserved as a test set and were not scored by this run. They were not used for
              training, for choosing the epoch, or for any setting.
            </p>
            <p className="text-[#FAFAFA]/50">
              Keep them for one final check of the model you settle on. Scoring them after every change, and choosing by the result, turns them
              into a second validation set.
            </p>
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            {scoredTest ? (
              <p className="text-[12.5px] leading-snug text-amber-100/85" data-help="train-test-status">
                Test period scored once. It did not choose the epoch. Changing settings because of it ends its independence.
              </p>
            ) : null}
            <EvalStrip m={m} />
            <p className="text-[12px] text-[#FAFAFA]/45">
              {active === "test" ? "Test" : "Validation"} · {fmtInt(m.n)} charts · labels 0 / 1 {labelMix(m.label_counts) ?? "—"} · predicted {labelMix(m.predicted_counts) ?? "—"}
              {" · "}Classification on the held-out split. Not a trading result.
            </p>
            {active === "validation" ? <ResultObservation observation={observation} /> : null}
            <ComponentErrorBoundary label="Evaluation visuals">
              <BalancedRows min={300} max={3} gap={8}>
                <div className={cx(surface, "flex h-full min-h-[320px] flex-col")}><ConfusionMatrix m={m} /></div>
                <div className={cx(surface, "flex h-full min-h-[320px] flex-col")}><ProbabilityHistogram m={m} /></div>
                <div className={cx(surface, "h-full")}><MetricTables m={m} /></div>
              </BalancedRows>
            </ComponentErrorBoundary>
            {findings(m).length ? (
              <details className="text-[13px] text-[#FAFAFA]/70">
                <summary className={cx(focusRing, "cursor-pointer rounded-sm text-[#FAFAFA]/55")}>Partition notes</summary>
                <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-relaxed">
                  {findings(m).map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        )}
      </section>

      <EconomicBlock session={session} />

      <section data-help="train-selection-curves">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="text-[15px] font-semibold text-[#FAFAFA]">Training curves</h2>
          <PilotInfo label="About these curves">
            <p>Every recorded learning and selection series. The marker is the saved checkpoint, not necessarily the final epoch. Smoothing changes the drawn line only. The tooltip and CSV stay on the raw epoch values.</p>
          </PilotInfo>
        </div>
        <ComponentErrorBoundary label="Training curves">
          <PilotCurveSet session={session} runId={runId} height={200} />
        </ComponentErrorBoundary>
      </section>
    </div>
  );
}
