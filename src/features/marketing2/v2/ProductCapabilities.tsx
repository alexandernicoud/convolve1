import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useMotionValue, useReducedMotion, type MotionValue } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { ConvolveMark } from "@/components/brand/ConvolveMark";
import { CHAIN, asset, backtest, grid, labmaps, screen, training } from "../data";
import { CHAPTER, ChapterTitle, Container, EASE, ScrollIn, cinematicLength, linePath, scale, usePinEnabled, useStep } from "../ui";
import { CtaTrace } from "./CtaTrace";

type CapId = "develop" | "understand" | "test" | "watch";

const CAPS: { id: CapId; num: string; title: string; body: string }[] = [
  {
    id: "develop",
    num: "01",
    title: "Develop your own AI",
    body: "Train an AI that learns directly from images of financial charts.",
  },
  {
    id: "understand",
    num: "02",
    title: "Understand its decisions",
    body: "Discover which parts of a chart influenced your model's decisions.",
  },
  {
    id: "test",
    num: "03",
    title: "Test your ideas",
    body: "Discover how your model would have performed on data it never trained on.",
  },
  {
    id: "watch",
    num: "04",
    title: "Your AI, monitoring 24/7.",
    body: "Stop staring at charts. Deploy a paper bot on a schedule and review predictions from the dashboard.",
  },
];

const STEP_CUTS = [0.28, 0.52, 0.76];
const MINT = "#a6ecc8";

