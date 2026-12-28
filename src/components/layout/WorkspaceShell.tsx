import { useEffect } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { TechnicalLayout } from "@/components/layout/TechnicalLayout";
import { PageTransition } from "@/components/layout/PageTransition";
import { WorkflowProvider } from "@/features/workflow/provider";
import { EntryWelcomeGate } from "@/features/entry/EntryWelcome";
import { RouteErrorBoundary } from "@/features/reliability/ErrorBoundary";
import { inferInstrument, inferResearchId } from "@/features/reliability/diagnostics";

/** Warm the canonical workspace chunks during idle time so instrument navigation stays seamless. */
function PrefetchWorkspaceChunks() {
  useEffect(() => {
    const ric = window.requestIdleCallback?.bind(window);
    const cancelRic = window.cancelIdleCallback?.bind(window);
    const run = () => {
      // Prefer settled over all-or-nothing: one failed chunk must not reject the batch.
      void Promise.allSettled([
        import("@/features/dashboard/pilot/CommandCentrePage"),
        import("@/features/generator/pilot/GeneratorPilotPage"),
        import("@/features/trainer/pilot/TrainerPilotPage"),
        import("@/features/lab/pilot/AnalysisPilotPage"),
        import("@/features/backtest/pilot/BacktesterPilotPage"),
        import("@/features/improve/pilot/ImprovePilotPage"),
        import("@/features/deploy/pilot/DeployPilotPage"),
        import("@/pages/RunLog"),
        import("@/pages/Account"),
      ]);
    };
    if (ric && cancelRic) {
      const id = ric(() => run());
      return () => cancelRic(id);
    }
    const t = window.setTimeout(run, 150);
    return () => window.clearTimeout(t);
  }, []);
  return null;
}

/** Stable workspace chrome (sidebar + top bar) with fading page content. */
export function WorkspaceShell() {
  const { pathname, search } = useLocation();
  const variant = pathname === "/account" || pathname.startsWith("/dashboard") || pathname.startsWith("/archive/dashboard") || pathname.startsWith("/tools/deploy/fleet") || pathname === "/tools/run-log" || pathname === "/tools/run-log/" ? "dashboard" : "scroll";
  return (
    <WorkflowProvider>
      <EntryWelcomeGate />
      <TechnicalLayout variant={variant}>
        <PrefetchWorkspaceChunks />
        <PageTransition>
          <RouteErrorBoundary
            resetKey={`${pathname}${search}`}
            instrument={inferInstrument(pathname)}
            researchId={inferResearchId(pathname, search)}
          >
            <Outlet />
          </RouteErrorBoundary>
        </PageTransition>
      </TechnicalLayout>
    </WorkflowProvider>
  );
}
