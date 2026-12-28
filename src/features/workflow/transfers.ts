/**
 * Cross-tool transfers the destination page already reads.
 * A parameter that no page reads is not a transfer.
 */
import type { ResearchAssetId, WorkflowInstrument } from "./types";

export type RouteContext = {
  instrument: WorkflowInstrument;
  asset: ResearchAssetId | null;
  experimentId: string | null;
  /** Named handoff, when the query is one the destination implements. */
  handoff: string | null;
};

const RUN_RE = /^[A-Za-z0-9_.:-]{1,80}$/;

function safeId(value: string | null): string | null {
  if (!value) return null;
  const id = value.trim();
  return RUN_RE.test(id) ? id : null;
}

function instrumentOf(pathname: string): WorkflowInstrument | null {
  if (pathname === "/dashboard") return "overview";
  if (pathname.startsWith("/tools/run-log")) return "search";
  if (pathname.startsWith("/tools/optimizer")) return "define";
  if (pathname.startsWith("/tools/generator")) return "generate";
  if (pathname.startsWith("/tools/trainer")) return "train";
  if (pathname.startsWith("/tools/analysis")) return "analyse";
  if (pathname.startsWith("/tools/backtester")) return "evaluate";
  if (pathname.startsWith("/tools/improve")) return "improve";
  if (pathname.startsWith("/tools/deploy/fleet")) return "fleet";
  if (pathname.startsWith("/tools/deploy")) return "deploy";
  return null;
}

function pathId(pathname: string, pattern: RegExp): string | null {
  const match = pathname.match(pattern);
  return match ? safeId(match[1]) : null;
}

/** Canonical research routes. Archive, account, and billing are not workflow routes. */
export function isWorkflowPath(pathname: string): boolean {
  if (pathname.startsWith("/archive")) return false;
  if (pathname === "/dashboard") return true;
  return pathname.startsWith("/tools/");
}

/**
 * Asset identity the route itself establishes.
 * A ticker is not an asset. Experiment membership is not an asset.
 */
export function contextFromLocation(pathname: string, search: string): RouteContext | null {
  const instrument = instrumentOf(pathname);
  if (!instrument) return null;
  const q = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const experimentId = safeId(q.get("experiment"));
  let asset: ResearchAssetId | null = null;
  let handoff: string | null = null;

  const botId = pathId(pathname, /^\/tools\/deploy\/bots\/([^/]+)/);
  const generatorRun = pathId(pathname, /^\/tools\/generator\/runs\/([^/]+)/);
  const trainerRun = pathId(pathname, /^\/tools\/trainer\/runs\/([^/]+)/);
  const analysisSession = pathId(pathname, /^\/tools\/analysis\/runs\/([^/]+)/);
  const backtestRun = pathId(pathname, /^\/tools\/backtester\/runs\/([^/]+)/);
  const optimizerRun = pathId(pathname, /^\/tools\/optimizer\/(?:run|results)\/([^/]+)/);

  const modelQuery = q.get("model");
  const trainedModel = modelQuery && modelQuery.startsWith("trained:") ? safeId(modelQuery.slice("trained:".length)) : null;
  const uploadedModel = modelQuery && modelQuery.startsWith("uploaded:") ? safeId(modelQuery.slice("uploaded:".length)) : null;

  if (botId) asset = { kind: "bot", id: botId };
  else if (generatorRun) asset = { kind: "run", id: generatorRun };
  else if (trainerRun) asset = { kind: "run", id: trainerRun };
  else if (backtestRun) asset = { kind: "run", id: backtestRun };
  else if (optimizerRun) asset = { kind: "run", id: optimizerRun };
  else if ((instrument === "analyse" || instrument === "improve") && trainedModel) asset = { kind: "run", id: trainedModel };
  else if ((instrument === "analyse" || instrument === "improve") && uploadedModel) asset = { kind: "model", id: uploadedModel };
  else if (analysisSession) asset = { kind: "run", id: analysisSession };
  else if (instrument === "analyse" && safeId(q.get("session"))) asset = { kind: "run", id: safeId(q.get("session"))! };
  else if (instrument === "generate" && q.get("src") === "optimizer") {
    const opt = safeId(q.get("opt_run"));
    if (opt) {
      asset = { kind: "run", id: opt };
      handoff = "optimizer-to-generator";
    }
  } else if (instrument === "train") {
    const datasetId = safeId(q.get("datasetId"));
    if (datasetId) {
      asset = { kind: "dataset", id: datasetId };
      handoff = "dataset-to-trainer";
    }
  } else if ((instrument === "analyse" || instrument === "improve") && !asset) {
    const datasetId = safeId(q.get("dataset"));
    if (datasetId) asset = { kind: "dataset", id: datasetId };
    if (asset && q.get("from")) handoff = q.get("from")!.startsWith("backtest:") ? "backtester-to-improve" : "analysis-to-improve";
  } else if (instrument === "evaluate") {
    const modelRunId = safeId(q.get("modelRunId"));
    const modelId = safeId(q.get("modelId"));
    const datasetId = safeId(q.get("datasetId"));
    const runId = safeId(q.get("runId"));
    if (modelRunId) asset = { kind: "run", id: modelRunId };
    else if (modelId) asset = { kind: "model", id: modelId };
    else if (datasetId) asset = { kind: "dataset", id: datasetId };
    else if (runId) asset = { kind: "run", id: runId };
    if (asset && q.get("researchEpoch")) handoff = "trainer-research-to-backtester";
  } else if (instrument === "deploy") {
    const trainingRunId = safeId(q.get("trainingRunId"));
    const modelId = safeId(q.get("modelId"));
    if (trainingRunId) asset = { kind: "run", id: trainingRunId };
    else if (modelId) asset = { kind: "model", id: modelId };
    if (asset) handoff = "model-to-deploy";
  }

  return { instrument, asset, experimentId, handoff };
}

export const SUPPORTED_HANDOFFS = [
  "optimizer-to-generator",
  "dataset-to-trainer",
  "trainer-to-analysis",
  "trainer-to-backtester",
  "trainer-to-improve",
  "backtester-to-improve",
  "analysis-to-improve",
  "trainer-research-to-backtester",
  "model-to-deploy",
  "deploy-to-bot",
  "bot-to-fleet",
] as const;
