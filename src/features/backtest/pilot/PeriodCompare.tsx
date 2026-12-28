import { WorkspaceInfo } from "@/features/workspace";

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
    { id: "train", name: "Training", start: day(trainingStart), end: day(trainingEnd), startText: label(trainingStart), endText: label(trainingEnd) },
    { id: "test", name: "Test folder", start: day(testStart), end: day(testEnd), startText: label(testStart), endText: label(testEnd) },
  ].filter((span) => span.start != null && span.end != null && span.end >= span.start);

  if (!spans.length && !trainingStart && !testStart) return null;

  const known = spans.flatMap((span) => [span.start as number, span.end as number]);
  const min = known.length ? Math.min(...known) : null;
  const max = known.length ? Math.max(...known) : null;
  const width = min != null && max != null && max > min ? max - min : null;
  const overlap = spans.length === 2 && spans[0].start! <= spans[1].end! && spans[1].start! <= spans[0].end!;
  const incomplete = spans.length < 2 && Boolean(testStart || trainingStart);

  const independenceNotice = trainingDataset
    ? {
        text: "Training dataset — exploratory only",
        detail:
          "The selected folder is a training dataset. Scoring a model on data it was trained on is not an independent test. Exploratory backtesting remains available.",
      }
    : overlap
      ? {
          text: "Recorded periods overlap — independence not established",
          detail:
            "These two recorded periods overlap. Overlap is not by itself a leakage verdict, and a gap is not proof that the test set was unused during model selection.",
        }
      : incomplete
        ? {
            text: "Independence not established · exploratory",
            detail:
              "Recorded dates do not establish whether this evaluation is independent of training. Missing ends are not treated as a gap; exploratory backtesting remains available, while independent-test classification requires recorded non-overlapping provenance.",
          }
        : null;

  return (
    <section
      className="shrink-0 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-1.5"
      aria-label="Recorded periods"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[#FAFAFA]/85">
            Recorded periods
            <WorkspaceInfo label="Recorded periods">
              Only dates actually stored in metadata are shown. Validation and test partitions are not drawn unless those boundaries are recorded.
            </WorkspaceInfo>
          </span>

          {spans.length > 0 ? (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
              {spans.map((span) => {
                const left = width ? ((span.start! - min!) / width) * 100 : 0;
                const size = width ? Math.max(2, ((span.end! - span.start!) / width) * 100) : 100;
                return (
                  <div
                    key={span.id}
                    className="flex min-w-[14rem] flex-1 items-center gap-2"
                  >
                    <span className="shrink-0 text-[11.5px] text-[#FAFAFA]/55">{span.name}</span>
                    <span className="relative h-1.5 min-w-[3.5rem] flex-1 rounded-full bg-[#2A2A2A]">
                      <span
                        className="absolute top-0 h-1.5 rounded-full bg-[#A6ECC8]"
                        style={{ left: `${left}%`, width: `${size}%` }}
                      />
                    </span>
                    <span className="font-digits shrink-0 text-[11.5px] tabular-nums text-[#FAFAFA]/70">
                      {span.startText} → {span.endText}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <span className="text-[11.5px] text-[#FAFAFA]/55">
              Start recorded without an end; no bar drawn.
            </span>
          )}
        </div>

        {independenceNotice ? (
          <div className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-[#FCD34D]">
            <span>{independenceNotice.text}</span>
            <WorkspaceInfo label={independenceNotice.text}>
              {independenceNotice.detail}
            </WorkspaceInfo>
          </div>
        ) : null}
      </div>
    </section>
  );
}
