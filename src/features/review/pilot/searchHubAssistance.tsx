import { useMemo } from "react";
import { useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceTopic } from "@/features/assistance/types";
import type { TabId } from "../ReviewContext";

const TOPICS: AssistanceTopic[] = [
  {
    id: "library",
    title: "What this library is",
    body: "Search Hub lists recorded research assets: experiments, models, datasets, runs, and the lineage edges that were stored. It does not score them against each other.",
    misconception: "A dataset, a trained model, and a backtest do not share one research score.",
  },
  {
    id: "status",
    title: "Statuses",
    body: "A run can be queued, running, completed, failed, or cancelled. A missing metric stays missing. It is not shown as zero.",
  },
  {
    id: "lineage",
    title: "Lineage",
    body: "The lineage graph draws only recorded edges. Similar names or the order of runs are not treated as parent and child.",
    use: "If a model has no recorded edge, it stays unconnected.",
  },
  {
    id: "actions",
    title: "Opening an asset",
    body: "Open follows the recorded asset into the tool that produced it. From this pilot, that opens the matching pilot when one exists, including Deployment configuration and an individual bot. The dashboard bot page is unchanged.",
    misconception: "Opening a record does not start training, generation, analysis, optimisation, or a backtest.",
  },
];

const TAB_NOTE: Partial<Record<TabId, string>> = {
  overview: "Overview is the recorded inventory, not a command list of next jobs.",
  experiments: "An experiment folder groups the assets assigned to it. Assets without that assignment are not inferred into it.",
  lineage: "Edges on this graph come from stored identifiers.",
  models: "Model rows are trained or uploaded models already in the library.",
  datasets: "Dataset rows keep their own kind: training data, a test set, or an archive.",
  runs: "Runs are the job records. Their metrics stay with the tool that produced them.",
  compare: "Compare shows recorded results that were selected. It does not invent a composite score.",
};

export function SearchHubAssist({ tab }: { tab: TabId }) {
  const context = useMemo(
    () => ({
      tool: "review" as const,
      page: "other" as const,
      title: "Search Hub",
      subtitle: TAB_NOTE[tab],
      topics: TOPICS,
      findings: [],
      recommendations: [],
      researchRef: {
        tool: "search_hub",
        page: "other",
        label: `Search Hub · ${tab}`,
      },
    }),
    [tab],
  );
  useAssistanceContext(context);
  return null;
}
