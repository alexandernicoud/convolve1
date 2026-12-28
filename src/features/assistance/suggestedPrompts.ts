/**
 * Static, zero-cost context-aware suggested questions per workspace tool (Section 7).
 * Never triggers a paid LLM request when the Assistant drawer opens.
 */

export interface SuggestedPrompt {
  id: string;
  text: string;
}

const BY_TOOL: Record<string, SuggestedPrompt[]> = {
  generator: [
    { id: "gen-config", text: "Is my dataset configuration appropriate?" },
    { id: "gen-labels", text: "Explain my labelling parameters." },
    { id: "gen-imbalance", text: "Why are my classes imbalanced?" },
  ],
  trainer: [
    { id: "trn-results", text: "Explain my training results." },
    { id: "trn-overfit", text: "Is my model overfitting?" },
    { id: "trn-metric", text: "Which evaluation metric should I use?" },
  ],
  analysis: [
    { id: "ana-gradcam", text: "What does this Grad-CAM visualisation show?" },
    { id: "ana-learning", text: "What might the model be learning?" },
  ],
  backtester: [
    { id: "bt-benchmark", text: "Why is my strategy below its benchmark?" },
    { id: "bt-drawdown", text: "Explain my drawdown." },
    { id: "bt-exposure", text: "What could explain the low trading exposure?" },
  ],
  improve: [
    { id: "imp-diff", text: "What changed between these models?" },
    { id: "imp-better", text: "Is the improved model actually better?" },
  ],
  deploy: [
    { id: "dep-ready", text: "Is my model ready for paper trading?" },
    { id: "dep-exec", text: "Explain these execution settings." },
    { id: "dep-blockers", text: "Why can't I deploy this model?" },
  ],
  fleet: [
    { id: "flt-summary", text: "Summarise my Fleet performance." },
    { id: "flt-attention", text: "Which bots require attention?" },
  ],
  bot_monitor: [
    { id: "bot-status", text: "Summarise this bot's operational state." },
    { id: "bot-pnl", text: "Explain this bot's realised and unrealised P&L." },
  ],
  labeling: [
    { id: "opt-method", text: "How does Labeling Optimizer score parameter pairs?" },
    { id: "opt-limits", text: "What are the limitations of the current optimizer?" },
  ],
  overview: [
    { id: "ovr-start", text: "How do I create and validate a model in Convolve?" },
    { id: "ovr-eval", text: "What is the difference between validation, independent test, and backtesting?" },
  ],
  search_hub: [
    { id: "hub-org", text: "How do experiments and favorites relate to scientific compatibility?" },
    { id: "hub-lineage", text: "How do I trace a model back to its training dataset?" },
  ],
};

export function inferToolFromPath(pathname: string, contextTool?: string | null): string {
  const path = pathname.toLowerCase();
  if (path.startsWith("/fleet/") && path.split("/").filter(Boolean).length >= 2) return "bot_monitor";
  if (path.startsWith("/fleet")) return "fleet";
  if (path.startsWith("/deploy")) return "deploy";
  if (path.startsWith("/backtester")) return "backtester";
  if (path.startsWith("/trainer")) return "trainer";
  if (path.startsWith("/generator")) return "generator";
  if (path.startsWith("/analysis")) return "analysis";
  if (path.startsWith("/improve")) return "improve";
  if (path.startsWith("/labeling-optimizer")) return "labeling";
  if (path.startsWith("/search-hub")) return "search_hub";
  if (path.startsWith("/dashboard") || path.startsWith("/overview")) return "overview";
  if (contextTool && BY_TOOL[contextTool]) return contextTool;
  return "overview";
}

export function getSuggestedPrompts(pathname: string, contextTool?: string | null): SuggestedPrompt[] {
  const key = inferToolFromPath(pathname, contextTool);
  return BY_TOOL[key] ?? BY_TOOL.overview;
}

export function toolDisplayLabel(toolKey: string): string {
  const map: Record<string, string> = {
    generator: "Generator",
    trainer: "Trainer",
    analysis: "Analysis",
    backtester: "Backtester",
    improve: "Improve",
    deploy: "Deploy",
    fleet: "Fleet",
    bot_monitor: "Bot Monitor",
    labeling: "Labeling Optimizer",
    overview: "Overview",
    search_hub: "Search Hub",
    review: "Research",
  };
  return map[toolKey] ?? "Workspace";
}
