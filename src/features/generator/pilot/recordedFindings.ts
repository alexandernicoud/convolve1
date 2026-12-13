/**
 * Presentation of numbers the generation report already recorded.
 * This does not add a detection rule or a dataset-health score.
 */
import type { DatasetStats } from "@/lib/api";
import { sortFindings, type Finding } from "@/features/research/findings";

export function recordedDatasetFindings(stats: DatasetStats): Finding[] {
  const out: Finding[] = [];
  const breakdown = stats.breakdown;
  const requested = stats.requested_total;
  const written = stats.total_charts ?? breakdown?.final_total;

  if (requested != null && written != null && written !== requested) {
    out.push({
      id: "size",
      severity: "warning",
      title: "Generated count differs from the request",
      detail: `${written.toLocaleString()} charts were written. ${requested.toLocaleString()} were requested.`,
      measured: [
        { label: "Requested", value: requested.toLocaleString() },
        { label: "Written", value: written.toLocaleString() },
      ],
    });
  }
  if (breakdown?.limit?.message) {
    out.push({
      id: "limit",
      severity: "warning",
      title: "Generation stopped at a recorded limit",
      detail: breakdown.limit.message,
    });
  }
  const removed = stats.removed_for_balance ?? breakdown?.removed_for_balance ?? 0;
  if (removed > 0) {
    out.push({
      id: "trimmed",
      severity: "info",
      title: `${removed.toLocaleString()} charts were removed to balance the classes`,
      detail: "Balanced mode keeps the smaller class and trims the larger one. Nothing is duplicated.",
      measured: [{ label: "Removed", value: removed.toLocaleString() }],
    });
  }
  if (stats.balanced === false && stats.label_counts) {
    const n0 = stats.label_counts["0"] ?? 0;
    const n1 = stats.label_counts["1"] ?? 0;
    out.push({
      id: "imbalance",
      severity: "warning",
      title: "The written dataset is not balanced",
      detail: `Label 0 has ${n0.toLocaleString()} charts and label 1 has ${n1.toLocaleString()}. The run kept the classes as generated.`,
      measured: [
        { label: "Label 0", value: n0.toLocaleString() },
        { label: "Label 1", value: n1.toLocaleString() },
      ],
    });
  }
  if (breakdown && breakdown.incomplete_horizon > 0) {
    out.push({
      id: "horizon",
      severity: "info",
      title: `${breakdown.incomplete_horizon.toLocaleString()} windows had no complete horizon`,
      detail: "Those windows were excluded because the outcome would have needed prices after the dataset end.",
      measured: [{ label: "Excluded windows", value: breakdown.incomplete_horizon.toLocaleString() }],
    });
  }
  if (breakdown && breakdown.invalid_windows > 0) {
    out.push({
      id: "invalid",
      severity: "warning",
      title: `${breakdown.invalid_windows.toLocaleString()} windows had missing prices`,
      detail: "Windows with missing prices were not written.",
      measured: [{ label: "Skipped windows", value: breakdown.invalid_windows.toLocaleString() }],
    });
  }
  if (breakdown?.render_failed) {
    out.push({
      id: "render",
      severity: "warning",
      title: `${breakdown.render_failed.toLocaleString()} charts were not rendered`,
      detail: "The generation report recorded render failures. Those files are not in the dataset.",
      measured: [{ label: "Not rendered", value: breakdown.render_failed.toLocaleString() }],
    });
  }
  return sortFindings(out);
}

/** Chart names the generator writes: SYMBOL_YYYY-MM-DD_to_YYYY-MM-DD_labelN.png */
export function parseChartFilename(name: string): { symbol: string; start: string; end: string; label: string } | null {
  const match = name.match(/^(.+)_(\d{4}-\d{2}-\d{2})_to_(\d{4}-\d{2}-\d{2})_label(\d+)\.[a-z0-9]+$/i);
  if (!match) return null;
  return { symbol: match[1], start: match[2], end: match[3], label: match[4] };
}
