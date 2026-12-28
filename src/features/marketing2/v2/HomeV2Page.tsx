import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { MotionConfig, motion, useMotionValueEvent, useReducedMotion, useScroll, useTransform, type MotionValue } from "framer-motion";
import { ArrowRight, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Container, EASE, M2Footer, Pinned, ScrollIn, V2_SCROLL_PACE, useMediaQuery, usePinEnabled } from "../ui";
import { CtaTrace } from "./CtaTrace";
import { HeroContours } from "../visuals/HeroContours";
import { BrandIntro } from "./BrandIntro";
import { FirstModelSection } from "./FirstModelSection";
import { HeroComposition } from "./HeroComposition";
import { ProductCapabilities } from "./ProductCapabilities";
import { WorkspaceSection } from "./WorkspaceSection";
import { ResearchSection } from "./ResearchSection";
import { TechnologySection } from "./TechnologySection";
import { NumbersSection } from "./NumbersSection";
import { CaseStudySection } from "./CaseStudySection";
import { PricingSection } from "./PricingSection";
import { FaqSection } from "./FaqSection";
import { PhilosophySection } from "./PhilosophySection";
// PipelineExplorer preserved in ./PipelineExplorer.tsx for later reuse (not mounted in Chapter 02 order).
// BrandMessaging comparison table retired from V2 (Phase 5) — file kept for reference.
// WhySection retired from V2 (Phase 7) — principles already covered by research/technology/case/philosophy.

function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function Hero() {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end start"] });
  const fade = useTransform(scrollYProgress, [0, 0.7], [1, reduce ? 1 : 0.2]);
  const textY = useTransform(scrollYProgress, [0, 1], [0, reduce ? 0 : -70]);
  const consoleY = useTransform(scrollYProgress, [0, 1], [0, reduce ? 0 : 50]);
  const enter = (delay: number) =>
    reduce ? {} : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.85, ease: EASE, delay } };
  const words = ["Build.", "Backtest.", "Improve."];
  return (
    /* overflow-x-clip contains hero-layer bleeds without page-level overflow:hidden (which breaks sticky). */
    <section id="hero" ref={ref} className="relative isolate flex min-h-[100svh] flex-col overflow-x-clip overflow-y-visible">
      <HeroContours full />
      {/* Live-homepage bridge: soft tone shift into the following section (no hard seam) */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 z-0 hidden h-[280px] bg-gradient-to-b from-transparent via-[#050506]/40 to-[#050506] lg:block"
      />
      <Container className="relative z-[1] flex min-h-0 flex-1 flex-col pb-3 pt-[5.5rem] lg:pb-16 lg:pt-[8.5rem]">
        <motion.div className="relative z-[3]" style={{ opacity: fade, y: textY }}>
          <h1
            aria-label="Build. Backtest. Improve."
            className="flex flex-wrap gap-x-[0.22em] font-extralight leading-[0.92] tracking-[-0.055em] text-white"
            style={{ fontSize: "clamp(1.85rem, 7.5vw, 7.5rem)" }}
          >
            {words.map((w, i) => (
              <span key={w} className="-mb-[0.1em] block overflow-hidden pb-[0.1em]">
                <motion.span
                  className={cn("block", i < 2 && "text-white/55")}
                  initial={reduce ? false : { y: "105%" }}
                  animate={{ y: 0 }}
                  transition={{ duration: 1.05, ease: EASE, delay: 0.08 + i * 0.1 }}
                >
                  {i === 2 ? (
                    <>
                      Improve<span className="accent-period">.</span>
                    </>
                  ) : (
                    w
                  )}
                </motion.span>
              </span>
            ))}
          </h1>
        </motion.div>

        <div className="mt-4 flex min-h-0 flex-1 flex-col gap-3 lg:mt-9 lg:grid lg:flex-none lg:grid-cols-12 lg:items-start lg:gap-8 xl:gap-10">
          {/* Protected text + CTA region — visuals must not enter this column */}
          <motion.div className="relative z-[3] flex max-w-[30rem] flex-col lg:col-span-4 xl:col-span-3" style={{ y: textY }}>
            <motion.h2
              className="font-light leading-[1.18] tracking-[-0.035em] text-white max-lg:text-[1.35rem]"
              style={{ fontSize: "clamp(1.35rem, 2.6vw, 2.4rem)" }}
              {...enter(0.22)}
            >
              Your own visual AI for financial markets.
            </motion.h2>
            <motion.p
              className="mt-3 max-w-[26rem] font-normal leading-[1.45] text-white/65 lg:mt-5 lg:leading-[1.55]"
              style={{ fontSize: "clamp(0.95rem, 1.25vw, 1.25rem)" }}
              {...enter(0.32)}
            >
              Train it. Test it. Make it yours.
              <br />
              Without a line of code.
            </motion.p>
            <motion.div className="mt-4 flex flex-col items-stretch gap-2.5 sm:flex-row sm:flex-wrap sm:items-center lg:mt-8 lg:gap-3" {...enter(0.42)}>
              <a
                href="#first-model"
                onClick={(e) => {
                  e.preventDefault();
                  scrollToId("first-model");
                }}
                className="group convolve-magnetic relative inline-flex h-[54px] w-full min-w-0 items-center justify-center gap-2.5 overflow-hidden rounded-full accent-btn convolve-press px-8 text-[15px] font-medium tracking-[-0.01em] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black sm:w-auto sm:min-w-[14rem] sm:px-11"
              >
                <CtaTrace variant="primary" phase={0} />
                <span className="relative">Train your first model</span>
                <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
              </a>
              <a
                href="#technology"
                className="group relative inline-flex h-[54px] w-full items-center justify-center overflow-hidden rounded-full border border-white/20 bg-transparent px-8 text-[15px] font-medium tracking-[-0.01em] text-white/55 transition-colors duration-200 hover:border-white/35 hover:bg-white/[0.03] hover:text-white/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black sm:w-auto"
              >
                <CtaTrace variant="secondary" phase={0.6} />
                <span className="relative">Explore the technology</span>
              </a>
            </motion.div>
          </motion.div>

          {/* Desktop: stage height only — composition paints in the section overlay below.
              Mobile: stacked composition under the copy. */}
          <motion.div
            className="relative z-[1] min-h-[12rem] min-w-0 flex-1 lg:col-span-8 lg:min-h-[58svh] lg:flex-none xl:col-span-9"
            style={{ y: consoleY }}
          >
            <div className="absolute inset-0 lg:hidden">
              <HeroComposition layout="stage" />
            </div>
          </motion.div>
        </div>
      </Container>

      {/* One shared composition layer — % boxes relative to the hero section */}
      <motion.div className="pointer-events-none absolute inset-x-0 top-20 bottom-0 z-[1] hidden lg:block" style={{ y: consoleY }}>
        <HeroComposition layout="viewport" />
      </motion.div>

      {/* Scroll cue — bottom centre, clear of product floats */}
      <div className="pointer-events-none absolute inset-x-0 bottom-5 z-[4] hidden justify-center lg:flex lg:bottom-7">
        <motion.button
          type="button"
          aria-label="Scroll to first model"
          onClick={() => scrollToId("first-model")}
          className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-transparent text-white/55 transition-colors hover:border-white/40 hover:text-white/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)]"
          animate={reduce ? undefined : { y: [0, 5, 0] }}
          transition={reduce ? undefined : { duration: 2.4, repeat: Infinity, ease: "easeInOut" }}
        >
          <ChevronDown className="h-4 w-4" strokeWidth={1.5} aria-hidden />
        </motion.button>
      </div>
    </section>
  );
}

