import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useScroll, type MotionValue } from "framer-motion";
import { useRef } from "react";
import { CHAPTER, ChapterTitle, Container, ScrollIn, cinematicLength, usePinEnabled, useStartHref } from "../ui";
import { ProductStack } from "../visuals/ProductStack";
import { CtaTrace } from "./CtaTrace";

const ctaClass =
  "group convolve-magnetic relative mt-4 inline-flex h-[48px] w-fit items-center justify-center gap-2.5 overflow-hidden rounded-full border border-white/20 bg-transparent px-7 text-[14.5px] font-medium tracking-[-0.01em] text-white/55 transition-colors duration-200 hover:border-white/35 hover:bg-white/[0.03] hover:text-white/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black";

/**
 * Visual stage fills remaining viewport height inside the shared Container so
 * tools + connectors + laptop share the same horizontal margins as the heading.
 */
function WorkspaceBody({ progress }: { progress?: MotionValue<number> }) {
  return (
    <div className="relative flex h-full min-h-0 w-full items-center pb-7 lg:pb-8">
      <div className="h-full min-h-0 w-full [&>div]:h-full">
        <ProductStack mode="scroll" progress={progress} fit />
      </div>
    </div>
  );
}

function WorkspaceHead() {
  const workspaceHref = useStartHref();
  return (
    <div className="shrink-0">
      <ChapterTitle line1="Complex processes." line2="One intuitive workspace" />
      <p className={`${CHAPTER.intro} !mt-4`}>Every model, every experiment and every result. Connected in one place.</p>
      <Link to={workspaceHref} className={ctaClass}>
        <CtaTrace variant="secondary" phase={0.4} />
        <span className="relative">Explore the workspace</span>
        <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
      </Link>
    </div>
  );
}

function PinnedWorkspace() {
  const trackRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: trackRef, offset: ["start start", "end end"] });
  return (
    <div ref={trackRef} className="relative" style={{ height: cinematicLength(180) }}>
      <div className="sticky top-[80px] flex h-[calc(100svh-80px)] flex-col overflow-x-clip">
        {/*
          One shared Container for heading + visual — restores the original
          content margins that Phase 3's full-bleed visual row broke.
        */}
        <Container className="flex h-full min-h-0 flex-col py-3 lg:py-4">
          <WorkspaceHead />
          <div className="relative mt-5 min-h-0 w-full flex-1 lg:mt-6">
            <WorkspaceBody progress={scrollYProgress} />
          </div>
        </Container>
      </div>
    </div>
  );
}

export function WorkspaceSection() {
  const pin = usePinEnabled(760);

  if (!pin) {
    return (
      <section id="workspace" className="relative isolate scroll-mt-20 border-t border-white/[0.06] py-16 lg:py-20">
        <Container>
          <ScrollIn>
            <WorkspaceHead />
            <div className={`${CHAPTER.stageGap} relative min-h-[28rem]`}>
              <WorkspaceBody />
            </div>
          </ScrollIn>
        </Container>
      </section>
    );
  }

  return (
    <section id="workspace" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <PinnedWorkspace />
    </section>
  );
}

export default WorkspaceSection;
