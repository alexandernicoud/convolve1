import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, Pause, RefreshCw, SkipForward, X } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { asset, trace } from "@/features/marketing2/data";
import { BetaOffersOverlay, offersSeen } from "@/features/beta/BetaOffersOverlay";
import { useBetaInfo } from "@/features/beta/BetaUI";
import { AccentPicker } from "@/features/accent/AccentPicker";
import { placePopover } from "./model";
import { matchesStepRoute, TOUR_STEPS, type TourInteractionKind, type TourSpot } from "./steps";
import { getEntryOverlayOpen, subscribeEntryOverlay } from "@/features/entry/pending";
import { useOnboardingStore } from "./store";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** Real chart from the MSFT research chain, the three conv stages and the model's output. */
export function PipelineVisual() {
  const convs = trace.layers.filter((l) => /conv/i.test(l.name)).slice(0, 3);
  const stage = "flex flex-col items-center gap-1.5 text-center";
  const label = "text-[9px] font-semibold uppercase tracking-[0.14em] text-white/40";
  const arrow = <span className="mt-[-14px] text-white/25" aria-hidden>→</span>;
  return (
    <figure className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4">
      <div className="flex items-center justify-between gap-2 overflow-x-auto">
        <div className={stage}>
          <img src={asset(trace.input)} alt="Candlestick chart image used as model input" className="h-16 w-16 rounded-md border border-white/10 bg-black object-cover" />
          <span className={label}>Chart</span>
        </div>
        {arrow}
        {convs.map((l) => (
          <div key={l.name} className={stage}>
            <div
              className="rounded-md border border-white/15 bg-white/[0.04]"
              style={{ width: Math.max(18, 56 - l.channels / 4), height: Math.max(18, 56 - l.channels / 4) }}
              aria-hidden
            />
            <span className={label}>
              {l.h}×{l.w}×{l.channels}
            </span>
          </div>
        ))}
        {arrow}
        <div className={stage}>
          <img src={asset(trace.gradcam)} alt="Grad-CAM attention map for the same chart" className="h-16 w-16 rounded-md border border-white/10 object-cover" />
          <span className={label}>Grad-CAM</span>
        </div>
        {arrow}
        <div className={stage}>
          <div className="flex h-16 w-16 items-center justify-center rounded-md border border-white/15 font-digits text-lg tabular-nums text-white">
            {trace.p_label1.toFixed(2)}
          </div>
          <span className={label}>P(take-profit)</span>
        </div>
      </div>
      <figcaption className="mt-3 text-[10.5px] leading-relaxed text-white/40">
        Real example: a CNN trained in Convolve on MSFT daily charts, chart ending {trace.sample.date}. Label rule: +2% take-profit before
        −1% stop-loss within 7 bars. Actual outcome for this chart:{" "}
        {trace.sample.label === 1 ? "take-profit reached first" : "stop-loss reached first"}. A probability is not a guarantee.
      </figcaption>
    </figure>
  );
}

