import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { motion, useMotionValueEvent, useReducedMotion, useScroll, type MotionValue } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { cn } from "@/lib/utils";
import { asset, screen } from "../data";
import { CHAPTER, ChapterTitle, Container, EASE, ScrollIn, cinematicLength, usePinEnabled } from "../ui";
import { CtaTrace } from "./CtaTrace";

/**
 * Distinct UI-addressable research knobs across Generator, Trainer (incl.
 * Scientific Research Mode), Backtester and Labeling Optimizer.
 * Counted once when the same lever appears on multiple forms; dropdown options
 * do not multiply. Measured Phase 7 recount ≈ 89–94; marketing uses a floor.
 */
const CONFIGURABLE_PARAMETERS = 70;

const EXPERIMENT_HREF = "/tools/run-log?tab=experiments";
const MINT = "#a6ecc8";
const STEP_CUTS = [0.28, 0.52, 0.76];

type StageId = "configure" | "experiments" | "research-mode" | "improver";

const STAGES: { id: StageId; num: string; title: string; body: string }[] = [
  {
    id: "configure",
    num: "01",
    title: "Your hypothesis.\nYour rules.",
    body: "Control how your AI learns, what it predicts and how its decisions are evaluated.",
  },
  {
    id: "experiments",
    num: "02",
    title: "From individual runs\nto real experiments.",
    body: "A training run produces a model. An experiment connects the datasets, configurations, analyses and backtests needed to investigate one research question.",
  },
  {
    id: "research-mode",
    num: "03",
    title: "Built to learn.\nDesigned to trade.",
    body: "Convolve's specialised training system evaluates your AI through both statistical performance and economic value. Choose what success means for your model, from predictive precision to simulated trading returns.",
  },
  {
    id: "improver",
    num: "04",
    title: "AI that helps you\nbuild better AI.",
    body: "Analyse your model's weaknesses, discover opportunities for improvement and refine your next experiment with AI-assisted recommendations.",
  },
];

/**
 * Parameter mosaic groups — block counts sum to CONFIGURABLE_PARAMETERS (70).
 * Proportions follow the Phase 7 inventory families (Generator → Trainer → Backtester).
 */
const PARAM_MOSAIC: { label: string; tool: string; count: number }[] = [
  { label: "Historical data", tool: "Generator", count: 12 },
  { label: "Chart & labels", tool: "Generator", count: 14 },
  { label: "Network & training", tool: "Trainer", count: 18 },
  { label: "Validation & selection", tool: "Trainer", count: 14 },
  { label: "Backtest execution", tool: "Backtester", count: 12 },
];

/** Mint-highlighted block indices within the flat 0…69 mosaic (representative levers). */
const PARAM_HIGHLIGHTS = new Set([2, 11, 18, 27, 35, 44, 52, 61]);

const CFG_SHOTS: { file: string; label: string; alt: string }[] = [
  {
    file: "research_cfg_generator.png",
    label: "Generator",
    alt: "Generator chart settings — timeframe, horizon, take-profit, stop-loss and image dimension",
  },
  {
    file: "research_cfg_trainer.png",
    label: "Trainer",
    alt: "Trainer methodology and dataset configuration — ML versus economic checkpoint selection",
  },
  {
    file: "research_cfg_backtester.png",
    label: "Backtester",
    alt: "Backtester configuration — model selection, signal threshold and execution settings",
  },
];

/** Statistical checkpoint-selection criteria available in the Trainer (ML methodology). */
const ML_METRICS = ["Validation loss", "Precision", "ROC-AUC", "PR-AUC", "F1"] as const;
const ECON_METRICS = [
  { short: "ASV", name: "Annualised Signal Value" },
  { short: "VTR", name: "Validation Trading Return" },
] as const;

const PURPLE = "#c4b5fd";

