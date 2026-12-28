import { Children, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "@/features/review/components/primitives";
import { useWideLayout } from "./responsive";

/** Keyboard focus uses the brand accent ring. Mouse clicks do not show the browser outline. */
export const focusRing = "focus:outline-none focus-visible:ring-1 focus-visible:ring-[#A6ECC8]/55";

/** Primary content panel on the canvas. Canonical workspace surface (`WORKSPACE.surface`). */
export const workspaceSurface = "rounded-xl border border-[#2E2E2E] bg-[#0D0D0D]";

/** Elevated interactive surface inside a panel (`WORKSPACE.elevated`). */
export const workspaceElevated = "rounded-lg border border-[#2E2E2E] bg-[#141414]";

/** Application canvas ground (`WORKSPACE.canvas`). */
export const workspaceCanvas = "bg-[#050505]";

/**
 * Shared configuration layout for Generator, Trainer, Backtester, Optimizer and Deploy.
 * From 1024px the page pane does not scroll. The left column scrolls and the right overview
 * stays in place as its own scroller. Below that, the overview is an expandable review.
 */
export const configPageClass = "flex min-h-0 flex-1 flex-col lg:overflow-hidden";

export const configGridClass =
  "grid grid-cols-1 items-start gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,62fr)_minmax(0,38fr)] lg:grid-rows-[minmax(0,1fr)] lg:items-stretch lg:gap-5 lg:overflow-hidden";

export const configMainClass =
  "flex min-w-0 flex-col gap-4 lg:col-start-1 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pb-4";

export const configOverviewClass =
  "flex min-w-0 max-w-full flex-col max-lg:order-first lg:col-start-2 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain";

/** Footer of the stationary overview. It is not sticky and does not follow a scroll event. */
export const configActionClass = "shrink-0 bg-[#050505] pt-3";

/**
 * Marks the shell scroll pane so desktop configuration uses the split viewport.
 * The pane itself does not scroll at 1024px and up. There is no scroll listener.
 */
export function useConfigViewport(active = true) {
  useEffect(() => {
    if (!active) return;
    const pane = document.querySelector("[data-scroll-pane]");
    if (!pane) return;
    pane.setAttribute("data-config-scroll", "split");
    return () => pane.removeAttribute("data-config-scroll");
  }, [active]);
}

const reviewSummaryClass =
  "flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 text-[14px] font-medium text-[#FAFAFA] [&::-webkit-details-marker]:hidden";

/** Desktop overview column, or the expandable mobile review plus the action after the fields. */
export function ConfigSide({
  children,
  action,
  label = "Configuration overview",
}: {
  children: ReactNode;
  action?: ReactNode;
  label?: string;
}) {
  const wide = useWideLayout();
  const [reviewOpen, setReviewOpen] = useState(false);
  if (wide) {
    return (
      <aside className="flex min-h-0 min-w-0 flex-col overflow-hidden lg:col-start-2" aria-label={label}>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
        {action ? <div className={configActionClass}>{action}</div> : null}
      </aside>
    );
  }
  return (
    <>
      <aside className="order-first min-w-0" aria-label={label}>
        <details className={workspaceSurface} open={reviewOpen} onToggle={(event) => setReviewOpen(event.currentTarget.open)}>
          <summary className={reviewSummaryClass}>
            Review
            <ChevronDown className={cx("h-4 w-4 shrink-0 text-[#FAFAFA]/55 transition-transform", reviewOpen && "rotate-180")} aria-hidden />
          </summary>
          <div className="border-t border-[#2E2E2E] px-3 py-3">{children}</div>
        </details>
      </aside>
      {action ? <div className="order-last min-w-0 [&_a]:min-h-11 [&_button]:min-h-11">{action}</div> : null}
    </>
  );
}

export function ConfigColumns({
  main,
  overview,
  action,
  className,
}: {
  main: ReactNode;
  overview: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  useConfigViewport();
  return (
    <div className={cx(configGridClass, className)}>
      <div className={configMainClass}>{main}</div>
      <ConfigSide action={action}>{overview}</ConfigSide>
    </div>
  );
}

/**
 * Split `count` items into rows that fill the measured width.
 * Each row's column count equals its item count, so a wrapped row has no empty cell.
 * Columns stop at `maxColumns` even on a very wide screen, so a large collection
 * becomes balanced rows (eight findings → 4+4) instead of one unreadable strip.
 * A lone remainder uses the full row. Prefer 3+2 over 4+1 when five items wrap.
 */
export function rowPlan(count: number, width: number, minCard: number, gap: number, maxColumns = 5): number[] {
  if (count <= 0) return [];
  const fit = width > 0 ? Math.max(1, Math.floor((width + gap) / (minCard + gap))) : maxColumns;
  const cols = Math.max(1, Math.min(fit, maxColumns, count));
  if (count <= cols) return [count];
  const rows = Math.ceil(count / cols);
  const base = Math.floor(count / rows);
  const extra = count % rows;
  return Array.from({ length: rows }, (_, i) => base + (i < extra ? 1 : 0)).sort((a, b) => b - a);
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  while (node) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && node.clientHeight > 0) return node;
    node = node.parentElement;
  }
  return null;
}

/** Height from this element to the bottom of the scrolling pane, minus a small margin. */
export function usePaneRemainder(ref: RefObject<HTMLElement | null>, margin = 12): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const scroller = scrollParent(el);
      if (!scroller) return;
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      setHeight(Math.max(0, Math.round(scroller.clientHeight - top - margin)));
    };
    measure();
    const scroller = scrollParent(el);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (scroller) observer.observe(scroller);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [margin]);
  return height;
}

/**
 * Equal-height cards, distributed so every row is full.
 * Comparable cards in one row share height. Unrelated panels should not be passed together.
 */
export function BalancedRows({
  children,
  min = 180,
  gap = 8,
  max = 5,
  stretch = false,
  className,
}: {
  children: ReactNode;
  min?: number;
  gap?: number;
  /** Upper bound on columns. Width and `min` can only reduce this. */
  max?: number;
  /** Rows share leftover height. Used when the collection should fill a viewport budget. */
  stretch?: boolean;
  className?: string;
}) {
  const items = Children.toArray(children).filter((child) => {
    if (child == null) return false;
    if (typeof child === "boolean") return false;
    return true;
  });
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const plan = rowPlan(items.length, width, min, gap, max);
  let index = 0;
  return (
    <div ref={ref} className={cx("flex flex-col", stretch && "min-h-0 flex-1", className)} style={{ gap }} data-balanced-rows="">
      {plan.map((n, row) => {
        const slice = items.slice(index, index + n);
        index += n;
        return (
          <div
            key={row}
            className={cx("grid items-stretch", stretch && "min-h-[188px] flex-1")}
            style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, gap }}
            data-row-count={n}
            data-row-items={slice.length}
          >
            {slice}
          </div>
        );
      })}
    </div>
  );
}
