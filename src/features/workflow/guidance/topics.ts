import type { ComputationStatus, Guidance, GuidanceInstrument, GuidanceOffer, IllustrationKind } from "./logic";

const watch = "action:monitor";

function card(input: {
  id: string;
  instrument: GuidanceInstrument;
  runId: string;
  priority: 3 | 4;
  purpose: string;
  headline: string;
  explanation: string;
  illustration: IllustrationKind;
  recorded?: string;
  fixture?: boolean;
}): Guidance {
  return {
    id: input.id,
    instrument: input.instrument,
    contextKey: input.runId,
    priority: input.priority,
    purpose: input.purpose,
    headline: input.headline,
    explanation: input.explanation,
    primaryLabel: "Keep watching",
    primaryTarget: watch,
    lane: "computation",
    runId: input.runId,
    recorded: input.recorded,
    illustration: input.illustration,
    fixture: input.fixture,
  };
}

function pct(fraction: number | null | undefined): string | null {
  if (typeof fraction !== "number" || !Number.isFinite(fraction)) return null;
  const value = fraction > 1 ? fraction : fraction * 100;
  return `${Math.round(value)}%`;
}

function finite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function generatorWaiting(input: {
  runId: string;
  symbols?: string | null;
  timeframe?: string | null;
  timespanCount?: number | null;
  timespanUnit?: string | null;
  horizonBars?: number | null;
  takeProfitFraction?: number | null;
  stopLossFraction?: number | null;
  balanceMode?: string | null;
  rendered?: number | null;
  fixture?: boolean;
}): Guidance[] {
  const bits: string[] = [];
  if (input.symbols) bits.push(input.symbols);
  if (input.timeframe) bits.push(input.timeframe);
  if (finite(input.horizonBars)) bits.push(`horizon ${input.horizonBars} bars`);
  if (finite(input.takeProfitFraction)) bits.push(`take-profit ${(input.takeProfitFraction * 100).toFixed(2)}%`);
  if (finite(input.stopLossFraction)) bits.push(`stop-loss ${(input.stopLossFraction * 100).toFixed(2)}%`);
  if (finite(input.rendered)) bits.push(`${input.rendered.toLocaleString()} charts rendered`);
  const recorded = input.fixture ? "No generation run is open." : bits.length ? bits.join(" · ") : undefined;
  const lookback = finite(input.timespanCount) && input.timespanUnit ? `${input.timespanCount} ${input.timespanUnit}` : null;
  const items = [
    card({
      id: "generator.wait.labels",
      instrument: "generate",
      runId: input.runId,
      priority: 3,
      purpose: "The labeling rule is the training target.",
      headline: "Your labels define the prediction problem",
      explanation: "Each chart is labeled by whether price hits the take-profit or the stop-loss inside the horizon. That rule is the target the trainer will learn. It is not a trading result, and the class counts are not known until generation finishes.",
      illustration: "labels",
      recorded,
      fixture: input.fixture,
    }),
    card({
      id: "generator.wait.charts",
      instrument: "generate",
      runId: input.runId,
      priority: 4,
      purpose: "A chart window is not an evaluation set.",
      headline: "A chart is a window, not a return",
      explanation: lookback
        ? `Each image is a ${lookback} lookback. The horizon is how far ahead the label looks. Trainer can use the finished dataset. This run does not train a model and it does not build an evaluation set.`
        : "Each image is a lookback window of prices. The horizon is how far ahead the label looks. Trainer can use the finished dataset. This run does not train a model and it does not build an evaluation set.",
      illustration: "charts",
      recorded,
      fixture: input.fixture,
    }),
  ];
  if (input.balanceMode === "match_minority" || input.balanceMode === "keep_all") {
    items.push(card({
      id: "generator.wait.balance",
      instrument: "generate",
      runId: input.runId,
      priority: 4,
      purpose: "Balance mode is a sampling choice.",
      headline: "Class balance is a sampling choice",
      explanation: input.balanceMode === "match_minority"
        ? "This run is set to trim the majority class down to the minority count. The resulting share is not known until the charts exist, and a balanced sample is not a forecast."
        : "This run is set to keep every generated chart. The label share will follow how often the rule fires. That share is not known yet.",
      illustration: "charts",
      recorded,
      fixture: input.fixture,
    }));
  }
  return items;
}

