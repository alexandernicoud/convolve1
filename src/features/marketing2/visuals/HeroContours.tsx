import { useEffect, useMemo, useRef } from "react";
import { motion, useReducedMotion, useScroll, useTransform } from "framer-motion";
import { contours } from "./TopoMap";

type Props = {
  /**
   * Full-viewport coverage for Homepage V2.
   * Default keeps the original live-homepage right-biased mask (unchanged).
   */
  full?: boolean;
};

/** Faint About-terrain contours behind the home hero. */
export function HeroContours({ full = false }: Props) {
  const reduce = !!useReducedMotion();
  const wrap = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  const primary = useMemo(() => contours(), []);
  // Second survey patch for organic multi-centre variation (full mode only)
  const secondary = useMemo(
    () => (full ? contours({ x0: -0.15, y0: 0.05, x1: 0.85, y1: 1.05 }, 120, 90) : null),
    [full]
  );
  const { scrollYProgress } = useScroll({ target: wrap, offset: ["start start", "end start"] });
  const y = useTransform(scrollYProgress, [0, 1], [0, reduce ? 0 : full ? 40 : 90]);

  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;

    let raf = 0;
    let t0 = 0;
    let w = 0;
    let h = 0;

    const strokeField = (segs: ArrayLike<number>, ox: number, oy: number, sx: number, sy: number, alphaMul: number) => {
      const minor = new Path2D();
      const major = new Path2D();
      for (let s = 0; s < segs.length; s += 5) {
        const path = segs[s + 4] % 5 === 0 ? major : minor;
        path.moveTo(ox + segs[s] * sx, oy + segs[s + 1] * sy);
        path.lineTo(ox + segs[s + 2] * sx, oy + segs[s + 3] * sy);
      }
      ctx.strokeStyle = "rgba(214,226,245,1)";
      ctx.globalAlpha = (full ? 0.07 : 0.09) * alphaMul;
      ctx.lineWidth = 0.7;
      ctx.stroke(minor);
      ctx.globalAlpha = (full ? 0.14 : 0.17) * alphaMul;
      ctx.lineWidth = 1;
      ctx.stroke(major);
    };

    const drawStatic = () => {
      const r = cv.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = r.width;
      h = r.height;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      strokeField(primary.segs, 0, 0, w, h, 1);
      if (full && secondary) {
        // Offset second centre toward lower-left for coverage under copy/CTA
        strokeField(secondary.segs, -w * 0.08, h * 0.12, w * 1.05, h * 0.95, 0.85);
      }
    };

    const drawAnimated = (now: number) => {
      if (!t0) t0 = now;
      drawStatic();
      if (!full) return;
      const t = (now - t0) / 1000;
      // Occasional travelling mint points — restrained
      const points = [
        { x: 0.18 + Math.sin(t * 0.35) * 0.04, y: 0.62 + Math.cos(t * 0.28) * 0.05, r: 1.6 },
        { x: 0.42 + Math.cos(t * 0.22) * 0.05, y: 0.78 + Math.sin(t * 0.31) * 0.04, r: 1.3 },
        { x: 0.72 + Math.sin(t * 0.18 + 1) * 0.03, y: 0.28 + Math.cos(t * 0.25) * 0.04, r: 1.5 },
      ];
      for (const p of points) {
        ctx.beginPath();
        ctx.fillStyle = "rgba(166,236,200,0.55)";
        ctx.globalAlpha = 0.55;
        ctx.arc(p.x * w, p.y * h, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(drawAnimated);
    };

    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      t0 = 0;
      if (full && !reduce) raf = requestAnimationFrame(drawAnimated);
      else drawStatic();
    });
    ro.observe(cv);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [primary, secondary, full, reduce]);

  // Live homepage: original right-biased vignette. V2: soft edge vignette only — full field visible.
  const mask = full
    ? "radial-gradient(ellipse 120% 110% at 50% 48%, #000 42%, rgba(0,0,0,0.92) 78%, transparent 100%)"
    : "radial-gradient(ellipse 75% 85% at 72% 30%, #000 25%, transparent 75%)";

  // Full mode: field extends below the hero and fades with scroll into the next section.
  const fieldClass = full ? "absolute inset-x-0 -top-10 -bottom-[55%]" : "absolute inset-x-0 -top-10 bottom-0";
  const fadeOut = useTransform(scrollYProgress, [0, 0.45, 1], [1, full ? 0.55 : 1, full ? 0.08 : 1]);

  return (
    <div
      ref={wrap}
      aria-hidden
      className={full ? "pointer-events-none absolute inset-0 overflow-visible" : "pointer-events-none absolute inset-0 overflow-hidden"}
    >
      <motion.div
        className={fieldClass}
        style={{ y, WebkitMaskImage: mask, maskImage: mask }}
        initial={reduce ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 2.4, ease: "easeOut" }}
      >
        <motion.div className="absolute inset-0" style={{ opacity: fadeOut }}>
          <canvas ref={ref} className="absolute inset-0 h-full w-full" />
          <svg className="absolute inset-0 h-full w-full" preserveAspectRatio="none">
            {[0.2, 0.4, 0.6, 0.8].map((f) => (
              <g key={f}>
                <line x1={`${f * 100}%`} x2={`${f * 100}%`} y1="0" y2="10" stroke="rgba(255,255,255,0.28)" />
                <line x1="99.4%" x2="100%" y1={`${f * 100}%`} y2={`${f * 100}%`} stroke="rgba(255,255,255,0.28)" />
              </g>
            ))}
          </svg>
          {full ? (
            <>
              <div className="absolute left-[14%] top-[58%] hidden -translate-x-1/2 -translate-y-1/2 md:block">
                <span className="absolute left-1/2 top-1/2 h-px w-8 -translate-x-1/2 bg-white/20" />
                <span className="absolute left-1/2 top-1/2 h-8 w-px -translate-y-1/2 bg-white/20" />
                <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#a6ecc8]/80" />
                <span className="absolute left-3 top-2 whitespace-nowrap font-mono text-[10px] tracking-[0.14em] text-white/30">
                  ∂L/∂θ
                </span>
              </div>
              <div className="absolute left-[83%] top-[17%] hidden -translate-x-1/2 -translate-y-1/2 md:block">
                <span className="absolute left-1/2 top-1/2 h-px w-10 -translate-x-1/2 bg-white/25" />
                <span className="absolute left-1/2 top-1/2 h-10 w-px -translate-y-1/2 bg-white/25" />
                <span className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#a6ecc8]" />
                <span className="absolute left-4 top-3 whitespace-nowrap font-mono text-[10.5px] tracking-[0.12em] text-white/40">
                  ∇L = 0
                </span>
              </div>
            </>
          ) : (
            <div className="absolute left-[83%] top-[17%] hidden -translate-x-1/2 -translate-y-1/2 md:block">
              <span className="absolute left-1/2 top-1/2 h-px w-10 -translate-x-1/2 bg-white/25" />
              <span className="absolute left-1/2 top-1/2 h-10 w-px -translate-y-1/2 bg-white/25" />
              <span className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#a6ecc8]" />
              <span className="absolute left-4 top-3 whitespace-nowrap font-mono text-[10.5px] tracking-[0.12em] text-white/40">
                ∇L = 0
              </span>
            </div>
          )}
        </motion.div>
      </motion.div>
      {/* Soft readability veil under left copy — faint, not a hard cut */}
      {full ? (
        <div
          className="absolute inset-0 bg-[radial-gradient(ellipse_55%_60%_at_18%_55%,rgba(5,5,6,0.45),transparent_70%)]"
          aria-hidden
        />
      ) : null}
    </div>
  );
}
