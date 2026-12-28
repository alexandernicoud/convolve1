import { useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { Plus, FlaskConical, Gift, Menu } from "lucide-react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ExplainToggle } from "@/features/help/ExplainMode";
import { useAssistance } from "@/features/assistance/store";
import { ResumeTourControl } from "@/features/onboarding/ResumeTourControl";
import { isTourPaused } from "@/features/onboarding/model";
import { useOnboardingStore } from "@/features/onboarding/store";
import { StartResearchDialog } from "@/features/research/StartResearchDialog";
import { EARN_HREF } from "@/features/beta/model";
import { ConvolveMark } from "@/components/brand/ConvolveMark";
import { ResizeHandle } from "@/components/layout/ResizeHandle";
import { HEADER_HEIGHT, headerMetrics, setHeaderHeight, useWorkspaceSize } from "@/components/layout/workspaceSize";
import { useWideLayout } from "@/features/workspace/responsive";
import { cn } from "@/lib/utils";
import { AccountMenu } from "./AccountMenu";
import { NotificationCenter } from "@/features/notifications/NotificationCenter";

type Props = {
  /** Pipeline / workspace title (defaults to dashboard overview) */
  title?: string;
  /** Extra class on the outer shell (e.g. dashboard spacing) */
  className?: string;
  /** Canonical workspaces put Assistance beside Explain. Archive keeps the previous bar. */
  assistance?: boolean;
};

export function DashboardTopBar({ title = "Overview", className, assistance = false }: Props) {
  const { headerHeight } = useWorkspaceSize();
  const wide = useWideLayout();
  const open = useAssistance((s) => s.open);
  const toggle = useAssistance((s) => s.toggle);
  const tourPaused = useOnboardingStore((s) => s.view !== "tour" && isTourPaused(s.server));
  const m = headerMetrics(headerHeight);
  const [resizing, setResizing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [startResearchOpen, setStartResearchOpen] = useState(false);
  const startResearchBtnRef = useRef<HTMLButtonElement>(null);
  const btn: CSSProperties = { height: m.button, fontSize: m.buttonFont };
  const icon: CSSProperties = { width: m.icon, height: m.icon };

  return (
    <header
      className={cn(
        "relative flex shrink-0 items-center justify-between rounded-2xl border border-white/25",
        "bg-black/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-md",
        !resizing && "transition-[height] duration-150 ease-out",
        className
      )}
      style={{ height: m.height, paddingLeft: m.padX, paddingRight: m.padX, gap: m.gap + 6 }}
    >
      <div className="flex min-w-0 items-center" style={{ gap: m.gap + 2 }}>
        <a
          href="/"
          className="convolve-btn-glow accent-ring shrink-0 rounded-lg ring-offset-2 ring-offset-black transition hover:opacity-90 focus-visible:outline-none"
          aria-label="Convolve home"
          onClick={(e) => {
            e.preventDefault();
            window.location.assign("/");
          }}
        >
          <ConvolveMark className="block" style={{ width: m.logo, height: m.logo }} title="Convolve" />
        </a>
        <h1
          className="truncate font-sans font-semibold tracking-tight text-white"
          style={{ fontSize: m.title, lineHeight: 1.2 }}
        >
          {title}
        </h1>
      </div>
      <div className="hidden shrink-0 items-center xl:flex" style={{ gap: m.gap }}>
        <ResumeTourControl variant="header" style={btn} />
        {assistance ? (
          <button
            type="button"
            data-explain-ui
            data-assistance-trigger
            aria-expanded={open}
            onClick={toggle}
            style={btn}
            className="convolve-btn-glow inline-flex items-center rounded-lg border border-white/25 bg-white/[0.04] px-3 font-sans font-semibold text-white transition hover:border-white/40 hover:bg-white/[0.08]"
          >
            {open ? "Close" : "Assistance"}
          </button>
        ) : null}
        <ExplainToggle style={{ height: m.button, fontSize: Math.max(11, m.buttonFont - 2) }} iconSize={m.icon - 2} />
        <NotificationCenter triggerStyle={btn} iconStyle={icon} />
        <AccountMenu density="header" triggerStyle={btn} />
        <Link
          to={EARN_HREF}
          title="Earn bonus credits: answer the feedback questionnaire or cite Convolve"
          style={btn}
          className="convolve-btn-glow hidden lg:inline-flex items-center gap-2 rounded-lg border border-white/25 bg-white/[0.04] px-3 font-sans font-semibold text-white transition hover:border-white/40 hover:bg-white/[0.08] sm:px-4"
        >
          <Gift style={icon} aria-hidden />
          Earn
        </Link>
        <Link
          to="/tools/deploy"
          title="Create a paper-trading bot from one of your models (simulated trades, no real orders)"
          style={btn}
          className="convolve-btn-glow hidden items-center gap-2 rounded-lg border border-white/25 bg-white/[0.04] px-4 md:inline-flex font-sans font-semibold text-white transition hover:border-white/40 hover:bg-white/[0.08] sm:px-5"
        >
          <Plus style={icon} strokeWidth={2.5} aria-hidden />
          Launch Bot
        </Link>
        <button
          ref={startResearchBtnRef}
          type="button"
          data-tour="start-research"
          onClick={() => setStartResearchOpen(true)}
          title="Start a guided or independent experiment, resume existing research, or open a standalone instrument"
          aria-label="Start Research"
          aria-haspopup="dialog"
          aria-expanded={startResearchOpen}
          style={btn}
          className="convolve-btn-glow accent-btn inline-flex items-center gap-2 rounded-lg px-3 font-sans font-semibold transition sm:px-4"
        >
          <FlaskConical style={icon} aria-hidden />
          <span className="hidden sm:inline">Start Research</span>
        </button>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 xl:hidden">
        <NotificationCenter compact />
        <button
          type="button"
          aria-label={tourPaused ? "Header actions (paused tour available)" : "Header actions"}
          aria-expanded={menu}
          onClick={() => setMenu(true)}
          className="relative inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/25 text-white"
        >
          <Menu className="h-5 w-5" aria-hidden />
          {tourPaused ? (
            <span
              className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#A6ECC8]"
              aria-hidden
            />
          ) : null}
        </button>
        <Sheet open={menu} onOpenChange={setMenu}>
          <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-2xl border-white/15 bg-[#0a0a0a] px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-14 text-white">
            <SheetTitle className="px-3 pb-2 text-[14px] font-semibold text-white">Actions</SheetTitle>
            <div className="flex flex-col gap-1">
              <ResumeTourControl variant="sheet" onAction={() => setMenu(false)} />
              {assistance ? (
                <button
                  type="button"
                  data-explain-ui
                  data-assistance-trigger
                  className="flex min-h-11 items-center rounded-xl px-3 text-left text-[15px] text-white"
                  onClick={() => {
                    setMenu(false);
                    toggle();
                  }}
                >
                  {open ? "Close assistance" : "Assistance"}
                </button>
              ) : null}
              <div className="px-1" data-explain-ui>
                <ExplainToggle className="min-h-11 w-full justify-start px-2 text-[15px]" iconSize={18} />
              </div>
              <div className="px-1 py-1">
                <AccountMenu
                  density="sheet"
                  side="top"
                  align="start"
                  triggerClassName="min-h-11 w-full justify-start gap-3 rounded-xl border-0 bg-transparent px-2 shadow-none"
                />
              </div>
              <Link to={EARN_HREF} className="flex min-h-11 items-center rounded-xl px-3 text-[15px]" onClick={() => setMenu(false)}>
                Earn
              </Link>
              <Link to="/tools/deploy" className="flex min-h-11 items-center rounded-xl px-3 text-[15px]" onClick={() => setMenu(false)}>
                Launch Bot
              </Link>
              <button
                type="button"
                className="flex min-h-11 items-center rounded-xl bg-[#FAFAFA] px-3 text-left text-[15px] font-semibold text-[#050505]"
                onClick={() => {
                  setMenu(false);
                  setStartResearchOpen(true);
                }}
              >
                Start Research
              </button>
            </div>
          </SheetContent>
        </Sheet>
      </div>
      <StartResearchDialog
        open={startResearchOpen}
        onOpenChange={setStartResearchOpen}
        returnFocusRef={startResearchBtnRef}
      />
      {wide ? (
        <ResizeHandle
          axis="y"
          label="Resize header"
          value={headerHeight}
          min={HEADER_HEIGHT.min}
          max={HEADER_HEIGHT.max}
          defaultValue={HEADER_HEIGHT.default}
          step={HEADER_HEIGHT.step}
          onChange={setHeaderHeight}
          onDragChange={setResizing}
        />
      ) : null}
    </header>
  );
}
