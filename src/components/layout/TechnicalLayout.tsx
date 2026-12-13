import type { ReactNode } from "react";
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useHeaderReveal } from "@/context/HeaderRevealContext";
import { DashboardSidebar } from "@/components/dashboard/DashboardSidebar";
import { DashboardTopBar } from "@/components/dashboard/DashboardTopBar";
import { MobileNav } from "@/components/dashboard/MobileNav";
import { getPipelineTitle } from "@/components/layout/pipelineTitle";
import { SITE_NAME } from "@/lib/seoRoutes";
import { BetaLimitsNote } from "@/features/beta/BetaUI";
import { AssistanceDrawer } from "@/features/assistance/AssistanceDrawer";
import { GuidedHeaderSlots, GuidedNextAction } from "@/features/workspace/guided";

type Props = {
  children: ReactNode;
  /** Dashboard grid manages its own padding; other tools use padded shell */
  variant?: "dashboard" | "scroll";
};

/**
 * Single-viewport technical shell: fixed below the header strip.
 * Tool pages (non-dashboard) scroll in the main column so all content stays reachable.
 * Dashboard uses variant="dashboard" and manages its own internal overflow.
 */
export function TechnicalLayout({ children, variant = "scroll" }: Props) {
  const { pathname } = useLocation();
  const { compactShellTopPx } = useHeaderReveal();
  const pipelineBarTitle = getPipelineTitle(pathname);
  const archive = pathname.startsWith("/archive");
  const toolPageScroll = variant !== "dashboard";
  const showHeader = !(variant === "dashboard" && archive);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    document.title = `${pipelineBarTitle} | ${SITE_NAME}`;
  }, [pipelineBarTitle]);

  return (
    <div
      className="fixed left-0 right-0 z-40 flex max-w-[100vw] flex-col overflow-hidden bg-black font-sans text-white transition-[top,height] duration-200 ease-out"
      style={{
        top: `calc(${compactShellTopPx}px + env(safe-area-inset-top))`,
        height: `calc(100dvh - ${compactShellTopPx}px - env(safe-area-inset-top))`,
      }}
    >
      <div className="flex min-h-0 min-w-0 flex-1 items-stretch gap-2.5 overflow-hidden px-1.5 pb-[calc(var(--cv-mobile-nav)+0.5rem+env(safe-area-inset-bottom))] pt-0 md:px-2.5 md:pb-2.5">
        <div className="hidden md:flex">
          <DashboardSidebar />
        </div>
        <MobileNav />
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {showHeader ? (
            <div className="shrink-0 pb-2 pt-0">
              <DashboardTopBar title={pipelineBarTitle} assistance={!archive} />
            </div>
          ) : null}
          {showHeader && !archive ? <AssistanceDrawer /> : null}
          {showHeader && !archive ? <GuidedHeaderSlots /> : null}
          <div
            data-scroll-pane
            className={`flex min-h-0 min-w-0 max-w-full flex-1 flex-col ${
              toolPageScroll ? "overflow-y-auto overflow-x-hidden" : "overflow-hidden"
            }`}
          >
            {variant === "dashboard" ? (
              archive ? children : <div className="flex h-full min-h-0 min-w-0 flex-col px-3 sm:px-5 md:px-8 lg:px-10">{children}</div>
            ) : (
              <div className="mx-auto w-full min-h-full min-w-0 max-w-[100rem] px-3 pb-6 pt-0 sm:px-5 md:px-8 lg:px-10 lg:pb-8">
                <BetaLimitsNote />
                {/* Content grows; this column scrolls. Do not use h-full/overflow-hidden traps here. */}
                <div className="min-w-0">{children}</div>
              </div>
            )}
          </div>
          {showHeader && !archive ? <GuidedNextAction /> : null}
        </div>
      </div>
    </div>
  );
}
