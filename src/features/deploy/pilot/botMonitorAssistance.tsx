import { useMemo } from "react";
import { useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceContext, AssistanceTopic } from "@/features/assistance/types";

const TOPICS: AssistanceTopic[] = [
  {
    id: "status",
    title: "Lifecycle and derived status",
    body: "Lifecycle is the stored state: active, paused, closed, archived, or expired. Derived status combines that with the latest run: running, error, due, or waiting. Active does not mean the latest run succeeded. An error status means the latest run failed. A next slot is the bot’s clock time, not evidence that the scheduler is enabled.",
  },
  {
    id: "paper",
    title: "Paper execution",
    body: "paper_next_open_v1 decides at the close of the latest completed bar. A BUY stays pending until the next bar has completed, then fills at that open times one plus slippage. Take-profit and stop are fixed from the entry open. If both are touched in one bar, the stop wins. Otherwise the position exits at the close of the horizon bar. The entry bar counts as bar 1. Exits use price times one minus slippage. Commission is charged on traded notional on both sides. Long only; supports single or multiple independent positions up to the bot’s configured cap. A BUY at the cap is recorded as skipped and not traded.",
    misconception: "This page does not place broker orders, and it does not show whether scheduled execution is turned on.",
  },
  {
    id: "score",
    title: "Model output",
    body: "The recorded score is the network’s label-1 output: the sigmoid unit, or column 1 of a two-class softmax. The threshold is the deployment setting. A BUY is recorded when the output is at least that threshold. The output is not a calibrated probability.",
  },
  {
    id: "entry",
    title: "Entry state",
    body: "On a BUY run the stored entry state is pending, filled, skipped_position_open, or cancelled. Pending means the next bar’s open has not been filled yet. A run that is not a BUY often has no entry state. An empty entry state is not recorded, not a zero position.",
  },
  {
    id: "images",
    title: "Stored chart and overlay",
    body: "The chart is the PNG written for that run. The overlay PNG blends an OpenCV jet map onto that chart at 45 percent. The generator prefers Grad-CAM of the label-1 output on the last convolution, and uses the mean absolute input gradient if Grad-CAM fails. The file does not record which branch was saved, and it does not store a numeric colour scale. Selecting a row only reads that run’s files.",
    misconception: "A missing overlay is not drawn as zeros. Failed runs often have no chart.",
  },
  {
    id: "performance",
    title: "Equity and win rate",
    body: "Equity, realised P&L and unrealised P&L come from the trading payload and equity snapshots. A missing unrealised figure stays missing. Win rate is closed trades with net P&L above zero, divided by all closed trades, with the recorded sample size. The prediction count is runs whose status is success.",
    misconception: "The equity line is the bot’s snapshots only. There is no benchmark series.",
  },
];

export function monitorContext(title: string): AssistanceContext {
  return {
    tool: "deploy",
    page: "live",
    title: title || "Paper bot",
    subtitle: "Bot monitoring",
    notice: "Paper only. Nothing on this page starts inference unless you use Run now.",
    topics: TOPICS,
    findings: [],
    recommendations: [],
    researchRef: {
      tool: "bot_monitor",
      page: "live",
      label: title ? `Bot · ${title}` : "Bot Monitor",
    },
  };
}

export function BotMonitorAssistance({ title }: { title: string }) {
  const context = useMemo(() => monitorContext(title), [title]);
  useAssistanceContext(context);
  return null;
}
