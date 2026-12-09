import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { motion, useTransform, type MotionValue } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { cn } from "@/lib/utils";
import { backtest, CHAIN } from "../data";
import { CHAPTER, ChapterTitle, Container, Pinned, ProvenanceTag, ScrollIn, V2_SCROLL_PACE, usePinEnabled } from "../ui";
import { CtaTrace } from "./CtaTrace";
import { FACTS } from "./facts";

const BACKTEST_HREF = "/tools/backtester";

/** Display form without the leading sign for the headline ("This model lost 9.3%."). */
const LOSS_ABS = FACTS.totalReturn.replace(/^[+−+-]/, "");

const SERIES = [
  { key: "s", label: "Model strategy", value: FACTS.totalReturn, stroke: "var(--convolve-chart-accent)", width: 2.4 },
  { key: "spy", label: "SPY", value: FACTS.spy, stroke: "rgba(255,255,255,0.7)", width: 1.5 },
  { key: "und", label: `${FACTS.symbol} buy and hold`, value: FACTS.underlying, stroke: "rgba(255,255,255,0.42)", width: 1.5 },
  { key: "mix", label: "Exposure-matched mix", value: FACTS.exposureMatched, stroke: "rgba(255,255,255,0.28)", width: 1.5, dash: "4 4" },
] as const;

/**
 * Equity chart sized to its measured plotting box — not a fixed max-height island
 * inside a stretched card. ViewBox aspect follows the container so curves fill ~70–80% of plot height.
 */
