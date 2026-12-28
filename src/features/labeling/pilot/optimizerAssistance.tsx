import { useMemo } from "react";
import { useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceContext, AssistanceFinding, AssistanceRecommendation, AssistanceTopic } from "@/features/assistance/types";
import type { Audit, Conclusion, Tone } from "../lib";

const CONFIG_TOPICS: AssistanceTopic[] = [
  {
    id: "active",
    title: "What the search executes",
    body: "The engine runs the symbol, the dates, the take-profit and stop-loss axes, every integer horizon in the bounds, the fee per side, the minimum-trade rule and the selected objective. Daily bars are the only timeframe.",
    use: "A reserved research end splits ranking from the later evaluation. Bars after that end are not used to rank.",
  },
  {
    id: "grid",
    title: "The grid that is enumerated",
    body: "Requested cells are take-profit steps × stop-loss steps × the integer horizons from the minimum through the maximum. The plan on this page is that product. Searches above 125,000 cells are refused before a job starts.",
    use: "A cell is ranked only when the objective is finite and counted trades meet the minimum. Counted trades are take-profit and stop exits. Expiries are not counted. If none qualify, the run reports that and does not relax the minimum.",
    misconception: "The minimum-trade rule is not a fixed discard of cells under 50. The number on the form is the threshold, and older runs did not apply one.",
  },
  {
    id: "objective",
    title: "Objective",
    body: "Compounded CAGR maximises label-payoff growth, with expiries booked at a barrier return of 0. Trade-level Sharpe uses counted exits only and is not a daily portfolio Sharpe. Take-profit share excludes expiries. Realised linear drawdown is minimised and is not a marked portfolio drawdown.",
    misconception: "The score is computed on the same bars used for selection. It is not a trained-model result and not a live trading result.",
  },
  {
    id: "labels",
    title: "How a label is decided",
    body: "Each cell is a take-profit, a stop-loss and a horizon in daily bars. A position is opened each bar at size 1/horizon. If both barriers are touched in one bar, the stop-loss is taken.",
    use: "The fee is percent per side. The round trip is twice that fee plus a fixed 0.01% spread, on a 100,000 starting capital.",
  },
  {
    id: "cost",
    title: "Starting a run",
    body: "Optimize labels asks for the existing credit confirmation, then starts the search. Nothing starts until that confirmation.",
  },
];

const PROGRESS_TOPICS: AssistanceTopic[] = [
  {
    id: "stages",
    title: "What the stages mean",
    body: "Loading data, the grid search, exports, and the methodology audit are the phases the optimizer reports. They are not training epochs.",
    use: "Only the grid search reports a cell count. The other phases show a phase without a fraction.",
  },
  {
    id: "eta",
    title: "Remaining time",
    body: "A remaining-time figure appears only after two grid-search updates, using the optimizer’s own elapsed time. It covers the grid search, not the exports or the audit.",
    misconception: "A missing estimate is withheld. It is not zero.",
  },
  {
    id: "partial",
    title: "Partial results",
    body: "The running search does not publish a heatmap. The best cell is shown after the run finishes.",
  },
];

const RESULT_TOPICS: AssistanceTopic[] = [
  {
    id: "landscape",
    title: "The parameter landscape",
    body: "Each heatmap cell is one recorded take-profit and stop-loss at the horizon you are viewing. Empty cells were not a measured zero. The colour is the recorded score, not an interpolation across missing cells.",
    use: "The strip above is the highest-ranked combination. The panel beside the heatmap is the combination you select. They match only when the highest cell is selected.",
  },
  {
    id: "scores",
    title: "Scores",
    body: "The coloured ranking score is the objective recorded for the run. Compounded CAGR books expiries at a barrier return of 0. Market-valued re-scores the same trades at the expiry price and stays a CAGR, even when another objective selected the cell. Suitability and robustness are separate recorded scores.",
    misconception: "A high label-payoff score does not establish that a model can learn the labels, and it does not establish live trading profitability.",
  },
  {
    id: "correlation",
    title: "Correlation colours",
    body: "Pearson ρ is unchanged. On this pilot the number colour is diverging: purple is negative, neutral is about zero, mint is positive. Independently scaled charts are not on one shared axis.",
  },
  {
    id: "handoff",
    title: "Generator",
    body: "Generate dataset with these settings opens the Generator pilot with the selected cell’s take-profit, stop-loss, horizon and symbol. Daily bars are sent because that is the series this search used. Generation does not start.",
  },
];

