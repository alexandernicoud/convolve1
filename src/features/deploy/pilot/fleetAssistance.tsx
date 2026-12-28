import { useMemo } from "react";
import { useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceContext, AssistanceTopic } from "@/features/assistance/types";

const TOPICS: AssistanceTopic[] = [
  {
    id: "equity",
    title: "What the fleet totals are",
    body: "Paper equity is the marked value of bots included in the monetary aggregate. Contributed capital is the starting capital of those bots. Net P&L is equity minus contributed capital. Realised P&L is closed-trade profit after commission. Unrealised P&L is open positions marked at the last completed close, after exit slippage and commission. Time-weighted return removes deployment flows. 24-hour P&L is the change in net P&L over a day, excluding new deployments. Maximum drawdown is the largest peak-to-trough fall of that time-weighted index. Gross exposure is open notional divided by fleet equity.",
    misconception: "These totals are not a broker account. Closed bots keep 0 owned equity after capital is returned, while their lifetime realised P&L remains in the paper-account history.",
  },
  {
    id: "currency",
    title: "Currency",
    body: "Each paper bot stores its instrument currency at deployment. Fleet totals stay inside one currency compartment. USD, EUR, CHF and GBP are never mixed, and no FX conversion is applied.",
  },
  {
    id: "status",
    title: "Status and staleness",
    body: "Derived status puts each included bot in one of live, paused, error, or expired. Error means the latest run failed. Ops-stale means an active bot is more than an hour past its scheduled run. Valuation-stale means an open position belongs to a paused bot, a bot with no mark, or a bot that missed a run. Those two flags can overlap the status counts. Live does not mean the latest run succeeded, and a next slot does not mean the scheduler is enabled.",
  },
  {
    id: "paper",
    title: "Paper execution",
    body: "The fleet records paper_multi_lot_v2 fills at the next completed bar open. No order is sent to a broker. Run now, pause, resume, close and archive are the same actions as on the bot page. Close waits for existing financial settlement.",
  },
];

export function FleetAssistance() {
  const context = useMemo<AssistanceContext>(
    () => ({
      tool: "deploy",
      page: "live",
      title: "Paper fleet",
      subtitle: "Fleet workspace",
      notice: "Paper only. Opening this page does not run a bot.",
      topics: TOPICS,
      findings: [],
      recommendations: [],
      researchRef: {
        tool: "fleet",
        page: "live",
        label: "Fleet",
      },
    }),
    [],
  );
  useAssistanceContext(context);
  return null;
}
