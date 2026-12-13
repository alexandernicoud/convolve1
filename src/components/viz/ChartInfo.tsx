import { useCallback, useRef, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * Compact chart-title information control.
 * Moves supplementary methodology / interpretation copy out of the permanent layout
 * into a hover/click/keyboard popover (Radix; Escape dismisses).
 */
export function ChartInfo({
  children,
  label = "About this chart",
  className,
}: {
  children: ReactNode;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearClose = useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const openNow = useCallback(() => {
    clearClose();
    setOpen(true);
  }, [clearClose]);

  const closeSoon = useCallback(() => {
    if (pinned.current) return;
    clearClose();
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  }, [clearClose]);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) pinned.current = false;
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(
            "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/30 text-white/40 transition",
            "hover:border-[#a6ecc8]/55 hover:text-[#a6ecc8]",
            "focus:outline-none focus-visible:border-[#a6ecc8]/70 focus-visible:text-[#a6ecc8]",
            "data-[state=open]:border-white/55 data-[state=open]:text-white/85",
            className,
          )}
          onMouseEnter={() => {
            if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) openNow();
          }}
          onMouseLeave={() => {
            if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) closeSoon();
          }}
          onFocus={openNow}
          onClick={() => {
            pinned.current = true;
          }}
        >
          <Info className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onMouseEnter={openNow}
        onMouseLeave={closeSoon}
        className="z-[80] w-[min(22rem,calc(100vw-2rem))] border-white/10 bg-[#0a0a0a] p-3 text-[12.5px] leading-relaxed text-white/75 shadow-lg shadow-black/40"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
