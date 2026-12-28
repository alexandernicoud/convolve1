import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Download } from "lucide-react";
import { resolveInstrumentExperimentId, withExperimentDestination } from "@/features/research/laboratory";
import { trainerApi, type TrainingSession } from "@/lib/api";
import { fmtInt, fmtNum, fmtPct, isFiniteNum, MISSING } from "@/lib/viz/format";
import { cx } from "@/features/review/components/primitives";
import { RESEARCH_CRITERION_LABEL, RESEARCH_RETENTION_LABEL, type ResearchRetention } from "@/features/trainer/options";
import { PilotWarning } from "./PilotFields";
import { BalancedRows, pilotSurface } from "./PilotLayout";

const btn =
  "inline-flex items-center gap-1.5 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-1.5 text-[13px] text-[#FAFAFA]/80 transition hover:border-[#FAFAFA]/30 hover:text-[#FAFAFA] disabled:cursor-not-allowed disabled:opacity-40";

function fmtBytes(n: number): string {
  if (n < 1024) return `${fmtInt(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Criterion value formatting used by the classic research table. */
function fmtCrit(metric: string, v: number | null | undefined): string {
  if (!isFiniteNum(v)) return MISSING;
  if (metric === "val_asv" || metric === "val_vtr") return fmtPct(v, 2);
  if (metric.includes("accuracy") || metric.includes("precision") || metric === "val_f1" || metric.includes("auc")) return fmtPct(v, 1);
  return fmtNum(v, 4);
}

export function TrainerPilotResearch({ session, runId }: { session: TrainingSession; runId: string }) {
  const [searchParams] = useSearchParams();
  const originatingExperimentId = resolveInstrumentExperimentId({ search: searchParams, runId });
  const research = session.research;
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [retroMetric, setRetroMetric] = useState(session.selection_metric?.name || "val_loss");
  const [retro, setRetro] = useState<{
    epoch?: number | null;
    value?: number | null;
    weight_available?: boolean;
    limitation?: string | null;
  } | null>(null);

  const retention = (research?.retention || "standard") as ResearchRetention;
  const selections = research?.selections || {};
  const criteria = research?.criteria?.length
    ? research.criteria
    : Object.keys(selections).length
      ? Object.keys(selections)
      : [session.selection_metric?.name || "val_loss"];
  const historyByEpoch = useMemo(() => {
    const m = new Map<number, (typeof session.history)[number]>();
    for (const row of session.history || []) {
      if (typeof row.epoch === "number") m.set(row.epoch, row);
    }
    return m;
  }, [session.history]);
  const available = useMemo(
    () =>
      new Set(
        Object.entries(research?.checkpoints || {})
          .filter(([, v]) => v?.status === "available")
          .map(([k]) => Number(k))
          .filter((n) => Number.isFinite(n)),
      ),
    [research?.checkpoints],
  );

  if (!research?.enabled) return null;

  const epochs = criteria.map((metric) => selections[metric]?.epoch).filter((n): n is number => n != null);
  const uniqueEpochs = new Set(epochs);
  const bytes = Object.values(research.checkpoints || {})
    .map((c) => c?.bytes)
    .filter(isFiniteNum);
  const weightFormat = Object.values(research.checkpoints || {}).find((c) => c?.weight_format)?.weight_format;
  const primary = research.primary_metric;
  const additional = criteria.filter((c) => c !== primary);

  const onMaterialize = async (epoch: number, criterion: string) => {
    setBusy(`mat-${criterion}`);
    setMsg(null);
    try {
      const res = await trainerApi.materializeResearchCheckpoint(runId, { epoch, criterion });
      setMsg(`Materialised epoch ${epoch} as ${res.model_name}`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Materialisation failed");
    } finally {
      setBusy(null);
    }
  };

  const onRetrospective = async () => {
    setBusy("retro");
    setMsg(null);
    try {
      const res = await trainerApi.researchRetrospective(runId, { metric: retroMetric });
      setRetro(res);
      if (res.limitation) setMsg(res.limitation);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Retrospective selection failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2" role="tabpanel" id="results-panel-research" aria-labelledby="results-tab-research" data-help="research-checkpoints">
      <section className={cx(pilotSurface, "px-3 py-2.5")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[14px] font-semibold text-[#FAFAFA]">Research checkpoints</h2>
            <span className="text-[12px] text-[#FAFAFA]/70">{RESEARCH_RETENTION_LABEL[retention] || retention}</span>
          </div>
          <div className="flex gap-2">
            <button type="button" className={btn} disabled={busy !== null} onClick={() => void trainerApi.downloadResearchExport(runId, "json")}>
              <Download className="h-3.5 w-3.5" /> JSON
            </button>
            <button type="button" className={btn} disabled={busy !== null} onClick={() => void trainerApi.downloadResearchExport(runId, "csv")}>
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
          </div>
        </div>

        <dl className="mt-3">
          <BalancedRows min={160} gap={8}>
          {[
            ["Retention", RESEARCH_RETENTION_LABEL[retention] || retention],
            ["Retained checkpoints", fmtInt(research.n_weight_artifacts ?? available.size)],
            ["Prediction epochs stored", fmtInt((research.predictions_epochs || []).length)],
            ["Primary criterion", primary ? RESEARCH_CRITERION_LABEL[primary as keyof typeof RESEARCH_CRITERION_LABEL] || primary : MISSING],
            ["Additional criteria", additional.length ? additional.map((c) => RESEARCH_CRITERION_LABEL[c as keyof typeof RESEARCH_CRITERION_LABEL] || c).join(", ") : "None recorded"],
            ["Stored weight size", bytes.length ? fmtBytes(bytes.reduce((a, b) => a + b, 0)) : "Not recorded"],
            ["Weight format", weightFormat || "Not recorded"],
            ["Manifest", research.manifest_sha256 ? `${research.manifest_sha256.slice(0, 12)}…` : "Not recorded"],
          ].map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-[11px] text-[#FAFAFA]/45">{k}</dt>
              <dd className="mt-0.5 text-[13px] leading-snug text-[#FAFAFA]/85" title={k === "Manifest" && research.manifest_sha256 ? research.manifest_sha256 : String(v)}>{v}</dd>
            </div>
          ))}
          </BalancedRows>
        </dl>

        {epochs.length > uniqueEpochs.size ? (
          <p className="mt-4 text-[13.5px] text-[#FAFAFA]/60">
            {criteria.length} criteria selected {uniqueEpochs.size} epoch{uniqueEpochs.size === 1 ? "" : "s"}. Criteria that share an epoch are the same checkpoint.
          </p>
        ) : null}
      </section>

      <section className={cx(pilotSurface, "px-3 py-2.5")}>
        <h2 className="text-[14px] font-semibold text-[#FAFAFA]">Checkpoint comparison</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[52rem] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[#2E2E2E] text-[13px] text-[#FAFAFA]/45">
                {["Criterion", "Epoch", "Value", "Val loss", "Precision", "ROC-AUC", "ASV", "VTR", "+pred / trades", "Weights", "Actions"].map((h) => (
                  <th key={h} className="py-2 pr-3 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {criteria.map((metric) => {
                const sel = selections[metric] || {};
                const epoch = sel.epoch ?? null;
                const row = epoch != null ? historyByEpoch.get(epoch) : undefined;
                const weightsOk = epoch != null && available.has(epoch);
                const isPrimary = Boolean(sel.primary) || metric === research.primary_metric;
                const saved = epoch != null && epoch === (session.summary?.saved_weights_epoch ?? session.best_epoch);
                return (
                  <tr key={metric} className="border-b border-[#2E2E2E] text-[#FAFAFA]/80">
                    <td className="py-3 pr-3">
                      <span className="text-[#FAFAFA]">{RESEARCH_CRITERION_LABEL[metric as keyof typeof RESEARCH_CRITERION_LABEL] || metric}</span>
                      {isPrimary ? <span className="ml-2 text-[12.5px] text-[#FAFAFA]/80">Primary</span> : null}
                      {saved ? <span className="ml-2 text-[12.5px] text-[#FAFAFA]/40">Saved model</span> : null}
                      {sel.status === "no_eligible_checkpoint" ? <span className="ml-2 text-[12.5px] text-amber-100/80">No eligible checkpoint</span> : null}
                    </td>
                    <td className="py-3 pr-3 font-digits tabular-nums">{epoch ?? MISSING}</td>
                    <td className="py-3 pr-3 font-digits tabular-nums">{fmtCrit(metric, sel.value)}</td>
                    <td className="py-3 pr-3 font-digits tabular-nums">{fmtNum(row?.val_loss, 4)}</td>
                    <td className="py-3 pr-3 font-digits tabular-nums">{fmtPct(row?.val_precision, 1)}</td>
                    <td className="py-3 pr-3 font-digits tabular-nums">{fmtPct(row?.val_auc, 1)}</td>
                    <td className="py-3 pr-3 font-digits tabular-nums">{isFiniteNum(row?.val_asv) ? fmtPct(row?.val_asv, 2) : MISSING}</td>
                    <td className="py-3 pr-3 font-digits tabular-nums">{isFiniteNum(row?.val_vtr) ? fmtPct(row?.val_vtr, 2) : MISSING}</td>
                    <td className="py-3 pr-3 font-digits tabular-nums">
                      {isFiniteNum(row?.val_positive_predictions) ? fmtInt(row?.val_positive_predictions) : MISSING}
                      {" / "}
                      {isFiniteNum(row?.val_vtr_executed_trades) ? fmtInt(row?.val_vtr_executed_trades) : MISSING}
                    </td>
                    <td className="py-3 pr-3">{weightsOk ? "Available" : epoch != null ? "Unavailable" : MISSING}</td>
                    <td className="py-3">
                      {weightsOk && epoch != null ? (
                        <div className="flex flex-wrap gap-1.5">
                          <button type="button" className={btn} disabled={busy !== null} onClick={() => void onMaterialize(epoch, metric)}>
                            {busy === `mat-${metric}` ? "Materialising…" : "Materialise"}
                          </button>
                          <Link
                            to={withExperimentDestination(
                              `/tools/backtester?modelRunId=${encodeURIComponent(runId)}&researchEpoch=${epoch}&researchCriterion=${encodeURIComponent(metric)}`,
                              originatingExperimentId,
                            )}
                            className={btn}
                          >
                            Backtest
                          </Link>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {retention === "research_full" || available.size > 0 ? (
        <section className={cx(pilotSurface, "px-3 py-2.5")}>
          <h2 className="text-[14px] font-medium text-[#FAFAFA]">Retrospective criterion</h2>
          <p className="mt-1.5 max-w-3xl text-[13.5px] leading-relaxed text-[#FAFAFA]/55">
            Identifies the best epoch from the logged trajectory. Efficient mode can only materialise epochs whose weights were retained. Full mode can
            materialise any completed epoch.
          </p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="block">
              <span className="mb-1 block text-[13px] text-[#FAFAFA]/50">Metric</span>
              <select
                className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2 text-[13.5px] text-[#FAFAFA]"
                value={retroMetric}
                onChange={(e) => setRetroMetric(e.target.value)}
              >
                {Object.keys(RESEARCH_CRITERION_LABEL).map((m) => (
                  <option key={m} value={m}>
                    {RESEARCH_CRITERION_LABEL[m as keyof typeof RESEARCH_CRITERION_LABEL]}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={btn} disabled={busy !== null} onClick={() => void onRetrospective()}>
              {busy === "retro" ? "Searching…" : "Find best epoch"}
            </button>
            {retro ? (
              <span className="text-[13.5px] text-[#FAFAFA]/70">
                Epoch {retro.epoch ?? MISSING}
                {isFiniteNum(retro.value) ? ` · ${fmtCrit(retroMetric, retro.value)}` : ""} · {retro.weight_available ? "weights available" : "weights unavailable"}
              </span>
            ) : null}
            {retro?.weight_available && retro.epoch != null ? (
              <Link
                to={withExperimentDestination(
                  `/tools/backtester?modelRunId=${encodeURIComponent(runId)}&researchEpoch=${retro.epoch}&researchCriterion=${encodeURIComponent(retroMetric)}`,
                  originatingExperimentId,
                )}
                className={btn}
              >
                Backtest epoch {retro.epoch}
              </Link>
            ) : null}
          </div>
        </section>
      ) : null}

      {msg ? <p className="text-[13.5px] text-[#FAFAFA]/65">{msg}</p> : null}

      <PilotWarning>
        Selecting an economically superior validation checkpoint does not establish genuine out-of-sample profitability. Compare checkpoints on an
        independent test dataset in the Backtester under a shared configuration.
      </PilotWarning>
    </div>
  );
}