function toneSeverity(tone: Tone): AssistanceFinding["severity"] {
  if (tone === "bad") return "problem";
  if (tone === "warn") return "warning";
  if (tone === "good") return "ok";
  return "info";
}

export function OptimizerConfigAssist() {
  const context = useMemo<AssistanceContext>(
    () => ({
      tool: "labeling",
      page: "configuration",
      title: "Labeling optimizer",
      subtitle: "Search plan",
      topics: CONFIG_TOPICS,
      findings: [],
      recommendations: [],
    }),
    [],
  );
  useAssistanceContext(context);
  return null;
}

export function OptimizerProgressAssist({ phase, error }: { phase?: string | null; error?: string | null }) {
  const context = useMemo<AssistanceContext>(() => {
    const findings: AssistanceFinding[] = [];
    if (error) {
      findings.push({
        id: "run-error",
        title: phase === "cancelled" || phase === "canceled" ? "Run cancelled" : "Run failed",
        severity: "problem",
        detail: error,
      });
    }
    return {
      tool: "labeling",
      page: "live",
      title: "Label search",
      subtitle: phase || "Connecting",
      topics: PROGRESS_TOPICS,
      findings,
      recommendations: [],
    };
  }, [phase, error]);
  useAssistanceContext(context);
  return null;
}

export function OptimizerResultsAssist({ conclusion, audit }: { conclusion: Conclusion | null; audit: Audit | null }) {
  const context = useMemo<AssistanceContext>(() => {
    const findings: AssistanceFinding[] = (conclusion?.items ?? []).map((item) => ({
      id: item.key,
      title: item.label,
      severity: toneSeverity(item.tone),
      evidence: item.value,
      detail: item.detail || item.value,
      measured: [{ label: item.label, value: item.value }],
    }));
    const recommendations: AssistanceRecommendation[] = [
      {
        id: "generator",
        hypothesis: "Open the Generator with the heatmap cell that is selected now.",
        findingTitle: "Selected combination",
        changes: [],
        unchanged: audit
          ? [
              { label: "Symbol", value: audit.symbol },
              { label: "Bars", value: "Daily" },
            ]
          : [],
        note: "The link beside the heatmap sends that cell. It does not send a different cell, and it does not start generation.",
        limitation: "Fields the Generator still asks for stay empty until you set them. Credit confirmation is unchanged.",
        directionOnly: true,
      },
      ...(conclusion?.nextSteps ?? []).map((step, i) => ({
        id: `next-${i}`,
        hypothesis: step,
        findingTitle: conclusion?.status.label ?? "Recorded next step",
        changes: [],
        unchanged: [],
        limitation: "Copied from the recorded conclusion. It does not launch another search.",
        directionOnly: true,
      })),
    ];
    return {
      tool: "labeling",
      page: "completed",
      title: audit?.symbol ? `${audit.symbol} label search` : "Label search",
      subtitle: conclusion?.status.label,
      notice: conclusion?.headline,
      topics: RESULT_TOPICS,
      findings,
      recommendations,
      researchRef: {
        tool: "labeling",
        page: "completed",
        label: audit?.symbol ? `Labeling Optimizer · ${audit.symbol}` : "Labeling Optimizer",
      },
    };
  }, [conclusion, audit]);
  useAssistanceContext(context);
  return null;
}