/**
 * Live-homepage-style guided reveal: sticky pause, then normal scroll.
 * Design length 196vh (+40% vs prior 140vh) → with V2_SCROLL_PACE 0.4875 ≈ 402vh track.
 */
function FirstModelGate() {
  const pin = usePinEnabled(720);
  if (!pin) {
    return (
      <ScrollIn>
        <FirstModelSection compact={false} />
      </ScrollIn>
    );
  }
  return (
    <section className="relative scroll-mt-20">
      <Pinned length="196vh" pace={V2_SCROLL_PACE}>{(p) => <FirstModelPinnedReveal progress={p} />}</Pinned>
    </section>
  );
}

function FirstModelPinnedReveal({ progress }: { progress: MotionValue<number> }) {
  const reduce = useReducedMotion();
  const phone = useMediaQuery("(max-width: 1023px)");
  const [pane, setPane] = useState<"all" | "choose" | "review">(phone ? "choose" : "all");
  useMotionValueEvent(progress, "change", (v) => {
    if (!phone) {
      setPane("all");
      return;
    }
    setPane(v < 0.48 ? "choose" : "review");
  });
  const opacity = useTransform(progress, [0, 0.28, 1], [reduce ? 1 : 0.35, 1, 1]);
  const y = useTransform(progress, [0, 0.35, 1], [reduce ? 0 : 40, 0, 0]);
  const scale = useTransform(progress, [0, 0.35, 1], [reduce ? 1 : 0.975, 1, 1]);
  return (
    <motion.div className="h-full w-full" style={{ opacity, y, scale, transformOrigin: "50% 0%" }}>
      <FirstModelSection compact pane={phone ? pane : "all"} />
    </motion.div>
  );
}

const RAIL = ["hero", "first-model", "capabilities", "technology", "workspace", "research-lab", "numbers", "case-study", "pricing", "faq", "philosophy"];

function SectionRail() {
  const [active, setActive] = useState(0);
  useEffect(() => {
    const onScroll = () => {
      const mark = window.scrollY + window.innerHeight * 0.38;
      let idx = 0;
      RAIL.forEach((id, i) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (el.getBoundingClientRect().top + window.scrollY <= mark) idx = i;
      });
      setActive(idx);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);
  return (
    <div className="pointer-events-none fixed right-1.5 top-1/2 z-40 flex -translate-y-1/2 flex-col gap-1.5" aria-hidden>
      {RAIL.map((id, i) => (
        <span key={id} className={cn("block h-1 w-1 rounded-full", i === active ? "bg-[#a6ecc8]" : "bg-white/25")} />
      ))}
    </div>
  );
}

/** Live homepage. The earlier homepage remains at `/archive/homepage`. */
export default function HomeV2Page() {
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    const id = window.setTimeout(() => document.getElementById(hash.slice(1))?.scrollIntoView(), 60);
    return () => window.clearTimeout(id);
  }, [hash]);
  return (
    <MotionConfig reducedMotion="user">
      <div className="relative bg-[#050506] text-white antialiased">
        <BrandIntro />
        <SectionRail />
        <Hero />

        <FirstModelGate />

        <ProductCapabilities />

        <TechnologySection />

        <WorkspaceSection />

        <ResearchSection />

        <NumbersSection />

        <CaseStudySection />

        <PricingSection />

        <FaqSection />

        <PhilosophySection />

        <M2Footer />
      </div>
    </MotionConfig>
  );
}