export function optimizerWaiting(input: {
  runId: string;
  phase?: string | null;
  step?: number | null;
  total?: number | null;
  fixture?: boolean;
}): Guidance[] {
  const recorded = input.fixture
    ? "No label search is open."
    : finite(input.step) && finite(input.total)
      ? `Reported grid progress: cell ${input.step} of ${input.total}${input.phase ? ` · ${input.phase}` : ""}.`
      : input.phase
        ? `Reported phase: ${input.phase}. No cell count has been recorded for this phase.`
        : undefined;
  return [
    card({
      id: "optimizer.wait.search",
      instrument: "define",
      runId: input.runId,
      priority: 3,
      purpose: "The grid scores labeling definitions. It does not pick a winner.",
      headline: "The search defines the training target",
      explanation: "Each cell is a take-profit, a stop-loss and a horizon. The objective scores those definitions on the historical window of this run. A high score does not establish profitable trading, and this page does not select a candidate.",
      illustration: "horizon",
      recorded,
      fixture: input.fixture,
    }),
    card({
      id: "optimizer.wait.holdout",
      instrument: "define",
      runId: input.runId,
      priority: 4,
      purpose: "In-sample search is not an independent test.",
      headline: "A search is not an independent test",
      explanation: "The grid is scored on the research window. Where a later holdout was configured, it is evaluated separately and does not rank the cells. This progress view does not show that result.",
      illustration: "horizon",
      recorded,
      fixture: input.fixture,
    }),
  ];
}

const ASV = "Annualised Signal Value measures the annualised sum of estimated net returns associated with positive predictions. Signals are evaluated independently and may overlap. ASV is not an annualised portfolio return.";
const VTR = "VTR is simulated portfolio performance during the validation period under the recorded execution constraints. It is not an independent backtest.";

function metricCopy(name: string): { headline: string; explanation: string; illustration: IllustrationKind } {
  if (name === "val_precision") {
    return {
      headline: "What checkpoint precision establishes",
      explanation: "Precision is the share of validation charts predicted positive that were labeled positive. The checkpoint is the epoch with the best recorded precision. Precision is not a profit, and it does not make the model ready to deploy.",
      illustration: "precision",
    };
  }
  if (name === "val_asv") {
    return { headline: "What ASV selection establishes", explanation: ASV, illustration: "economic" };
  }
  if (name === "val_vtr") {
    return { headline: "What VTR selection establishes", explanation: VTR, illustration: "economic" };
  }
  if (name === "val_loss") {
    return {
      headline: "What the validation loss establishes",
      explanation: "The checkpoint is the epoch with the best validation loss. A lower loss means the predictions fit the validation labels more closely. It does not measure trading profit.",
      illustration: "checkpoint",
    };
  }
  if (name === "val_accuracy" || name === "val_balanced_accuracy") {
    return {
      headline: "What the validation score establishes",
      explanation: "The checkpoint follows the recorded validation score. That score counts agreement with the labels on the held-out split. It is not a trading result and it does not make the model ready to deploy.",
      illustration: "checkpoint",
    };
  }
  return {
    headline: "What checkpoint selection establishes",
    explanation: `The checkpoint follows the recorded selection metric ${name.replace(/_/g, " ")}. The score is computed on the validation split. It is not a trading result and it does not make the model ready to deploy.`,
    illustration: "checkpoint",
  };
}

