/** First-model onboarding: intent persistence, catalog, and launch path. */

export const FIRST_MODEL_INTENT_KEY = "convolve.firstModel.intent";
export const FIRST_MODEL_PREVIEW_KEY = "convolve.firstModel.preview";

export type FirstModelInstrument = {
  ticker: string;
  name: string;
  logo: string;
  maxYears: number;
  ready: boolean;
  yearsReady: number[];
  datasetId?: string | null;
  coverageStart?: string | null;
  coverageEnd?: string | null;
};

export type FirstModelIntent = {
  symbol: string;
  years: number;
  action: "beginner-train";
  at: number;
  launchKey?: string;
};

export type FirstModelCatalogResponse = {
  preset: {
    id: string;
    version: string;
    architecture: string;
    epochs: number;
    batch_size: number;
    image_size: number;
    validation_method: string;
    val_split: number;
  };
  instruments: FirstModelInstrument[];
};

const LOGOS: Record<string, string> = {
  AAPL: "/marketing/logos/apple.svg",
  MSFT: "/marketing/logos/microsoft.svg",
  NVDA: "/marketing/logos/nvidia.svg",
  AMZN: "/marketing/logos/amazon.svg",
  GOOGL: "/marketing/logos/google.svg",
  META: "/marketing/logos/meta.svg",
  TSLA: "/marketing/logos/tesla.svg",
  AMD: "/marketing/logos/amd.svg",
  JPM: "/marketing/logos/jpmorgan.svg",
  COST: "/marketing/logos/costco.svg",
};

export function saveFirstModelIntent(partial: Omit<FirstModelIntent, "at"> & { at?: number }): void {
  try {
    const payload: FirstModelIntent = {
      symbol: partial.symbol.toUpperCase(),
      years: partial.years,
      action: "beginner-train",
      at: partial.at ?? Date.now(),
      launchKey: partial.launchKey,
    };
    sessionStorage.setItem(FIRST_MODEL_INTENT_KEY, JSON.stringify(payload));
    sessionStorage.setItem(
      FIRST_MODEL_PREVIEW_KEY,
      JSON.stringify({ symbol: payload.symbol, years: payload.years, at: payload.at })
    );
  } catch {
    /* private mode */
  }
}

export function readFirstModelIntent(): FirstModelIntent | null {
  try {
    const raw = sessionStorage.getItem(FIRST_MODEL_INTENT_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<FirstModelIntent>;
    if (typeof p.symbol !== "string" || typeof p.years !== "number") return null;
    return {
      symbol: p.symbol,
      years: p.years,
      action: "beginner-train",
      at: typeof p.at === "number" ? p.at : 0,
      launchKey: typeof p.launchKey === "string" ? p.launchKey : undefined,
    };
  } catch {
    return null;
  }
}

export function clearFirstModelIntent(): void {
  try {
    sessionStorage.removeItem(FIRST_MODEL_INTENT_KEY);
  } catch {
    /* */
  }
}

export function firstModelLaunchPath(symbol: string, years: number): string {
  const q = new URLSearchParams({ symbol: symbol.toUpperCase(), years: String(years) });
  return `/first-model/launch?${q.toString()}`;
}

/** @deprecated Prefer firstModelLaunchPath — kept for older links. */
export function firstModelTrainerPath(symbol: string, years: number): string {
  return firstModelLaunchPath(symbol, years);
}

export function saveFirstModelPreview(symbol: string, years: number): void {
  saveFirstModelIntent({ symbol, years, action: "beginner-train" });
}

export function readFirstModelPreview(): { symbol: string; years: number; at: number } | null {
  const i = readFirstModelIntent();
  return i ? { symbol: i.symbol, years: i.years, at: i.at } : null;
}

function decorate(instruments: FirstModelInstrument[]): FirstModelInstrument[] {
  return instruments.map((i) => ({
    ...i,
    logo: i.logo || LOGOS[i.ticker] || "/marketing/logos/microsoft.svg",
  }));
}

export async function readFirstModelCatalog(): Promise<FirstModelInstrument[] | null> {
  try {
    const res = await fetch("/api/first-model/catalog", { credentials: "include" });
    if (!res.ok) return null;
    const body = (await res.json()) as FirstModelCatalogResponse;
    return decorate(body.instruments || []);
  } catch {
    return null;
  }
}

export type FirstModelLaunchResult = {
  run_id: string;
  route: string;
  status: string;
  symbol: string;
  years: number;
  dataset_id: string;
  preset_id: string;
};

export async function launchFirstModel(args: {
  symbol: string;
  years: number;
  launchKey: string;
  headers?: Record<string, string>;
}): Promise<FirstModelLaunchResult> {
  const res = await fetch("/api/first-model/launch", {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...args.headers,
    },
    body: JSON.stringify({
      symbol: args.symbol.toUpperCase(),
      years: args.years,
      launch_key: args.launchKey,
    }),
  });
  if (!res.ok) {
    let detail = `Launch failed (${res.status})`;
    try {
      const err = await res.json();
      detail = err.detail || err.message || detail;
    } catch {
      /* */
    }
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return res.json();
}
