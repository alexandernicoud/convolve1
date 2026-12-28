/**
 * UX-13 — Interactive guided tour steps.
 *
 * Step ids match ONBOARDING_STEPS in backend/app/services/account.py so existing
 * accounts keep their persisted step index without resetting onboarding status.
 *
 * Workflow alignment:
 * - Ordinary research pipeline: Experiment → Generate → Train → Evaluate (Analysis & Backtest) → Improve.
 * - Guided Experiments track persistent scientific progress separately from this onboarding tour.
 * - Labeling Optimizer is an optional standalone instrument (not a mandatory step).
 * - The tour NEVER presses a computation run button or charges credits automatically.
 */

export type TourInteractionKind =
  | "symbol_selected"
  | "text_input"
  | "select_or_toggle"
  | "picker_or_select";

export type TourSpot = {
  /** Stable identifier for persisted completed/skipped tracking. */
  id: string;
  target: string;
  title: string;
  body: string;
  /** Distinguish informational steps from genuine interactive steps. */
  mode?: "info" | "interactive";
  /** Short task prompt displayed on interactive steps. */
  actionPrompt?: string;
  /** Verifier type used to detect real user completion (never a bare click on a container). */
  interactionKind?: TourInteractionKind;
  /** Shown instead of the highlight when the target is not currently on the page. */
  fallback?: string;
};

export type TourStep = {
  id: "experiments" | "generate" | "train" | "analyze" | "backtest" | "improve" | "deploy" | "monitor";
  label: string;
  /** Page name for the "Open …" button and Resume hint. */
  page: string;
  route: string;
  /** Sidebar item for this step. */
  nav: TourSpot;
  spots: TourSpot[];
  /** Real example shown on the navigation card (Analyze uses a real Grad-CAM map). */
  example?: "gradcam";
};