export function trainerWaiting(input: {
  runId: string;
  metric?: string | null;
  retention?: string | null;
  research?: boolean;
  epochsCompleted?: number | null;
  epochsTotal?: number | null;
  fixture?: boolean;
}): Guidance[] {
  const metric = input.metric || "val_loss";
  const copy = metricCopy(metric);
  const recorded = input.fixture
    ? "No training run is open."
    : finite(input.epochsCompleted)
      ? `Epochs recorded: ${input.epochsCompleted}${finite(input.epochsTotal) ? ` of ${input.epochsTotal}` : ""}.`
      : "No epoch has been recorded yet.";
  const items = [
    card({
      id: `trainer.wait.${metric}`,
      instrument: "train",
      runId: input.runId,
      priority: 3,
      purpose: "Checkpoint selection uses the recorded metric.",
      headline: copy.headline,
      explanation: copy.explanation,
      illustration: copy.illustration,
      recorded,
      fixture: input.fixture,
    }),
  ];
  const research = input.research === true || input.retention === "research_efficient" || input.retention === "research_full";
  if (research) {
    const mode = input.retention === "research_full" ? "Scientific Research Mode is retaining the full comparison record" : input.retention === "research_efficient" ? "Scientific Research Mode is retaining the efficient comparison record" : "Scientific Research Mode is on";
    items.push(card({
      id: "trainer.wait.research",
      instrument: "train",
      runId: input.runId,
      priority: 4,
      purpose: "Research retention is a record, not a result.",
      headline: "The extra criteria are being retained",
      explanation: `${mode}. Those criteria can be compared after the run. Nothing in that record is a result yet, and a validation comparison is not an independent economic test.`,
      illustration: "checkpoint",
      recorded,
      fixture: input.fixture,
    }));
  } else {
    items.push(card({
      id: "trainer.wait.split",
      instrument: "train",
      runId: input.runId,
      priority: 4,
      purpose: "Validation is not deployment readiness.",
      headline: "Validation is not a market test",
      explanation: "The score is measured on the held-out portion of this dataset. It does not say how the model would have traded a later period, and finishing training does not deploy anything.",
      illustration: "checkpoint",
      recorded,
      fixture: input.fixture,
    }));
  }
  return items;
}

export function analysisWaiting(input: {
  runId: string;
  kind?: string | null;
  label?: string | null;
  progress?: number | null;
  fixture?: boolean;
}): Guidance[] {
  const kind = input.kind || "atlas";
  const label = input.label || "This analysis";
  const progress = pct(input.progress);
  const recorded = input.fixture ? "No analysis job is open." : progress ? `${label} · recorded progress ${progress}.` : `${label} is in progress. No progress fraction has been recorded.`;
  const byKind: Record<string, { headline: string; explanation: string; illustration: IllustrationKind }> = {
    atlas: {
      headline: "Attribution is influence, not a cause",
      explanation: "An attribution map shows where this network's response to a chart is stronger. That is not a causal link in the market, and no map exists until this job finishes.",
      illustration: "attribution",
    },
    sensitivity: {
      headline: "Sensitivity changes the chart and watches the score",
      explanation: "The job perturbs the input and records how the prediction moves. A change in the score is not a financial cause, and no measurement exists until the job finishes.",
      illustration: "attribution",
    },
    faithfulness: {
      headline: "Sensitivity changes the chart and watches the score",
      explanation: "The job perturbs the input and records how the prediction moves. A change in the score is not a financial cause, and no measurement exists until the job finishes.",
      illustration: "attribution",
    },
    features: {
      headline: "Features are measurements, not a diagnosis",
      explanation: "The feature view asks which recorded measurements move with the prediction. It does not say the model has learned a market rule, and nothing has been computed yet.",
      illustration: "attribution",
    },
    embedding: {
      headline: "Representations are not clusters yet",
      explanation: "The job reads internal activations so similar charts can be compared. No grouping exists until the computation finishes, and a grouping would not be a trading signal.",
      illustration: "representation",
    },
    stability: {
      headline: "Diagnostics check the run, not the market",
      explanation: "This job records stability measurements for the selected model and charts. It does not decide that the model is ready to trade.",
      illustration: "checkpoint",
    },
  };
  const copy = byKind[kind] ?? byKind.atlas;
  return [
    card({
      id: `analysis.wait.${kind}`,
      instrument: "analyse",
      runId: input.runId,
      priority: 3,
      purpose: "The selected instrument has not produced a finding yet.",
      headline: copy.headline,
      explanation: copy.explanation,
      illustration: copy.illustration,
      recorded,
      fixture: input.fixture,
    }),
  ];
}

