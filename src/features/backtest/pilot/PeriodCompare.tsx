/** Chronological comparison of recorded date spans. Missing ends are not invented. */

function day(value?: string | null): number | null {
  if (!value) return null;
  const t = Date.parse(value.slice(0, 10));
  return Number.isFinite(t) ? t : null;
}

function label(value?: string | null): string {
  return value ? value.slice(0, 10) : "not recorded";
}

export function PeriodCompare({
  trainingStart,
  trainingEnd,
  testStart,
  testEnd,
  trainingDataset,
}: {
  trainingStart?: string | null;
  trainingEnd?: string | null;
  testStart?: string | null;
  testEnd?: string | null;
  trainingDataset?: boolean;
}) {
  const spans = [
    { id: "train", name: "Training metadata period", start: day(trainingStart), end: day(trainingEnd), startText: label(trainingStart), endText: label(trainingEnd) },
    { id: "test", name: "Selected backtest folder", start: day(testStart), end: day(testEnd), startText: label(testStart), endText: label(testEnd) },
  ].filter((span) => span.start != null && span.end != null && span.end >= span.start);

  if (!spans.length && !trainingStart && !testStart) return null;

  const known = spans.flatMap((span) => [span.start as number, span.end as number]);
  const min = known.length ? Math.min(...known) : null;
  const max = known.length ? Math.max(...known) : null;
  const width = min != null && max != null && max > min ? max - min : null;
  const overlap = spans.length === 2 && spans[0].start! <= spans[1].end! && spans[1].start! <= spans[0].end!;

  return (
    <section className="shrink-0 rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2.5" aria-label="Recorded periods">
      <div className="mb-2">
        <h2 className="text-[13px] font-medium leading-5 text-[#FAFAFA]">Recorded periods</h2>
        <p className="mt-0.5 text-[12px] leading-5 text-[#FAFAFA]/50">Only dates the metadata actually stores. Validation and test partitions are not drawn unless those boundaries are recorded.</p>
      </div>
      <div className="space-y-1.5">
        {spans.map((span) => {
          const left = width ? ((span.start! - min!) / width) * 100 : 0;
          const size = width ? Math.max(1.5, ((span.end! - span.start!) / width) * 100) : 100;
          return (
            <div key={span.id} className="grid grid-cols-[9.5rem_minmax(0,1fr)_auto] items-center gap-2">
              <span className="text-[12px] text-[#FAFAFA]/70">{span.name}</span>
              <span className="relative h-2 rounded-full bg-[#2A2A2A]">
                <span className="absolute top-0 h-2 rounded-full bg-[#A6ECC8]" style={{ left: `${left}%`, width: `${size}%` }} />
              </span>
              <span className="font-digits text-[12px] tabular-nums text-[#FAFAFA]/70">{span.startText} → {span.endText}</span>
            </div>
          );
        })}
        {!spans.length ? <p className="text-[12.5px] text-[#FAFAFA]/55">A start was recorded without an end, so no bar is drawn.</p> : null}
      </div>
      {overlap ? <p className="mt-2 text-[12.5px] leading-relaxed text-[#FCD34D]">These two recorded periods overlap. Overlap is not, by itself, a leakage verdict, and a gap is not proof that the test was unused during model selection.</p> : null}
      {trainingDataset ? <p className="mt-2 text-[12.5px] leading-relaxed text-[#FCD34D]">The selected folder is a training dataset. Scoring a model on data it was trained on is not an independent test.</p> : null}
    </section>
  );
}
