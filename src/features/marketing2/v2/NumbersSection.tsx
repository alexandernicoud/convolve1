import { type MotionValue } from "framer-motion";
import { CHAPTER, ChapterTitle, Container, Pinned, ScrollIn, V2_SCROLL_PACE, cinematicLength, usePinEnabled } from "../ui";
import { ComputeStripBody } from "../visuals/ComputeStrip";

/**
 * Homepage V2 numbers — exact live-homepage `ComputeStrip` figures and log-axis
 * composition ("Orders of magnitude"), with V2-only count-up driven by pin progress.
 * Base pin intent ~130vh, +45% dwell for count-up, then cinematic pace.
 */
const NUMBERS_BASE_VH = 130;
const NUMBERS_COUNT_SCALE = 1.45;

function NumbersBody({ compact, progress }: { compact?: boolean; progress?: MotionValue<number> }) {
  return (
    <ComputeStripBody
      compact={compact}
      animate={Boolean(progress)}
      progress={progress}
      title={
        <div>
          <ChapterTitle line1="Orders of" line2="magnitude" />
        </div>
      }
    />
  );
}

function NumbersPinnedBody({ p }: { p: MotionValue<number> }) {
  return (
    <Container className="flex h-full min-h-0 flex-col justify-center py-6 lg:py-8">
      <NumbersBody compact progress={p} />
    </Container>
  );
}

function NumbersStatic() {
  return (
    <section id="numbers" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <Container className={`relative flex flex-col justify-center ${CHAPTER.viewport} ${CHAPTER.shellPad}`}>
        <ScrollIn>
          <NumbersBody />
        </ScrollIn>
      </Container>
    </section>
  );
}

export function NumbersSection() {
  const pin = usePinEnabled(720);

  if (!pin) return <NumbersStatic />;

  return (
    <section id="numbers" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <Pinned length={cinematicLength(NUMBERS_BASE_VH, V2_SCROLL_PACE, NUMBERS_COUNT_SCALE)} pace={1}>
        {(p) => <NumbersPinnedBody p={p} />}
      </Pinned>
    </section>
  );
}

export default NumbersSection;
