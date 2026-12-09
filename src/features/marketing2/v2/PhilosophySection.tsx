import { Link } from "react-router-dom";
import { motion, useReducedMotion, useTransform, type MotionValue } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { CHAPTER, Container, Pinned, ScrollIn, V2_SCROLL_PACE, usePinEnabled } from "../ui";
import { CtaTrace } from "./CtaTrace";
import { HeroContours } from "../visuals/HeroContours";

const RESEARCH_HREF = "/tools/run-log?tab=experiments";

const DISPLAY =
  "font-extralight tracking-[-0.055em] text-[clamp(3.25rem,6.3vw,6.35rem)] leading-[1.06]";

/**
 * Concluding brand statement — contour field, monumental type, research CTA.
 * Last substantive section before the footer.
 */
function PhilosophyCopy({
  line1Op,
  line1Clip,
  line2Op,
  line2Y,
  supportOp,
  supportY,
  ctaOp,
  ctaY,
  href,
}: {
  line1Op?: number | MotionValue<number>;
  line1Clip?: string | MotionValue<string>;
  line2Op?: number | MotionValue<number>;
  line2Y?: number | MotionValue<number>;
  supportOp?: number | MotionValue<number>;
  supportY?: number | MotionValue<number>;
  ctaOp?: number | MotionValue<number>;
  ctaY?: number | MotionValue<number>;
  href: string;
}) {
  return (
    <div className="relative z-[1] flex h-full min-h-0 flex-col justify-center">
      <div className="w-full max-w-[min(100%,72rem)]">
        <motion.p
          className={`${DISPLAY} text-white/45`}
          style={{
            opacity: line1Op,
            clipPath: line1Clip as never,
          }}
        >
          End the day-trading LARP.
        </motion.p>
        <motion.h2
          className={`${DISPLAY} mt-3 text-white lg:mt-5`}
          style={{ opacity: line2Op, y: line2Y }}
        >
          Make trading scientific again
          <span className="accent-period">.</span>
        </motion.h2>
        <motion.div
          className="mt-8 max-w-2xl lg:mt-10"
          style={{ opacity: supportOp, y: supportY }}
        >
          <p className="text-[clamp(1.35rem,2.2vw,1.85rem)] font-light leading-[1.35] tracking-[-0.02em] text-white/72">
            Less speculation. More experimentation.
          </p>
          <p className="mt-3 text-[17px] leading-[1.55] text-white/52 lg:text-[18.5px]">
            Build hypotheses, challenge them with data and let the evidence decide.
          </p>
        </motion.div>
        <motion.div className="mt-8 lg:mt-9" style={{ opacity: ctaOp, y: ctaY }}>
          <Link
            to={href}
            className="group convolve-magnetic relative inline-flex h-[54px] min-w-[14rem] items-center justify-center gap-2.5 overflow-hidden rounded-full accent-btn convolve-press px-11 text-[15px] font-medium tracking-[-0.01em] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
          >
            <CtaTrace variant="primary" phase={0.1} />
            <span className="relative">Start researching now</span>
            <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
          </Link>
        </motion.div>
      </div>
    </div>
  );
}

function PhilosophyPinnedBody({ p, href }: { p: MotionValue<number>; href: string }) {
  const reduce = useReducedMotion();
  const fieldOp = useTransform(p, [0, 0.12, 0.82, 1], [0.35, 1, 1, 0.55]);
  const line1Op = useTransform(p, [0.08, 0.28], [0, 1]);
  const line1Clip = useTransform(p, [0.08, 0.32], reduce ? ["inset(0 0% 0 0)", "inset(0 0% 0 0)"] : ["inset(0 100% 0 0)", "inset(0 0% 0 0)"]);
  const line2Op = useTransform(p, [0.3, 0.5], [0, 1]);
  const line2Y = useTransform(p, [0.3, 0.5], [reduce ? 0 : 18, 0]);
  const supportOp = useTransform(p, [0.52, 0.68], [0, 1]);
  const supportY = useTransform(p, [0.52, 0.68], [reduce ? 0 : 14, 0]);
  const ctaOp = useTransform(p, [0.66, 0.82], [0, 1]);
  const ctaY = useTransform(p, [0.66, 0.82], [reduce ? 0 : 12, 0]);

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden">
      <motion.div className="pointer-events-none absolute inset-0" style={{ opacity: fieldOp }} aria-hidden>
        <HeroContours full />
        <div className="absolute inset-0 bg-gradient-to-b from-[#050506]/5 via-transparent to-[#050506]/8" />
      </motion.div>
      <Container className="relative z-[1] flex h-full min-h-0 flex-col justify-center py-8 lg:py-10">
        <PhilosophyCopy
          href={href}
          line1Op={line1Op}
          line1Clip={line1Clip}
          line2Op={line2Op}
          line2Y={line2Y}
          supportOp={supportOp}
          supportY={supportY}
          ctaOp={ctaOp}
          ctaY={ctaY}
        />
      </Container>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-b from-transparent to-[#050506]" aria-hidden />
    </div>
  );
}

function PhilosophyStatic({ href }: { href: string }) {
  return (
    <section id="philosophy" className="relative isolate scroll-mt-20 overflow-hidden border-t border-white/[0.06]">
      <div className="pointer-events-none absolute inset-0" aria-hidden>
        <HeroContours full />
        <div className="absolute inset-0 bg-gradient-to-b from-[#050506]/5 via-transparent to-[#050506]/85" />
      </div>
      <Container className={`relative z-[1] flex flex-col justify-center ${CHAPTER.viewport} ${CHAPTER.shellPad}`}>
        <ScrollIn>
          <PhilosophyCopy href={href} line1Op={1} line2Op={1} supportOp={1} ctaOp={1} />
        </ScrollIn>
      </Container>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-b from-transparent to-[#050506]" aria-hidden />
    </section>
  );
}

export function PhilosophySection() {
  const pin = usePinEnabled(720);
  const { session } = useAuth();
  const href = session ? RESEARCH_HREF : `/signup?next=${encodeURIComponent(RESEARCH_HREF)}`;

  if (!pin) return <PhilosophyStatic href={href} />;

  return (
    <section id="philosophy" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <Pinned length="160vh" pace={V2_SCROLL_PACE}>{(p) => <PhilosophyPinnedBody p={p} href={href} />}</Pinned>
    </section>
  );
}

export default PhilosophySection;
