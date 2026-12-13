import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import type { TrainingSession } from "@/lib/api";
import { findingBadge, type Finding } from "@/features/research/findings";
import { modelHealth } from "@/features/trainer/health";
import { isFiniteNum } from "@/lib/viz/format";
import { cx } from "@/features/review/components/primitives";
import { AllocationBar, ComparisonMeter, ReferenceScale } from "@/features/workspace/evidence";
import { EpochStrip } from "@/features/workspace/progress";
import { PilotInfo } from "./PilotInfo";
import { BalancedRows, focusRing, pilotSurface } from "./PilotLayout";

const SHORT: Record<string, string> = {
  calibration: "Calibration",
  imbalance: "Class imbalance",
  params: "Architecture",
  overfit: "Generalisation",
  underfit: "Underfitting",
  auc: "Ranking",
  "per-class": "Class bias",
  "early-stop": "Stopping",
  constant: "Predictions",
  "val-size": "Validation size",
  "prior-shift": "Label shift",
  channels: "Channels",
};

const DOT: Record<Finding["severity"], string> = {
  problem: "bg-red-400",
  warning: "bg-amber-300",
  info: "bg-[#FAFAFA]/35",
  ok: "bg-[#FAFAFA]/25",
};

function share1(counts?: Record<string, number> | null): number | null {
  if (!counts) return null;
  const n0 = counts["0"] ?? 0;
  const n1 = counts["1"] ?? 0;
  const n = n0 + n1;
  return n > 0 ? n1 / n : null;
}

function pct(v: number, digits = 1): string {
  return `${(v * 100).toFixed(digits)}%`;
}

const Meter = ComparisonMeter;
const Stacked = AllocationBar;

function headline(finding: Finding, session: TrainingSession): string | null {
  const v = session.evaluation?.validation;
  if (finding.id === "calibration") {
    const mean = v?.mean_probability;
    const observed = share1(v?.label_counts) ?? share1(session.val_label_counts);
    if (!isFiniteNum(mean) || observed == null) return null;
    return `${(Math.abs(mean - observed) * 100).toFixed(1)} pp`;
  }
  if (finding.id === "imbalance") {
    const share = share1(session.train_label_counts);
    return share == null ? null : pct(share);
  }
  if (finding.id === "params") {
    const layers = session.architecture?.layers;
    const total = session.architecture?.total_params ?? session.model?.parameters;
    if (!layers?.length || !isFiniteNum(total) || total <= 0) return null;
    const top = [...layers].sort((a, b) => b.params - a.params)[0];
    return pct(top.params / total, 0);
  }
  if (finding.id === "underfit") {
    const savedEpoch = session.summary?.saved_weights_epoch ?? session.best_epoch;
    const row = session.history?.find((h) => h.epoch === savedEpoch) ?? session.summary?.saved_weights_metrics;
    return isFiniteNum(row?.accuracy) ? pct(row.accuracy) : null;
  }
  if (finding.id === "overfit") {
    const savedEpoch = session.summary?.saved_weights_epoch ?? session.best_epoch;
    const row = session.history?.find((h) => h.epoch === savedEpoch) ?? session.summary?.saved_weights_metrics;
    const train = row?.accuracy;
    const val = row?.val_accuracy;
    if (isFiniteNum(train) && isFiniteNum(val)) return `${((train - val) * 100).toFixed(1)} pp`;
  }
  if (finding.id === "auc") {
    return isFiniteNum(v?.roc_auc) ? v.roc_auc.toFixed(3) : null;
  }
  if (finding.id === "val-size" && isFiniteNum(v?.n)) return String(v.n);
  if (finding.id === "early-stop") {
    const epoch = session.best_epoch ?? session.summary?.saved_weights_epoch;
    return epoch != null ? `Epoch ${epoch}` : null;
  }
  return null;
}

