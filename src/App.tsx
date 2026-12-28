import { cn } from "@/lib/utils";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { PrivateSearchReset } from "@/session/PrivateSearchReset";
import { useSessionGeneration } from "@/session/useSession";
import { BrowserRouter, Routes, Route, useLocation, useParams, Navigate } from "react-router-dom";
import { lazy, Suspense, useEffect, useLayoutEffect } from "react";
import { useRunsStore } from "@/state/runsStore";
import { useCreditsStore } from "@/state/creditsStore";
import { HeaderRevealProvider, useHeaderReveal, isCompactHeaderPathname } from "@/context/HeaderRevealContext";
import { toCanonical } from "@/features/research/pilotRoutes";
import { ArchiveHomepage, ArchiveIndex, ArchiveLayout } from "@/features/research/ArchiveLayout";
import { AuthProvider } from "@/context/AuthContext";
import { AccentProvider } from "@/features/accent/AccentProvider";
import { ProtectedRoute, isProtectedAppPath } from "@/components/auth/ProtectedRoute";
import { AuthArrival } from "@/components/auth/AuthArrival";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import GlobalBackground from "@/components/AppBackground";
import TechBackground from "@/components/TechBackground";
import ActiveRunBanner from "@/components/ActiveRunBanner";
import Vision from "./pages/Vision";
import VisionHome2 from "./pages/VisionHome2";
import VisionHome3 from "./pages/VisionHome3";
import About2Page from "./features/marketing2/About2Page";
import Products2Page from "./features/marketing2/Products2Page";
import HomeV2Page from "./features/marketing2/v2/HomeV2Page";
import PrivacyPage from "./features/legal/PrivacyPage";
import TermsPage from "./features/legal/TermsPage";
import RiskDisclosurePage from "./features/legal/RiskDisclosurePage";
import SubscriptionTermsPage from "./features/legal/SubscriptionTermsPage";
import RefundPolicyPage from "./features/legal/RefundPolicyPage";
import CookiesPage from "./features/legal/CookiesPage";
import LegalNoticePage from "./features/legal/LegalNoticePage";
import { isLegalPath } from "./features/legal/paths";
import Contact from "./pages/Contact";
import NotFound from "./pages/NotFound";
import CreditGuardModal, { BillingBlockModal, RunConfirmModal } from "@/components/CreditGuardModal";
import { RunRefusedModal } from "@/features/beta/BetaUI";
import { RouteSeo } from "@/components/RouteSeo";
import { OnboardingHost } from "@/features/onboarding/OnboardingHost";
import { ExplainLayer } from "@/features/help/ExplainMode";
import HelpPage from "@/features/help/HelpPage";
import Login from "./pages/auth/Login";
import AuthCallback from "./pages/auth/AuthCallback";
import Signup from "./pages/auth/Signup";
import ForgotPassword from "./pages/auth/ForgotPassword";
import ResetPassword from "./pages/auth/ResetPassword";

import { ReferralClaimer } from "./features/rewards/ReferralClaimer";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { RouteErrorBoundary } from "@/features/reliability/ErrorBoundary";
import { inferInstrument, inferResearchId } from "@/features/reliability/diagnostics";
import { WorkspaceRouteFallback } from "@/components/skeleton/Skeleton";