function WelcomeOverlay() {
  const start = useOnboardingStore((s) => s.start);
  const skip = useOnboardingStore((s) => s.skip);
  const navigate = useNavigate();
  return (
    <div className="fixed inset-0 z-[250] flex items-center justify-center overflow-y-auto p-4" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" />
      <div className="relative w-full max-w-2xl rounded-3xl border border-white/12 bg-[#0a0a0a] p-6 shadow-[0_40px_120px_-40px_rgba(0,0,0,0.95)] sm:p-8 motion-safe:animate-fade-in">
        <button type="button" onClick={skip} className="absolute right-4 top-4 rounded-lg p-1.5 text-white/45 hover:bg-white/10 hover:text-white" aria-label="Close">
          <X className="h-4 w-4" />
        </button>
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-white/40">Welcome to Convolve</p>
        <h2 id="welcome-title" className="mt-3 text-[clamp(1.6rem,3.6vw,2.3rem)] font-semibold leading-tight tracking-tight text-white">
          Your research starts here.
        </h2>
        <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-white/65">
          Organise work in guided or independent experiments, generate labelled chart datasets, train neural networks, inspect behavior,
          backtest against honest baselines, and iterate — all without writing code.
        </p>
        <div className="mt-6 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-4">
          <AccentPicker label="Choose an accent colour" />
        </div>
        <div className="mt-6">
          <PipelineVisual />
        </div>
        <div className="mt-6 flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            autoFocus
            onClick={() => start(0, 0)}
            className="convolve-btn-glow accent-btn inline-flex h-12 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-5 text-[15px] font-semibold transition sm:flex-[1.4]"
          >
            Start interactive tour <ArrowRight className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={skip}
            className="inline-flex h-12 flex-1 items-center justify-center rounded-xl border border-white/15 px-5 text-[15px] font-medium text-white/80 transition hover:bg-white/10"
          >
            Explore workspace
          </button>
          <button
            type="button"
            onClick={() => {
              skip();
              navigate("/help#tour");
            }}
            className="inline-flex h-12 flex-1 items-center justify-center rounded-xl border border-white/15 px-5 text-[15px] font-medium text-white/80 transition hover:bg-white/10"
          >
            Open Help tour
          </button>
        </div>
        <p className="mt-4 text-[11px] text-white/35">
          Every highlighted input, dropdown, and picker stays live during the tour. Pause any time and resume from the top bar. Nothing runs
          until you explicitly confirm.
        </p>
      </div>
    </div>
  );
}

type Rect = { top: number; left: number; width: number; height: number };

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.getAttribute("role") === "combobox";
}

/** Detect whether an application modal dialog, dropdown listbox, or popover menu is currently open. */
function hasOpenAppPopup(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"]:not([data-tour-card]), [role="alertdialog"], [role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]',
    ),
  );
}

function hasOpenModalDialog(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector('[role="dialog"]:not([data-tour-card]), [role="alertdialog"]'));
}

/**
 * Bounded navigation-aware target resolution (UX-13).
 * Avoids unbounded infinite polling: searches with bounded attempts (~2.4s) + MutationObserver
 * while resolving, then reports `missing` so the user gets Retry / Skip / Pause / Exit.
 */
