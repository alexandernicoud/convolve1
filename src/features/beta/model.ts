/** Free public beta: limits served by /api/plans, the founding member offer and run refusals. */

export type BetaLimits = {
  free_beta?: boolean;
  closed_beta_enabled?: boolean;
  operating_mode?: "closed_beta" | "commercial" | string;
  charging_enabled?: boolean;
  checkout_enabled?: boolean;
  initial_beta_credits?: number;
  auto_replenish_enabled?: boolean;
  max_generated_images?: number;
  max_training_val_images?: number;
  max_concurrent_jobs_per_user?: number;
  max_active_bots_per_user?: number;
  pause_new_research?: boolean;
  pause_new_deployments?: boolean;
  disabled_tools?: string[];
  max_symbols: number;
  max_charts_per_label: number;
  max_image_dimension: number;
  max_optimizer_years: number;
  max_active_runs: number;
  max_queued_runs: number;
  max_runs_per_day: number;
  max_upload_images?: number;
  max_active_inprocess_runs?: number;
  max_active_training_jobs: number;
  max_epochs: number;
  max_training_images: number;
};

export type FoundingOffer = {
  open: boolean;
  percent: number;
  applies_to: string[];
  ends_at: string | null;
};

export type FoundingDiscountState = {
  status: "available" | "redeemed" | "not_eligible";
  reason: string | null;
  percent: number;
  applies_to: string[];
  first_invoice_only: boolean;
  redeemed_at: string | null;
};

/** `{}` from the server means the beta policy is inactive. */
export function asBetaLimits(raw: unknown): BetaLimits | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as { free_beta?: unknown; closed_beta_enabled?: unknown; operating_mode?: unknown; max_generated_images?: unknown };
  if (
    obj.free_beta === true ||
    obj.closed_beta_enabled === true ||
    obj.operating_mode === "closed_beta" ||
    obj.operating_mode === "commercial" ||
    typeof obj.max_generated_images === "number"
  ) {
    return raw as BetaLimits;
  }
  return null;
}

export function isClosedBeta(beta: BetaLimits | null | undefined): boolean {
  return beta?.operating_mode === "closed_beta" || beta?.closed_beta_enabled === true;
}

export type BetaTool = "generator" | "trainer" | "optimizer" | "backtester" | "analysis";

export function betaToolForPath(pathname: string): BetaTool | null {
  const path = pathname.startsWith("/archive") ? pathname.slice("/archive".length) : pathname;
  if (path.startsWith("/tools/generator")) return "generator";
  if (path.startsWith("/tools/trainer")) return "trainer";
  if (path.startsWith("/tools/backtester")) return "backtester";
  if (path.startsWith("/tools/analysis") || path.startsWith("/products/trainer/analysis")) return "analysis";
  if (path.startsWith("/tools/optimizer") || path.startsWith("/products/labeling-optimizer")) return "optimizer";
  return null;
}

const n = (v: number) => v.toLocaleString("en-US");

/** The limits that apply to one tool. A limit of 0 is "not limited" and is left out. */
export function betaLimitLines(beta: BetaLimits, tool: BetaTool): string[] {
  const out: string[] = [];
  const add = (value: number | undefined, text: string) => {
    if (value && value > 0) out.push(text);
  };
  if (tool === "generator") {
    add(beta.max_generated_images, `up to ${n(beta.max_generated_images ?? 0)} generated images`);
    add(beta.max_charts_per_label, `up to ${n(beta.max_charts_per_label)} charts per label`);
    add(beta.max_symbols, `up to ${n(beta.max_symbols)} symbols`);
    add(beta.max_image_dimension, `up to ${n(beta.max_image_dimension)} px`);
  } else if (tool === "optimizer") {
    add(beta.max_optimizer_years, `periods up to ${n(beta.max_optimizer_years)} years`);
  } else if (tool === "trainer") {
    add(beta.max_epochs, `up to ${n(beta.max_epochs)} epochs`);
    add(beta.max_training_val_images ?? beta.max_training_images, `up to ${n((beta.max_training_val_images ?? beta.max_training_images) || 0)} combined train + validation images`);
  } else {
    if (tool === "backtester") {
      add(beta.max_generated_images, `up to ${n(beta.max_generated_images ?? 0)} test images`);
      add(beta.max_symbols, `up to ${n(beta.max_symbols)} symbols`);
    }
  }
  const conc = beta.max_concurrent_jobs_per_user ?? beta.max_active_runs;
  add(conc, `${n(conc)} concurrent research job${conc === 1 ? "" : "s"} per account`);
  add(beta.max_runs_per_day, `${n(beta.max_runs_per_day)} run submissions per day`);
  return out;
}

export type RunRefusal = {
  title: string;
  message: string;
  /** Server refusal code (e.g. duplicate_submission, operation_payload_mismatch). */
  code?: string;
  /** Canonical tool name when known, for scoped recovery actions. */
  tool?: string;
  /** Operation id associated with an unresolved / conflicted submission. */
  operationId?: string;
  /** Opens the questionnaire instead of a plain close. */
  feedback?: boolean;
  /** Where to look at the run that is already queued or running. */
  runId?: string;
  /** Points to the contact page (market-data test group). */
  contact?: boolean;
  /** A usage limit was hit: offer the earn-credits options. */
  earn?: boolean;
  /** Allows the user to clear a stale/conflicted operation id and start a fresh submission. */
  allowFreshRetry?: boolean;
};