function visual(finding: Finding, session: TrainingSession): ReactNode {
  const v = session.evaluation?.validation;
  if (finding.id === "calibration") {
    const mean = v?.mean_probability;
    const observed = share1(v?.label_counts) ?? share1(session.val_label_counts);
    if (!isFiniteNum(mean) || observed == null) return null;
    return (
      <div className="space-y-1.5">
        <Meter label="Predicted" value={mean} tone="white" />
        <Meter label="Observed label 1" value={observed} tone="mint" />
      </div>
    );
  }
  if (finding.id === "imbalance") {
    const share = share1(session.train_label_counts);
    const counts = session.train_label_counts;
    if (share == null || !counts) return null;
    const n0 = counts["0"] ?? 0;
    const n1 = counts["1"] ?? 0;
    return <Stacked left={n0} right={n1} leftLabel={`Label 0 ${pct(1 - share)}`} rightLabel={`Label 1 ${pct(share)}`} />;
  }
  if (finding.id === "params") {
    const layers = session.architecture?.layers?.filter((l) => l.params > 0) ?? [];
    const total = session.architecture?.total_params ?? session.model?.parameters;
    if (!layers.length || !isFiniteNum(total) || total <= 0) return null;
    const dense = layers.filter((l) => /dense/i.test(`${l.type ?? ""} ${l.name}`)).reduce((sum, l) => sum + l.params, 0);
    const other = Math.max(0, total - dense);
    if (dense <= 0) {
      const top = [...layers].sort((a, b) => b.params - a.params)[0];
      return <Stacked left={top.params} right={Math.max(0, total - top.params)} leftLabel={top.name} rightLabel="Other layers" />;
    }
    return <Stacked left={dense} right={other} leftLabel={`Dense ${pct(dense / total, 0)}`} rightLabel={`Other ${pct(other / total, 0)}`} />;
  }
  if (finding.id === "early-stop") {
    const selected = session.best_epoch ?? session.summary?.saved_weights_epoch ?? null;
    const completed = session.epochs_completed ?? session.summary?.epochs_trained ?? null;
    if (selected == null || completed == null || completed <= 0) return null;
    return (
      <EpochStrip
        selected={selected}
        completed={completed}
        label={`Epoch ${selected} selected. ${Math.max(0, completed - selected)} later completed epochs did not improve the selection metric.`}
      />
    );
  }
  if (finding.id === "overfit" && finding.severity !== "ok") {
    const savedEpoch = session.summary?.saved_weights_epoch ?? session.best_epoch;
    const row = session.history?.find((h) => h.epoch === savedEpoch) ?? session.summary?.saved_weights_metrics;
    const train = row?.accuracy;
    const val = row?.val_accuracy;
    if (!isFiniteNum(train) || !isFiniteNum(val)) return null;
    return (
      <div className="space-y-1.5">
        <Meter label="Training accuracy" value={train} />
        <Meter label="Validation accuracy" value={val} tone="mint" />
      </div>
    );
  }
  if (finding.id === "auc" && isFiniteNum(v?.roc_auc)) {
    const auc = v.roc_auc;
    const recorded = finding.measured?.find((m) => m.label === "ROC-AUC")?.value ?? "";
    const band = recorded.match(/95% CI ([0-9.]+)[–-]([0-9.]+)/);
    const lo = band ? Number(band[1]) : null;
    const hi = band ? Number(band[2]) : null;
    return <ReferenceScale value={auc} low={lo} high={hi} reference={0.5} referenceLabel="Chance 0.5" referenceTitle="Chance, 0.5" />;
  }
  if (finding.id === "per-class") {
    const cm = v?.confusion_matrix?.rows_true_cols_pred;
    if (!cm || cm.length !== 2) return null;
    const r0 = (cm[0][0] + cm[0][1]) > 0 ? cm[0][0] / (cm[0][0] + cm[0][1]) : null;
    const r1 = (cm[1][0] + cm[1][1]) > 0 ? cm[1][1] / (cm[1][0] + cm[1][1]) : null;
    if (r0 == null || r1 == null) return null;
    return (
      <div className="space-y-2">
        <Meter label="Recall, label 0" value={r0} />
        <Meter label="Recall, label 1" value={r1} tone="mint" />
      </div>
    );
  }
  if (finding.id === "prior-shift") {
    const train = share1(session.train_label_counts);
    const val = share1(v?.label_counts) ?? share1(session.val_label_counts);
    if (train == null || val == null) return null;
    return (
      <div className="space-y-2">
        <Meter label="Training label 1" value={train} />
        <Meter label="Validation label 1" value={val} tone="mint" />
      </div>
    );
  }
  return null;
}

/** The same measured picture used on the results cards. Null when this finding has no recorded visual. */
export function FindingEvidenceVisual({ finding, session }: { finding: Finding; session: TrainingSession }) {
  return visual(finding, session);
}

