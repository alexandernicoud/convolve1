/** Title shown in the pipeline top bar (matches Dashboard “Overview” strip). */
export function getPipelineTitle(pathname: string): string {
  const archive = pathname.startsWith("/archive");
  const path = archive ? pathname.slice("/archive".length) || "/" : pathname;
  if (!archive && path.startsWith("/tools/deploy/fleet")) return "Fleet";
  if (path === "/dashboard" || path === "/tools/deploy/fleet") return "Overview";
  if (path.startsWith("/tools/deploy/fleet")) return "Fleet";
  if (path.startsWith("/tools/deploy/bots/") || path.startsWith("/tools/deploy/bot/")) return "Bot Monitor";
  if (path.startsWith("/tools/optimizer")) return "Labeling optimizer";
  if (path === "/dashboard/portfolio") return "My Portfolio";
  if (path === "/dashboard/trade-history") return "Trade history";
  if (path === "/dashboard/community-ranking") return "Community ranking";
  if (path === "/dashboard/feedback") return "Feedback";
  if (path === "/dashboard/admin/feedback") return "Questionnaire answers";
  if (path === "/dashboard/admin/citations") return "Citation reviews";
  if (path === "/dashboard/admin") return "Admin console";
  if (path === "/dashboard/bots") return "All bots";
  if (path.startsWith("/tools/generator")) return "Generator";
  if (path.startsWith("/tools/analysis")) return "Analysis";
  if (path.startsWith("/tools/trainer")) return "Trainer";
  if (path.startsWith("/tools/backtester")) return "Backtester";
  if (path === "/account") return "Account";
  if (path.startsWith("/tools/deploy")) return "Deploy";
  if (path.startsWith("/tools/improve")) return "Improve model";
  if (path === "/tools/run-log" || path === "/tools/run-log/") return "Search Hub";
  if (path.startsWith("/tools/run-log")) return "Run history";
  if (path.startsWith("/products/labeling-optimizer")) return "Labeling optimizer";
  if (path.startsWith("/products/trainer/analysis")) return "Analysis";
  return "Workspace";
}
