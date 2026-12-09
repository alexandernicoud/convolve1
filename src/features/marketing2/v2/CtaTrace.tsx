import { useEffect, useId, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

const MINT = "#a6ecc8";

/**
 * Signature Convolve CTA border: a short mint light segment tracing the pill perimeter.
 * Pointer-events none; does not affect layout, typography or focus rings.
 */
export function CtaTrace({
  variant = "primary",
  phase = 0,
  className,
}: {
  /** Primary = white fill buttons; secondary = outline buttons. */
  variant?: "primary" | "secondary";
  /** Phase offset in seconds for multi-CTA scenes. */
  phase?: number;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const uid = useId().replace(/:/g, "");
  const ref = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0, r: 0 });

  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const radius = Math.min(height / 2, parseFloat(cs.borderTopLeftRadius) || height / 2);
      setBox((prev) =>
        Math.abs(prev.w - width) < 0.5 && Math.abs(prev.h - height) < 0.5 && Math.abs(prev.r - radius) < 0.5
          ? prev
          : { w: width, h: height, r: radius }
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (reduce || box.w < 8 || box.h < 8) {
    return <span ref={ref} className={cn("pointer-events-none absolute inset-0", className)} aria-hidden />;
  }

  const { w, h, r } = box;
  // Approximate perimeter of a stadium / rounded rect
  const peri = 2 * (w - 2 * r) + 2 * (h - 2 * r) + 2 * Math.PI * r;
  const seg = peri * (variant === "primary" ? 0.2 : 0.18);
  const gap = Math.max(1, peri - seg);
  const duration = variant === "primary" ? 3.6 : 4.2;
  const opacity = variant === "primary" ? 0.95 : 0.7;

  return (
    <span ref={ref} className={cn("pointer-events-none absolute inset-0 overflow-visible", className)} aria-hidden>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="absolute inset-0 h-full w-full overflow-visible">
        <defs>
          <linearGradient id={`cta-trace-${uid}`} gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={MINT} stopOpacity="0" />
            <stop offset="55%" stopColor={MINT} stopOpacity={0.35 * opacity} />
            <stop offset="82%" stopColor={MINT} stopOpacity={0.85 * opacity} />
            <stop offset="100%" stopColor={MINT} stopOpacity={opacity} />
          </linearGradient>
        </defs>
        <rect
          x={0.75}
          y={0.75}
          width={Math.max(1, w - 1.5)}
          height={Math.max(1, h - 1.5)}
          rx={r}
          ry={r}
          fill="none"
          stroke={`url(#cta-trace-${uid})`}
          strokeWidth={variant === "primary" ? 1.35 : 1.15}
          strokeLinecap="round"
          strokeDasharray={`${seg} ${gap}`}
          pathLength={peri}
          style={{
            animation: `cta-trace-orbit ${duration}s linear infinite`,
            animationDelay: `${-phase}s`,
          }}
        />
      </svg>
      <style>{`@keyframes cta-trace-orbit{to{stroke-dashoffset:-${peri}}}`}</style>
    </span>
  );
}

export default CtaTrace;