function caption(finding: Finding): string {
  if (finding.id === "calibration") return "Difference between mean predicted probability and the observed label-1 frequency.";
  if (finding.id === "imbalance") return "Training label mix. The loss weighs classes by frequency.";
  if (finding.id === "params") return "Share of recorded parameters.";
  if (finding.id === "overfit") return "Saved-epoch training and validation accuracy.";
  if (finding.id === "auc") return "Recorded ROC-AUC. The tick is chance.";
  if (finding.id === "per-class") return "Recall by actual class.";
  if (finding.id === "early-stop") return "Later completed epochs did not improve selection.";
  if (finding.id === "underfit") return "Training accuracy is close to always predicting the majority label.";
  if (finding.id === "constant") return finding.detail;
  return finding.detail.split(/(?<=\.)\s/)[0] ?? finding.detail;
}

const ACTION_SHORT: Record<string, string> = {
  "Compare regularized and smaller variants": "Regularize",
  "Compare learning rates": "Learning rate",
  "Train longer": "Train longer",
  "Compare balanced class weights": "Class weights",
  "Compare architectures": "Architectures",
  "Compare a GAP network": "GAP network",
  "Compare a smaller network": "Smaller network",
  "Run the channel check in Analysis": "Channel check",
};

function shortAction(label: string): string {
  return ACTION_SHORT[label] ?? label;
}

