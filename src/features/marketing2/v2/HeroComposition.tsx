import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";
import { ConvolveMark } from "@/components/brand/ConvolveMark";
import { asset } from "../data";
import { EASE } from "../ui";

/**
 * Hero visual layer — one shared composition stage.
 * Desktop targets (approx. % of the hero section / viewport), then pixel nudges:
 *   Primary base: L 34% · W 57% · T 27%  →  enlarge TL by 50px (BR fixed)
 *   Saliency:     L 24% · W min(22%, 30svh) · T 59%  →  scale 1.2 from BR
 *   Notification: L 73%+50px · T 24%
 * Secondary card: square saliency PNG (chart + colourbar + margins, 1:1).
 */

const PRIMARY = "hero_optimizer_scatter_hd.png";
/** Match original hero framing (~1024×584 ≈ 1.75:1). */
const PRIMARY_AR = 1024 / 584;

const SALIENCY = "hero_smoothgrad_saliency.png";
const SALIENCY_FALLBACK = "hero_smoothgrad_cropped.png";
/** Entire attribution asset is square (chart + margins + colourbar). */
const SALIENCY_AR = 1;

/** Desktop pixel nudge for primary enlarge / notification shift (reference ~1440). */
const NUDGE = 50;

/** Attribution card: 20% larger, expanding toward top-left (bottom-right fixed). */
const SALIENCY_SCALE = 1.2;

/**
 * Entrance timeline (ms) after BrandIntro + assets ready.
 * Calm premium sequence (~2.6s): primary → slow saliency fade → macOS-like notif.
 */
const T_PRIMARY = 0;
const T_SALIENCY = 750;
const T_NOTIF = 1700;
const D_PRIMARY = 0.65;
const D_SALIENCY = 0.9;
const D_NOTIF = 0.9;
/**
 * Extra travel past the card width so the entrance starts outside the clip.
 * The clip itself expands by this amount, so the settled shadow is not cut.
 */
const NOTIF_CLIP = 48;
/** Smooth ease-in-out for the attribution reveal. */
const EASE_IN_OUT = [0.45, 0, 0.55, 1] as const;
/** Strong deceleration for macOS-style notification arrival. */
const EASE_NOTIF = [0.16, 1, 0.3, 1] as const;

function Frame({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-[14px] border border-white/[0.1] bg-[#08090b] shadow-[0_40px_100px_-40px_rgba(0,0,0,0.95),0_0_0_1px_rgba(255,255,255,0.03)]",
        className
      )}
    >
      {children}
    </div>
  );
}