function useResolvedTarget(
  selector: string | null,
  reduced: boolean,
  retryNonce: number,
): { rect: Rect | null; status: "resolving" | "found" | "missing" } {
  const [rect, setRect] = useState<Rect | null>(null);
  const [status, setStatus] = useState<"resolving" | "found" | "missing">("resolving");

  useLayoutEffect(() => {
    if (!selector) {
      setRect(null);
      setStatus("missing");
      return;
    }

    let alive = true;
    let scrolled = false;
    let attempts = 0;
    const maxAttempts = 14; // ~2.5s bounded search window
    setStatus("resolving");

    const measure = (): boolean => {
      if (!alive) return false;
      const el = document.querySelector(selector);
      if (!el) {
        setRect(null);
        return false;
      }
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) {
        setRect(null);
        return false;
      }
      if (!scrolled) {
        scrolled = true;
        if (r.top < 72 || r.bottom > window.innerHeight - 48) {
          el.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
        }
      }
      setRect((prev) =>
        prev &&
        Math.abs(prev.top - r.top) < 1 &&
        Math.abs(prev.left - r.left) < 1 &&
        Math.abs(prev.width - r.width) < 1 &&
        Math.abs(prev.height - r.height) < 1
          ? prev
          : { top: r.top, left: r.left, width: r.width, height: r.height },
      );
      setStatus("found");
      return true;
    };

    const foundNow = measure();
    let timer: number | null = null;
    let observer: MutationObserver | null = null;

    if (!foundNow) {
      observer = new MutationObserver(() => {
        if (measure()) {
          observer?.disconnect();
          observer = null;
          if (timer != null) {
            window.clearInterval(timer);
            timer = null;
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });

      timer = window.setInterval(() => {
        attempts += 1;
        if (measure()) {
          observer?.disconnect();
          observer = null;
          if (timer != null) {
            window.clearInterval(timer);
            timer = null;
          }
        } else if (attempts >= maxAttempts) {
          observer?.disconnect();
          observer = null;
          if (timer != null) {
            window.clearInterval(timer);
            timer = null;
          }
          if (alive) setStatus("missing");
        }
      }, 180);
    }

    const onLayout = () => {
      measure();
    };
    window.addEventListener("resize", onLayout);
    window.addEventListener("scroll", onLayout, true);

    return () => {
      alive = false;
      observer?.disconnect();
      if (timer != null) window.clearInterval(timer);
      window.removeEventListener("resize", onLayout);
      window.removeEventListener("scroll", onLayout, true);
    };
  }, [selector, reduced, retryNonce]);

  return { rect, status };
}

/**
 * Genuine interactive step detector (UX-13).
 * Never completes merely because the container received a bare click; watches real DOM/form
 * state changes (`input`, `change`, added symbol chips, or opened picker dialog).
 */
function useInteractiveCompletion(
  spot: TourSpot,
  targetFound: boolean,
  alreadyCompleted: boolean,
  onComplete: (spotId: string) => void,
): boolean {
  const [done, setDone] = useState(alreadyCompleted);

  useEffect(() => {
    setDone(alreadyCompleted);
  }, [spot.id, alreadyCompleted]);

  useEffect(() => {
    if (spot.mode !== "interactive" || !spot.interactionKind || done || !targetFound) return;
    const root = document.querySelector(spot.target);
    if (!root) return;

    const kind: TourInteractionKind = spot.interactionKind;
    const mark = () => {
      setDone(true);
      onComplete(spot.id);
    };

    if (kind === "text_input") {
      const input = root.querySelector("input, textarea") as HTMLInputElement | HTMLTextAreaElement | null;
      if (!input) return;
      const initial = input.value;
      const onInput = () => {
        if (input.value.trim().length >= 2 && input.value !== initial) mark();
      };
      input.addEventListener("input", onInput);
      return () => input.removeEventListener("input", onInput);
    }

    if (kind === "select_or_toggle") {
      const onChange = (e: Event) => {
        if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) mark();
      };
      root.addEventListener("change", onChange);
      return () => root.removeEventListener("change", onChange);
    }

    if (kind === "symbol_selected") {
      const countChips = () =>
        root.querySelectorAll('button[aria-label*="Remove"], button[title*="Remove"], [data-symbol-chip]').length;
      const initialCount = countChips();
      const observer = new MutationObserver(() => {
        if (countChips() > initialCount || (initialCount === 0 && countChips() >= 1)) {
          mark();
        }
      });
      observer.observe(root, { childList: true, subtree: true });
      return () => observer.disconnect();
    }

    if (kind === "picker_or_select") {
      const onChange = () => mark();
      root.addEventListener("change", onChange);
      const observer = new MutationObserver(() => {
        if (hasOpenModalDialog()) mark();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return () => {
        root.removeEventListener("change", onChange);
        observer.disconnect();
      };
    }
  }, [spot.id, spot.mode, spot.interactionKind, spot.target, targetFound, done, onComplete]);

  return done;
}

function TourOverlay() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const reduced = usePrefersReducedMotion();
  const pos = useOnboardingStore((s) => s.pos);
  const completedSpots = useOnboardingStore((s) => s.completedSpots);
  const { next, prev, pause, exit, arrived, left, markSpotCompleted, skipCurrentSpot } = useOnboardingStore.getState();

  const step = TOUR_STEPS[pos.step];
  const onRoute = matchesStepRoute(pathname, search, step.route);
  const spot: TourSpot = pos.spot === 0 ? step.nav : step.spots[pos.spot - 1];

  const [retryNonce, setRetryNonce] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const { rect, status } = useResolvedTarget(spot.target, reduced, retryNonce);

  const cardRef = useRef<HTMLDivElement>(null);
  const [cardSize, setCardSize] = useState({ width: 356, height: 240 });
  const currentRoute = `${pathname}${search}`;
  const lastPath = useRef(currentRoute);

  const alreadyCompleted = completedSpots.includes(spot.id);
  const interactiveDone = useInteractiveCompletion(spot, status === "found", alreadyCompleted, markSpotCompleted);

  // Track open application dialogs (e.g. ResearchArtifactPicker) so the tour dims out of the way.
  useEffect(() => {
    const sync = () => setModalOpen(hasOpenModalDialog());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role", "data-state"] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const changed = lastPath.current !== currentRoute;
    lastPath.current = currentRoute;
    if (pos.spot === 0 && onRoute && changed) arrived();
    else if (pos.spot > 0 && !onRoute) left();
  }, [currentRoute, onRoute, pos.spot, arrived, left]);

  // Measure card size WITHOUT stealing focus from inputs!
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (el) setCardSize({ width: el.offsetWidth, height: el.offsetHeight });
  }, [pos.step, pos.spot, status, interactiveDone, modalOpen]);

  const onKey = useCallback(
    (e: KeyboardEvent) => {
      // Never intercept keys while typing or when a dropdown/dialog/picker popup is open.
      if (isEditable(e.target) || hasOpenAppPopup()) return;
      if (e.key === "Escape") pause();
      else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
    },
    [pause, next, prev],
  );
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onKey]);

  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const pad = 6;
  const hole = rect
    ? {
        top: Math.max(0, rect.top - pad),
        left: Math.max(0, rect.left - pad),
        width: rect.width + pad * 2,
        height: rect.height + pad * 2,
      }
    : null;
  const place = hole && !modalOpen ? placePopover(hole, { width: vw, height: vh }, cardSize) : null;

  const isLastSpot = pos.spot === step.spots.length;
  const isLast = isLastSpot && pos.step === TOUR_STEPS.length - 1;
  const isInteractive = spot.mode === "interactive";

  // SVG spotlight path with non-blocking pointer-events-none so ALL inputs, dropdowns & portals work natively!
  const cutoutPath = hole
    ? `M0,0 H${vw} V${vh} H0 Z M${hole.left},${hole.top} h${hole.width} v${hole.height} h-${hole.width} Z`
    : null;

  return (
    <div className="pointer-events-none fixed inset-0 z-[120]" aria-live="polite">
      {/* Visual spotlight ONLY — pointer-events-none guarantees zero click/input/portal interception */}
      {hole && !modalOpen && cutoutPath ? (
        <>
          <svg
            className="pointer-events-none fixed inset-0 h-full w-full transition-opacity duration-200"
            width={vw}
            height={vh}
            aria-hidden
          >
            <path d={cutoutPath} fill="rgba(5,5,5,0.52)" fillRule="evenodd" />
          </svg>
          <div
            className="pointer-events-none fixed rounded-xl ring-2 ring-[#A6ECC8]/90 shadow-[0_0_0_4px_rgba(166,236,200,0.14)] motion-safe:transition-all motion-safe:duration-200"
            style={hole}
            aria-hidden
          />
        </>
      ) : null}

      {/* Non-modal floating tour card: stays compact and never steals input focus */}
      <div
        ref={cardRef}
        data-tour-card
        role="region"
        aria-label={`Guided tour: ${spot.title}`}
        className={`pointer-events-auto fixed w-[min(368px,calc(100vw-24px))] rounded-2xl border border-[#2E2E2E] bg-[#0D0D0D]/95 p-4 shadow-[0_24px_64px_-20px_rgba(0,0,0,0.95)] backdrop-blur-md motion-safe:transition-[top,left] motion-safe:duration-200 ${
          place?.sheet ? "w-[calc(100vw-24px)]" : ""
        }`}
        style={
          modalOpen
            ? { bottom: 16, right: 16 }
            : place
              ? { top: place.top, left: place.left }
              : { bottom: 16, right: 16 }
        }
      >
        <div className="flex items-center justify-between gap-2">
          <ol className="flex items-center gap-1" aria-label={`Chapter ${pos.step + 1} of ${TOUR_STEPS.length}`}>
            {TOUR_STEPS.map((s, i) => (
              <li
                key={s.id}
                className={`h-1 w-4 rounded-full ${
                  i < pos.step ? "bg-[#A6ECC8]/70" : i === pos.step ? "bg-[#A6ECC8]" : "bg-white/15"
                }`}
              />
            ))}
          </ol>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={pause}
              className="inline-flex items-center gap-1 rounded-md border border-[#2E2E2E] bg-[#141414] px-2 py-1 text-[11px] font-medium text-[#FAFAFA]/80 transition hover:border-white/25 hover:text-[#FAFAFA]"
              aria-label="Pause tour"
            >
              <Pause className="h-3 w-3" aria-hidden /> Pause
            </button>
            <button
              type="button"
              onClick={exit}
              className="rounded-md p-1 text-[#FAFAFA]/45 transition hover:bg-white/10 hover:text-[#FAFAFA]"
              aria-label="Exit tour"
              title="Exit tour"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        </div>

        <div className="mt-2.5 flex items-center justify-between gap-2">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#FAFAFA]/45">
            {step.label} {pos.spot > 0 ? `· ${pos.spot}/${step.spots.length}` : ""}
          </p>
          {isInteractive ? (
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                interactiveDone
                  ? "border-[#A6ECC8]/45 bg-[#A6ECC8]/15 text-[#A6ECC8]"
                  : "border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/75"
              }`}
            >
              {interactiveDone ? <Check className="h-3 w-3" aria-hidden /> : null}
              {interactiveDone ? "Action complete" : "Interactive step"}
            </span>
          ) : null}
        </div>

        <h3 className="mt-1 text-[14.5px] font-semibold text-[#FAFAFA]">{spot.title}</h3>

        <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#FAFAFA]/65">
          {status === "missing" && spot.fallback ? spot.fallback : spot.body}
        </p>

        {isInteractive && spot.actionPrompt && status === "found" ? (
          <div className="mt-2.5 rounded-lg border border-[#262626] bg-[#141414] px-2.5 py-2 text-[12px] text-[#FAFAFA]/85">
            {interactiveDone ? (
              <span className="inline-flex items-center gap-1.5 text-[#A6ECC8]">
                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />
                Nice — continue whenever you are ready.
              </span>
            ) : (
              <span>{spot.actionPrompt}</span>
            )}
          </div>
        ) : null}

        {status === "resolving" ? (
          <p className="mt-2 text-[11.5px] text-[#FAFAFA]/50">Locating highlighted control…</p>
        ) : null}

        {status === "missing" && pos.spot > 0 ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-lg border border-[#2E2E2E] bg-[#141414] px-2.5 py-2 text-[11.5px] text-[#FAFAFA]/65">
            <span className="flex-1">Control not visible on this view right now.</span>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="inline-flex items-center gap-1 rounded border border-[#2E2E2E] px-2 py-0.5 text-[#FAFAFA]/80 hover:border-white/30"
            >
              <RefreshCw className="h-3 w-3" aria-hidden /> Retry
            </button>
          </div>
        ) : null}

        {pos.spot === 0 && step.example === "gradcam" ? (
          <div className="mt-2.5 flex items-center gap-2">
            <img src={asset(trace.input)} alt="Chart" className="h-14 w-14 rounded-md border border-white/10 bg-black object-cover" />
            <img src={asset(trace.gradcam)} alt="Grad-CAM map for the same chart" className="h-14 w-14 rounded-md border border-white/10 object-cover" />
            <p className="text-[11px] leading-snug text-[#FAFAFA]/45">Real Grad-CAM map: brighter areas contributed more to the score.</p>
          </div>
        ) : null}

        <div className="mt-3.5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={prev}
            disabled={pos.step === 0 && pos.spot === 0}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[12px] text-[#FAFAFA]/60 transition hover:text-[#FAFAFA] disabled:opacity-30"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back
          </button>

          <div className="flex items-center gap-1.5">
            {pos.spot > 0 && (isInteractive || status === "missing") && !interactiveDone ? (
              <button
                type="button"
                onClick={() => skipCurrentSpot(spot.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#2E2E2E] px-2.5 py-1.5 text-[12px] text-[#FAFAFA]/70 transition hover:border-white/25 hover:text-[#FAFAFA]"
              >
                <SkipForward className="h-3 w-3" aria-hidden /> Skip
              </button>
            ) : null}

            {pos.spot === 0 && !onRoute ? (
              <button
                type="button"
                onClick={() => navigate(step.route)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#FAFAFA] px-3.5 py-1.5 text-[12px] font-semibold text-[#050505] transition hover:bg-white/90"
              >
                Open {step.page} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                onClick={next}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#FAFAFA] px-3.5 py-1.5 text-[12px] font-semibold text-[#050505] transition hover:bg-white/90"
              >
                {isLast ? "Finish" : isLastSpot ? `Next: ${TOUR_STEPS[pos.step + 1].label}` : interactiveDone ? "Continue" : "Next"}{" "}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function CompleteCard() {
  const close = useOnboardingStore((s) => s.closeComplete);
  const restart = useOnboardingStore((s) => s.restart);
  const navigate = useNavigate();
  return (
    <div className="fixed inset-0 z-[250] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="tour-done-title">
      <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" onClick={close} />
      <div className="relative w-full max-w-md rounded-2xl border border-white/12 bg-[#0c0c0c] p-6">
        <h2 id="tour-done-title" className="text-lg font-semibold text-white">
          Tour complete
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-white/65">
          You have walked the experiment-centred research platform: Experiment Laboratories, Generator, Trainer, Analysis, Backtester,
          Improve, Deploy, and Overview. Use Start Research anytime to begin a Guided or Independent experiment.
        </p>
        <p className="mt-2 text-xs leading-relaxed text-white/45">
          Use <span className="text-white/70">Explain</span> in the top bar on any page to inspect individual controls.
        </p>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            autoFocus
            onClick={() => {
              close();
              navigate("/tools/run-log?tab=experiments");
            }}
            className="inline-flex flex-1 items-center justify-center rounded-xl accent-btn convolve-press px-4 py-3 text-sm font-semibold hover:bg-white/90"
          >
            Open Experiments
          </button>
          <button
            type="button"
            onClick={restart}
            className="inline-flex flex-1 items-center justify-center rounded-xl border border-white/15 px-4 py-3 text-sm font-medium text-white/75 hover:bg-white/10"
          >
            Restart tour
          </button>
        </div>
      </div>
    </div>
  );
}

/** Whether the workspace sidebar is on screen (not while the Terms gate or a loading state shows). */
function useWorkspaceShown(enabled: boolean): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setShown(false);
      return;
    }
    const check = () => setShown(document.querySelector('[data-tour="nav-generate"]') != null);
    check();
    const id = window.setInterval(check, 300);
    return () => window.clearInterval(id);
  }, [enabled]);
  return shown;
}

/** Mounted once in the app shell; shows only inside the workspace for signed-in users. */
export function OnboardingHost({ active }: { active: boolean }) {
  const { session } = useAuth();
  const userId = session?.user?.id ?? null;
  const loaded = useOnboardingStore((s) => s.loaded);
  const view = useOnboardingStore((s) => s.view);
  const load = useOnboardingStore((s) => s.load);
  const reset = useOnboardingStore((s) => s.reset);
  const lastUser = useRef<string | null>(null);
  const shown = useWorkspaceShown(active && userId != null);
  const entryWelcome = useSyncExternalStore(subscribeEntryOverlay, getEntryOverlayOpen, () => false);
  const { beta } = useBetaInfo();
  const [offersDone, setOffersDone] = useState(() => (userId ? offersSeen(userId) : false));

  useEffect(() => {
    setOffersDone(userId ? offersSeen(userId) : false);
  }, [userId]);

  useEffect(() => {
    if (lastUser.current && lastUser.current !== userId) reset();
    lastUser.current = userId;
  }, [userId, reset]);

  useEffect(() => {
    if (shown && userId && !loaded) void load();
  }, [shown, userId, loaded, load]);

  if (!active || !userId || !shown || entryWelcome) return null;
  if (beta && view !== "tour" && !offersDone) return <BetaOffersOverlay userId={userId} onLaunch={() => setOffersDone(true)} />;
  if (view === "welcome") return <WelcomeOverlay />;
  if (view === "tour") return <TourOverlay />;
  if (view === "complete") return <CompleteCard />;
  return null;
}