function FindingCard({
  finding,
  session,
  open,
  onToggle,
}: {
  finding: Finding;
  session: TrainingSession;
  open: boolean;
  onToggle: () => void;
}) {
  const value = headline(finding, session);
  const picture = visual(finding, session);
  const more = !!(finding.detail || finding.why || finding.measured?.length || finding.experiment);
  return (
    <article className={cx(pilotSurface, "flex h-full flex-col px-3 py-2")} data-finding={finding.id}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium leading-tight text-[#FAFAFA]">
          <span className={cx("h-1.5 w-1.5 shrink-0 rounded-full", DOT[finding.severity])} aria-hidden />
          <span>{SHORT[finding.id] ?? finding.title}</span>
        </h3>
        <span className="shrink-0 text-[11px] capitalize text-[#FAFAFA]/45" title={findingBadge(finding) ?? finding.severity}>
          {finding.severity === "ok" ? "Passed" : finding.severity}
        </span>
      </div>
      <div className="mt-1.5">
        {value ? (
          <p className="font-digits text-[22px] font-semibold leading-none tabular-nums tracking-[-0.03em] text-[#FAFAFA]">{value}</p>
        ) : (
          <p className="text-[13px] font-medium leading-snug text-[#FAFAFA]">{finding.title}</p>
        )}
      </div>
      <div className="mt-2 flex-1">
        {picture}
        <p className={cx("text-[12px] leading-snug text-[#FAFAFA]/55", picture ? "mt-1.5" : "")}>{caption(finding)}</p>
      </div>
      <div className="mt-2 flex items-center gap-3">
        {finding.action?.to ? (
          <Link
            to={finding.action.to}
            title={finding.action.label}
            aria-label={finding.action.label}
            className={cx(focusRing, "inline-flex items-center gap-1 text-[12.5px] text-[#FAFAFA]/85 hover:text-[#FAFAFA]")}
          >
            {shortAction(finding.action.label)} <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
          </Link>
        ) : null}
        {more ? (
          <button type="button" onClick={onToggle} className={cx(focusRing, "rounded-sm text-[12.5px] text-[#FAFAFA]/45 hover:text-[#FAFAFA]/75")} aria-expanded={open}>
            {open ? "Hide evidence" : "Evidence"}
          </button>
        ) : null}
      </div>
    </article>
  );
}

function EvidencePanel({ finding, session }: { finding: Finding; session: TrainingSession }) {
  const layers = finding.id === "params" ? session.architecture?.layers?.filter((l) => l.params > 0) ?? [] : [];
  const total = session.architecture?.total_params ?? session.model?.parameters;
  return (
    <div className={cx(pilotSurface, "px-3 py-2.5 text-[13px] leading-relaxed text-[#FAFAFA]/65")} data-evidence={finding.id}>
      <p className="text-[13px] font-medium text-[#FAFAFA]/80">{finding.title}</p>
      {finding.evidence ? <p className="mt-1 text-[12px] text-[#FAFAFA]/45">{findingBadge(finding)}</p> : null}
      <p className="mt-2 text-[#FAFAFA]/80">{finding.detail}</p>
      {finding.why ? <p className="mt-2">{finding.why}</p> : null}
      {finding.measured?.length ? (
        <dl className="mt-2 grid max-w-xl grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1">
          {finding.measured.map((m) => (
            <div key={m.label} className="contents">
              <dt className="text-[#FAFAFA]/45">{m.label}</dt>
              <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/80">{m.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {finding.experiment ? <p className="mt-2">{finding.experiment}</p> : null}
      {layers.length && isFiniteNum(total) && total > 0 ? (
        <dl className="mt-2 grid max-w-xl grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1">
          {layers.map((l) => (
            <div key={l.name} className="contents">
              <dt className="text-[#FAFAFA]/45">{l.name}</dt>
              <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/80">
                {l.params.toLocaleString()} · {pct(l.params / total, 1)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

/** Comparable cards in one collection share a row height. Evidence opens beneath the grid so one card cannot stretch the row. */
function FindingsGrid({ findings, session }: { findings: Finding[]; session: TrainingSession }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = findings.find((f) => f.id === openId) ?? null;
  return (
    <div className="mt-1.5 flex min-h-0 flex-1 flex-col gap-2">
      <BalancedRows min={240} max={5} stretch gap={8} className="flex-1">
        {findings.map((f) => (
          <FindingCard
            key={f.id + f.title}
            finding={f}
            session={session}
            open={openId === f.id}
            onToggle={() => setOpenId((current) => (current === f.id ? null : f.id))}
          />
        ))}
      </BalancedRows>
      {open ? <EvidencePanel finding={open} session={session} /> : null}
    </div>
  );
}

export function PilotResultsFindings({ session, runId }: { session: TrainingSession; runId: string }) {
  const findings = useMemo(() => modelHealth(session, runId), [session, runId]);
  const [showNotes, setShowNotes] = useState(false);
  const [showOk, setShowOk] = useState(false);
  const problems = findings.filter((f) => f.severity === "problem");
  const warnings = findings.filter((f) => f.severity === "warning");
  const notes = findings.filter((f) => f.severity === "info");
  const ok = findings.filter((f) => f.severity === "ok");
  const lead = [...problems, ...warnings];
  return (
    <section className="flex h-full min-h-0 flex-1 flex-col" data-help="model-health" aria-label="Model health">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex items-center gap-2">
          <h2 className="text-[14px] font-semibold text-[#FAFAFA]">Model health</h2>
          <PilotInfo label="How model health is produced">
            <p>
              Each finding is computed from this run&apos;s recorded learning curves, validation evaluation, split and architecture. Evidence levels say how far those numbers support the finding.
            </p>
            <p>None of them measures trading performance, and none of them is a generated analysis.</p>
          </PilotInfo>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-[#FAFAFA]/55">
          <span>{problems.length} problem{problems.length === 1 ? "" : "s"}</span>
          <span>{warnings.length} warning{warnings.length === 1 ? "" : "s"}</span>
          {notes.length ? (
            <button type="button" onClick={() => setShowNotes((v) => !v)} className={cx(focusRing, "rounded-sm hover:text-[#FAFAFA]")} aria-expanded={showNotes}>
              {showNotes ? "Hide" : "Show"} {notes.length} note{notes.length === 1 ? "" : "s"}
            </button>
          ) : null}
          {ok.length ? (
            <button type="button" onClick={() => setShowOk((v) => !v)} className={cx(focusRing, "rounded-sm hover:text-[#FAFAFA]")} aria-expanded={showOk}>
              {showOk ? "Hide" : "Show"} {ok.length} passed
            </button>
          ) : null}
        </div>
      </div>
      {lead.length ? (
        <FindingsGrid findings={lead} session={session} />
      ) : (
        <p className="mt-2 text-[13px] text-[#FAFAFA]/60">No problems or warnings were raised from the recorded diagnostics.</p>
      )}
      {showNotes ? <FindingsGrid findings={notes} session={session} /> : null}
      {showOk ? <FindingsGrid findings={ok} session={session} /> : null}
    </section>
  );
}