export function backtestWaiting(input: {
  runId: string;
  methodology?: string | null;
  progress?: number | null;
  fixture?: boolean;
}): Guidance[] {
  const progress = pct(input.progress);
  const bits = [input.methodology, progress ? `recorded progress ${progress}` : null].filter(Boolean);
  const recorded = input.fixture ? "No backtest is open." : bits.length ? bits.join(" · ") : "A backtest is in progress. No methodology label has been recorded on this status.";
  return [
    card({
      id: "backtest.wait.simulation",
      instrument: "evaluate",
      runId: input.runId,
      priority: 3,
      purpose: "Historical simulation is not a future return.",
      headline: "A simulation is not a future return",
      explanation: "The backtest applies the recorded execution assumptions, including costs and position size, to historical charts. A favourable history does not establish future profitability, and this page does not predict the result.",
      illustration: "backtest",
      recorded,
      fixture: input.fixture,
    }),
    card({
      id: "backtest.wait.independence",
      instrument: "evaluate",
      runId: input.runId,
      priority: 4,
      purpose: "Independence is not inferred from a different dataset.",
      headline: "Independence has to be recorded",
      explanation: "This status does not say whether the evaluation period overlaps training. Choosing another dataset does not by itself establish an independent test.",
      illustration: "backtest",
      recorded,
      fixture: input.fixture,
    }),
  ];
}

export function improveWaiting(input: {
  runId: string;
  label?: string | null;
  change?: string | null;
  fixture?: boolean;
}): Guidance[] {
  const recorded = input.fixture
    ? "No improvement run is open."
    : input.change
      ? `Recorded change: ${input.change}.`
      : input.label
        ? `Variant: ${input.label}. The other settings stay on the source methodology.`
        : "An improvement run is in progress.";
  return [
    card({
      id: "improve.wait.compare",
      instrument: "improve",
      runId: input.runId,
      priority: 3,
      purpose: "A variant is one comparison, not a promotion.",
      headline: "One change, compared with the source",
      explanation: "The variant keeps the rest of the original methodology so the comparison is that change. A better validation score would not establish better generalization, and nothing is promoted while this run is going.",
      illustration: "variants",
      recorded,
      fixture: input.fixture,
    }),
  ];
}

export function previewOffer(instrument: string): GuidanceOffer | null {
  const runId = `fixture:${instrument}`;
  const flag = { runId, fixture: true as const };
  const items =
    instrument === "generator" ? generatorWaiting(flag)
    : instrument === "trainer" ? trainerWaiting({ ...flag, metric: "val_precision", research: false })
    : instrument === "optimizer" ? optimizerWaiting(flag)
    : instrument === "analysis" ? analysisWaiting({ ...flag, kind: "atlas", label: "Attribution" })
    : instrument === "backtester" ? backtestWaiting(flag)
    : instrument === "improve" ? improveWaiting({ ...flag, label: "One recorded change" })
    : null;
  if (!items) return null;
  return { active: true, items, computation: { runId, status: "running" satisfies ComputationStatus, fixture: true } };
}

export function computationWatch(status: ComputationStatus | null, runId: string): GuidanceOffer["computation"] {
  if (!status) return null;
  return { runId, status };
}