/** Shared optical footprint for all four capability visuals. */
function Stage({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-0 w-full flex-col justify-center">{children}</div>;
}

/* ------------------------------------------------------------------ 01 */

function LossCurve() {
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 560, h: 200 });
  const pad = { l: 34, r: 12, t: 20, b: 14 };

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => {
      const { width: W, height: H } = el.getBoundingClientRect();
      if (W < 40 || H < 40) return;
      setBox({ w: Math.max(120, Math.round(W)), h: Math.max(80, Math.round(H)) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const d = useMemo(() => {
    const { w: CW, h: CH } = box;
    const e = training.epochs;
    const all = e.flatMap((r) => [r.loss, r.val_loss]);
    const x = scale(1, e.length, pad.l, CW - pad.r);
    const y = scale(Math.min(...all), Math.max(...all), CH - pad.b, pad.t);
    return {
      CW,
      CH,
      tr: linePath(e.map((r) => [x(r.e), y(r.loss)])),
      va: linePath(e.map((r) => [x(r.e), y(r.val_loss)])),
      best: x(training.best_epoch),
      hi: Math.max(...all),
      yTop: pad.t,
      yBot: CH - pad.b,
    };
  }, [box]);

  return (
    <div ref={host} className="relative h-full min-h-0 w-full">
      <svg
        viewBox={`0 0 ${d.CW} ${d.CH}`}
        className="absolute inset-0 block h-full w-full"
        preserveAspectRatio="none"
        role="img"
        aria-label="Training and validation loss"
      >
        <line x1={d.best} x2={d.best} y1={d.yTop} y2={d.yBot} stroke="#b9d3ff" strokeOpacity="0.5" strokeDasharray="3 3" />
        <text x={Math.min(d.best + 6, d.CW - 168)} y={Math.max(12, pad.t - 6)} fill="#b9d3ff" fillOpacity="0.85" fontSize="11" fontFamily="ui-monospace, monospace">
          Best checkpoint · epoch {training.best_epoch}
        </text>
        <path d={d.tr} fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth="1.6" strokeLinejoin="round" />
        <path d={d.va} fill="none" stroke={MINT} strokeWidth="2" strokeLinejoin="round" />
        <text x={4} y={pad.t + 2} fill="rgba(255,255,255,0.35)" fontSize="10" fontFamily="ui-monospace, monospace">
          {d.hi.toFixed(2)}
        </text>
        <text x={4} y={d.CH - 4} fill="rgba(255,255,255,0.35)" fontSize="10" fontFamily="ui-monospace, monospace">
          loss
        </text>
      </svg>
    </div>
  );
}

/** Responsive square chart mosaic — cols/rows from host size, always fills width. */
function ChartDatasetGrid() {
  const GAP = 3;
  const PAD = 3;
  const host = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ cols: 9, rows: 3, cell: 72, height: 230 });

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => {
      const parent = el.parentElement;
      if (!parent) return;
      const W = el.getBoundingClientRect().width;
      const parentH = parent.getBoundingClientRect().height;
      if (W < 80 || parentH < 80) return;

      /* Leave room for the loss + model cards; prefer a denser 3-row mosaic. */
      const maxH = Math.max(120, parentH * 0.68 - 8);
      const innerW = W - PAD * 2;
      const innerH = maxH - PAD * 2;

      /*
        Prefer ~8–10 columns × 2–3 rows of square cells.
        Primary constraint: occupy the full host width. Try 3 rows first when
        cells stay readable (≥56px); otherwise fall back to 2.
      */
      const aspect = innerW / Math.max(1, innerH);
      let cols = aspect >= 3.4 ? 10 : aspect >= 2.7 ? 9 : 8;
      let rows = 3;
      let cell = Math.floor((innerW - (cols - 1) * GAP) / cols);

      const fits = (c: number, r: number, s: number) => r * s + (r - 1) * GAP <= innerH + 0.5 && s >= 48;

      if (!fits(cols, rows, cell)) {
        let found = false;
        for (let c = cols; c <= 12; c++) {
          const trial = Math.floor((innerW - (c - 1) * GAP) / c);
          if (fits(c, 3, trial)) {
            cols = c;
            cell = trial;
            rows = 3;
            found = true;
            break;
          }
        }
        if (!found) {
          rows = 2;
          cell = Math.floor((innerW - (cols - 1) * GAP) / cols);
          if (!fits(cols, rows, cell)) {
            for (let c = Math.max(6, cols); c <= 12; c++) {
              const trial = Math.floor((innerW - (c - 1) * GAP) / c);
              if (fits(c, 2, trial)) {
                cols = c;
                cell = trial;
                break;
              }
            }
          }
        }
      }
      cell = Math.max(24, Math.floor((innerW - (cols - 1) * GAP) / cols));
      if (!fits(cols, rows, cell)) {
        cell = Math.max(24, Math.floor((innerH - (rows - 1) * GAP) / rows));
        cols = Math.max(6, Math.min(12, Math.floor((innerW + GAP) / (cell + GAP))));
        cell = Math.max(24, Math.floor((innerW - (cols - 1) * GAP) / cols));
      }

      const height = rows * cell + (rows - 1) * GAP + PAD * 2;
      setLayout({ cols, rows, cell, height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, []);

  const tiles = useMemo(() => {
    const n = layout.cols * layout.rows;
    const src = grid.tiles;
    if (src.length === 0) return [];
    return Array.from({ length: n }, (_, i) => src[i % src.length]);
  }, [layout.cols, layout.rows]);

  return (
    <div
      ref={host}
      className="w-full shrink-0 overflow-hidden rounded-[12px] border border-white/[0.1] bg-[#08090b]"
      style={{ height: layout.height, padding: PAD }}
      data-chart-dataset-grid
    >
      <div
        className="grid h-full w-full"
        style={{
          gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${layout.rows}, minmax(0, 1fr))`,
          gap: GAP,
        }}
      >
        {tiles.map((t, i) => (
          <div
            key={`${t.file}-${i}`}
            className="relative min-h-0 min-w-0 overflow-hidden rounded-[3px] border border-white/[0.08] bg-black"
          >
            <img
              src={asset(t.file)}
              alt=""
              className="absolute inset-0 h-full w-full object-contain object-center"
              draggable={false}
              loading="eager"
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function DevelopVisual() {
  const best = training.epochs[training.best_epoch - 1];

  return (
    <Stage>
      <div className="flex h-full min-h-0 w-full flex-col gap-3">
        <ChartDatasetGrid />
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 items-stretch gap-3 sm:grid-cols-[1.45fr_0.9fr] sm:grid-rows-1">
          <div className="flex h-full min-h-0 flex-col rounded-[14px] border border-white/[0.12] bg-[#0b0c0f] px-4 py-3">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">Loss per epoch</p>
              <p className="font-mono text-[11px] text-white/40">
                train · <span style={{ color: MINT }}>validation</span>
              </p>
            </div>
            <div className="relative mt-1.5 min-h-0 flex-1">
              <LossCurve />
            </div>
            <p className="mt-1.5 shrink-0 text-[12.5px] leading-snug text-white/45">
              Validation rose after epoch {training.best_epoch}; early stopping restored that checkpoint.
            </p>
          </div>
          <div className="flex h-full min-h-0 flex-col justify-center rounded-[14px] border border-white/[0.12] bg-[#0b0c0f] px-4 py-3">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">Completed model</p>
            <p className="mt-2 text-[24px] font-medium tracking-[-0.02em] text-white">{CHAIN.modelName}</p>
            <p className="mt-1 font-mono text-[12px] text-white/40">{grid.count.toLocaleString("en-US")} chart images</p>
            <dl className="mt-4 space-y-2.5">
              <div className="flex justify-between gap-3 border-t border-white/[0.08] pt-2.5">
                <dt className="text-[13px] text-white/45">Val. accuracy</dt>
                <dd className="text-[17px] tabular-nums text-white">{(best.val_acc * 100).toFixed(1)}%</dd>
              </div>
              <div className="flex justify-between gap-3 border-t border-white/[0.08] pt-2.5">
                <dt className="text-[13px] text-white/45">Val. loss</dt>
                <dd className="text-[17px] tabular-nums text-white">{best.val_loss.toFixed(3)}</dd>
              </div>
            </dl>
          </div>
        </div>
      </div>
    </Stage>
  );
}

/* ------------------------------------------------------------------ 02 */

function UnderstandVisual() {
  const s = labmaps.samples[labmaps.trace_index];
  const map = s.smoothgrad || s.gradcam;
  const method = s.smoothgrad ? "SmoothGrad" : "Grad-CAM";
  const host = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState(460);
  const [stacked, setStacked] = useState(false);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const W = box.width;
      const H = box.height;
      const label = 22;
      const caption = 44;
      const gap = 12;
      const narrow = W < 720;
      if (narrow) {
        const available = Math.max(140, window.innerHeight - box.top - 20);
        const byW = Math.max(96, (W - gap) / 2);
        const byH = Math.max(96, available - label - caption - 8);
        setStacked(false);
        setSide(Math.floor(Math.min(byW, byH, 280)));
        return;
      }
      const byH = Math.max(200, H - label - caption - 8);
      const byW = Math.max(160, (W - gap) / 2);
      setStacked(false);
      setSide(Math.floor(Math.min(byH, byW, 560)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <Stage>
      <div ref={host} className="flex h-[min(100%,94%)] min-h-0 w-full flex-col justify-center">
        <div
          className={cn("mx-auto grid w-full items-start gap-3", stacked ? "grid-cols-1" : "grid-cols-2")}
          style={{ maxWidth: stacked ? side : side * 2 + 12 }}
        >
          <div className="min-w-0" style={{ width: side }}>
            <p className="mb-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">Original chart</p>
            <div className="overflow-hidden rounded-[14px] border border-white/[0.12] bg-black" style={{ width: side, height: side }}>
              <img src={asset(s.input)} alt="Original chart" className="h-full w-full object-contain" draggable={false} loading="eager" />
            </div>
          </div>
          <div className="min-w-0" style={{ width: side }}>
            <p className="mb-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">{method}</p>
            <div className="relative overflow-hidden rounded-[14px] border border-white/[0.12] bg-black" style={{ width: side, height: side }}>
              <img src={asset(s.input)} alt="" className="absolute inset-0 h-full w-full object-contain" draggable={false} loading="eager" />
              {map ? (
                <img
                  src={asset(map)}
                  alt={`${method} attribution overlay`}
                  className="absolute inset-0 h-full w-full object-contain opacity-90"
                  draggable={false}
                  loading="eager"
                />
              ) : null}
            </div>
          </div>
        </div>
        <p className="mx-auto mt-2.5 w-full text-[15px] leading-snug text-white/50" style={{ maxWidth: side * 2 + 12 }}>
          Regions that most influenced this prediction. Attribution shows attention — not a complete causal explanation.
        </p>
      </div>
    </Stage>
  );
}

/* ------------------------------------------------------------------ 03 */

function TestVisual() {
  const pts = backtest.series;
  const W = 720;
  const H = 260;
  const path = useMemo(() => {
    if (!pts?.length) return null;
    const all = pts.flatMap((p) => [p.s, p.spy, p.und]);
    const x = scale(0, pts.length - 1, 10, W - 10);
    const y = scale(Math.min(...all), Math.max(...all), H - 14, 10);
    return {
      s: linePath(pts.map((p, i) => [x(i), y(p.s)])),
      spy: linePath(pts.map((p, i) => [x(i), y(p.spy)])),
      und: linePath(pts.map((p, i) => [x(i), y(p.und)])),
    };
  }, [pts]);
  const m = backtest.metrics;
  const heat = screen("opt_heatmap_crop") || screen("opt_heatmap");

  return (
    <Stage>
      {/* ~60% equity / ~40% optimizer — cropped heatmap fills the card width */}
      <div className="flex h-[min(100%,94%)] min-h-0 w-full flex-col gap-2.5">
        <div className="flex min-h-0 flex-col rounded-[14px] border border-white/[0.12] bg-[#0b0c0f] px-4 py-3" style={{ flex: "1.5 1 0%" }}>
          <div className="flex shrink-0 flex-wrap items-end justify-between gap-3">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/40">Equity vs benchmarks</p>
              <p className="mt-1 text-[15px] text-white/75">
                {CHAIN.modelName} · {(m.total_return * 100).toFixed(1)}% net
              </p>
            </div>
            <div className="flex gap-4 font-mono text-[11px] text-white/45">
              <span>
                <span className="mr-1.5 inline-block h-1.5 w-3 rounded-sm bg-[#a6ecc8]" />
                Strategy
              </span>
              <span>
                <span className="mr-1.5 inline-block h-1.5 w-3 rounded-sm bg-white/50" />
                SPY
              </span>
              <span>
                <span className="mr-1.5 inline-block h-1.5 w-3 rounded-sm bg-white/25" />
                Buy &amp; hold
              </span>
            </div>
          </div>
          {path ? (
            <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 block min-h-0 w-full flex-1" preserveAspectRatio="none" role="img" aria-label="Equity curves">
              <path d={path.und} fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1.4" />
              <path d={path.spy} fill="none" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" />
              <path d={path.s} fill="none" stroke={MINT} strokeWidth="2.2" />
            </svg>
          ) : null}
          <dl className="mt-2 grid shrink-0 grid-cols-2 gap-x-3 gap-y-2 border-t border-white/[0.08] pt-2.5 sm:grid-cols-4">
            <div>
              <dt className="text-[11.5px] text-white/40">Net return</dt>
              <dd className="text-[18px] tabular-nums text-white">{(m.total_return * 100).toFixed(1)}%</dd>
            </div>
            <div>
              <dt className="text-[11.5px] text-white/40">Max drawdown</dt>
              <dd className="text-[18px] tabular-nums text-white">{(m.max_drawdown * 100).toFixed(1)}%</dd>
            </div>
            <div>
              <dt className="text-[11.5px] text-white/40">Trades</dt>
              <dd className="text-[18px] tabular-nums text-white">{m.executed_trades}</dd>
            </div>
            <div>
              <dt className="text-[11.5px] text-white/40">Win rate</dt>
              <dd className="text-[18px] tabular-nums text-white">{(m.win_rate * 100).toFixed(1)}%</dd>
            </div>
          </dl>
        </div>
        {heat ? (
          <div className="flex min-h-0 flex-col overflow-hidden rounded-[14px] border border-white/[0.12] bg-[#08090b]" style={{ flex: "1 1 0%" }}>
            <div className="relative min-h-0 flex-1">
              <img
                src={heat}
                alt="Labeling Optimizer TP × SL parameter heatmap with colour scale and selected cell"
                className="absolute inset-0 h-full w-full object-contain object-left-top"
                draggable={false}
                loading="eager"
              />
            </div>
            <p className="shrink-0 border-t border-white/[0.08] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-white/55">
              Optimizer · parameter-space research — not a backtest
            </p>
          </div>
        ) : null}
      </div>
    </Stage>
  );
}

/* ------------------------------------------------------------------ 04 */

const NOTIFS = [
  {
    title: (
      <>
        COST breakout: <span className="font-medium text-[#a6ecc8]">BUY</span> signal
      </>
    ),
    body: "Paper trade placed.",
    when: "now",
  },
  {
    title: "Paper trade update",
    body: "Position held. Monitoring continues.",
    when: "2m",
  },
  {
    title: "Weekly summary",
    body: "Your model's latest performance report.",
    when: "1h",
  },
];

/**
 * Design-coordinate phone. Slightly less extreme aspect than the prior 9/19.2
 * frame so the rendered width can grow within the height-bound stage, while
 * remaining within modern-iPhone proportions (~9:18.8).
 */
const PHONE_REF_W = 402;
const PHONE_REF_H = 844;
/** Desktop reference: lift the phone composition (not the workspace laptop). */
const PHONE_LIFT_DESKTOP = 200;
/** Desktop reference: shift the entire phone composition to the right (stage 04 only). */
const PHONE_SHIFT_X_DESKTOP = 100;

function usePhoneLift() {
  const [lift, setLift] = useState(PHONE_LIFT_DESKTOP);
  useEffect(() => {
    const apply = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (w < 1024) {
        setLift(0);
        return;
      }
      // Full 200px at reference desktop; taper on shorter viewports to avoid title/nav overlap.
      if (h >= 900) setLift(PHONE_LIFT_DESKTOP);
      else if (h >= 800) setLift(Math.min(PHONE_LIFT_DESKTOP, 120));
      else setLift(Math.min(PHONE_LIFT_DESKTOP, Math.max(0, Math.round(h * 0.08))));
    };
    apply();
    window.addEventListener("resize", apply);
    return () => window.removeEventListener("resize", apply);
  }, []);
  return lift;
}

/** Horizontal nudge for the phone frame; full +100px on desktop, tapered only if needed. */
function usePhoneShiftX() {
  const [shift, setShift] = useState(PHONE_SHIFT_X_DESKTOP);
  useEffect(() => {
    const apply = () => {
      const w = window.innerWidth;
      // Full displacement while the capabilities desktop grid is active; ease off below lg.
      if (w >= 1280) setShift(PHONE_SHIFT_X_DESKTOP);
      else if (w >= 1024) setShift(48);
      else setShift(0);
    };
    apply();
    window.addEventListener("resize", apply);
    return () => window.removeEventListener("resize", apply);
  }, []);
  return shift;
}

function WatchVisual({ active }: { active: boolean }) {
  const reduce = useReducedMotion();
  const [count, setCount] = useState(1);
  const played = useRef(false);
  const host = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const phoneLift = usePhoneLift();
  const phoneShiftX = usePhoneShiftX();

  useEffect(() => {
    if (!active) {
      played.current = false;
      return;
    }
    if (played.current) return;
    played.current = true;
    if (reduce) {
      setCount(NOTIFS.length);
      return;
    }
    setCount(1);
    const timers = [1, 2].map((i) => window.setTimeout(() => setCount(i + 1), 780 * i));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [active, reduce]);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const W = box.width;
      const narrow = W < 720;
      const available = narrow ? Math.max(160, window.innerHeight - box.top - 8) : Math.max(0, box.height - 8);
      const s = Math.min(W / PHONE_REF_W, available / PHONE_REF_H);
      // Narrow hosts must not force a scale larger than the frame, or the phone paints past the section.
      setScale(narrow ? Math.max(0.2, Math.min(s, 0.92)) : Math.max(0.55, Math.min(s, 1.4)) * 1.5);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const renderedW = Math.round(PHONE_REF_W * scale);
  const renderedH = Math.round(PHONE_REF_H * scale);

  return (
    <div ref={host} className="flex h-full min-h-0 w-full items-center justify-center overflow-hidden lg:overflow-visible">
      {/* Independent X wrapper — does not affect flex layout of neighbours */}
      <div
        className="relative shrink-0"
        style={{
          transform: phoneShiftX ? `translateX(${phoneShiftX}px)` : undefined,
        }}
        data-phone-shift-x={phoneShiftX || undefined}
      >
      <div
        className="relative shrink-0"
        style={{
          width: renderedW,
          height: renderedH,
          transform: phoneLift ? `translateY(-${phoneLift}px)` : undefined,
        }}
        data-phone-frame
        data-phone-lift={phoneLift || undefined}
      >
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{ width: PHONE_REF_W, height: PHONE_REF_H, transform: `scale(${scale})` }}
        >
          <div className="h-full w-full rounded-[54px] bg-gradient-to-b from-[#3a3b40] via-[#1a1b1e] to-[#0a0a0c] p-[12px] shadow-[0_40px_100px_-30px_rgba(0,0,0,1),inset_0_1px_0_rgba(255,255,255,0.18)]">
            <div className="relative flex h-full flex-col overflow-hidden rounded-[44px] bg-black">
              <div className="absolute left-1/2 top-[11px] z-[2] h-[32px] w-[118px] -translate-x-1/2 rounded-full bg-black shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]" />
              <div className="flex min-h-0 flex-1 flex-col bg-[radial-gradient(ellipse_at_50%_0%,#1a1c22_0%,#050506_55%)] px-[18px] pb-[20px] pt-[48px]">
                <div className="shrink-0 text-center">
                  <p className="text-[14px] font-medium tracking-[0.02em] text-white/55">Monday, December 8</p>
                  <p className="mt-0.5 text-[64px] font-extralight leading-none tracking-[-0.045em] text-white/92 tabular-nums">9:41</p>
                </div>
                <div className="mt-6 flex min-h-0 flex-1 flex-col gap-[8px]">
                  <AnimatePresence>
                    {NOTIFS.slice(0, count).map((n, i) => (
                      <motion.div
                        key={i}
                        initial={reduce ? false : { opacity: 0, y: 14, scale: 0.97 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        transition={{ duration: 0.42, ease: EASE }}
                        className="flex shrink-0 items-start gap-[10px] rounded-[20px] border border-white/[0.12] bg-[#2c2c2e]/92 px-[14px] py-[11px] shadow-[0_12px_30px_-12px_rgba(0,0,0,0.95)] backdrop-blur-2xl"
                      >
                        <div className="mt-0.5 flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] bg-white">
                          <ConvolveMark accented={false} className="h-[16px] w-[16px] bg-black" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-[13px] font-semibold tracking-[-0.01em] text-white/92">Convolve</span>
                            <span className="text-[12px] text-white/38">{n.when}</span>
                          </div>
                          <p className="mt-0.5 text-[14px] leading-[1.25] tracking-[-0.01em] text-white">{n.title}</p>
                          <p className="mt-0.5 text-[13px] leading-[1.3] text-white/50">{n.body}</p>
                        </div>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                  <p className="mt-auto shrink-0 pt-2 text-center font-mono text-[9px] uppercase tracking-[0.14em] text-white/28">Simulated example</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ stage */

function VisualStage({ active }: { active: number }) {
  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden lg:overflow-visible">
      {CAPS.map((c, i) => {
        const on = i === active;
        return (
          <div
            key={c.id}
            className="absolute inset-0"
            style={{
              opacity: on ? 1 : 0,
              visibility: on ? "visible" : "hidden",
              pointerEvents: on ? "auto" : "none",
              zIndex: on ? 2 : 0,
            }}
            aria-hidden={!on}
          >
            {/* Keep all stages mounted so swaps do not reflow the shared grid */}
            {c.id === "develop" ? <DevelopVisual /> : null}
            {c.id === "understand" ? <UnderstandVisual /> : null}
            {c.id === "test" ? <TestVisual /> : null}
            {c.id === "watch" ? <WatchVisual active={on} /> : null}
          </div>
        );
      })}
    </div>
  );
}

function CapabilityLayout({
  active,
  onSelect,
  progress,
}: {
  active: number;
  onSelect: (i: number) => void;
  progress?: MotionValue<number>;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Fixed chrome — identical for every stage (no conditional sizing) */}
      <div className="shrink-0">
        <ChapterTitle line1="More than trading." line2="Develop and research" className="max-lg:!text-[1.5rem]" />
        <p className={cn(CHAPTER.intro, "max-lg:!mt-2 max-lg:text-[14.5px] max-lg:leading-[1.4]")}>
          Your own AI is just the beginning. Develop ideas, understand decisions and discover what actually works.
        </p>
      </div>

      <div className="mt-2 flex shrink-0 flex-wrap items-center gap-2 lg:mt-4">
        {CAPS.map((c, i) => {
          const on = i === active;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => onSelect(i)}
              aria-pressed={on}
              className={cn(
                "inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 font-mono text-[11px] tracking-[0.12em] transition-colors outline-none",
                "focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black",
                on ? "border-[#a6ecc8]/45 bg-[#a6ecc8]/[0.1] text-[#a6ecc8]" : "border-white/[0.1] text-white/40 hover:border-white/25 hover:text-white/65"
              )}
            >
              {c.num}
            </button>
          );
        })}
        {progress ? (
          <div className="ml-2 h-px min-w-[72px] max-w-[160px] flex-1 bg-white/[0.08]">
            <motion.div className="h-full origin-left" style={{ scaleX: progress, backgroundColor: MINT }} />
          </div>
        ) : null}
      </div>

      {/* Shared stage grid — only inner contents swap; tight gap so visuals use ~85–95% of remaining height */}
      <div className="mt-3 grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(16rem,1fr)] items-stretch gap-3 lg:mt-6 lg:grid-cols-12 lg:grid-rows-1 lg:gap-8">
        <div className="flex min-h-0 flex-col justify-center lg:col-span-4 lg:h-full">
          <div>
            {/* Single active copy block — avoids stacked opacity races */}
            <div key={CAPS[active]?.id}>
              <p className="font-mono text-[12px] tracking-[0.16em] text-[#a6ecc8]">{CAPS[active]?.num}</p>
              <h3
                className="mt-1 tracking-[-0.03em] text-white max-lg:!text-[1.25rem] lg:mt-3"
                style={{ fontSize: "clamp(1.85rem, 2.8vw, 2.55rem)", lineHeight: 1.12 }}
              >
                {CAPS[active]?.title}
              </h3>
              <p className="mt-2 max-w-[28rem] leading-[1.45] text-white/65 max-lg:!text-[0.92rem] lg:mt-4 lg:leading-[1.55]" style={{ fontSize: "clamp(1.05rem, 1.25vw, 1.2rem)" }}>
                {CAPS[active]?.body}
              </p>
            </div>
            <a
              href="#first-model"
              onClick={(e) => {
                e.preventDefault();
                document.getElementById("first-model")?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className="group convolve-magnetic relative mt-3 inline-flex h-11 w-fit shrink-0 items-center justify-center gap-2.5 self-start overflow-hidden rounded-full accent-btn convolve-press px-7 text-[14px] font-medium tracking-[-0.01em] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black lg:mt-8 lg:h-[52px] lg:px-9 lg:text-[14.5px]"
            >
              <CtaTrace variant="primary" phase={0.2} />
              <span className="relative">Train your first model</span>
              <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
            </a>
          </div>
        </div>
        <div className="min-h-[12rem] lg:col-span-8 lg:h-full lg:min-h-0">
          <VisualStage active={active} />
        </div>
      </div>
    </div>
  );
}

function preloadCapabilityAssets() {
  const s = labmaps.samples[labmaps.trace_index];
  [
    ...grid.tiles.slice(0, 32).map((t) => asset(t.file)),
    asset(s.input),
    asset(s.smoothgrad),
    asset(s.gradcam),
    screen("opt_heatmap_crop"),
    screen("opt_heatmap"),
  ]
    .filter(Boolean)
    .forEach((src) => {
      const img = new Image();
      img.src = src;
    });
}

function PinnedCapabilities() {
  const trackRef = useRef<HTMLDivElement>(null);
  const progress = useMotionValue(0);
  const step = useStep(progress, STEP_CUTS, 0);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const update = () => {
      const absTop = track.getBoundingClientRect().top + window.scrollY;
      const start = absTop - 80;
      const end = absTop + track.offsetHeight - window.innerHeight;
      const p = (window.scrollY - start) / Math.max(1, end - start);
      progress.set(Math.min(1, Math.max(0, p)));
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [progress]);

  const scrollToStep = (i: number) => {
    const track = trackRef.current;
    if (!track) return;
    const absTop = track.getBoundingClientRect().top + window.scrollY;
    const start = absTop - 80;
    const end = absTop + track.offsetHeight - window.innerHeight;
    const t = i <= 0 ? 0.05 : i >= CAPS.length - 1 ? 0.92 : ((STEP_CUTS[i - 1] ?? 0.5) + (STEP_CUTS[i] ?? 1)) / 2;
    window.scrollTo({ top: start + t * (end - start), behavior: "smooth" });
  };

  return (
    <div ref={trackRef} className="relative" style={{ height: cinematicLength(360) }}>
      <div className="sticky top-[80px] flex h-[calc(100svh-80px)] flex-col">
        <Container className="flex h-full min-h-0 flex-col py-4 lg:py-5">
          <CapabilityLayout active={step} progress={progress} onSelect={scrollToStep} />
        </Container>
      </div>
    </div>
  );
}

function CapVisual({ id, active }: { id: CapId; active: boolean }) {
  if (id === "develop") return <DevelopVisual />;
  if (id === "understand") return <UnderstandVisual />;
  if (id === "test") return <TestVisual />;
  return <WatchVisual active={active} />;
}

function CapabilityArticle({ cap }: { cap: (typeof CAPS)[number] }) {
  const ref = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setSeen(true);
      },
      { threshold: 0.28 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <ScrollIn>
      <article ref={ref} className="border-t border-white/[0.06] pt-10">
        <p className="font-mono text-[12px] tracking-[0.16em] text-[#a6ecc8]">{cap.num}</p>
        <h3 className="mt-3 tracking-[-0.03em] text-white" style={{ fontSize: "clamp(1.7rem, 7vw, 2.4rem)", lineHeight: 1.12 }}>
          {cap.title}
        </h3>
        <p className="mt-4 max-w-[36rem] text-[16px] leading-relaxed text-white/65">{cap.body}</p>
        <div
          className={cn(
            "relative mt-6 w-full overflow-hidden",
            cap.id === "watch"
              ? "aspect-[402/900] max-h-[min(760px,calc(100svh-8rem))]"
              : cap.id === "understand"
                ? "h-[min(180vw,820px)] min-h-[560px]"
                : "h-[min(92vw,520px)] min-h-[300px]"
          )}
        >
          <div className="absolute inset-0">
            <CapVisual id={cap.id} active={seen} />
          </div>
        </div>
      </article>
    </ScrollIn>
  );
}

/** Phones and short windows: every instrument in document order, tall enough to read, no sticky clip. */
function CapabilityFlow() {
  return (
    <section id="capabilities" className="relative isolate scroll-mt-20 border-t border-white/[0.06] py-16">
      <Container>
        <ChapterTitle line1="More than trading." line2="Develop and research" />
        <p className={CHAPTER.intro}>
          Your own AI is just the beginning. Develop ideas, understand decisions and discover what actually works.
        </p>
        <a
          href="#first-model"
          onClick={(e) => {
            e.preventDefault();
            document.getElementById("first-model")?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
          className="group convolve-magnetic relative mt-8 inline-flex h-[52px] w-full items-center justify-center gap-2.5 overflow-hidden rounded-full accent-btn convolve-press px-9 text-[14.5px] font-medium tracking-[-0.01em] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--convolve-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-black sm:w-auto"
        >
          <CtaTrace variant="primary" phase={0.2} />
          <span className="relative">Train your first model</span>
          <ArrowRight className="relative h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden />
        </a>
        <div className="mt-14 space-y-16">
          {CAPS.map((cap) => (
            <CapabilityArticle key={cap.id} cap={cap} />
          ))}
        </div>
      </Container>
    </section>
  );
}

export function ProductCapabilities() {
  const pin = usePinEnabled(720);

  useEffect(() => {
    preloadCapabilityAssets();
  }, []);

  if (!pin) {
    return <CapabilityFlow />;
  }

  return (
    <section id="capabilities" className="relative isolate scroll-mt-20 border-t border-white/[0.06]">
      <PinnedCapabilities />
    </section>
  );
}

export default ProductCapabilities;
