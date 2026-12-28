export type PositionPolicy = "single_position_per_symbol" | "multiple_positions_per_symbol";

export const POSITION_POLICY_SINGLE: PositionPolicy = "single_position_per_symbol";
export const POSITION_POLICY_MULTIPLE: PositionPolicy = "multiple_positions_per_symbol";

export interface PositionPolicyOption {
  value: PositionPolicy;
  label: string;
  shortLabel: string;
  description: string;
}

export const POSITION_POLICY_OPTIONS: PositionPolicyOption[] = [
  {
    value: POSITION_POLICY_SINGLE,
    label: "Single position per asset",
    shortLabel: "Single per asset",
    description:
      "A new signal cannot open another position while that asset already has an open position.",
  },
  {
    value: POSITION_POLICY_MULTIPLE,
    label: "Multiple positions per asset",
    shortLabel: "Multiple per asset",
    description:
      "Each new eligible signal may open an independent position, subject to available capital and portfolio limits.",
  },
];

export function positionPolicyLabel(policy: string | null | undefined): string {
  if (policy === POSITION_POLICY_MULTIPLE) return "Multiple positions per asset";
  if (policy === POSITION_POLICY_SINGLE) return "Single position per asset";
  return "Not recorded";
}

export function positionPolicyShortLabel(policy: string | null | undefined): string {
  if (policy === POSITION_POLICY_MULTIPLE) return "Multiple per asset";
  if (policy === POSITION_POLICY_SINGLE) return "Single per asset";
  return "Not recorded";
}

export interface ResolvedPositionPolicy {
  policy: PositionPolicy | null;
  label: string;
  shortLabel: string;
  source: "recorded" | "legacy_default" | "not_recorded";
  maxPositionsPerSymbol: number | null;
  note?: string;
}

/**
 * Resolve the actual position policy of a completed backtest without mutating or
 * silently reinterpreting historical artifacts.
 *
 * - Explicit `position_policy` on config/methodology/diagnostics -> `"recorded"`.
 * - Pre-BT-05 `price_sim_v2` runs lacking the field -> verified `"legacy_default"`
 *   (`single_position_per_symbol`), explicitly disclosed.
 * - Legacy v1 or unknown runs -> `"not_recorded"`.
 */
export function resolveRecordedPositionPolicy(input: {
  methodology?: { id?: string; engine_version?: string; position_policy?: string | null; max_positions_per_symbol?: number | null } | null;
  config?: Record<string, unknown> | null;
  diagnostics?: Record<string, unknown> | null;
}): ResolvedPositionPolicy {
  const raw =
    (typeof input.config?.position_policy === "string" ? input.config.position_policy : null) ??
    (typeof input.methodology?.position_policy === "string" ? input.methodology.position_policy : null) ??
    (typeof input.diagnostics?.position_policy === "string" ? input.diagnostics.position_policy : null);

  const rawPerSym =
    input.config?.max_positions_per_symbol ??
    input.methodology?.max_positions_per_symbol ??
    input.diagnostics?.max_positions_per_symbol;
  const maxPositionsPerSymbol =
    typeof rawPerSym === "number" && Number.isFinite(rawPerSym) && rawPerSym >= 1 ? rawPerSym : null;

  if (raw === POSITION_POLICY_SINGLE || raw === POSITION_POLICY_MULTIPLE) {
    return {
      policy: raw,
      label: positionPolicyLabel(raw),
      shortLabel: positionPolicyShortLabel(raw),
      source: "recorded",
      maxPositionsPerSymbol,
      note:
        raw === POSITION_POLICY_MULTIPLE && maxPositionsPerSymbol != null
          ? `Per-asset cap: ${maxPositionsPerSymbol} open lots`
          : undefined,
    };
  }

  if (input.methodology?.id === "price_sim_v2") {
    return {
      policy: POSITION_POLICY_SINGLE,
      label: "Single position per asset",
      shortLabel: "Single per asset",
      source: "legacy_default",
      maxPositionsPerSymbol: null,
      note: `Recorded under Price simulation (v2 ${input.methodology.engine_version ?? "2.0"}; pre-policy default: one open lot per asset).`,
    };
  }

  return {
    policy: null,
    label: "Not recorded",
    shortLabel: "Not recorded",
    source: "not_recorded",
    maxPositionsPerSymbol: null,
    note: "Execution policy was not recorded by this legacy run.",
  };
}

/**
 * Plain-language explanation of how position size, max open positions,
 * max gross exposure, and position policy interact in the simulator.
 */
export function describePortfolioPolicyInteraction(params: {
  policy: PositionPolicy;
  positionSizePct: number;
  maxConcurrentPositions: number;
  maxExposurePct: number;
  maxPositionsPerSymbol?: number | null;
  selectedSymbols?: string[];
}): string {
  const {
    policy,
    positionSizePct,
    maxConcurrentPositions,
    maxExposurePct,
    maxPositionsPerSymbol,
    selectedSymbols = [],
  } = params;
  const size = Math.max(0.01, Number(positionSizePct) || 0);
  const maxPos = Math.max(1, Math.round(Number(maxConcurrentPositions) || 1));
  const maxExp = Math.max(1, Number(maxExposurePct) || 100);
  const exposureFits = Math.max(0, Math.floor((maxExp + 1e-9) / size));
  const effectiveMaxLots = Math.min(maxPos, exposureFits);
  const sampleAsset = selectedSymbols.length === 1 ? selectedSymbols[0] : "one asset";

  if (policy === POSITION_POLICY_MULTIPLE) {
    const perAssetLimit =
      maxPositionsPerSymbol != null && maxPositionsPerSymbol >= 1
        ? Math.min(effectiveMaxLots, maxPositionsPerSymbol)
        : effectiveMaxLots;
    const capNote =
      maxPositionsPerSymbol != null && maxPositionsPerSymbol >= 1
        ? ` (capped at ${maxPositionsPerSymbol} per asset)`
        : "";
    if (exposureFits < maxPos) {
      return `Up to ${effectiveMaxLots} simultaneous independent lots can be open at once — including up to ${perAssetLimit} on ${sampleAsset}${capNote}. At ${size}% per lot, the ${maxExp}% exposure cap binds before the ${maxPos}-position limit.`;
    }
    return `Up to ${effectiveMaxLots} simultaneous independent lots can be open at once — including up to ${perAssetLimit} simultaneous positions on ${sampleAsset}${capNote} — at ${size}% of prior-close equity per lot within the ${maxExp}% exposure cap.`;
  }

  const assetSuffix =
    selectedSymbols.length === 1
      ? ` With only ${selectedSymbols[0]} in this dataset, at most 1 position can be open at a time even though max open positions is ${maxPos}.`
      : ` Reaching ${effectiveMaxLots} simultaneous positions requires ${effectiveMaxLots} distinct assets with concurrent signals.`;
  return `At most 1 open position per asset at any time (${size}% per lot, ${maxExp}% exposure cap).${assetSuffix}`;
}
