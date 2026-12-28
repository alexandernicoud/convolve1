import { useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceContext, AssistanceFinding, AssistanceTopic } from "@/features/assistance/types";
import type { Check } from "../shared";

const TOPICS: AssistanceTopic[] = [
  {
    id: "method",
    title: "Paper execution",
    body: "paper_next_open_v1 decides at the close of the latest completed bar. A BUY stays pending and fills at the next bar’s open, once that bar has completed, at open × (1 + slippage). Nothing fills at a price that was not yet observable. Take-profit and stop are fixed from that entry open. If both are touched in one bar, the stop wins. An open through the stop fills at that open. Otherwise the position exits at the close of the horizon bar, counting the entry bar as bar 1, at price × (1 − slippage). Commission is charged on traded notional on both sides.",
    more: "Positions are long only. By default a bot holds one position at a time, or multiple independent positions up to the configured cap when multi-position execution is enabled. A BUY at the position cap is recorded as skipped and not traded. Size is the position-size percent of available cash at the fill. Open positions are marked at the latest completed close × (1 − slippage), net of both commissions. Prices are Yahoo Finance via yfinance, split- and dividend-adjusted. There is no exchange holiday calendar: a closed market produces no new bar.",
    misconception: "This is simulated paper execution, not a live broker order or short sale. Simulated results are not a forecast of live returns.",
  },
  {
    id: "score",
    title: "Model score",
    body: "The compared number is the network’s output for label 1: the sigmoid unit, or column 1 of a two-class softmax. A BUY is recorded when that output is at least the threshold. It is the model’s own output, not a calibrated probability.",
    misconception: "Matching a backtest threshold does not make the score a calibrated probability, and changing the threshold means that backtest no longer describes the setting.",
  },
  {
    id: "inherited",
    title: "Model settings and deployment settings",
    body: "A library model can copy its recorded bar size, image size, horizon, take-profit and stop into the form. Those fields stay editable. A value marked as changed is no longer the recorded training setting. Chart span is sent only when the model recorded a positive count in days, weeks, months or years. When it did not, the field is omitted and chart_span_of uses six months. That fallback is not a span the model recorded. An upload has no recorded training settings.",
  },
  {
    id: "size",
    title: "Position size and the paper wallet",
    body: "Position size is a percent of available bot cash at the fill, not a share of a broker account. Starting capital is simulated and funded from your server-side paper wallet in the bot’s currency compartment. It is not a real cash balance at a broker. An empty capital field is sent as 10000, an empty position size as 10, an empty commission as 0.1, and an empty slippage as 0.05.",
  },
  {
    id: "schedule",
    title: "Schedule and execution",
    body: "Each active bot is due once a day at its clock time and timezone, and at most once per completed bar. Days without a new bar record nothing. Creating a bot does not require the execution flags and does not run a prediction by itself. Resume, close, Run now, and the scheduler run only when both LIVE_DEPLOY_ENABLED and SCHEDULED_BOTS_ENABLED are on. Those default on outside the cloud profile and off in the cloud profile. This page does not read the current flag values, so it does not report whether this server will execute the schedule.",
    use: "Choosing a runtime cap with an empty day count sends no cap. The bot then runs until it is paused or closed.",
  },
  {
    id: "billing",
    title: "Credits",
    body: "Confirm uses the existing credit gate. That gate blocks only when credit enforcement is on. The server defaults leave CREDITS_MODE and BILLING_MODE off, so this page does not show or charge a credit price.",
    misconception: "A missing price is not a quoted cost of zero for a mode that has been turned on.",
  },
];

export function deployContext(args: {
  title: string;
  blockReason: string | null;
  checks: Check[];
  advice: string | null;
  onTarget: (id: string) => void;
}): AssistanceContext {
  const findings: AssistanceFinding[] = [];
  if (args.blockReason) {
    findings.push({
      id: "block",
      title: args.blockReason,
      severity: "problem",
      detail: "Review stays closed until this existing check passes. Confirm is not sent.",
      action: { label: "Go to the form", onSelect: () => args.onTarget("deploy-form") },
    });
  }
  for (const check of args.checks.filter((c) => c.state === "warn")) {
    findings.push({
      id: `warn-${check.label}`,
      title: check.label,
      severity: "warning",
      detail: check.detail,
      action: { label: "Market and signal", onSelect: () => args.onTarget("deploy-market") },
    });
  }
  if (args.advice) {
    findings.push({
      id: "advice",
      title: "Backtest evidence",
      severity: "warning",
      detail: args.advice,
      action: { label: "Model", onSelect: () => args.onTarget("deploy-model") },
    });
  }
  return {
    tool: "deploy",
    page: "configuration",
    title: args.title || "Paper bot",
    subtitle: "Deployment configuration",
    notice: "Paper only. Creating a bot does not place an order or start a prediction.",
    topics: TOPICS,
    findings,
    passed: args.checks
      .filter((c) => c.state === "ok")
      .map((c) => ({ id: `ok-${c.label}`, title: c.label, severity: "ok" as const, detail: c.detail })),
    recommendations: [],
    researchRef: {
      tool: "deploy",
      page: "configuration",
      label: args.title ? `Deploy · ${args.title}` : "Deploy",
      config_draft: {
        title: args.title || null,
        block_reason: args.blockReason,
        advice: args.advice,
        warnings: args.checks.filter((c) => c.state === "warn").map((c) => `${c.label}: ${c.detail}`),
        passed_checks: args.checks.filter((c) => c.state === "ok").map((c) => c.label),
      },
    },
  };
}

export function DeployAssistance({ context }: { context: AssistanceContext }) {
  useAssistanceContext(context);
  return null;
}