function useHeroEntranceGate(primarySrc: string | null | undefined, saliencySrc: string | null | undefined) {
  const [introDone, setIntroDone] = useState(false);
  const [assetsReady, setAssetsReady] = useState(false);

  useEffect(() => {
    const markDone = () => setIntroDone(true);
    const introBusy =
      document.body.classList.contains("brand-intro-active") || document.body.classList.contains("brand-intro-flying");
    let played = false;
    try {
      played = sessionStorage.getItem("convolve-v2-brand-intro-played") === "1";
    } catch {
      played = false;
    }
    if (played && !introBusy) markDone();

    window.addEventListener("convolve:brand-intro-done", markDone);
    const obs = new MutationObserver(() => {
      const busy =
        document.body.classList.contains("brand-intro-active") || document.body.classList.contains("brand-intro-flying");
      let p = false;
      try {
        p = sessionStorage.getItem("convolve-v2-brand-intro-played") === "1";
      } catch {
        p = false;
      }
      if (p && !busy) markDone();
    });
    obs.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const fallback = window.setTimeout(markDone, 14000);
    return () => {
      window.removeEventListener("convolve:brand-intro-done", markDone);
      obs.disconnect();
      window.clearTimeout(fallback);
    };
  }, []);

  useEffect(() => {
    const urls = [primarySrc, saliencySrc].filter((s): s is string => Boolean(s));
    if (urls.length === 0) {
      setAssetsReady(true);
      return;
    }
    let cancelled = false;
    void Promise.all(
      urls.map(
        (src) =>
          new Promise<void>((resolve) => {
            const img = new Image();
            img.onload = () => resolve();
            img.onerror = () => resolve();
            img.src = src;
          })
      )
    ).then(() => {
      if (!cancelled) setAssetsReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [primarySrc, saliencySrc]);

  return introDone && assetsReady;
}

export function HeroComposition({
  className,
  layout = "viewport",
}: {
  className?: string;
  /** `viewport` = desktop overlay. `stage` = layered phone composition. `stack` = fallback flow. */
  layout?: "viewport" | "stage" | "stack";
}) {
  const reduce = useReducedMotion();
  const primarySrc = asset(PRIMARY);
  const saliencySrc = asset(SALIENCY) || asset(SALIENCY_FALLBACK);
  const play = useHeroEntranceGate(primarySrc, saliencySrc);

  const primaryEnter = reduce
    ? { initial: false as const, animate: { opacity: 1 } }
    : {
        initial: { opacity: 0 },
        animate: { opacity: play ? 1 : 0 },
        transition: play
          ? { duration: D_PRIMARY, ease: EASE, delay: T_PRIMARY / 1000 }
          : { duration: 0 },
      };

  const saliencyEnter = reduce
    ? { initial: false as const, animate: { opacity: 1 } }
    : {
        initial: { opacity: 0 },
        animate: { opacity: play ? 1 : 0 },
        transition: play
          ? { duration: D_SALIENCY, ease: EASE_IN_OUT, delay: T_SALIENCY / 1000 }
          : { duration: 0 },
      };

  if (layout === "stage") {
    return (
      <div className={cn("relative h-full w-full overflow-hidden", className)}>
        <motion.div className="absolute z-[1]" style={{ left: "-1%", top: "20%", width: "94%" }} {...primaryEnter}>
          <Frame>
            <div className="relative w-full overflow-hidden bg-[#050506]" style={{ aspectRatio: `${PRIMARY_AR}` }}>
              {primarySrc ? (
                <img
                  src={primarySrc}
                  alt="Labeling Optimizer result — scatter, score distribution and parameter correlation"
                  className="absolute inset-0 h-full w-full object-contain object-top"
                  draggable={false}
                  decoding="async"
                />
              ) : null}
            </div>
          </Frame>
        </motion.div>
        <div className="absolute z-[3]" style={{ right: 0, top: "9%", width: "min(54%, 13rem)" }}>
          <NotificationEntrance play={play} reduce={Boolean(reduce)}>
            <NotificationCard />
          </NotificationEntrance>
        </div>
        <motion.div className="absolute z-[2]" style={{ left: "1%", top: "40%", width: "min(44%, 11.5rem)" }} {...saliencyEnter}>
          <SaliencyCard src={saliencySrc} />
        </motion.div>
      </div>
    );
  }

  if (layout === "stack") {
    return (
      <div className={cn("relative flex w-full flex-col gap-4 overflow-x-clip", className)}>
        <motion.div className="relative z-[1] w-full" {...primaryEnter}>
          <Frame>
            <div className="relative w-full overflow-hidden bg-[#050506]" style={{ aspectRatio: `${PRIMARY_AR}` }}>
              {primarySrc ? (
                <img
                  src={primarySrc}
                  alt="Labeling Optimizer result — scatter, score distribution and parameter correlation"
                  className="absolute inset-0 h-full w-full object-contain object-top"
                  draggable={false}
                  decoding="async"
                />
              ) : null}
            </div>
          </Frame>
        </motion.div>
        <motion.div className="relative z-[2] w-full max-w-[22rem]" {...saliencyEnter}>
          <SaliencyCard src={saliencySrc} />
        </motion.div>
        <div className="relative z-[3] w-full max-w-[22rem]">
          <NotificationEntrance play={play} reduce={Boolean(reduce)}>
            <NotificationCard />
          </NotificationEntrance>
          <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.12em] text-white/40">Simulated example</p>
        </div>
      </div>
    );
  }

  return (
    /*
      Keep the soft radial glow, but clip it to the hero stage.
      Previously `-inset-[6%]` with overflow-visible expanded document scrollWidth
      by ~6% of the viewport (≈100px) and enabled horizontal page scrolling.
    */
    <div className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}>
      <div
        aria-hidden
        className="absolute -inset-[6%] -z-10 rounded-[3rem] bg-[radial-gradient(ellipse_at_62%_40%,rgba(166,236,200,0.06),transparent_55%),radial-gradient(ellipse_at_28%_80%,rgba(255,255,255,0.03),transparent_50%)]"
      />

      {/* Shared stage — % boxes + pixel nudges; container queries for exact +50px height */}
      <div className="absolute inset-0" style={{ containerType: "size" }}>
        {/* Main LO — BR fixed; TL pulled out by NUDGE. Outer bounds grow 50×50; image keeps native AR via contain. */}
        <div
          className="absolute z-[1]"
          style={{
            left: `calc(34% - ${NUDGE}px)`,
            top: `calc(27% - ${NUDGE}px)`,
            width: `calc(57% + ${NUDGE}px)`,
            height: `calc(57cqw / ${PRIMARY_AR} + ${NUDGE}px)`,
          }}
        >
          <motion.div className="h-full w-full" {...primaryEnter}>
            <Frame className="h-full w-full">
              <div className="relative h-full w-full overflow-hidden bg-[#050506]">
                {primarySrc ? (
                  <img
                    src={primarySrc}
                    alt="Labeling Optimizer result — scatter, score distribution and parameter correlation"
                    className="absolute inset-0 h-full w-full object-contain object-center"
                    draggable={false}
                    decoding="async"
                  />
                ) : null}
              </div>
            </Frame>
          </motion.div>
        </div>

        {/* Notification — permanent +50px right; entrance x is on the inner wrapper only */}
        <div
          className="absolute z-[3]"
          style={{
            left: `calc(73% + ${NUDGE}px)`,
            top: "24%",
            width: "21%",
            maxWidth: 320,
            minWidth: 240,
          }}
        >
          <NotificationEntrance play={play} reduce={Boolean(reduce)}>
            <NotificationCard />
            <p className="mt-1.5 text-right font-mono text-[9px] uppercase tracking-[0.12em] text-white/28">
              Simulated example
            </p>
          </NotificationEntrance>
        </div>

        {/*
          Attribution — square asset; permanent 20% enlarge from bottom-right
          (layout box stays at L/T/W; scale expands toward top-left).
          Entrance opacity lives on the inner wrapper so it cannot reset geometry.
        */}
        <div
          className="absolute z-[2]"
          style={{
            left: "24%",
            top: "59%",
            width: "min(22%, 30svh)",
            maxWidth: 460,
            transform: `scale(${SALIENCY_SCALE})`,
            transformOrigin: "bottom right",
          }}
        >
          <motion.div className="origin-center rotate-[-1.25deg]" {...saliencyEnter}>
            <SaliencyCard src={saliencySrc} />
          </motion.div>
        </div>
      </div>
    </div>
  );
}

/**
 * The entrance is translation only. Opacity plus backdrop-filter made the browser
 * drop the glass layer while the text layer painted, so the background popped in
 * after the slide. The surface is painted on the card itself (no backdrop-filter),
 * and a clip keeps the card hidden until that same painted card slides in.
 */
function NotificationEntrance({
  play,
  reduce,
  children,
}: {
  play: boolean;
  reduce: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [travel, setTravel] = useState(480);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setTravel(Math.ceil(el.offsetWidth) + NOTIF_CLIP + 4);
  }, []);

  const slide = play && !reduce;
  const style: CSSProperties = slide
    ? { ["--hero-notif-x" as string]: `${travel}px` }
    : reduce
      ? {}
      : { transform: `translate3d(${travel}px,0,0)` };

  return (
    <>
      <style>{`@keyframes hero-notif-slide{from{transform:translate3d(var(--hero-notif-x),0,0)}to{transform:translate3d(0,0,0)}}.hero-notif-slide{animation-name:hero-notif-slide;animation-duration:${D_NOTIF}s;animation-timing-function:cubic-bezier(${EASE_NOTIF.join(",")});animation-delay:${T_NOTIF / 1000}s;animation-fill-mode:both;animation-iteration-count:1}`}</style>
      <div style={{ clipPath: `inset(-40px -${NOTIF_CLIP}px -36px -40px)` }}>
        <div ref={ref} data-hero-notification="" className={slide ? "hero-notif-slide" : undefined} style={style}>
          {children}
        </div>
      </div>
    </>
  );
}

