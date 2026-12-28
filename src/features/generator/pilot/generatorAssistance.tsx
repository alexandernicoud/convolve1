import { useAssistance, useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceContext, AssistanceFinding, AssistanceTopic } from "@/features/assistance/types";
import type { Finding } from "@/features/research/findings";
import type { FieldKey } from "@/features/generator/validation";

const TOPICS: AssistanceTopic[] = [
  {
    id: "charts",
    title: "Chart images",
    body: "Each sample is a square image of one symbol’s price history. Candlesticks use open, high, low and close when those prices exist. A line chart uses the close.",
    use: "The image size is the pixel size written into the dataset. 224 matches the usual network input.",
  },
  {
    id: "lookback",
    title: "Lookback",
    body: "The chart history window is the calendar span drawn in each image. It is separate from the future horizon that decides the label.",
  },
  {
    id: "timeframe",
    title: "Timeframe",
    body: "Daily, weekly or monthly bars. The same calendar window contains fewer bars on a longer timeframe.",
  },
  {
    id: "labels",
    title: "Label generation",
    body: "After the chart window, the next bars are the horizon. Label 1 means the take-profit was reached before the stop-loss. Label 0 means it was not. The entry is the open after the chart window.",
    misconception: "The schematic on the configuration page illustrates the selected thresholds. It is not a historical price path.",
  },
  {
    id: "composition",
    title: "Dataset composition",
    body: "Fixed dataset size walks backward from the end date until each class reaches the target, or history runs out. A fixed period uses the dates you set, and the chart count follows that window until you override it. Balanced mode trims the larger class. Keep-all keeps every chart.",
  },
  {
    id: "advanced",
    title: "End offset",
    body: "The dataset end is a date. The raw end offset is the same end expressed as bars back from today. Turning it on replaces the date mapping.",
  },
  {
    id: "outputs",
    title: "Dataset outputs",
    body: "A completed run records the written chart count, the label counts, and, on newer runs, the sample-walk breakdown. The files themselves are in the dataset archive.",
  },
];

function fromFinding(finding: Finding, onTarget?: (target: string) => void): AssistanceFinding {
  return {
    id: finding.id,
    title: finding.title,
    severity: finding.severity,
    detail: finding.detail,
    why: finding.why,
    measured: finding.measured,
    action: finding.action
      ? {
          label: finding.action.label,
          to: finding.action.to,
          onSelect: finding.action.target && onTarget ? () => onTarget(finding.action!.target!) : undefined,
        }
      : undefined,
  };
}

export function configAssistance(args: {
  title: string;
  blocking: { field: FieldKey; message: string }[];
  health: Finding[] | null;
  onTarget: (target: string) => void;
}): AssistanceContext {
  const blocking: AssistanceFinding[] = args.blocking.map(({ field, message }) => ({
    id: `field-${field}`,
    title: message,
    severity: "problem",
    detail: "Generation stays on this page until this field is valid. The credit confirmation is not opened.",
    action: { label: "Go to this field", onSelect: () => args.onTarget(field) },
  }));
  const health = args.health ?? [];
  return {
    tool: "generator",
    page: "configuration",
    title: args.title || "Dataset",
    subtitle: "Chart generator",
    topics: TOPICS.filter((topic) => topic.id !== "outputs"),
    findings: [...blocking, ...health.filter((item) => item.severity !== "ok").map((item) => fromFinding(item, args.onTarget))],
    passed: health.filter((item) => item.severity === "ok").map((item) => fromFinding(item)),
    recommendations: [],
    researchRef: {
      tool: "generator",
      page: "configuration",
      label: args.title ? `Generator · ${args.title}` : "Generator",
      config_draft: {
        title: args.title || null,
        blocking_errors: args.blocking.map((b) => `${b.field}: ${b.message}`),
      },
    },
  };
}

export function resultsAssistance(title: string, findings: Finding[]): AssistanceContext {
  return {
    tool: "generator",
    page: "completed",
    title,
    subtitle: "Completed dataset",
    topics: TOPICS,
    findings: findings.filter((item) => item.severity !== "ok").map((item) => fromFinding(item)),
    passed: findings.filter((item) => item.severity === "ok").map((item) => fromFinding(item)),
    recommendations: [],
  };
}

export function progressAssistance(title: string, phase: string, problem: string | null): AssistanceContext {
  return {
    tool: "generator",
    page: "live",
    title,
    subtitle: "Generation",
    notice: "This follows the generation job. It does not have epochs.",
    topics: TOPICS.filter((topic) => topic.id === "charts" || topic.id === "outputs"),
    findings: problem
      ? [{ id: "job", title: problem, severity: "problem", detail: phase ? `Last recorded phase: ${phase}.` : "The job did not finish." }]
      : phase
        ? [{ id: "phase", title: phase, severity: "info", detail: "This is the phase the generator last recorded." }]
        : [],
    recommendations: [],
  };
}

export function GeneratorAssistance({ context }: { context: AssistanceContext }) {
  useAssistanceContext(context);
  return null;
}

export function closeAssistance() {
  useAssistance.getState().setOpen(false);
}
