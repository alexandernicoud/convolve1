import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { motion, useTransform, type MotionValue } from "framer-motion";
import { cn } from "@/lib/utils";
import { FACTS } from "./facts";
import { CHAPTER, ChapterTitle, Container, Pinned, ScrollIn, usePinEnabled } from "../ui";

const ROWS: { label: string; bought: string; convolve: string }[] = [
  { label: "Ownership", bought: "Someone else's model.", convolve: "Your own trained AI." },
  { label: "Transparency", bought: "Limited visibility into its decisions.", convolve: "See what influenced your model." },
  { label: "Evaluation", bought: "Provider-reported performance.", convolve: "Run your own independent backtests." },
  { label: "Research", bought: "Work within someone else's system.", convolve: "Develop, compare and improve your own models." },
  { label: "Control", bought: "Depends on the provider.", convolve: "Choose how your AI learns and operates." },
];

/** Real MSFT backtest from the recorded research chain — net of costs, paper simulation. */
const LOSS_PCT = FACTS.totalReturn.replace(/^[+−+-]/, "");

function ComparisonRow({
  row,
  opacity,
}: {
  row: (typeof ROWS)[number];
  opacity: number | MotionValue<number>;
}) {
  return (
    <motion.div
      className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.15fr)_minmax(0,1.35fr)] border-b border-white/[0.08] last:border-b-0"
      style={{ opacity }}
    >
      <div className="flex items-center px-4 py-4 sm:px-5 sm:py-5">
        <p className="text-[14px] font-medium tracking-[-0.01em] text-white/55 sm:text-[15px]">{row.label}</p>
      </div>
      <div className="flex items-center border-l border-white/[0.08] px-4 py-4 sm:px-5 sm:py-5">
        <p className="text-[16px] leading-snug text-white/42 sm:text-[17px]">{row.bought}</p>
      </div>
      <div className="flex items-center border-l border-[#a6ecc8]/15 bg-[#a6ecc8]/[0.05] px-4 py-4 sm:px-5 sm:py-5">
        <p className="text-[16.5px] leading-snug tracking-[-0.015em] text-white sm:text-[18px]">{row.convolve}</p>
      </div>
    </motion.div>
  );
}

function ComparisonShell({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[18px] border border-white/[0.12] bg-[#0a0b0d]">
      <div className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.15fr)_minmax(0,1.35fr)] border-b border-white/[0.1]">
        <div className="px-4 py-4 sm:px-5" />
        <div className="border-l border-white/[0.08] px-4 py-4 sm:px-5">
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-white/40">Purchased bot</p>
        </div>
        <div className="border-l border-[#a6ecc8]/20 bg-gradient-to-br from-[#a6ecc8]/[0.1] via-[#a6ecc8]/[0.04] to-transparent px-4 py-4 sm:px-5">
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#a6ecc8]/90">Convolve</p>
        </div>
      </div>
      {children}
    </div>
  );
}

function ComparisonStatic() {
  return (
    <ComparisonShell>
      {ROWS.map((row) => (
        <ComparisonRow key={row.label} row={row} opacity={1} />
      ))}
    </ComparisonShell>
  );
}

function ComparisonAnimated({ progress }: { progress: MotionValue<number> }) {
  const o0 = useTransform(progress, [0.1, 0.22], [0.55, 1]);
  const o1 = useTransform(progress, [0.22, 0.34], [0.55, 1]);
  const o2 = useTransform(progress, [0.34, 0.46], [0.55, 1]);
  const o3 = useTransform(progress, [0.46, 0.58], [0.55, 1]);
  const o4 = useTransform(progress, [0.58, 0.7], [0.55, 1]);
  const opacities = [o0, o1, o2, o3, o4];

  return (
    <ComparisonShell>
      {ROWS.map((row, i) => (
        <ComparisonRow key={row.label} row={row} opacity={opacities[i]} />
      ))}
    </ComparisonShell>
  );
}

function OwnershipBody({ progress }: { progress?: MotionValue<number> }) {
  return (
    <div className="flex flex-col">
      <ChapterTitle line1="Don't buy a bot." line2="Build your own" />
      <p className={CHAPTER.intro}>
        You are not buying someone else&apos;s black box. You train, inspect and test your own model — and Convolve shows when a strategy
        fails before real money is put at risk.
      </p>

      <div className={CHAPTER.stageGap}>
        {progress ? <ComparisonAnimated progress={progress} /> : <ComparisonStatic />}
      </div>

      <div className="mt-7 flex flex-wrap items-end justify-between gap-6">
        <div className="max-w-2xl">
          <p
            className="font-extralight leading-[1.12] tracking-[-0.035em] text-white"
            style={{ fontSize: "clamp(1.55rem, 2.2vw, 2rem)" }}
          >
            <span className="text-white/50">This bot lost {LOSS_PCT}.</span>
            <br />
            Convolve showed you before a cent was risked<span className="accent-period">.</span>
          </p>
          <p className="mt-4 max-w-xl text-[15px] leading-[1.55] text-white/50 lg:text-[16px]">
            Convolve does not promise to beat the best hedge funds. It gives you the tools to examine, challenge and reject weak models —
            scientifically — before capital is committed.
          </p>
          <p className="mt-2 font-mono text-[10.5px] uppercase tracking-[0.14em] text-white/35">
            Historical backtest · paper simulation · {FACTS.symbol} · net of costs
          </p>
        </div>
        <a
          href="#first-model"
          onClick={(e) => {
            e.preventDefault();
            document.getElementById("first-model")?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
          className="group convolve-magnetic relative inline-flex h-[54px] min-w-[14rem] items-center justify-center gap-2.5 overflow-hidden rounded-full accent-btn convolve-press px-11 text-[15px] font-medium tracking-[-0.01em] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
        >
          Build your own AI
          <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
        </a>
      </div>
    </div>
  );
}

function OwnershipPinnedBody({ p }: { p: MotionValue<number> }) {
  return (
    <Container className="flex h-full min-h-0 flex-col justify-center py-8 lg:py-10">
      <OwnershipBody progress={p} />
    </Container>
  );
}

/** Ownership comparison — premium surface, not a plain HTML table. */
export function BrandMessaging() {
  const pin = usePinEnabled(720);

  if (!pin) {
    return (
      <section id="brand" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
        <Container className={cn("relative flex flex-col justify-center", CHAPTER.viewport, CHAPTER.shellPad)}>
          <ScrollIn>
            <OwnershipBody />
          </ScrollIn>
        </Container>
      </section>
    );
  }

  return (
    <section id="brand" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <Pinned length="215vh">{(p) => <OwnershipPinnedBody p={p} />}</Pinned>
    </section>
  );
}

export default BrandMessaging;