function StageShell({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-0 w-full flex-col justify-center">{children}</div>;
}

function AppChrome({ path, children }: { path: string; children: ReactNode }) {
  return (
    <figure className="flex h-full min-h-0 flex-col overflow-hidden rounded-[14px] border border-white/[0.1] bg-[#08090b] shadow-[0_40px_120px_-40px_rgba(0,0,0,0.9)]">
      <div className="flex h-9 shrink-0 items-center gap-2.5 border-b border-white/[0.07] px-3.5">
        <span className="flex gap-1" aria-hidden>
          <span className="h-2 w-2 rounded-full bg-white/15" />
          <span className="h-2 w-2 rounded-full bg-white/10" />
          <span className="h-2 w-2 rounded-full bg-white/10" />
        </span>
        <span className="min-w-0 truncate font-mono text-[10.5px] text-white/45">
          <span className="text-white/70">convolve</span> / {path}
        </span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">{children}</div>
    </figure>
  );
}

/* ------------------------------------------------------------------ 01 configure */

function useCountUp(target: number, active: boolean, durationMs = 1100) {
  const reduce = useReducedMotion();
  const [value, setValue] = useState(0);
  const played = useRef(false);

  useEffect(() => {
    if (!active) {
      played.current = false;
      setValue(0);
      return;
    }
    if (played.current) {
      setValue(target);
      return;
    }
    played.current = true;
    if (reduce) {
      setValue(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(Math.round(target * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, target, durationMs, reduce]);

  return value;
}

function ConfigureVisual({ active }: { active: boolean }) {
  const count = useCountUp(CONFIGURABLE_PARAMETERS, active);
  const blocks = useMemo(() => {
    const out: { key: string; group: number; highlight: boolean }[] = [];
    let i = 0;
    PARAM_MOSAIC.forEach((g, gi) => {
      for (let k = 0; k < g.count; k++) {
        out.push({ key: `${gi}-${k}`, group: gi, highlight: PARAM_HIGHLIGHTS.has(i) });
        i += 1;
      }
    });
    return out;
  }, []);

  return (
    <StageShell>
      <div className="flex h-[min(100%,98%)] min-h-0 w-full flex-col gap-3 overflow-hidden lg:gap-3.5">
        {/* Upper: dominant 70+ + parameter mosaic */}
        <div className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/40">Across the research tools</p>
            <p
              className="mt-1 font-extralight tracking-[-0.055em] text-white tabular-nums leading-none"
              style={{ fontSize: "clamp(3.5rem, 7.5vw, 6.25rem)" }}
              aria-label={`${CONFIGURABLE_PARAMETERS}+ configurable parameters`}
            >
              {count}
              <span className="text-[#a6ecc8]">+</span>
            </p>
            <p className="mt-2 text-[13px] text-white/55 lg:text-[14px]">configurable parameters</p>
          </div>
          <div className="min-w-0 flex-1 sm:max-w-[min(100%,28rem)]">
            <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[9px] uppercase tracking-[0.12em] text-white/35">
              {PARAM_MOSAIC.map((g) => (
                <span key={g.label}>
                  {g.label} · {g.count}
                </span>
              ))}
            </div>
            <div
              className="mt-2 grid gap-[3px]"
              style={{ gridTemplateColumns: "repeat(14, minmax(0, 1fr))" }}
              aria-hidden
            >
              {blocks.map((b, idx) => (
                <motion.span
                  key={b.key}
                  className={cn(
                    "aspect-square rounded-[2px]",
                    b.highlight ? "bg-[#a6ecc8]/85" : "bg-white/[0.14]"
                  )}
                  initial={false}
                  animate={active ? { opacity: 1, scale: 1 } : { opacity: 0.35, scale: 0.92 }}
                  transition={{ duration: 0.35, ease: EASE, delay: active ? Math.min(0.55, idx * 0.008) : 0 }}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Lower: genuine configuration screenshots */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3">
          {CFG_SHOTS.map((shot, i) => {
            const src = asset(shot.file);
            return (
              <motion.figure
                key={shot.file}
                className="flex min-h-0 flex-col overflow-hidden rounded-[14px] border border-white/[0.1] bg-[#08090b] shadow-[0_24px_60px_-36px_rgba(0,0,0,0.95)]"
                initial={false}
                animate={active ? { opacity: 1, y: 0 } : { opacity: 0.4, y: 10 }}
                transition={{ duration: 0.55, ease: EASE, delay: active ? 0.15 + i * 0.08 : 0 }}
              >
                <div className="relative min-h-0 flex-1 overflow-hidden bg-[#060709]">
                  {src ? (
                    <img
                      src={src}
                      alt={shot.alt}
                      className="absolute inset-0 h-full w-full object-cover object-top"
                      draggable={false}
                      decoding="async"
                    />
                  ) : null}
                </div>
                <figcaption className="shrink-0 border-t border-white/[0.06] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-white/45">
                  {shot.label}
                </figcaption>
              </motion.figure>
            );
          })}
        </div>
      </div>
    </StageShell>
  );
}

/* ------------------------------------------------------------------ 02 experiments / lineage */

function ExperimentsVisual() {
  const src = screen("lineage");
  return (
    <StageShell>
      <AppChrome path="Review / Lineage">
        {src ? (
          <img
            src={src}
            alt="Research lineage linking generator runs, datasets, training runs, models, analyses and backtests"
            className="absolute inset-0 h-full w-full object-contain object-left-top bg-[#060709]"
            draggable={false}
          />
        ) : null}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-4 pb-3.5 pt-10">
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/45">Experiment lineage</p>
          <p className="mt-1 max-w-xl text-[13px] leading-snug text-white/70">
            Runs produce models. Experiments connect datasets, configurations, analyses and backtests around one hypothesis.
          </p>
        </div>
      </AppChrome>
    </StageShell>
  );
}

/* ------------------------------------------------------------------ 03 research mode */

function MethodologyNode({
  active,
  delay,
  className,
  children,
}: {
  active: boolean;
  delay: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <motion.div
      className={className}
      initial={false}
      animate={active ? { opacity: 1, y: 0 } : { opacity: 0.25, y: 8 }}
      transition={{ duration: 0.5, ease: EASE, delay: active ? delay : 0 }}
    >
      {children}
    </motion.div>
  );
}

function Connector({ active, delay, className }: { active: boolean; delay: number; className?: string }) {
  return (
    <motion.div
      aria-hidden
      className={cn("h-px w-full origin-left bg-gradient-to-r from-white/35 via-white/20 to-white/10", className)}
      initial={false}
      animate={active ? { opacity: 1, scaleX: 1 } : { opacity: 0.15, scaleX: 0.2 }}
      transition={{ duration: 0.55, ease: EASE, delay: active ? delay : 0 }}
    />
  );
}

function MiniNet({ active }: { active: boolean }) {
  const nodes = [
    [18, 22],
    [18, 48],
    [18, 74],
    [52, 28],
    [52, 52],
    [52, 76],
    [86, 38],
    [86, 62],
  ] as const;
  const edges: [number, number][] = [
    [0, 3],
    [1, 3],
    [1, 4],
    [2, 4],
    [2, 5],
    [3, 6],
    [4, 6],
    [4, 7],
    [5, 7],
  ];
  return (
    <svg viewBox="0 0 104 96" className="h-[4.75rem] w-auto" fill="none" aria-hidden>
      {edges.map(([a, b], i) => (
        <motion.line
          key={i}
          x1={nodes[a][0]}
          y1={nodes[a][1]}
          x2={nodes[b][0]}
          y2={nodes[b][1]}
          stroke="rgba(255,255,255,0.22)"
          strokeWidth="1.1"
          initial={false}
          animate={active ? { opacity: 1 } : { opacity: 0.2 }}
          transition={{ duration: 0.4, delay: active ? 0.35 + i * 0.03 : 0 }}
        />
      ))}
      {nodes.map(([cx, cy], i) => (
        <motion.circle
          key={i}
          cx={cx}
          cy={cy}
          r={3.2}
          fill={i >= 6 ? MINT : "rgba(255,255,255,0.55)"}
          initial={false}
          animate={active ? { opacity: 1, scale: 1 } : { opacity: 0.25, scale: 0.85 }}
          transition={{ duration: 0.35, delay: active ? 0.28 + i * 0.04 : 0 }}
          style={{ transformOrigin: `${cx}px ${cy}px` }}
        />
      ))}
    </svg>
  );
}

function ResearchModeVisual({ active }: { active: boolean }) {
  return (
    <StageShell>
      <div className="flex h-[min(100%,98%)] min-h-0 w-full flex-col overflow-hidden rounded-[16px] border border-white/[0.1] bg-[#08090b] p-3 lg:p-3.5">
        <div className="mb-2.5 flex shrink-0 items-baseline justify-between gap-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/40">Training · validation · selection</p>
          <p className="hidden font-mono text-[10px] text-white/28 sm:block">Loss optimises weights · metrics select</p>
        </div>

        <div className="flex min-h-0 flex-1 flex-col justify-between gap-2">
          {/* Row 1 — dataset */}
          <MethodologyNode active={active} delay={0} className="shrink-0">
            <div className="rounded-[12px] border border-white/[0.1] bg-white/[0.025] px-3.5 py-2.5">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/40">01 · Dataset</p>
                  <p className="mt-0.5 text-[15px] font-medium tracking-[-0.02em] text-white">Historical chart dataset</p>
                </div>
                <p className="font-mono text-[11px] text-white/40">Labelled windows · train / validation split</p>
              </div>
            </div>
          </MethodologyNode>

          <Connector active={active} delay={0.18} className="shrink-0" />

          {/* Row 2 — train + validate */}
          <MethodologyNode active={active} delay={0.26} className="shrink-0">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex items-center gap-4 rounded-[12px] border border-white/[0.1] bg-[#0b0c0f] px-3.5 py-3">
                <div className="shrink-0" style={{ transform: "scale(1.35)", transformOrigin: "left center" }}>
                  <MiniNet active={active} />
                </div>
                <div className="min-w-0">
                  <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/40">02 · Train</p>
                  <p className="mt-0.5 text-[15px] font-medium tracking-[-0.02em] text-white">Neural network</p>
                  <p className="mt-0.5 text-[12px] leading-snug text-white/45">BCE updates weights each epoch</p>
                </div>
              </div>
              <div className="flex flex-col justify-center rounded-[12px] border border-white/[0.1] bg-[#0b0c0f] px-3.5 py-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/40">03 · Validate</p>
                <p className="mt-0.5 text-[15px] font-medium tracking-[-0.02em] text-white">Validation predictions</p>
                <p className="mt-0.5 text-[12px] leading-snug text-white/45">Held-out charts score the epoch · not an OOS backtest</p>
              </div>
            </div>
          </MethodologyNode>

          <Connector active={active} delay={0.5} className="shrink-0" />

          {/* Row 3 — evaluate + select (fills remaining height) */}
          <MethodologyNode active={active} delay={0.58} className="min-h-0 flex-1">
            <p className="mb-1.5 shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-white/40">04 · Evaluate → 05 · Select</p>
            <div className="grid h-[calc(100%-1.1rem)] min-h-[11rem] grid-cols-1 gap-2 lg:grid-cols-[1.15fr_1fr_0.85fr]">
              <div className="flex min-h-0 flex-col rounded-[12px] border border-[#a6ecc8]/28 bg-[#0b0c0f] px-2.5 py-2">
                <p className="mb-1.5 shrink-0 font-mono text-[10px] uppercase tracking-[0.14em]" style={{ color: MINT }}>
                  Statistical
                </p>
                <div className="grid min-h-0 flex-1 grid-cols-1 content-stretch gap-1">
                  {ML_METRICS.map((m, i) => (
                    <motion.div
                      key={m}
                      className="flex min-h-0 items-center rounded-[7px] border border-[#a6ecc8]/22 bg-[#a6ecc8]/[0.07] px-2.5 text-[12px] font-medium tracking-[-0.01em] text-white/92"
                      initial={false}
                      animate={active ? { opacity: 1, x: 0 } : { opacity: 0.2, x: -6 }}
                      transition={{ duration: 0.35, ease: EASE, delay: active ? 0.72 + i * 0.05 : 0 }}
                    >
                      {m}
                    </motion.div>
                  ))}
                </div>
              </div>

              <div className="flex min-h-0 flex-col rounded-[12px] border border-[#c4b5fd]/28 bg-[#0b0c0f] px-2.5 py-2">
                <p className="mb-1.5 shrink-0 font-mono text-[10px] uppercase tracking-[0.14em]" style={{ color: PURPLE }}>
                  Economic
                </p>
                <div className="flex min-h-0 flex-1 flex-col gap-1">
                  {ECON_METRICS.map((m, i) => (
                    <motion.div
                      key={m.short}
                      className="flex min-h-0 flex-1 flex-col justify-center rounded-[7px] border border-[#c4b5fd]/22 bg-[#c4b5fd]/[0.07] px-2.5 py-1.5"
                      initial={false}
                      animate={active ? { opacity: 1, x: 0 } : { opacity: 0.2, x: -6 }}
                      transition={{ duration: 0.35, ease: EASE, delay: active ? 0.82 + i * 0.07 : 0 }}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-[12px] font-medium tracking-[-0.01em] text-white/92">{m.name}</p>
                        <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#c4b5fd]/85">{m.short}</p>
                      </div>
                    </motion.div>
                  ))}
                  <p className="shrink-0 pt-0.5 font-mono text-[9px] text-white/28">Validation period only</p>
                </div>
              </div>

              <motion.div
                className="flex min-h-0 flex-col items-center justify-center rounded-[12px] border border-white/[0.14] bg-gradient-to-b from-[#a6ecc8]/[0.08] to-transparent px-3 py-3 text-center"
                initial={false}
                animate={
                  active
                    ? { opacity: 1, scale: 1, borderColor: "rgba(166,236,200,0.5)" }
                    : { opacity: 0.25, scale: 0.97, borderColor: "rgba(255,255,255,0.14)" }
                }
                transition={{ duration: 0.55, ease: EASE, delay: active ? 1.1 : 0 }}
              >
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#a6ecc8]/90">Checkpoint</p>
                <p className="mt-2 text-[14px] font-medium tracking-[-0.02em] text-white">Selected weights</p>
                <p className="mt-1.5 text-[11px] leading-snug text-white/45">
                  Primary metric restores the model. Research Mode retains best-per-criterion snapshots.
                </p>
              </motion.div>
            </div>
          </MethodologyNode>
        </div>
      </div>
    </StageShell>
  );
}

/* ------------------------------------------------------------------ 04 improver */

/**
 * Width split ≈ 68% / 32% (was ~57% / 43%).
 * Primary uses a near-square Improve capture so object-contain fills the card height
 * without stretching the landscape marketing shot.
 */
function ImproverVisual() {
  const main = asset("research_improve_primary.png") || screen("v2_improve_research") || screen("v2_improve");
  const gradcam = asset("gradcam_interpret_panel.png");
  return (
    <StageShell>
      <div className="relative h-full min-h-[10rem] w-full lg:hidden">
        <div className="absolute inset-x-0 top-0 bottom-[22%]">
          <AppChrome path="Improve / DIS1">
            {main ? (
              <img
                src={main}
                alt="Improve page: DIS1 model health, recommended experiment and experiment list"
                className="absolute inset-0 h-full w-full object-cover object-left-top bg-[#060709]"
                draggable={false}
              />
            ) : null}
          </AppChrome>
        </div>
        <figure className="absolute bottom-0 left-0 z-[2] w-[46%] overflow-hidden rounded-[12px] border border-white/[0.1] bg-[#08090b]">
          <div className="flex h-6 items-center border-b border-white/[0.07] px-2">
            <span className="truncate font-mono text-[9px] text-white/45">Analyse · Grad-CAM</span>
          </div>
          <div className="relative aspect-[4/3] w-full">
            {gradcam ? (
              <img
                src={gradcam}
                alt="Grad-CAM attribution on a financial chart from a recorded Analysis Lab run, with intensity scale"
                className="absolute inset-0 h-full w-full object-contain"
                draggable={false}
              />
            ) : null}
          </div>
        </figure>
        <div className="absolute bottom-0 right-0 z-[2] w-[50%] rounded-[12px] border border-white/[0.1] bg-[#0a0b0d] px-2.5 py-2">
          <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-[#a6ecc8]/80">Iterative loop</p>
          <ol className="mt-1 space-y-0.5 font-mono text-[10px] leading-snug text-white/55">
            <li>1 · Recorded model</li>
            <li>2 · Diagnosis</li>
            <li>3 · One controlled change</li>
            <li>4 · Compare the evidence</li>
          </ol>
        </div>
      </div>
      <div className="hidden h-[min(100%,98%)] min-h-0 w-full grid-cols-1 items-stretch gap-2.5 lg:grid lg:grid-cols-[minmax(0,2.1fr)_minmax(0,1fr)] lg:gap-2.5">
        <AppChrome path="Improve / DIS1">
          {main ? (
            <img
              src={main}
              alt="Improve page: DIS1 model health, recommended experiment and experiment list"
              className="absolute inset-0 h-full w-full object-cover object-left-top bg-[#060709]"
              draggable={false}
            />
          ) : null}
        </AppChrome>

        <div className="flex min-h-0 flex-col gap-2.5">
          {/* Square Grad-CAM — secondary; column width forces 1:1 frame */}
          <figure className="relative aspect-square w-full shrink-0 overflow-hidden rounded-[14px] border border-white/[0.1] bg-[#08090b] shadow-[0_40px_120px_-40px_rgba(0,0,0,0.9)]">
            <div className="flex h-7 shrink-0 items-center border-b border-white/[0.07] px-2.5">
              <span className="truncate font-mono text-[10px] text-white/45">
                <span className="text-white/70">convolve</span> / Analyse · Grad-CAM
              </span>
            </div>
            <div className="relative min-h-0 flex-1 w-full overflow-hidden bg-[#08090b]" style={{ height: "calc(100% - 1.75rem)" }}>
              {gradcam ? (
                <img
                  src={gradcam}
                  alt="Grad-CAM attribution on a financial chart from a recorded Analysis Lab run, with intensity scale"
                  className="absolute inset-0 h-full w-full object-contain object-center"
                  draggable={false}
                />
              ) : null}
            </div>
          </figure>

          <div className="flex min-h-0 flex-1 flex-col justify-center rounded-[14px] border border-white/[0.1] bg-[#0a0b0d] px-2.5 py-2">
            <p className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-[#a6ecc8]/80">Iterative loop</p>
            <ol className="mt-1.5 space-y-1 font-mono text-[10.5px] leading-snug text-white/55">
              <li>1 · Existing model + recorded results</li>
              <li>2 · AI-assisted diagnosis</li>
              <li>3 · One proposed controlled change</li>
              <li>4 · Compare · keep only clear evidence</li>
            </ol>
            <p className="mt-1.5 text-[10.5px] leading-snug text-white/35">
              Improve recommends and compares. It does not auto-execute or claim progress from noise.
            </p>
          </div>
        </div>
      </div>
    </StageShell>
  );
}

function VisualStage({ active }: { active: number }) {
  const id = STAGES[active]?.id;
  return (
    <div className="relative h-full min-h-0 w-full">
      {/* Keep all stages mounted for stable layout; show one */}
      <div className={cn("absolute inset-0", id === "configure" ? "visible" : "invisible pointer-events-none")} aria-hidden={id !== "configure"}>
        <ConfigureVisual active={id === "configure"} />
      </div>
      <div className={cn("absolute inset-0", id === "experiments" ? "visible" : "invisible pointer-events-none")} aria-hidden={id !== "experiments"}>
        <ExperimentsVisual />
      </div>
      <div className={cn("absolute inset-0", id === "research-mode" ? "visible" : "invisible pointer-events-none")} aria-hidden={id !== "research-mode"}>
        <ResearchModeVisual active={id === "research-mode"} />
      </div>
      <div className={cn("absolute inset-0", id === "improver" ? "visible" : "invisible pointer-events-none")} aria-hidden={id !== "improver"}>
        <ImproverVisual />
      </div>
    </div>
  );
}

function ResearchLayout({
  active,
  onSelect,
  progress,
  href,
}: {
  active: number;
  onSelect: (i: number) => void;
  progress?: MotionValue<number>;
  href: string;
}) {
  const stage = STAGES[active] ?? STAGES[0];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0">
        <ChapterTitle line1="Beyond the prediction." line2="Your own research laboratory" className="max-lg:!text-[1.55rem]" />
        <p className={cn(CHAPTER.intro, "max-lg:mt-3 max-lg:text-[15px] max-lg:leading-snug")}>
          Develop hypotheses, compare models and investigate financial markets through controlled AI experiments.
        </p>
      </div>

      <div className="mt-4 flex shrink-0 flex-wrap items-center gap-2">
        {STAGES.map((s, i) => {
          const on = i === active;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => onSelect(i)}
              aria-pressed={on}
              className={cn(
                "inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 font-mono text-[11px] tracking-[0.12em] transition-colors outline-none",
                "focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black",
                on ? "border-[#a6ecc8]/45 bg-[#a6ecc8]/[0.1] text-[#a6ecc8]" : "border-white/[0.1] text-white/40 hover:border-white/25 hover:text-white/65"
              )}
            >
              {s.num}
            </button>
          );
        })}
        {progress ? (
          <div className="ml-2 h-px min-w-[72px] max-w-[160px] flex-1 bg-white/[0.08]">
            <motion.div className="h-full origin-left" style={{ scaleX: progress, backgroundColor: MINT }} />
          </div>
        ) : null}
      </div>

      <div className="mt-3 grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] items-stretch gap-3 lg:mt-6 lg:grid-cols-12 lg:grid-rows-1 lg:gap-8">
        <div className="flex min-h-0 flex-col justify-center lg:col-span-4 lg:h-full">
          <div>
            {/* Single active copy block — same pattern as ProductCapabilities */}
            <div key={stage.id}>
              <p className="font-mono text-[12px] tracking-[0.16em] text-[#a6ecc8]">{stage.num}</p>
              <h3
                className="mt-2 whitespace-pre-line tracking-[-0.03em] text-white lg:mt-3"
                style={{ fontSize: "clamp(1.35rem, 2.8vw, 2.55rem)", lineHeight: 1.12 }}
              >
                {stage.title}
              </h3>
              <p className="mt-2 max-w-[28rem] leading-[1.45] text-white/65 lg:mt-4 lg:leading-[1.55]" style={{ fontSize: "clamp(0.95rem, 1.25vw, 1.2rem)" }}>
                {stage.body}
              </p>
            </div>
            <Link
              to={href}
              className="group convolve-magnetic relative mt-4 inline-flex h-[48px] w-fit shrink-0 items-center justify-center gap-2.5 self-start overflow-hidden rounded-full accent-btn convolve-press px-8 text-[14.5px] font-medium tracking-[-0.01em] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black lg:mt-8 lg:h-[52px] lg:px-9"
            >
              <CtaTrace variant="primary" phase={0.25} />
              <span className="relative">Start an experiment</span>
              <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
            </Link>
          </div>
        </div>
        <div className="min-h-0 overflow-hidden lg:col-span-8 lg:h-full">
          <VisualStage active={active} />
        </div>
      </div>
    </div>
  );
}

function preloadResearchAssets() {
  ["lineage", "v2_improve", "v2_improve_research"].forEach((name) => {
    const src = screen(name);
    if (!src) return;
    const img = new Image();
    img.src = src;
  });
  for (const file of ["gradcam_interpret_panel.png", "research_improve_primary.png"]) {
    const src = asset(file);
    if (!src) continue;
    const img = new Image();
    img.src = src;
  }
}

function PinnedResearch() {
  const { session } = useAuth();
  const href = session ? EXPERIMENT_HREF : `/signup?next=${encodeURIComponent(EXPERIMENT_HREF)}`;
  const trackRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: trackRef, offset: ["start start", "end end"] });
  const [step, setStep] = useState(0);

  useMotionValueEvent(scrollYProgress, "change", (v) => {
    setStep(STEP_CUTS.filter((c) => v >= c).length);
  });
  useEffect(() => {
    setStep(STEP_CUTS.filter((c) => scrollYProgress.get() >= c).length);
  }, [scrollYProgress]);

  const scrollToStep = (i: number) => {
    setStep(i);
    const track = trackRef.current;
    if (!track) return;
    const absTop = track.getBoundingClientRect().top + window.scrollY;
    const travel = Math.max(1, track.offsetHeight - window.innerHeight);
    const t = i <= 0 ? 0.05 : i >= STAGES.length - 1 ? 0.92 : ((STEP_CUTS[i - 1] ?? 0.5) + (STEP_CUTS[i] ?? 1)) / 2;
    window.scrollTo({ top: absTop + t * travel, behavior: "auto" });
  };

  return (
    <div ref={trackRef} className="relative" style={{ height: cinematicLength(360) }} data-research-progress>
      <div className="sticky top-[80px] flex h-[calc(100svh-80px)] flex-col">
        <Container className="flex h-full min-h-0 flex-col py-4 lg:py-5">
          <ResearchLayout active={step} progress={scrollYProgress} onSelect={scrollToStep} href={href} />
        </Container>
      </div>
    </div>
  );
}

const FLOW_FRAME: Record<StageId, string> = {
  configure: "h-[820px]",
  experiments: "h-[460px]",
  "research-mode": "h-[980px]",
  improver: "h-[980px]",
};

function ResearchVisual({ id, active }: { id: StageId; active: boolean }) {
  if (id === "configure") return <ConfigureVisual active={active} />;
  if (id === "experiments") return <ExperimentsVisual />;
  if (id === "research-mode") return <ResearchModeVisual active={active} />;
  return <ImproverVisual />;
}

function ResearchArticle({ stage }: { stage: (typeof STAGES)[number] }) {
  const ref = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setSeen(true);
      },
      { threshold: 0.2 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <ScrollIn>
      <article ref={ref} className="border-t border-white/[0.06] pt-10">
        <p className="font-mono text-[12px] tracking-[0.16em] text-[#a6ecc8]">{stage.num}</p>
        <h3 className="mt-3 whitespace-pre-line tracking-[-0.03em] text-white" style={{ fontSize: "clamp(1.7rem, 7vw, 2.4rem)", lineHeight: 1.12 }}>
          {stage.title}
        </h3>
        <p className="mt-4 max-w-[36rem] text-[16px] leading-relaxed text-white/65">{stage.body}</p>
        <div className={cn("relative mt-6 w-full overflow-hidden", FLOW_FRAME[stage.id])}>
          <div className="absolute inset-0">
            <ResearchVisual id={stage.id} active={seen} />
          </div>
        </div>
      </article>
    </ScrollIn>
  );
}

/** Phones and short windows: methodology and improver stack in document order instead of a clipped pin. */
function ResearchFlow({ href }: { href: string }) {
  return (
    <section id="research-lab" className="relative isolate scroll-mt-20 border-t border-white/[0.06] py-16">
      <Container>
        <ChapterTitle line1="Beyond the prediction." line2="Your own research laboratory" />
        <p className={CHAPTER.intro}>
          Develop hypotheses, compare models and investigate financial markets through controlled AI experiments.
        </p>
        <Link
          to={href}
          className="group convolve-magnetic relative mt-8 inline-flex h-[52px] w-full items-center justify-center gap-2.5 overflow-hidden rounded-full accent-btn convolve-press px-9 text-[14.5px] font-medium tracking-[-0.01em] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black sm:w-auto"
        >
          <CtaTrace variant="primary" phase={0.25} />
          <span className="relative">Start an experiment</span>
          <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
        </Link>
        <div className="mt-14 space-y-16">
          {STAGES.map((stage) => (
            <ResearchArticle key={stage.id} stage={stage} />
          ))}
        </div>
      </Container>
    </section>
  );
}

export function ResearchSection() {
  const pin = usePinEnabled(720);
  const { session } = useAuth();
  const href = session ? EXPERIMENT_HREF : `/signup?next=${encodeURIComponent(EXPERIMENT_HREF)}`;

  useEffect(() => {
    preloadResearchAssets();
  }, []);

  if (!pin) {
    return <ResearchFlow href={href} />;
  }

  return (
    <section id="research-lab" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <PinnedResearch />
    </section>
  );
}

export default ResearchSection;