function Equity() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 720, h: 320 });

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const w = Math.max(320, Math.round(r.width));
      const h = Math.max(220, Math.round(r.height));
      setBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = backtest.series;
  const pad = { l: 44, r: 14, t: 16, b: 28 };
  const vals = pts.flatMap((p) => [p.s, p.spy, p.und, p.mix]);
  const lo = Math.min(...vals) * 0.98;
  const hi = Math.max(...vals) * 1.02;
  const x = (i: number) => pad.l + (i / (pts.length - 1)) * (box.w - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (box.h - pad.t - pad.b);
  const ticks = [0.9, 1, 1.2, 1.4].filter((v) => v >= lo && v <= hi);

  return (
    <div ref={wrapRef} className="relative aspect-[2.5/1] max-h-[min(28vh,280px)] w-full min-h-[180px] overflow-hidden [@media(min-height:900px)]:max-h-[min(34vh,340px)]">
      <svg
        viewBox={`0 0 ${box.w} ${box.h}`}
        className="absolute inset-0 block h-full w-full"
        preserveAspectRatio="none"
        role="img"
        aria-label={`Growth of 1 from ${FACTS.period[0]} to ${FACTS.period[1]}: model ${FACTS.totalReturn}, SPY ${FACTS.spy}, ${FACTS.symbol} ${FACTS.underlying}, exposure-matched mix ${FACTS.exposureMatched}.`}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={box.w - pad.r} y1={y(v)} y2={y(v)} stroke={v === 1 ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.06)"} />
            <text x={pad.l - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="rgba(255,255,255,0.4)" fontFamily="ui-monospace, monospace">
              {v.toFixed(1)}
            </text>
          </g>
        ))}
        {[0, pts.length - 1].map((i) => (
          <text key={i} x={x(i)} y={box.h - 8} textAnchor={i ? "end" : "start"} fontSize="11" fill="rgba(255,255,255,0.4)" fontFamily="ui-monospace, monospace">
            {pts[i].d}
          </text>
        ))}
        {[...SERIES].reverse().map((s) => (
          <path
            key={s.key}
            d={pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[s.key]).toFixed(1)}`).join(" ")}
            fill="none"
            stroke={s.stroke}
            strokeWidth={s.width}
            strokeDasharray={"dash" in s ? s.dash : undefined}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
    </div>
  );
}

function Stat({ label, value, tone, emphasis }: { label: string; value: string; tone?: "bad"; emphasis?: number | MotionValue<number> }) {
  return (
    <motion.div className="border-t border-white/[0.08] pt-2.5" style={emphasis != null ? { opacity: emphasis } : undefined}>
      <div className="text-[12px] text-white/45">{label}</div>
      <div className={cn("mt-1 font-mono text-[19px] tabular-nums tracking-[-0.01em]", tone === "bad" ? "text-[#e9b0aa]" : "text-white")}>{value}</div>
    </motion.div>
  );
}

function ResultGraphic({ metricsOp }: { metricsOp?: MotionValue<number> }) {
  return (
    <figure className="rounded-[18px] border border-white/[0.12] bg-[#08090b] p-3.5 sm:p-4 lg:p-5">
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[13.5px] text-white/85">Growth of 1 on the test period, after costs</span>
        <span className="font-mono text-[11px] text-white/40">
          {FACTS.period[0]} → {FACTS.period[1]}
        </span>
      </figcaption>
      <Equity />
      <ul className="mt-3 grid gap-x-8 gap-y-1.5 text-[12px] sm:grid-cols-2 lg:grid-cols-4">
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-2 text-white/60">
            <span className="h-0.5 w-4 shrink-0" style={{ background: s.stroke }} aria-hidden />
            <span className="min-w-0 truncate">{s.label}</span>
            <span className={cn("ml-auto font-mono tabular-nums", s.key === "s" ? "text-[#e9b0aa]" : "text-white/85")}>{s.value}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3.5 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Stat label="Total return" value={FACTS.totalReturn} tone="bad" emphasis={metricsOp} />
        <Stat label="Max drawdown" value={FACTS.maxDrawdown} emphasis={metricsOp} />
        <Stat label="Trades" value={FACTS.trades} emphasis={metricsOp} />
        <Stat label="Win rate" value={FACTS.winRate} emphasis={metricsOp} />
        <Stat label="Sharpe" value={FACTS.sharpe} tone="bad" emphasis={metricsOp} />
      </div>
      <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.14em] text-white/35">
        <span className="text-[#a6ecc8]/80">Verified evaluation</span>
        <span className="text-white/25"> · </span>
        Historical backtest · paper simulation · {FACTS.symbol} · net of costs · run {CHAIN.backtest}
      </p>
    </figure>
  );
}

function CaseBody({
  href,
  graphicOp,
  metricsOp,
}: {
  href: string;
  graphicOp?: number | MotionValue<number>;
  metricsOp?: MotionValue<number>;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0">
        <ChapterTitle
          className="text-[clamp(2.15rem,3.6vw,4.1rem)] [@media(min-height:900px)]:text-[clamp(2.35rem,4.2vw,4.35rem)]"
          line1={`This model lost ${LOSS_ABS}.`}
          line2="Convolve showed us before a cent was risked"
        />
        <p className="mt-3 max-w-3xl text-[15px] leading-[1.5] text-white/60 [@media(min-height:900px)]:mt-5 [@media(min-height:900px)]:text-[17px]">
          Convolve doesn&apos;t promise to outperform the world&apos;s best hedge funds. It gives you the tools to scientifically evaluate your AI,
          understand its weaknesses and reject strategies that don&apos;t work.
        </p>
        <div className="mt-3.5 flex flex-wrap items-center gap-4">
          <ProvenanceTag
            kind="real"
            detail={`${FACTS.symbol} · model ${CHAIN.modelFingerprint} · backtest ${CHAIN.backtest}`}
            className="border-[#a6ecc8]/25 text-white/60 [&_span.h-1\\.5]:bg-[#a6ecc8]"
          />
          <Link
            to={href}
            className="group convolve-magnetic relative inline-flex h-[46px] w-fit items-center justify-center gap-2.5 overflow-hidden rounded-full accent-btn convolve-press px-8 text-[14px] font-medium tracking-[-0.01em] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
          >
            <CtaTrace variant="primary" phase={0.3} />
            <span className="relative">Test your own model</span>
            <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
          </Link>
        </div>
      </div>

      <motion.div className="mt-5 min-h-0 lg:mt-6" style={graphicOp != null ? { opacity: graphicOp } : undefined}>
        <ResultGraphic metricsOp={metricsOp} />
      </motion.div>
    </div>
  );
}

function CasePinnedBody({ p, href }: { p: MotionValue<number>; href: string }) {
  const graphicOp = useTransform(p, [0.12, 0.38], [0.4, 1]);
  const metricsOp = useTransform(p, [0.42, 0.68], [0.5, 1]);
  return (
    <Container className="flex h-full min-h-0 flex-col justify-center overflow-hidden py-3 lg:py-4">
      <CaseBody href={href} graphicOp={graphicOp} metricsOp={metricsOp} />
    </Container>
  );
}

function CaseStatic({ href }: { href: string }) {
  return (
    <section id="case-study" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <Container className={`relative flex flex-col justify-center ${CHAPTER.viewport} ${CHAPTER.shellPad}`}>
        <ScrollIn>
          <CaseBody href={href} />
        </ScrollIn>
      </Container>
    </section>
  );
}

/** Negative-backtest transparency chapter — recorded MSFT run 982d2b6b (−9.3% net). */
export function CaseStudySection() {
  const pin = usePinEnabled(720);
  const { session } = useAuth();
  const href = session ? BACKTEST_HREF : `/signup?next=${encodeURIComponent(BACKTEST_HREF)}`;

  if (!pin) return <CaseStatic href={href} />;

  return (
    <section id="case-study" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <Pinned length="140vh" pace={V2_SCROLL_PACE}>{(p) => <CasePinnedBody p={p} href={href} />}</Pinned>
    </section>
  );
}

export default CaseStudySection;
