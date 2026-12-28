import { Check, Info } from "lucide-react";
import { WorkspaceInfo } from "@/features/workspace/info";

export type EvaluationIndependence =
  | "verified_non_overlap"
  | "historical_context"
  | "contaminated"
  | "missing_provenance";

export function classifyEvaluationIndependence(input: {
  trainingStart?: string | null;
  trainingEnd?: string | null;
  validationStart?: string | null;
  validationEnd?: string | null;
  testStart?: string | null;
  testEnd?: string | null;
  lookbackDays?: number | null;
  horizonDays?: number | null;
  horizonBars?: number | null;
  timeframe?: string | null;
  trainingDataset?: boolean;
  requireValidation?: boolean;
}): {
  kind: EvaluationIndependence;
  overlapStart?: string | null;
  overlapEnd?: string | null;
  suggestedStart?: string | null;
} {
  const trainEnd = input.trainingEnd || null;
  const valEnd = input.validationEnd || null;
  const testStart = input.testStart || null;
  const testEnd = input.testEnd || null;
  const requireValidation = input.requireValidation !== false;
  const boundaryEnd = [trainEnd, requireValidation ? valEnd : null].filter(Boolean).sort().at(-1) ?? null;

  if (input.trainingDataset) {
    return { kind: "contaminated", overlapStart: input.trainingStart, overlapEnd: input.trainingEnd };
  }
  if (!input.trainingStart || !trainEnd || !testStart || !testEnd) {
    return { kind: "missing_provenance" };
  }
  if (requireValidation && (!input.validationStart || !input.validationEnd)) {
    return { kind: "missing_provenance" };
  }

  const overlaps = (start: string | null | undefined, end: string | null | undefined) =>
    Boolean(start && end && testStart <= end && testEnd >= start);

  if (overlaps(input.trainingStart, trainEnd) || (requireValidation && overlaps(input.validationStart, valEnd))) {
    return {
      kind: "contaminated",
      overlapStart: testStart < (boundaryEnd || testStart) ? testStart : boundaryEnd,
      overlapEnd: testEnd < (boundaryEnd || testEnd) ? testEnd : boundaryEnd,
    };
  }

  const horizonBars = input.horizonBars;
  const horizonDays = input.horizonDays;
  if ((horizonBars == null || horizonBars < 0) && (horizonDays == null || horizonDays < 0)) {
    return { kind: "missing_provenance" };
  }

  if (boundaryEnd) {
    const outcomeEnd =
      horizonBars != null && horizonBars > 0
        ? shiftByHorizon(boundaryEnd, input.timeframe, horizonBars)
        : horizonDays != null && horizonDays > 0
          ? shiftIsoDate(boundaryEnd, horizonDays)
          : boundaryEnd;
    if (outcomeEnd && testStart <= outcomeEnd) {
      return { kind: "contaminated", overlapStart: testStart, overlapEnd: outcomeEnd < testEnd ? outcomeEnd : testEnd };
    }
  }

  if (input.lookbackDays && input.lookbackDays > 0 && boundaryEnd) {
    const startMs = Date.parse(`${testStart}T00:00:00Z`);
    const endMs = Date.parse(`${boundaryEnd}T00:00:00Z`);
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      const gapDays = Math.round((startMs - endMs) / 86400000);
      if (gapDays >= 0 && gapDays < input.lookbackDays) {
        const suggested = new Date(endMs + input.lookbackDays * 86400000).toISOString().slice(0, 10);
        return { kind: "historical_context", suggestedStart: suggested };
      }
    }
  }

  return { kind: "verified_non_overlap" };
}

export function periodPair(value: unknown): { start: string; end: string } | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const start = typeof value[0] === "string" ? value[0] : null;
  const end = typeof value[1] === "string" ? value[1] : null;
  if (!start || !end) return null;
  return { start, end };
}

export function shiftIsoDate(value: string, days: number): string | null {
  const t = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

function isWeekendUtc(ms: number): boolean {
  const day = new Date(ms).getUTCDay();
  return day === 0 || day === 6;
}

/** Shift a recorded end date by label-horizon bars, using weekday sessions for daily charts. */
export function shiftByHorizon(value: string, timeframe: string | null | undefined, bars: number): string | null {
  const start = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(start) || bars <= 0) return value.slice(0, 10);
  const tf = (timeframe || "1d").toLowerCase();
  if (tf === "1wk" || tf === "w" || tf.startsWith("week")) {
    return new Date(start + bars * 7 * 86400000).toISOString().slice(0, 10);
  }
  if (tf === "1mo" || tf === "mo" || tf.startsWith("month")) {
    const d = new Date(start);
    d.setUTCMonth(d.getUTCMonth() + bars);
    return d.toISOString().slice(0, 10);
  }
  let remaining = bars;
  let cursor = start;
  while (remaining > 0) {
    cursor += 86400000;
    if (!isWeekendUtc(cursor)) remaining -= 1;
  }
  return new Date(cursor).toISOString().slice(0, 10);
}

