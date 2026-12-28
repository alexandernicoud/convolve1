import { useMemo } from "react";
import { useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceContext, AssistanceFinding, AssistanceRecommendation, AssistanceTopic } from "@/features/assistance/types";
import type { Finding, V2Summary } from "../api";
import { findingActionLink } from "../findingActions";

const TOPICS: AssistanceTopic[] = [
  {
    id: "strategy",
    title: "What the simulation does",
    body: "A backtest turns the model's scores into simulated trades on the selected chart folder, using the threshold, sizing, costs and exit rule shown in the form.",
    use: "v2 enters at the next bar's open and exits on the dataset's stored bars. Take-profit and stop-loss then come from that folder's label definition, not from the model's training form.",
  },
  {
    id: "threshold",
    title: "Threshold",
    body: "Validation selection chooses the threshold on the model's recorded validation split and locks it before the test folder is scored. A fixed value is labelled exploratory.",
  },
  {
    id: "period",
    title: "Evaluation period",
    body: "The backtest period is the selected folder. The training metadata period, when recorded, is a separate span. A gap between them is not proof the test was unused while the model or strategy was chosen.",
  },
  {
    id: "metrics",
    title: "Performance and risk",
    body: "Return, drawdown, Sharpe, Sortino, exposure and trade statistics are the figures the run recorded. Sharpe and Sortino use the run's own annualisation note. Drawdown is the peak-to-trough path of marked equity.",
    misconception: "A profitable historical path is not a forecast and not a recommendation to deploy capital.",
  },
  {
    id: "benchmark",
    title: "Benchmarks",
    body: "The engine records the benchmarks it can build, such as a buy-and-hold and an exposure-matched mix. There is no separate benchmark control on this form. Each series starts from the same capital on the first entry day.",
    misconception: "Subtracting two returns gives a percentage-point difference. It is not a risk-adjusted edge.",
  },
  {
    id: "costs",
    title: "Costs and fills",
    body: "Commission and slippage are the assumptions in the request, applied per side. Entry and exit fills, fees and net return on each trade are in the trade record. A simulated fill is not evidence of live execution quality.",
  },
  {
    id: "trades",
    title: "Trades",
    body: "Each executed trade keeps its instrument, timestamps, entry and exit prices, take-profit and stop, exit reason, fees and net return. Win rate follows the recorded outcome rule, including any break-even distinction the result already makes.",
  },
];

const SEVERITY: Record<Finding["severity"], AssistanceFinding["severity"]> = {
  negative: "problem",
  caution: "warning",
  neutral: "info",
  positive: "ok",
};

function pilotPath(to: string): string {
  return to;
}

export function configAssistance(args: {
  modelName: string;
  trainedRunId: string | null;
  threshold: string;
  exits: string;
  costs: string;
}): AssistanceContext {
  const recommendations: AssistanceRecommendation[] = [];
  if (args.trainedRunId) {
    recommendations.push({
      id: "improve",
      hypothesis: "A controlled retraining comparison is available from the existing Improve link for this model.",
      findingTitle: "Improve",
      changes: [],
      unchanged: [],
      limitation: "This does not propose a new strategy or new hyperparameters, and it does not start a backtest or a training run.",
      directionOnly: true,
      prepare: { label: "Open Improve", to: `/tools/improve?model=${encodeURIComponent(`trained:${args.trainedRunId}`)}&from=backtester` },
    });
  }
  return {
    tool: "backtester",
    page: "configuration",
    title: args.modelName || "Backtester",
    subtitle: "Configuration",
    notice: "Nothing here is an expected return. The simulation runs only after you review the cost and confirm.",
    topics: TOPICS.filter((topic) => ["strategy", "threshold", "period", "costs", "benchmark"].includes(topic.id)),
    findings: [
      { id: "threshold", title: "Threshold", severity: "info", detail: args.threshold },
      { id: "exits", title: "Exits", severity: "info", detail: args.exits },
      { id: "costs", title: "Costs", severity: "info", detail: args.costs },
    ],
    recommendations,
    researchRef: {
      tool: "backtester",
      page: "configuration",
      label: args.modelName ? `Backtester · ${args.modelName}` : "Backtester",
      training_run_id: args.trainedRunId || null,
      config_draft: {
        model_name: args.modelName || null,
        threshold: args.threshold,
        exits: args.exits,
        costs: args.costs,
      },
    },
  };
}

