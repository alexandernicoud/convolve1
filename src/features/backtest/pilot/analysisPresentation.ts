/**
 * Presentation helpers for completed Backtester results.
 * These functions rank, group and format stored findings. They do not recompute metrics.
 */
import type { BenchmarkSummary, Finding, V2Summary } from "../api";
import { metricValue } from "../ui";

export type FindingTab = "overview" | "signals" | "performance" | "threshold" | "trades" | "robustness" | "baselines" | "findings" | "record";

export type FindingGroupId = "method" | "incremental" | "financial" | "skill" | "context";

export const FINDING_GROUPS: { id: FindingGroupId; label: string }[] = [
  { id: "method", label: "Method and independence" },
  { id: "incremental", label: "CNN incremental value" },
  { id: "financial", label: "Financial outcome" },
  { id: "skill", label: "Classification skill" },
  { id: "context", label: "Context" },
];

const FINDING_TAB: Record<string, FindingTab> = {
  threshold_not_validated: "threshold",
  base_rate_shift: "threshold",
  accuracy_vs_majority: "robustness",
  ranking_skill: "robustness",
  costs_erase_gross: "performance",
  small_sample: "trades",
  concentration: "robustness",
  slippage_sensitive: "robustness",
  vs_exposure_matched: "overview",
  incremental_verdict: "baselines",
  filter_expectancy: "baselines",
  purged_samples: "record",
  audit_incomplete: "record",
  intrabar_ambiguity: "record",
  open_positions: "record",
  sharpe_unavailable: "performance",
};

const FINDING_GROUP: Record<string, FindingGroupId> = {
  threshold_not_validated: "method",
  base_rate_shift: "method",
  purged_samples: "method",
  audit_incomplete: "method",
  incremental_verdict: "incremental",
  filter_expectancy: "incremental",
  costs_erase_gross: "financial",
  concentration: "financial",
  slippage_sensitive: "financial",
  vs_exposure_matched: "financial",
  small_sample: "financial",
  accuracy_vs_majority: "skill",
  ranking_skill: "skill",
  intrabar_ambiguity: "context",
  open_positions: "context",
  sharpe_unavailable: "context",
};

/** Lower rank is more material. Favourable or unfavourable outcome is not the sort key. */
const MATERIALITY: Record<string, number> = {
  audit_incomplete: 0,
  purged_samples: 1,
  threshold_not_validated: 2,
  incremental_verdict: 3,
  costs_erase_gross: 4,
  small_sample: 5,
  concentration: 6,
  slippage_sensitive: 7,
  ranking_skill: 8,
  filter_expectancy: 9,
  vs_exposure_matched: 10,
  base_rate_shift: 11,
  accuracy_vs_majority: 12,
  open_positions: 13,
  intrabar_ambiguity: 14,
  sharpe_unavailable: 15,
};

const CRITICAL_IDS = new Set(["audit_incomplete", "purged_samples", "threshold_not_validated"]);

export function findingTab(id: string): FindingTab | null {
  return FINDING_TAB[id] ?? null;
}

export function findingGroup(id: string): FindingGroupId {
  return FINDING_GROUP[id] ?? "context";
}

export function findingMateriality(finding: Finding): number {
  return MATERIALITY[finding.id] ?? 50;
}

export function isCriticalFinding(finding: Finding): boolean {
  return CRITICAL_IDS.has(finding.id) || finding.severity === "negative";
}

export function sortFindingsByMateriality(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const rank = findingMateriality(a) - findingMateriality(b);
    if (rank !== 0) return rank;
    return a.id.localeCompare(b.id);
  });
}

/** Three to five stored findings, chosen by evidence and relevance rather than outcome sign. */
export function selectKeyFindings(findings: Finding[], limit = 5): Finding[] {
  const ranked = sortFindingsByMateriality(findings);
  const critical = ranked.filter((f) => CRITICAL_IDS.has(f.id));
  const rest = ranked.filter((f) => !CRITICAL_IDS.has(f.id));
  const picked: Finding[] = [];
  for (const finding of [...critical, ...rest]) {
    if (picked.length >= limit) break;
    picked.push(finding);
  }
  return picked;
}

export function groupFindings(findings: Finding[]): { id: FindingGroupId; label: string; items: Finding[] }[] {
  const ranked = sortFindingsByMateriality(findings);
  return FINDING_GROUPS.map((group) => ({
    ...group,
    items: ranked.filter((finding) => findingGroup(finding.id) === group.id),
  })).filter((group) => group.items.length > 0);
}

export function assetBenchmark(summary: V2Summary): { key: string; bench: BenchmarkSummary } | null {
  const benches = summary.benchmarks.benchmarks;
  if (benches.underlying && metricValue(benches.underlying.total_return) != null) {
    return { key: "underlying", bench: benches.underlying };
  }
  if (benches.equal_weight && metricValue(benches.equal_weight.total_return) != null) {
    return { key: "equal_weight", bench: benches.equal_weight };
  }
  return null;
}

export function spyBenchmark(summary: V2Summary): BenchmarkSummary | null {
  const spy = summary.benchmarks.benchmarks.spy;
  return spy && metricValue(spy.total_return) != null ? spy : null;
}

export function tabLabel(tab: FindingTab): string {
  const labels: Record<FindingTab, string> = {
    overview: "Overview",
    signals: "Signals",
    performance: "Performance",
    threshold: "Threshold Lab",
    trades: "Trade Explorer",
    robustness: "Robustness",
    baselines: "Baselines",
    findings: "Findings",
    record: "Record",
  };
  return labels[tab];
}
