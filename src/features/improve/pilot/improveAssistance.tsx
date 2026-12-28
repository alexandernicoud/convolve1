import { useMemo } from "react";
import { useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceFinding, AssistanceRecommendation, AssistanceTopic } from "@/features/assistance/types";
import type { Finding } from "@/features/research/findings";
import type { Recommendation } from "../recommend";
import { PURPOSES } from "../recommend";
import { VARIANT_COPY, type Variant } from "../variants";

const TOPICS: AssistanceTopic[] = [
  {
    id: "parent",
    title: "The parent model",
    body: "Improve compares every variant with one recorded training run. The parent is not modified, and an uploaded file cannot be improved because it has no recorded dataset or split.",
    use: "Validation metrics on this page are the recorded validation results. They are not an independent test.",
  },
  {
    id: "kinds",
    title: "Suggested, available, and already run",
    body: "A recommendation labelled from Model Health follows a recorded finding. Exploratory presets are available experiments, not a personalised diagnosis. A preset already run in this session is marked from that record.",
    misconception: "An available preset is not evidence that this model needs that change.",
  },
  {
    id: "changes",
    title: "What moves and what stays",
    body: "The comparison lists every parameter the preset actually changes, and the conditions taken from the parent. A preset can move more than one parameter.",
    use: "Dataset, split, and the other unchanged settings come from the recorded parent, not from the Trainer defaults.",
  },
  {
    id: "launch",
    title: "Starting the experiment",
    body: "Configure opens the review. Run asks for the existing credit confirmation, then starts training. Nothing starts until that confirmation.",
    misconception: "A better validation score is not trading profit. Confirm a kept model on a later, untouched period.",
  },
  ...PURPOSES.map((p) => ({
    id: p.id,
    title: p.title,
    body: `${p.blurb} Presets: ${p.keys.map((k) => VARIANT_COPY[k].label).join(", ")}.`,
  })),
];

function parseChange(line: string): { parameter: string; current: string; proposed: string } | null {
  const match = /^(.+): (.+) → (.+)$/.exec(line);
  if (!match) return null;
  return { parameter: match[1], current: match[2], proposed: match[3] };
}

export function ImproveAssist({
  modelName,
  findings,
  recommendation,
  variant,
}: {
  modelName?: string;
  findings: Finding[];
  recommendation: Recommendation | null;
  variant?: Variant | null;
}) {
  const context = useMemo(() => {
    const shown = findings.filter((f) => f.severity === "problem" || f.severity === "warning" || f.severity === "info");
    const assistFindings: AssistanceFinding[] = shown.slice(0, 8).map((f) => ({
      id: f.id,
      title: f.title,
      severity: f.severity,
      evidence: f.evidence ?? null,
      detail: f.detail,
      why: f.why,
      measured: f.measured,
    }));
    const recommendations: AssistanceRecommendation[] = [];
    if (recommendation && variant?.available) {
      const changes = variant.changed.map(parseChange).filter((c): c is NonNullable<typeof c> => c != null);
      recommendations.push({
        id: recommendation.key,
        hypothesis: recommendation.hypothesis,
        findingTitle: recommendation.finding?.title ?? recommendation.title,
        changes,
        unchanged: [],
        note: recommendation.observed ?? undefined,
        limitation: "This is a hypothesis to test against the parent. It does not start training, and it is not a measured improvement.",
        directionOnly: changes.length === 0,
      });
    }
    return {
      tool: "improve" as const,
      page: "configuration" as const,
      title: modelName ? `Improve · ${modelName}` : "Improve",
      subtitle: recommendation ? recommendation.title : "Choose a trained model",
      topics: TOPICS,
      findings: assistFindings,
      recommendations,
      researchRef: {
        tool: "improve",
        page: "configuration",
        label: modelName ? `Improve · ${modelName}` : "Improve",
      },
    };
  }, [findings, modelName, recommendation, variant]);
  useAssistanceContext(context);
  return null;
}