export function lookbackDaysFrom(unit?: string | null, count?: number | null): number | null {
  if (!unit || count == null || !Number.isFinite(count) || count <= 0) return null;
  const u = unit.toLowerCase();
  if (u === "1d" || u === "d" || u.startsWith("day")) return count;
  if (u === "1wk" || u === "w" || u.startsWith("week")) return count * 7;
  if (u === "1mo" || u === "mo" || u.startsWith("month")) return count * 31;
  return null;
}

function day(value?: string | null): number | null {
  if (!value) return null;
  const t = Date.parse(value.slice(0, 10));
  return Number.isFinite(t) ? t : null;
}

export function EvaluationPeriodStatus({
  trainingStart,
  trainingEnd,
  validationStart,
  validationEnd,
  testStart,
  testEnd,
  lookbackDays,
  horizonDays,
  horizonBars,
  timeframe,
  trainingDataset,
  requireValidation,
}: {
  trainingStart?: string | null;
  trainingEnd?: string | null;
  validationStart?: string | null;
  validationEnd?: string | null;
  testStart?: string | null;
  testEnd?: string | null;
  lookbackDays?: number | null;
  horizonDays?: number | null;
  horizonBars?: number | null;
  timeframe?: string | null;
  trainingDataset?: boolean;
  requireValidation?: boolean;
}) {
  const classified = classifyEvaluationIndependence({
    trainingStart,
    trainingEnd,
    validationStart,
    validationEnd,
    testStart,
    testEnd,
    lookbackDays,
    horizonDays,
    horizonBars,
    timeframe,
    trainingDataset,
    requireValidation,
  });
  const spans = [
    { id: "train", name: "Training", start: trainingStart, end: trainingEnd, color: "bg-[#FAFAFA]/55" },
    { id: "val", name: "Validation", start: validationStart, end: validationEnd, color: "bg-[#FAFAFA]/30" },
    { id: "test", name: "Test", start: testStart, end: testEnd, color: "bg-[#A6ECC8]" },
  ].filter((s) => day(s.start) != null && day(s.end) != null);
  const known = spans.flatMap((s) => [day(s.start) as number, day(s.end) as number]);
  const min = known.length ? Math.min(...known) : null;
  const max = known.length ? Math.max(...known) : null;
  const width = min != null && max != null && max > min ? max - min : null;

  const copy =
    classified.kind === "verified_non_overlap"
      ? {
          tone: "text-[#A6ECC8]",
          icon: <Check className="h-3.5 w-3.5" aria-hidden />,
          text: requireValidation === false ? "No overlap with the training period" : "No overlap with training or validation periods",
        }
      : classified.kind === "historical_context"
        ? {
            tone: "text-[#FCD34D]",
            icon: <Info className="h-3.5 w-3.5" aria-hidden />,
            text: "Early test charts include historical bars from the training window",
          }
        : classified.kind === "contaminated"
          ? {
              tone: "text-[#FCA5A5]",
              icon: <Info className="h-3.5 w-3.5" aria-hidden />,
              text: trainingDataset
                ? "This folder is training data, so the evaluation is not independent"
                : `Evaluation window overlaps recorded training or validation outcome dates${classified.overlapStart && classified.overlapEnd ? ` (${classified.overlapStart} → ${classified.overlapEnd})` : ""}`,
            }
          : {
              tone: "text-[#FAFAFA]/70",
              icon: <Info className="h-3.5 w-3.5" aria-hidden />,
              text: "Evaluation independence could not be established",
            };

  return (
    <section className="rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2.5" aria-label="Evaluation period status">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className={`inline-flex items-center gap-1.5 text-[12.5px] ${copy.tone}`}>
          {copy.icon}
          {copy.text}
        </p>
        <WorkspaceInfo label="Evaluation independence">
          <p>Independence is claimed only from recorded training, validation and test boundaries.</p>
          <p>Label-horizon outcome windows after training or validation are treated as contamination when they reach the test period.</p>
          <p>Historical chart lookback is context available at prediction time. It is not, by itself, future-information leakage.</p>
          <p>Missing dates stay missing. They are not treated as overlap or as verified independence.</p>
        </WorkspaceInfo>
      </div>
      {classified.kind === "historical_context" && classified.suggestedStart ? (
        <p className="mt-1.5 text-[12px] text-[#FAFAFA]/55">
          A conservative evaluation start after one chart lookback is {classified.suggestedStart}.
        </p>
      ) : null}
      {spans.length ? (
        <div className="mt-2 space-y-1.5">
          {spans.map((span) => {
            const start = day(span.start) as number;
            const end = day(span.end) as number;
            const left = width ? ((start - (min as number)) / width) * 100 : 0;
            const size = width ? Math.max(2, ((end - start) / width) * 100) : 100;
            return (
              <div key={span.id} className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-[#FAFAFA]/50">{span.name}</span>
                <span className="relative h-1.5 min-w-[3.5rem] flex-1 rounded-full bg-[#2A2A2A]">
                  <span className={`absolute top-0 h-1.5 rounded-full ${span.color}`} style={{ left: `${left}%`, width: `${size}%` }} />
                </span>
                <span className="font-digits shrink-0 text-[11px] tabular-nums text-[#FAFAFA]/65">
                  {span.start?.slice(0, 10)} → {span.end?.slice(0, 10)}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
