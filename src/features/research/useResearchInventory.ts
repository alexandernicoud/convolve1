/**
 * Lightweight research inventory for instrument pickers.
 * Uses the existing Search Hub overview (metadata only — no archives or weights).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { reviewApi, type ExperimentFolder, type ReviewOverviewResponse } from "@/lib/api";
import {
  buildDatasetChoices,
  buildModelChoices,
  type ResearchDatasetChoice,
  type ResearchModelChoice,
} from "./artifactIdentity";

export type ResearchInventory = {
  loading: boolean;
  error: string | null;
  datasets: ResearchDatasetChoice[];
  models: ResearchModelChoice[];
  experiments: ExperimentFolder[];
  overview: ReviewOverviewResponse | null;
  reload: (force?: boolean) => Promise<void>;
};

let cachedOverview: ReviewOverviewResponse | null = null;
let cachedAt = 0;
const CACHE_MS = 15_000;
let inflight: Promise<ReviewOverviewResponse> | null = null;

async function loadOverview(force = false): Promise<ReviewOverviewResponse> {
  if (!force && cachedOverview && Date.now() - cachedAt < CACHE_MS) return cachedOverview;
  if (!force && inflight) return inflight;
  inflight = reviewApi
    .getOverview()
    .then((data) => {
      cachedOverview = data;
      cachedAt = Date.now();
      return data;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function useResearchInventory(enabled = true): ResearchInventory {
  const [overview, setOverview] = useState<ReviewOverviewResponse | null>(cachedOverview);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async (force = true) => {
    setFetching(true);
    setError(null);
    try {
      const data = await loadOverview(force);
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load research library");
    } finally {
      setFetching(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reload(false);
  }, [enabled, reload]);

  // Treat the initial pre-effect render while open & uncached as loading so pickers never flash empty states.
  const loading = fetching || (enabled && !overview && !error);

  const experiments = useMemo(
    () => (overview?.experiments ?? []).filter((e) => !e.archived).sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0)),
    [overview],
  );
  const datasets = useMemo(() => {
    if (!overview) return [];
    try {
      return buildDatasetChoices(overview.datasets ?? [], experiments);
    } catch (err) {
      if (typeof console !== "undefined") console.error("[research-inventory] dataset choices", err);
      return [];
    }
  }, [overview, experiments]);
  const models = useMemo(() => {
    if (!overview) return [];
    try {
      return buildModelChoices(overview.models ?? [], experiments);
    } catch (err) {
      if (typeof console !== "undefined") console.error("[research-inventory] model choices", err);
      return [];
    }
  }, [overview, experiments]);

  return { loading, error, datasets, models, experiments, overview, reload };
}
