import { useCallback, useEffect, useState } from "react";
import { botsApi, type AnalyticsPeriod, type FleetAnalyticsPayload } from "@/lib/api";
import { readFleetCurrency, writeFleetCurrency } from "./prefs";

export function useFleetAnalytics(period: AnalyticsPeriod, currency: string | null) {
  const [data, setData] = useState<FleetAnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    void botsApi
      .getFleetAnalytics({ period, currency })
      .then((payload) => {
        if (!live) return;
        setData(payload);
        setError(null);
        if (payload.selected_currency) writeFleetCurrency(payload.selected_currency);
      })
      .catch((err) => {
        if (!live) return;
        setError(err instanceof Error ? err.message : "Could not load Fleet analytics.");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [period, currency, tick]);

  return { data, loading, error, refresh, rememberedCurrency: currency ?? readFleetCurrency() };
}
