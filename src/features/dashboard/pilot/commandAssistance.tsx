import { useMemo } from "react";
import { useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceContext, AssistanceTopic } from "@/features/assistance/types";

const TOPICS: AssistanceTopic[] = [
  {
    id: "counts",
    title: "What the counts cover",
    body: "Models, datasets, runs and experiment folders come from the research overview. Run counts are the newest 500 runs in that response, not a guaranteed lifetime total. Bot rows there stop at 100 and are not research jobs. Account usage is a separate database count and is not added to these figures.",
  },
  {
    id: "jobs",
    title: "Queued, running and interrupted",
    body: "Queued and running jobs are the live run list the app already refreshes. Progress and stage are the recorded values. An interrupted trainer run can resume only when the overview records a checkpoint epoch, and that continuation is approximate. Other interrupted runs are retry-only or have no recovery record. Deployed bots are not research jobs.",
  },
  {
    id: "activity",
    title: "Weekly activity",
    body: "Each bar is how many of your pipeline runs were created in that ISO week, for the last 12 weeks, from account usage. It is not a daily series and it is not credit consumption.",
  },
  {
    id: "navigate",
    title: "Links",
    body: "A selected research context is an asset you opened. A suggestion on this page is the newest running job or the latest linked record, and it is not saved. A later artifact does not mark earlier stages complete. Result links open the existing page for that run. They do not start a job and they are not a performance recommendation. The fleet link opens the deployment workspace. The credit balance is not the paper wallet.",
  },
];

export function CommandAssistance() {
  const context = useMemo<AssistanceContext>(
    () => ({
      tool: "review",
      page: "other",
      title: "Overview",
      subtitle: "Command centre",
      notice: "This page reads recorded research and the paper fleet. It does not start a job.",
      topics: TOPICS,
      findings: [],
      recommendations: [],
      researchRef: {
        tool: "overview",
        page: "other",
        label: "Overview",
      },
    }),
    [],
  );
  useAssistanceContext(context);
  return null;
}