// Signed-in workspace pages load on demand, so public pages do not download the research tools.
const Docs = lazy(() => import("./pages/Docs"));
const FirstModelLaunch = lazy(() => import("./pages/FirstModelLaunch"));
const RunLog = lazy(() => import("./pages/RunLog"));
const Account = lazy(() => import("./pages/Account"));
const LabelingOptimizerTechnical = lazy(() => import("./pages/products/LabelingOptimizerTechnical"));
const LabelingOptimizerRun = lazy(() => import("./pages/products/LabelingOptimizerRun"));
const LabelingOptimizerResults = lazy(() => import("./pages/products/LabelingOptimizerResults"));
const OptimizerPilotPage = lazy(() => import("./features/labeling/pilot/OptimizerPilotPages"));
const OptimizerPilotRunPage = lazy(() => import("./features/labeling/pilot/OptimizerPilotPages").then((m) => ({ default: m.OptimizerPilotRunPage })));
const OptimizerPilotResultsPage = lazy(() => import("./features/labeling/pilot/OptimizerPilotPages").then((m) => ({ default: m.OptimizerPilotResultsPage })));
const TrainerAdvancedVisuals = lazy(() => import("./pages/products/TrainerAdvancedVisuals"));
const Generator = lazy(() => import("./pages/Generator"));
const GeneratorResults = lazy(() => import("./pages/GeneratorResults"));
const GeneratorPilotPage = lazy(() => import("./features/generator/pilot/GeneratorPilotPage"));
const GeneratorPilotSessionPage = lazy(() => import("./features/generator/pilot/GeneratorPilotSession"));
const Trainer = lazy(() => import("./pages/Trainer"));
const TrainerPilotPage = lazy(() => import("./features/trainer/pilot/TrainerPilotPage"));
const TrainerPilotSessionPage = lazy(() => import("./features/trainer/pilot/TrainerPilotSessionPage"));
const AnalysisTechnical = lazy(() => import("./pages/AnalysisTechnical"));
const LabPage = lazy(() => import("./features/lab/LabPage"));
const AnalysisPilotPage = lazy(() => import("./features/lab/pilot/AnalysisPilotPage"));
const AnalysisPilotSessionPage = lazy(() => import("./features/lab/pilot/AnalysisPilotPage").then((m) => ({ default: m.AnalysisPilotSessionPage })));
const TrainingSessionPage = lazy(() => import("./features/trainer/TrainingSessionPage"));
const ImprovePage = lazy(() => import("./features/improve/ImprovePage"));
const ImprovePilotPage = lazy(() => import("./features/improve/pilot/ImprovePilotPage"));
const LegacyTrainerAnalysisRedirect = lazy(() =>
  import("./features/trainer/TrainingSessionPage").then((m) => ({ default: m.LegacyTrainerAnalysisRedirect })),
);
const Backtester = lazy(() => import("./pages/Backtester"));
const BacktesterResults = lazy(() => import("./pages/BacktesterResults"));
const BacktesterPilotPage = lazy(() => import("./features/backtest/pilot/BacktesterPilotPage"));
const BacktestPilotSessionPage = lazy(() => import("./features/backtest/pilot/BacktesterPilotPage").then((m) => ({ default: m.BacktestPilotSessionPage })));
const Deploy = lazy(() => import("./pages/tools/Deploy"));
const DeployPilotPage = lazy(() => import("./features/deploy/pilot/DeployPilotPage"));
const CommandCentrePage = lazy(() => import("./features/dashboard/pilot/CommandCentrePage"));
const FleetPilotPage = lazy(() => import("./features/deploy/pilot/FleetPilotPage"));
const FleetPilotOverview = lazy(() => import("./features/deploy/pilot/FleetPilotOverview").then((m) => ({ default: m.FleetPilotOverview })));
const FleetBotsView = lazy(() => import("./features/deploy/pilot/FleetPilotViews").then((m) => ({ default: m.FleetBotsView })));
const FleetTradesView = lazy(() => import("./features/deploy/pilot/FleetPilotViews").then((m) => ({ default: m.FleetTradesView })));
const FleetActivityView = lazy(() => import("./features/deploy/pilot/FleetPilotViews").then((m) => ({ default: m.FleetActivityView })));
const DeployBotPilotPage = lazy(() => import("./features/deploy/pilot/DeployBotPilotPage"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const DashboardDemo = lazy(() => import("./pages/DashboardDemo"));
const DashboardBotsDirectory = lazy(() => import("./pages/DashboardBotsDirectory"));
const DashboardPortfolio = lazy(() => import("./pages/DashboardPortfolio"));
const DashboardTradeHistory = lazy(() => import("./pages/DashboardTradeHistory"));
const DashboardCommunityRanking = lazy(() => import("./pages/DashboardCommunityRanking"));
const FeedbackPage = lazy(() => import("./features/feedback/FeedbackPage"));
const CitationReviewPage = lazy(() => import("./features/rewards/CitationReviewPage"));
const FeedbackReviewPage = lazy(() => import("./features/feedback/FeedbackReviewPage"));
const AdminPage = lazy(() => import("./features/admin/AdminPage"));
const EntryPreview = import.meta.env.DEV ? lazy(() => import("./features/entry/EntryPreview")) : null;
const LiveBotDetail = lazy(() => import("./pages/LiveBotDetail"));

function ScrollToTop() {
  const { pathname } = useLocation();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  return null;
}

function KeepHashRedirect({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={`${to}${search}${hash}`} replace />;
}

/** Older clients stored `/products/labeling-optimizer/runs/:id` (plural) which has no route. */
function LegacyLabelingOptimizerRunsRedirect() {
  const { runId } = useParams<{ runId: string }>();
  const { search, hash } = useLocation();
  if (!runId) return <Navigate to={`/tools/optimizer${search}${hash}`} replace />;
  return <Navigate to={`/tools/optimizer/run/${encodeURIComponent(runId)}${search}${hash}`} replace />;
}

function CompatRedirect() {
  const loc = useLocation();
  const here = `${loc.pathname}${loc.search}${loc.hash}`;
  const next = toCanonical(here);
  return <Navigate to={next === here ? "/dashboard" : next} replace />;
}

function PageWrapper({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const compact = isCompactHeaderPathname(pathname);
  const shell = (
    <div
      className={cn(
        "flex min-h-0 w-full flex-1 flex-col",
        compact ? "relative h-full min-h-0" : "animate-page-enter",
      )}
    >
      {children}
    </div>
  );
  if (isProtectedAppPath(pathname)) {
    return <ProtectedRoute>{shell}</ProtectedRoute>;
  }
  return shell;
}

function AppShell() {
  const { pathname, search } = useLocation();
  const { headerContentPushPx } = useHeaderReveal();
  const isMarketing2 =
    pathname === "/" ||
    pathname === "/archive/homepage" ||
    pathname === "/about" ||
    pathname === "/products" ||
    pathname === "/help" ||
    isLegalPath(pathname);
  const showFooter = !isCompactHeaderPathname(pathname) && !isMarketing2;
  const isHomeLanding =
    pathname === "/" ||
    pathname === "/vision" ||
    pathname === "/home3" ||
    isMarketing2;

  useEffect(() => {
    document.body.classList.toggle("marketing-interactive", isMarketing2 || isHomeLanding);
    return () => document.body.classList.remove("marketing-interactive");
  }, [isMarketing2, isHomeLanding]);

  /**
   * Arm the pre-paint BrandIntro cover on `/` before the lazy page mounts.
   * Mirrors index.html's sync check so SPA navigations cannot flash the homepage.
   * BrandIntro clears the class in useLayoutEffect when it takes over (or skips).
   */
  useLayoutEffect(() => {
    const PENDING = "brand-intro-pending";
    if (pathname !== "/") {
      document.documentElement.classList.remove(PENDING);
      return;
    }
    try {
      if (sessionStorage.getItem("convolve-v2-brand-intro-played") === "1") {
        document.documentElement.classList.remove(PENDING);
        return;
      }
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        document.documentElement.classList.remove(PENDING);
        return;
      }
      document.documentElement.classList.add(PENDING);
    } catch {
      /* ignore */
    }
  }, [pathname]);

  const onProtectedRoute = isProtectedAppPath(pathname);

  useEffect(() => {
    if (!onProtectedRoute) return;

    let interval: ReturnType<typeof setInterval> | null = null;
    let isActive = true;

    const reconcile = async () => {
      if (!isActive) return;
      await useRunsStore.getState().mergeRunsFromBackendList(200);
      await useRunsStore.getState().reconcileRunsWithBackend({ concurrency: 4 });
      await useCreditsStore.getState().refresh();
    };

    const startInterval = () => {
      if (interval) return;
      interval = setInterval(reconcile, 45000);
    };

    const stopInterval = () => {
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
    };

    reconcile();
    startInterval();

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopInterval();
      } else {
        reconcile();
        startInterval();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isActive = false;
      stopInterval();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [onProtectedRoute]);

  return (
    <div className="flex min-h-screen flex-col">
      {!isHomeLanding ?
        <>
          <GlobalBackground />
          <TechBackground />
        </>
      : null}
      <AuthArrival />
      <ScrollToTop />
      <Header />
      <ActiveRunBanner />
      <main
        className={cn(
          "flex min-h-0 flex-grow flex-col transition-[padding-top] duration-200 ease-out",
          (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) && "bg-[#050505] text-white",
          isHomeLanding && "bg-black",
          isCompactHeaderPathname(pathname) && "overflow-hidden"
        )}
          style={{
          /* Compact workspace uses fixed TechnicalLayout; main padding would stack and add a false gap.
             The homepage bleeds under the floating public nav so the hero field is continuous. */
          paddingTop: isCompactHeaderPathname(pathname) || pathname === "/" ? 0 : headerContentPushPx,
        }}
      >
        <Suspense
          fallback={
            onProtectedRoute ? (
              <WorkspaceRouteFallback />
            ) : (
              <div className="min-h-[60vh] flex-1 bg-[#050506]" aria-busy="true" role="status">
                <span className="sr-only">Loading page</span>
              </div>
            )
          }
        >
        <RouteErrorBoundary
          resetKey={`${pathname}${search}`}
          instrument={inferInstrument(pathname)}
          researchId={inferResearchId(pathname, search)}
        >
        <Routes>
          {/* Main pages */}
          <Route path="/" element={<PageWrapper><HomeV2Page /></PageWrapper>} />
          {EntryPreview ? <Route path="/dev/entry-preview" element={<PageWrapper><EntryPreview /></PageWrapper>} /> : null}
          <Route path="/homepage-v2" element={<KeepHashRedirect to="/" />} />
          <Route path="/archive/homepage" element={<PageWrapper><ArchiveHomepage /></PageWrapper>} />
          <Route path="/first-model/launch" element={<PageWrapper><FirstModelLaunch /></PageWrapper>} />
          <Route path="/vision" element={<PageWrapper><VisionHome2 /></PageWrapper>} />
          <Route path="/home2" element={<KeepHashRedirect to="/" />} />
          <Route path="/home3" element={<PageWrapper><VisionHome3 /></PageWrapper>} />
          <Route path="/founder" element={<Navigate to="/about" replace />} />
          <Route path="/about" element={<PageWrapper><About2Page /></PageWrapper>} />
          <Route path="/about2" element={<KeepHashRedirect to="/about" />} />
          <Route path="/pricing" element={<Navigate to="/products#pricing" replace />} />
          <Route path="/products2" element={<KeepHashRedirect to="/products" />} />
          <Route path="/contact" element={<PageWrapper><Contact /></PageWrapper>} />
          <Route path="/help" element={<PageWrapper><HelpPage /></PageWrapper>} />
          <Route path="/privacy" element={<PageWrapper><PrivacyPage /></PageWrapper>} />
          <Route path="/datenschutz" element={<Navigate to="/privacy" replace />} />
          <Route path="/terms" element={<PageWrapper><TermsPage /></PageWrapper>} />
          <Route path="/subscription-terms" element={<PageWrapper><SubscriptionTermsPage /></PageWrapper>} />
          <Route path="/refunds" element={<PageWrapper><RefundPolicyPage /></PageWrapper>} />
          <Route path="/risk-disclosure" element={<PageWrapper><RiskDisclosurePage /></PageWrapper>} />
          <Route path="/cookies" element={<PageWrapper><CookiesPage /></PageWrapper>} />
          <Route path="/legal" element={<PageWrapper><LegalNoticePage /></PageWrapper>} />
          <Route path="/impressum" element={<Navigate to="/legal" replace />} />
          <Route path="/docs" element={<PageWrapper><Docs /></PageWrapper>} />
          <Route path="/login" element={<PageWrapper><Login /></PageWrapper>} />
          <Route path="/auth/callback" element={<PageWrapper><AuthCallback /></PageWrapper>} />
          <Route path="/signup" element={<PageWrapper><Signup /></PageWrapper>} />
          <Route path="/forgot-password" element={<PageWrapper><ForgotPassword /></PageWrapper>} />
          <Route path="/reset-password" element={<PageWrapper><ResetPassword /></PageWrapper>} />

          {/* Product hub (marketing) + legacy /product/* URLs → technical tools */}
          <Route path="/products" element={<PageWrapper><Products2Page /></PageWrapper>} />
          <Route path="/products/train-bot" element={<Navigate to="/tools/trainer" replace />} />
          <Route path="/products/backtest" element={<Navigate to="/tools/backtester" replace />} />
          <Route path="/products/generate-data" element={<Navigate to="/tools/generator" replace />} />
          <Route
            path="/products/optimize-labeling"
            element={<CompatRedirect />}
          />
          <Route path="/products/live-bots" element={<CompatRedirect />} />
          {/* Legacy plural /runs/ 404'd — rewrite to singular /run/ */}
          <Route path="/products/labeling-optimizer/runs/:runId" element={<LegacyLabelingOptimizerRunsRedirect />} />
          <Route path="/tools/trainer/runs/:runId/analysis" element={<LegacyTrainerAnalysisRedirect />} />
          <Route path="/tools/search-hub" element={<CompatRedirect />} />
          <Route path="/credits" element={<Navigate to="/account?tab=usage" replace />} />

          {/* Stable workspace chrome (sidebar stays mounted across tool hops) */}
          <Route
            element={
              <PageWrapper>
                <WorkspaceShell />
              </PageWrapper>
            }
          >
            <Route path="/tools/optimizer" element={<OptimizerPilotPage />} />
            <Route path="/tools/optimizer/run/:runId" element={<OptimizerPilotRunPage />} />
            <Route path="/tools/optimizer/results/:runId" element={<OptimizerPilotResultsPage />} />
            <Route path="/tools/optimizer/pilot" element={<CompatRedirect />} />
            <Route path="/tools/optimizer/pilot/run/:runId" element={<CompatRedirect />} />
            <Route path="/tools/optimizer/pilot/results/:runId" element={<CompatRedirect />} />
            <Route path="/products/labeling-optimizer/technical" element={<CompatRedirect />} />
            <Route path="/products/labeling-optimizer/run/:runId" element={<CompatRedirect />} />
            <Route path="/products/labeling-optimizer/results/:runId" element={<CompatRedirect />} />
            <Route path="/products/trainer/analysis/:runId/:analysisId" element={<TrainerAdvancedVisuals />} />
            <Route path="/tools/generator" element={<GeneratorPilotPage />} />
            <Route path="/tools/generator/runs/:runId" element={<GeneratorPilotSessionPage />} />
            <Route path="/tools/generator/pilot" element={<CompatRedirect />} />
            <Route path="/tools/generator/pilot/runs/:runId" element={<CompatRedirect />} />
            <Route path="/tools/trainer" element={<TrainerPilotPage />} />
            <Route path="/tools/trainer/runs/:runId" element={<TrainerPilotSessionPage />} />
            <Route path="/tools/trainer/pilot" element={<CompatRedirect />} />
            <Route path="/tools/trainer/pilot/runs/:runId" element={<CompatRedirect />} />
            <Route path="/tools/improve" element={<ImprovePilotPage />} />
            <Route path="/tools/improve/pilot" element={<CompatRedirect />} />
            <Route path="/tools/analysis" element={<AnalysisPilotPage />} />
            <Route path="/tools/analysis/runs/:sessionId" element={<AnalysisPilotSessionPage />} />
            <Route path="/tools/analysis/pilot" element={<CompatRedirect />} />
            <Route path="/tools/analysis/pilot/runs/:sessionId" element={<CompatRedirect />} />
            <Route path="/tools/analysis/legacy" element={<Navigate to="/archive/tools/analysis/legacy" replace />} />
            <Route path="/tools/backtester" element={<BacktesterPilotPage />} />
            <Route path="/tools/backtester/runs/:runId" element={<BacktestPilotSessionPage />} />
            <Route path="/tools/backtester/pilot" element={<CompatRedirect />} />
            <Route path="/tools/backtester/pilot/runs/:runId" element={<CompatRedirect />} />
            <Route path="/tools/run-log" element={<RunLog pilot />} />
            <Route path="/tools/run-log/:toolFamily" element={<RunLog pilot />} />
            <Route path="/tools/run-log/pilot" element={<CompatRedirect />} />
            <Route path="/tools/run-log/pilot/:toolFamily" element={<CompatRedirect />} />
            <Route path="/tools/deploy/fleet" element={<FleetPilotPage />}>
              <Route index element={<FleetPilotOverview />} />
              <Route path="bots" element={<FleetBotsView />} />
              <Route path="trades" element={<FleetTradesView />} />
              <Route path="activity" element={<FleetActivityView />} />
            </Route>
            <Route path="/tools/deploy/bots/:botId" element={<DeployBotPilotPage />} />
            <Route path="/tools/deploy/bot/:botId" element={<CompatRedirect />} />
            <Route path="/tools/deploy" element={<DeployPilotPage />} />
            <Route path="/tools/deploy/pilot/fleet/*" element={<CompatRedirect />} />
            <Route path="/tools/deploy/pilot/fleet" element={<CompatRedirect />} />
            <Route path="/tools/deploy/pilot/bots/:botId" element={<CompatRedirect />} />
            <Route path="/tools/deploy/pilot" element={<CompatRedirect />} />
            <Route path="/dashboard" element={<CommandCentrePage />} />
            <Route path="/dashboard/pilot" element={<CompatRedirect />} />
            <Route path="/dashboard/bots" element={<CompatRedirect />} />
            <Route path="/dashboard/bots/:botId" element={<CompatRedirect />} />
            <Route path="/dashboard/trade-history" element={<CompatRedirect />} />
            <Route path="/dashboard/demo" element={<Navigate to="/archive/dashboard/demo" replace />} />
            <Route path="/dashboard/portfolio" element={<DashboardPortfolio />} />
            <Route path="/dashboard/feedback" element={<FeedbackPage />} />
            <Route path="/dashboard/admin/citations" element={<CitationReviewPage />} />
            <Route path="/dashboard/admin" element={<AdminPage />} />
            <Route path="/dashboard/admin/feedback" element={<FeedbackReviewPage />} />
            <Route path="/dashboard/community-ranking" element={<DashboardCommunityRanking />} />
            <Route path="/account" element={<Account />} />
            <Route path="/archive" element={<ArchiveLayout />}>
              <Route index element={<ArchiveIndex />} />
              <Route path="dashboard" element={<Dashboard />} />
              <Route path="dashboard/demo" element={<DashboardDemo />} />
              <Route path="dashboard/bots" element={<DashboardBotsDirectory />} />
              <Route path="dashboard/trade-history" element={<DashboardTradeHistory />} />
              <Route path="dashboard/bots/:botId" element={<LiveBotDetail />} />
              <Route path="tools/generator" element={<Generator />} />
              <Route path="tools/generator/runs/:runId" element={<GeneratorResults />} />
              <Route path="tools/trainer" element={<Trainer />} />
              <Route path="tools/trainer/runs/:runId" element={<TrainingSessionPage />} />
              <Route path="tools/analysis" element={<LabPage />} />
              <Route path="tools/analysis/legacy" element={<AnalysisTechnical />} />
              <Route path="tools/backtester" element={<Backtester />} />
              <Route path="tools/backtester/runs/:runId" element={<BacktesterResults />} />
              <Route path="tools/improve" element={<ImprovePage />} />
              <Route path="tools/run-log" element={<RunLog />} />
              <Route path="tools/run-log/:toolFamily" element={<RunLog />} />
              <Route path="tools/deploy" element={<Deploy />} />
              <Route path="products/labeling-optimizer/technical" element={<LabelingOptimizerTechnical />} />
              <Route path="products/labeling-optimizer/run/:runId" element={<LabelingOptimizerRun />} />
              <Route path="products/labeling-optimizer/results/:runId" element={<LabelingOptimizerResults />} />
              <Route path="products/trainer/analysis/:runId/:analysisId" element={<TrainerAdvancedVisuals />} />
            </Route>
          </Route>

          {/* Fallback */}
          <Route path="*" element={<PageWrapper><NotFound /></PageWrapper>} />
        </Routes>
        </RouteErrorBoundary>
        </Suspense>
      </main>
      {showFooter ? <Footer /> : null}
      <CreditGuardModal />
      <RunConfirmModal />
      <BillingBlockModal />
      <RunRefusedModal />
      <RouteSeo />
      <ReferralClaimer />
      <OnboardingHost active={isProtectedAppPath(pathname)} />
      <ExplainLayer />
    </div>
  );
}

function SessionShell() {
  const generation = useSessionGeneration();
  return (
    <>
      <PrivateSearchReset />
      <AppShell key={generation} />
    </>
  );
}

const AppRoutes = () => (
  <HeaderRevealProvider>
    <AuthProvider>
      <AccentProvider>
        <SessionShell />
      </AccentProvider>
    </AuthProvider>
  </HeaderRevealProvider>
);

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