export function resultAssistance(summary: V2Summary, runId: string, focus: string): AssistanceContext {
  const actionCtx = {
    runId,
    trainerRunId: summary.model.trainer_run_id ?? summary.model.training_run_id ?? null,
    modelId: summary.model.model_id ?? null,
    datasetId: summary.dataset.dataset_id ?? null,
  };
  const findings: AssistanceFinding[] = summary.findings.map((finding) => {
    const action = findingActionLink(finding.action, actionCtx);
    return {
      id: finding.id,
      title: finding.title,
      severity: SEVERITY[finding.severity] ?? "info",
      evidence: finding.severity,
      detail: finding.measurement,
      why: finding.interpretation,
      measured: [
        ...(finding.sample_size != null ? [{ label: "Sample", value: String(finding.sample_size) }] : []),
        ...(finding.baseline ? [{ label: "Baseline", value: finding.baseline }] : []),
      ],
      action: action ? { label: action.label, to: pilotPath(action.to) } : undefined,
    };
  });
  const recommendations: AssistanceRecommendation[] = findings.flatMap((finding) =>
    finding.action?.to
      ? [{
          id: finding.id,
          hypothesis: finding.action.label,
          findingTitle: finding.title,
          findingDetail: finding.detail,
          changes: [],
          unchanged: [],
          limitation: "This opens an existing research page. It does not change the saved model and it does not start another backtest.",
          directionOnly: true,
          prepare: { label: finding.action.label, to: finding.action.to },
        }]
      : [],
  );
  const focusTopics: Record<string, string[]> = {
    overview: ["metrics", "benchmark", "costs"],
    performance: ["metrics", "benchmark"],
    threshold: ["threshold", "metrics"],
    trades: ["trades", "costs"],
    robustness: ["metrics", "costs"],
    baselines: ["benchmark", "metrics"],
    findings: ["metrics", "benchmark"],
    record: ["strategy", "period", "costs"],
  };
  return {
    tool: "backtester",
    page: "completed",
    title: `Backtest ${runId.slice(0, 8)}`,
    subtitle: summary.methodology.label,
    notice: "Findings are the run's existing rules. A historical profit is not a deployment recommendation.",
    topics: TOPICS.filter((topic) => (focusTopics[focus] ?? focusTopics.overview).includes(topic.id)),
    findings,
    recommendations,
    researchRef: {
      tool: "backtester",
      page: "completed",
      label: `Backtester · ${summary.dataset.symbols?.[0] || runId.slice(0, 8)}`,
      backtest_run_id: runId,
      training_run_id: summary.model.trainer_run_id ?? summary.model.training_run_id ?? null,
      model_id: summary.model.model_id ?? null,
      dataset_id: summary.dataset.dataset_id ?? null,
    },
  };
}

export function liveAssistance(runId: string): AssistanceContext {
  return {
    tool: "backtester",
    page: "live",
    title: `Backtest ${runId.slice(0, 8)}`,
    subtitle: "In progress",
    notice: "Progress is the status the server reports. There is no estimated time remaining, and no equity curve until the run writes one.",
    topics: TOPICS.filter((topic) => ["strategy", "costs", "period"].includes(topic.id)),
    findings: [],
    recommendations: [],
    researchRef: {
      tool: "backtester",
      page: "live",
      label: `Backtester · ${runId.slice(0, 8)}`,
      backtest_run_id: runId,
    },
  };
}

export function BacktestAssistance({ context }: { context: AssistanceContext }) {
  const stable = useMemo(() => context, [context]);
  useAssistanceContext(stable);
  return null;
}