export const EARN_HREF = "/account?tab=earn";

export const MARKET_DATA_MESSAGE =
  "Tools that download market prices are open to an invited test group while market-data licensing is finalised. Training on your saved datasets and analysing your models remain available.";

/** Market-data tools are limited to an invited test group (server: MARKET_DATA_ACCESS=cohort). */
export type MarketDataState = { access: "open" | "cohort"; tools: string[] };

export function asMarketData(raw: unknown): MarketDataState | null {
  if (!raw || typeof raw !== "object") return null;
  const access = (raw as { access?: unknown }).access;
  if (access !== "open" && access !== "cohort") return null;
  const tools = (raw as { tools?: unknown }).tools;
  return { access, tools: Array.isArray(tools) ? tools.filter((t): t is string => typeof t === "string") : [] };
}

/** Tool pages whose runs download market prices. */
export function usesMarketData(tool: BetaTool | null): boolean {
  return tool === "generator" || tool === "optimizer" || tool === "backtester";
}

const TITLES: Record<string, string> = {
  feedback_required: "Help shape Convolve",
  beta_limit: "Beyond the beta limits",
  beta_pending: "Beta admission pending",
  beta_suspended: "Beta access suspended",
  beta_generated_images_limit: "Dataset exceeds beta image limit",
  beta_training_images_limit: "Training dataset exceeds beta image limit",
  beta_epochs_limit: "Epochs exceed beta limit",
  beta_symbols_limit: "Too many tickers for beta",
  beta_image_dimension_limit: "Resolution exceeds beta limit",
  beta_optimizer_years_limit: "Period exceeds beta limit",
  beta_active_bots_limit: "Active paper bot limit reached",
  user_concurrency_limit: "A research job is already running",
  global_research_paused: "Research submissions temporarily paused",
  tool_disabled: "Tool temporarily unavailable",
  deployments_paused: "New bot deployments paused",
  global_queue_full: "Research queue at capacity",
  daily_limit: "Daily limit reached",
  queue_full: "Queue limit reached",
  too_many_active: "A run is already in progress",
  busy: "Workers are busy",
  duplicate_submission: "This run was already submitted",
  operation_payload_mismatch: "Previous submission used different settings",
};

const BETA_400_CODES = new Set([
  "beta_generated_images_limit",
  "beta_training_images_limit",
  "beta_epochs_limit",
  "beta_symbols_limit",
  "beta_image_dimension_limit",
  "beta_optimizer_years_limit",
  "beta_active_bots_limit",
]);

/** Dialog content for a refused run start; null when the response is not a refusal we explain. */
export function runRefusal(status: number, detail: unknown, tool?: string | null): RunRefusal | null {
  const d = detail && typeof detail === "object" ? (detail as Record<string, unknown>) : {};
  const code = typeof d.code === "string" ? d.code : "";
  const message = typeof d.message === "string" ? d.message : typeof detail === "string" ? detail : "";
  if (status === 400 && BETA_400_CODES.has(code)) {
    return {
      code,
      tool: tool ?? undefined,
      title: TITLES[code] ?? TITLES.beta_limit,
      message: message || "This configuration exceeds the current beta workload limit. Adjust your parameters and try again.",
    };
  }
  if (status === 403) {
    if (code === "beta_pending" || code === "beta_suspended") {
      return {
        code,
        title: TITLES[code],
        message: message || "Closed beta admission is required before submitting research workloads.",
        contact: true,
      };
    }
    if (code === "market_data_restricted") {
      return { code, title: "Market data: invited test group", message: message || MARKET_DATA_MESSAGE, contact: true };
    }
    if (code !== "feedback_required") return null;
    return {
      code,
      title: TITLES.feedback_required,
      message:
        message ||
        "You've run the full pipeline, thank you. New experiments resume after a three-minute questionnaire. Your results, downloads and model analysis stay available.",
      feedback: true,
    };
  }
  if (status === 422 && code !== "beta_limit") return null;
  if (status === 409 && code !== "duplicate_submission" && code !== "operation_payload_mismatch") return null;
  if (status !== 409 && status !== 422 && status !== 429 && status !== 503) return null;
  const fallback: Record<number, [string, string]> = {
    409: [
      "This run was already submitted",
      "An identical run is already queued or being processed. Inspect the existing run rather than starting it again.",
    ],
    422: [TITLES.beta_limit, "This configuration is larger than the current workload limit allows."],
    429: ["Limit reached", "You have reached a usage limit. Please try again later."],
    503: [TITLES.busy, "All research workers are busy. Please try again in a few minutes."],
  };
  const [title, text] = fallback[status];
  if (status === 409 && code === "operation_payload_mismatch") {
    return {
      code,
      tool: tool ?? undefined,
      title: TITLES.operation_payload_mismatch,
      message:
        message ||
        "Your browser held onto a previous submission attempt that used different settings. Inspect the earlier run if you were waiting on it, or clear the pending attempt to submit this configuration as a new run.",
      runId: typeof d.run_id === "string" ? d.run_id : undefined,
      allowFreshRetry: true,
    };
  }
  return {
    code: code || undefined,
    tool: tool ?? undefined,
    title: TITLES[code] ?? title,
    message: message || text,
    runId: typeof d.run_id === "string" ? d.run_id : undefined,
    earn: status === 422 || code === "daily_limit" || code === "queue_full",
  };
}