export const TOUR_STEPS: TourStep[] = [
  {
    id: "experiments",
    label: "Experiments",
    page: "Experiments",
    route: "/tools/run-log?tab=experiments",
    nav: {
      id: "experiments:nav",
      target: '[data-tour="nav-review"]',
      title: "1 · Start from Experiment Laboratories",
      body: "Search Hub is where all your research is organised. Each Experiment Laboratory groups datasets, models, analyses, and backtests toward one scientific question without duplicating files.",
      mode: "info",
    },
    spots: [
      {
        id: "experiments:entry",
        target: '[data-tour="start-research"]',
        title: "Start or resume research cleanly",
        body: "Use Start Research from anywhere to start a new Guided or Independent experiment, resume an existing experiment, or intentionally open a standalone instrument. Clicking it never creates an experiment or runs a job automatically.",
        mode: "info",
        fallback: "Use Start Research in the top header (or Actions menu on compact screens) to create a Guided or Independent experiment, continue existing work, or open a standalone instrument.",
      },
      {
        id: "experiments:create",
        target: '[data-tour="experiments-header"]',
        title: "Guided vs. Independent research",
        body: "Guided research gives you a structured plan with evidence-based progress and recommended next actions. Independent research gives you a flexible workspace whose organisation and progression you control directly.",
        mode: "info",
      },
      {
        id: "experiments:workspaces",
        target: '[data-tour="experiments-workspaces"]',
        title: "How instruments connect to an experiment",
        body: "When you launch Generator, Trainer, Analysis, Backtester, or Improve from inside an experiment, results stay linked automatically. Labeling Optimizer remains optional outside the standard workflow.",
        mode: "info",
      },
    ],
  },
  {
    id: "generate",
    label: "Generate",
    page: "Generator",
    route: "/tools/generator",
    nav: {
      id: "generate:nav",
      target: '[data-tour="nav-generate"]',
      title: "2 · Generate a labelled dataset",
      body: "Once inside an experiment (or standalone), Generator renders historical price windows as candlestick charts and labels each window by what happened next. Labeling Optimizer remains optional.",
      mode: "info",
    },
    spots: [
      {
        id: "generate:assets",
        target: '[data-tour="gen-assets"]',
        title: "Search & select a financial asset",
        body: "Search by company name or ticker. Each symbol contributes charts for both labels. Click directly inside the search box to try it.",
        mode: "interactive",
        actionPrompt: "Search and add at least one ticker (for example NVDA or AAPL).",
        interactionKind: "symbol_selected",
      },
      {
        id: "generate:name",
        target: '[data-tour="gen-name"]',
        title: "Name your dataset",
        body: "Give your dataset a clear research name so you can identify it across Trainer, Analysis, Backtester, and Experiment folders.",
        mode: "interactive",
        actionPrompt: "Type or edit the dataset name directly in the highlighted input.",
        interactionKind: "text_input",
      },
      {
        id: "generate:timeframe",
        target: '[data-tour="gen-timeframe"]',
        title: "Choose chart timeframe",
        body: "Daily, weekly, or monthly candles. Keep timeframe consistent across training, backtesting, and paper deployment.",
        mode: "interactive",
        actionPrompt: "Open the Timeframe dropdown and try selecting a timeframe.",
        interactionKind: "select_or_toggle",
      },
      {
        id: "generate:preview",
        target: '[data-tour="gen-preview"]',
        title: "Natural vs. planned label distribution",
        body: "Before spending credits, inspect the natural Label 1 frequency from historical market data separately from the planned balanced dataset output.",
        mode: "info",
        fallback: "Once a symbol is selected, Dataset Preview separates the natural market Label 1 rate from the planned balanced output.",
      },
      {
        id: "generate:run",
        target: '[data-tour="gen-run"]',
        title: "Review before generating",
        body: "Review Dataset checks all fields and shows the server-calculated credit cost. Nothing runs until you explicitly confirm — the tour never starts a computation.",
        mode: "info",
      },
    ],
  },
  {
    id: "train",
    label: "Train",
    page: "Trainer",
    route: "/tools/trainer",
    nav: {
      id: "train:nav",
      target: '[data-tour="nav-train"]',
      title: "3 · Train a visual AI model",
      body: "Train a convolutional neural network on your chart dataset. Open Trainer to browse your library and configure training.",
      mode: "info",
    },
    spots: [
      {
        id: "train:dataset",
        target: '[data-tour="train-dataset"]',
        title: "Browse the research library",
        body: "Use the shared research picker to browse datasets across All, Favorites, and Experiment folders without copying files.",
        mode: "interactive",
        actionPrompt: "Open the dataset picker or review the selected dataset.",
        interactionKind: "picker_or_select",
      },
      {
        id: "train:config",
        target: '[data-tour="train-config"]',
        title: "Training methodology & standard settings",
        body: "Configure epochs, batch size, image size, and validation split. Chronological validation and purging protect against look-ahead leakage.",
        mode: "info",
      },
      {
        id: "train:run",
        target: '[data-tour="train-run"]',
        title: "Review & credit confirmation",
        body: "Review shows exact training/validation split counts and credit cost. Training starts only when you confirm yourself.",
        mode: "info",
      },
    ],
  },
  {
    id: "analyze",
    label: "Analyze",
    page: "Analysis",
    route: "/tools/analysis",
    example: "gradcam",
    nav: {
      id: "analyze:nav",
      target: '[data-tour="nav-analyze"]',
      title: "4 · Inspect model behavior",
      body: "Analysis uses Grad-CAM, sensitivity, and representation tools to inspect what visual regions drive model predictions.",
      mode: "info",
    },
    spots: [
      {
        id: "analyze:select",
        target: '[data-tour="lab-select"]',
        title: "Select a model & evaluation context",
        body: "Open the shared picker to choose a trained model. Prefer validation or held-out charts when judging attention.",
        mode: "interactive",
        actionPrompt: "Open the model selector to inspect available models in your library.",
        interactionKind: "picker_or_select",
      },
      {
        id: "analyze:modules",
        target: '[data-tour="lab-modules"]',
        title: "Attention vs. trading edge",
        body: "Visual explanations show how the model reads a chart, not whether it is profitable. Confirm trading performance with an independent backtest.",
        mode: "info",
        fallback: "Once a model and dataset are selected, inspect single charts or multi-image experiments before moving to Backtester.",
      },
    ],
  },
  {
    id: "backtest",
    label: "Backtest",
    page: "Backtester",
    route: "/tools/backtester",
    nav: {
      id: "backtest:nav",
      target: '[data-tour="nav-backtest"]',
      title: "5 · Backtest on independent data",
      body: "Evaluate historical trading performance, position policy, costs, and the Signals prediction timeline on an unseen test period.",
      mode: "info",
    },
    spots: [
      {
        id: "backtest:source",
        target: '[data-tour="bt-source"]',
        title: "Select model & independent test set",
        body: "Pick a trained model and a compatible test dataset from dates after training. Compatibility checks prevent mismatched timeframes or symbols.",
        mode: "interactive",
        actionPrompt: "Open the model or test dataset picker to inspect compatible research.",
        interactionKind: "picker_or_select",
      },
      {
        id: "backtest:threshold",
        target: '[data-tour="bt-threshold"]',
        title: "Threshold & position policy",
        body: "Prefer validation-locked thresholds over tuning on the test period. Configure single vs. multiple positions per asset cleanly.",
        mode: "info",
        fallback: "Configure the prediction threshold, position policy, and realistic commission/slippage before running.",
      },
      {
        id: "backtest:run",
        target: '[data-tour="bt-run"]',
        title: "Run, Signals timeline & baselines",
        body: "Completed backtests include honest baselines and a Signals tab comparing rolling precision against the local Label 1 base rate. Nothing runs until you confirm.",
        mode: "info",
      },
    ],
  },
  {
    id: "improve",
    label: "Improve",
    page: "Improve",
    route: "/tools/improve",
    nav: {
      id: "improve:nav",
      target: '[data-tour="nav-improve"]',
      title: "6 · Improve with controlled iterations",
      body: "Test one hypothesis at a time against a fixed parent model with seed replicates to separate real gains from random noise.",
      mode: "info",
    },
    spots: [
      {
        id: "improve:anchor",
        target: '[data-help="improve-anchor"]',
        title: "Keep parent & improved models distinct",
        body: "Every variant is judged against the fixed anchor on the same split. Improved iterations are saved as distinct models so prior history stays intact.",
        mode: "info",
        fallback: "Select a trained model in Improve to compare controlled variants against a fixed baseline.",
      },
    ],
  },
  {
    id: "deploy",
    label: "Deploy",
    page: "Deploy",
    route: "/tools/deploy",
    nav: {
      id: "deploy:nav",
      target: '[data-tour="nav-deploy"]',
      title: "7 · Paper deployment (optional)",
      body: "Once a model holds up under independent evaluation, you can configure a scheduled paper-trading bot. No brokerage connection and no real orders.",
      mode: "info",
    },
    spots: [
      {
        id: "deploy:model",
        target: '[data-tour="deploy-model"]',
        title: "Match tested settings",
        body: "Select an evaluated model and align symbol, timeframe, horizon, and costs with your backtest. Paper bots never launch automatically.",
        mode: "info",
      },
      {
        id: "deploy:run",
        target: '[data-tour="deploy-run"]',
        title: "Review before creating a bot",
        body: "Confirm all simulated parameters explicitly before creating a paper bot.",
        mode: "info",
      },
    ],
  },
  {
    id: "monitor",
    label: "Library & Overview",
    page: "Overview",
    route: "/dashboard",
    nav: {
      id: "monitor:nav",
      target: '[data-tour="nav-monitor"]',
      title: "8 · Overview & research library",
      body: "Overview summarises active experiments, recent research, and paper fleet activity. Return to Search Hub anytime to compare models or continue an experiment.",
      mode: "info",
    },
    spots: [
      {
        id: "monitor:review",
        target: '[data-tour="nav-review"]',
        title: "Revisit experiments & artifacts",
        body: "Use Search Hub to browse experiments, favorites, datasets, models, and runs across your entire research history.",
        mode: "info",
      },
    ],
  },
];

export function matchesStepRoute(pathname: string, search: string, route: string): boolean {
  const [routePath, routeQuery] = route.split("?");
  if (pathname !== routePath && !pathname.startsWith(`${routePath}/`)) return false;
  if (!routeQuery) return true;
  const expected = new URLSearchParams(routeQuery);
  const actual = new URLSearchParams(search);
  for (const [key, val] of expected.entries()) {
    if (actual.get(key) !== val) return false;
  }
  return true;
}

export function stepIndexForPath(pathname: string): number {
  return TOUR_STEPS.findIndex((s) => {
    const routePath = s.route.split("?")[0];
    return pathname === routePath || pathname.startsWith(`${routePath}/`);
  });
}
