import { useAssistanceContext } from "@/features/assistance/store";
import type { AssistanceContext, AssistanceFinding, AssistanceRecommendation, AssistanceTopic } from "@/features/assistance/types";
import type { Finding } from "@/features/lab/api";
import { METHOD_GUIDE } from "@/features/lab/ImageExplorer";
import { formatMeasurement, MODULE_LABEL } from "@/features/lab/lib";

const METHOD_TITLES: Record<keyof typeof METHOD_GUIDE, string> = {
  gradcam: "Grad-CAM",
  saliency: "Saliency",
  smoothgrad: "SmoothGrad",
  occlusion: "Occlusion",
  activations: "Feature maps",
};

const TOPICS: AssistanceTopic[] = [
  ...Object.entries(METHOD_GUIDE).map(([id, guide]) => ({
    id,
    title: METHOD_TITLES[id as keyof typeof METHOD_GUIDE],
    body: guide.what,
    use: guide.read,
    misconception: "A bright region is input sensitivity for the chosen output. It is not a cause, and it is not evidence the pattern would have been profitable.",
  })),
  {
    id: "input",
    title: "Model input",
    body: "Maps are computed on the tensor the model receives: the chart decoded as RGB, AREA-resized to the recorded input size, and scaled to 0–1.",
    use: "The original and the overlay share that square. Transparency is the chart background, not missing data.",
  },
  {
    id: "target",
    title: "Target output",
    body: "Predicted class is the class the model chose. A chosen label asks for evidence for that class even when the model predicted the other one.",
    misconception: "The dataset label is the training target stored in the filename. It is not a market outcome measured on this page, and the model output is not a calibrated probability.",
  },
  {
    id: "scale",
    title: "Attribution scale",
    body: "Each map keeps the colour scale and normalisation recorded with that method. Grad-CAM is sequential. Saliency and SmoothGrad use the heat scale. Occlusion is diverging: one direction lowered the output, the other raised it.",
    misconception: "When two maps are shown together, each is normalised on its own recorded range. The same colour is not the same absolute attribution.",
  },
  {
    id: "aggregates",
    title: "Aggregate experiments",
    body: "Attention atlas, sensitivity, features, representation and diagnostics are the existing multi-image experiments. They run only when you start them, on the sample, seed and filters shown in that module.",
  },
  {
    id: "atlas",
    title: "Attention atlas",
    body: "The atlas averages Grad-CAM maps from a sample. The mean and the standard-deviation map each keep their own recorded range. Group maps are divided by their own mean, so 1 means uniform, and a difference map uses its own symmetric scale.",
    misconception: "Matching colours across the mean and the standard-deviation map are not the same absolute attribution.",
  },
  {
    id: "sensitivity",
    title: "Sensitivity and faithfulness",
    body: "Region masking replaces part of each chart and records the change in the explained output. Faithfulness compares removing Grad-CAM’s top cells with removing matched random cells. Neither result is a trading result.",
  },
  {
    id: "features",
    title: "Feature channels",
    body: "A channel is a numbered filter at the chosen layer. The profile records how often it activates and which sampled charts activate it most. The index is not a name for a price pattern.",
  },
  {
    id: "representation",
    title: "Representation",
    body: "The plot is the penultimate vector projected onto its first two principal components. Colour follows the control you select. Apparent groups are not a separability measure.",
  },
  {
    id: "diagnostics",
    title: "Diagnostics",
    body: "Each check is a fixed question answered from a completed experiment. A check that has not been run stays “Not run”. There is no combined diagnostic score.",
  },
  {
    id: "export",
    title: "External AI prompt",
    body: "The prompt export packages this session for another AI system. Convolve does not send it, and it does not analyse the maps itself.",
    use: "Copy or download it, then paste it into the assistant you choose.",
  },
];

function fromFinding(finding: Finding, onOpen: (module: string) => void): AssistanceFinding {
  const measured = finding.measurement
    ? [{ label: finding.measurement.label, value: formatMeasurement(finding.measurement, finding.measurement.value) }]
    : undefined;
  return {
    id: finding.id,
    title: finding.title,
    severity: "info",
    evidence: finding.status,
    detail: finding.observation,
    why: finding.limitations[0],
    measured,
    action: { label: `Open ${MODULE_LABEL[finding.module]}`, onSelect: () => onOpen(finding.module) },
  };
}

const FOCUS: Record<string, string[]> = {
  configure: ["input", "target", "scale", "aggregates", "export"],
  interpret: ["gradcam", "saliency", "smoothgrad", "occlusion", "activations", "input", "target", "scale", "export"],
  atlas: ["atlas", "scale", "aggregates"],
  sensitivity: ["sensitivity", "scale"],
  features: ["features", "activations"],
  representation: ["representation"],
  diagnostics: ["diagnostics", "aggregates"],
  findings: ["diagnostics", "aggregates", "export"],
  record: ["input", "export"],
};

export function analysisAssistance(args: {
  title: string;
  subtitle?: string;
  focus: string;
  findings: Finding[];
  improveTo: string | null;
  backtestTo: string | null;
  onOpen: (module: string) => void;
}): AssistanceContext {
  const recommendations: AssistanceRecommendation[] = [];
  if (args.improveTo) {
    recommendations.push({
      id: "improve",
      hypothesis: "A controlled retraining comparison is available from the existing Improve link for this model.",
      findingTitle: "Improve",
      changes: [],
      unchanged: [],
      limitation: "This does not propose new hyperparameters. It opens the existing Improve flow and does not start training.",
      directionOnly: true,
      prepare: { label: "Open Improve", to: args.improveTo },
    });
  }
  if (args.backtestTo) {
    recommendations.push({
      id: "backtest",
      hypothesis: "A backtest is a separate question: whether the model’s signals would have made money on periods it did not train on.",
      findingTitle: "Backtest",
      changes: [],
      unchanged: [],
      limitation: "Attribution maps do not establish profitability. Opening the Backtester does not start a backtest.",
      directionOnly: true,
      prepare: { label: "Open Backtester", to: args.backtestTo },
    });
  }
  return {
    tool: "analysis",
    page: args.findings.length ? "completed" : "configuration",
    title: args.title,
    subtitle: args.subtitle,
    notice: "Maps show where the output is sensitive. They do not show why a trade would have worked.",
    topics: TOPICS.filter((topic) => (FOCUS[args.focus] ?? FOCUS.configure).includes(topic.id)),
    findings: args.findings.map((finding) => fromFinding(finding, args.onOpen)),
    recommendations,
    researchRef: {
      tool: "analysis",
      page: args.findings.length ? "completed" : "configuration",
      label: args.title ? `Analysis · ${args.title}` : "Analysis",
    },
  };
}

export function AnalysisAssistance({ context }: { context: AssistanceContext }) {
  useAssistanceContext(context);
  return null;
}