function NotificationCard() {
  return (
    <div
      className="flex items-start gap-3 rounded-[18px] border border-white/[0.12] px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_18px_40px_-16px_rgba(0,0,0,0.9)]"
      style={{
        backgroundColor: "#2c2c2e",
        backgroundImage:
          "linear-gradient(180deg, rgba(255,255,255,0.075), rgba(255,255,255,0.02) 42%, rgba(0,0,0,0.16))",
      }}
    >
      <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
        <ConvolveMark accented={false} className="h-[18px] w-[18px] bg-black" title="Convolve" />
      </div>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[12px] font-semibold tracking-[-0.01em] text-white/90">Convolve</span>
          <span className="shrink-0 text-[11px] tabular-nums text-white/40">now</span>
        </div>
        <p className="mt-0.5 text-[13px] leading-[1.25] tracking-[-0.01em] text-white">
          COST breakout: <span className="font-medium text-[#a6ecc8]">BUY</span> signal
        </p>
        <p className="mt-0.5 text-[12px] leading-[1.3] text-white/50">Paper trade placed · monitoring</p>
      </div>
    </div>
  );
}

function SaliencyCard({ src }: { src: string }) {
  return (
    <Frame className="shadow-[0_30px_70px_-24px_rgba(0,0,0,1)]">
      <div className="border-b border-white/[0.06] px-3 py-2">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/40">What the model saw</p>
      </div>
      <div className="relative w-full overflow-hidden bg-[#050506]" style={{ aspectRatio: `${SALIENCY_AR}` }}>
        {src ? (
          <img
            src={src}
            alt="Saliency attribution map with purple-to-yellow colour scale"
            className="absolute inset-0 h-full w-full object-contain object-center"
            draggable={false}
            decoding="async"
          />
        ) : null}
      </div>
    </Frame>
  );
}

export default HeroComposition;
