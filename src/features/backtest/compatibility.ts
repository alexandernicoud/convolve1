/**
 * Model-vs-dataset compatibility classification for Backtester & Research Library Picker.
 *
 * Distinguishes:
 *   - `compatible`: all core chart/labeling requirements match (may still carry methodological notes)
 *   - `incompatible`: confirmed hard contract violation (timeframe, chart style, lookback, image dim, SMA, TP/SL/horizon)
 *   - `insufficient_metadata`: no confirmed conflicts, but required fields are missing on model or dataset
 *
 * Preserves legacy `modelTestCompatibility` export for existing callers/tests.
 */
import type { ModelDatasetCompatibilityResult } from "@/lib/api";
import type { ResolvedModelRequirements } from "./modelRequirements";

export type CompatInput = {
  modelDatasetId?: string | null;
  modelSymbols?: string | null;
  modelTimeframe?: string | null;
  testDatasetId?: string | null;
  testSymbols?: string | null;
  testTimeframe?: string | null;
};

export type CompatResult = { state: "ok" | "warn" | "bad" | "pending" | "info"; value: string; detail?: string };

export function parseSymbols(s?: string | null): string[] {
  if (!s) return [];
  return [...new Set(s.split(/[\s,;/|]+/).map((x) => x.trim().toUpperCase()).filter(Boolean))];
}

export function modelTestCompatibility(c: CompatInput): CompatResult {
  if (!c.testDatasetId) return { state: "pending", value: "Checked after test data" };
  if (c.modelDatasetId && c.modelDatasetId === c.testDatasetId) {
    return {
      state: "bad",
      value: "Same dataset the model was trained on",
      detail: "Scores would be in-sample, not an independent test.",
    };
  }
  const ms = parseSymbols(c.modelSymbols);
  const ts = parseSymbols(c.testSymbols);
  const notes: string[] = [];
  let state: CompatResult["state"] = "ok";
  if (ms.length && ts.length) {
    const shared = ts.filter((s) => ms.includes(s));
    if (shared.length === 0) {
      state = "warn";
      notes.push(`Model trained on ${ms.join(", ")}, test set covers ${ts.join(", ")}: this measures transfer to other symbols.`);
    } else if (shared.length < ts.length) {
      state = "warn";
      notes.push(`Test set includes symbols the model was not trained on (${ts.filter((s) => !ms.includes(s)).join(", ")}).`);
    }
  }
  const mt = c.modelTimeframe?.trim().toLowerCase();
  const tt = c.testTimeframe?.trim().toLowerCase();
  if (mt && tt && mt !== tt) {
    state = "warn";
    notes.push(`Timeframe differs: model ${mt}, test set ${tt}.`);
  }
  if (!ms.length && !mt) return { state: "info", value: "Not enough model metadata to compare" };
  if (!ts.length && !tt) return { state: "info", value: "Not enough test-set metadata to compare" };
  if (state === "ok") return { state, value: "Symbols and timeframe match" };
  return { state, value: "Check symbols and timeframe", detail: notes.join(" ") };
}

export interface DatasetCompatibilitySubject {
  datasetId?: string | null;
  kind?: "training" | "test" | "unknown" | string | null;
  symbols?: string | null;
  timeframe?: string | null;
  useCandles?: boolean | null;
  timespanUnit?: string | null;
  timespanCount?: number | null;
  imageDimension?: number | null;
  useSma?: boolean | null;
  smaLength?: number | null;
  takeProfitFraction?: number | null;
  stopLossFraction?: number | null;
  horizonBars?: number | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  priceAdjustment?: string | null;
}

export interface CompatibilityMismatch {
  field: string;
  expected: string;
  actual: string;
  detail: string;
}

export interface CompatibilityMethodologicalNote {
  code: string;
  severity: "info" | "warning";
  detail: string;
}

export interface StructuredCompatibility {
  status: "compatible" | "incompatible" | "insufficient_metadata";
  source: "backend" | "client";
  hardMismatches: CompatibilityMismatch[];
  methodologicalNotes: CompatibilityMethodologicalNote[];
  missingFields: string[];
  summary: string;
}

export function fromBackendCompatibility(res: ModelDatasetCompatibilityResult): StructuredCompatibility {
  return {
    status: res.status,
    source: "backend",
    hardMismatches: res.hard_mismatches ?? [],
    methodologicalNotes: res.methodological_notes ?? [],
    missingFields: res.missing_fields ?? [],
    summary: res.summary,
  };
}

/**
 * Evaluate model-vs-dataset compatibility on the client (mirrors backend rules for picker rows & previews).
 * When backend compatibility is returned by `getDatasetCapabilities`, prefer `fromBackendCompatibility`.
 */
export function evaluateModelDatasetCompatibility(
  model: ResolvedModelRequirements | null,
  dataset: DatasetCompatibilitySubject | null,
): StructuredCompatibility {
  if (!model || !dataset) {
    return {
      status: "insufficient_metadata",
      source: "client",
      hardMismatches: [],
      methodologicalNotes: [],
      missingFields: ["selection"],
      summary: "Select both a model and a dataset to check compatibility.",
    };
  }

  if (model.source === "unavailable") {
    return {
      status: "insufficient_metadata",
      source: "client",
      hardMismatches: [],
      methodologicalNotes: [],
      missingFields: ["model metadata"],
      summary: "Model training metadata is unavailable; chart and label compatibility cannot be verified automatically.",
    };
  }

  const hard: CompatibilityMismatch[] = [];
  const notes: CompatibilityMethodologicalNote[] = [];
  const missing: string[] = [];

  if (model.timeframe && dataset.timeframe) {
    if (model.timeframe.trim().toLowerCase() !== dataset.timeframe.trim().toLowerCase()) {
      hard.push({
        field: "timeframe",
        expected: model.timeframe,
        actual: dataset.timeframe,
        detail: `Timeframe mismatch (model trained on ${model.timeframe}, dataset uses ${dataset.timeframe})`,
      });
    }
  } else {
    missing.push("timeframe");
  }

  if (model.useCandles !== null && dataset.useCandles != null) {
    if (model.useCandles !== dataset.useCandles) {
      const exp = model.useCandles ? "candlestick" : "line";
      const act = dataset.useCandles ? "candlestick" : "line";
      hard.push({
        field: "chart_representation",
        expected: exp,
        actual: act,
        detail: `Chart representation mismatch (model expects ${exp}, dataset has ${act})`,
      });
    }
  } else {
    missing.push("chart representation");
  }

  if (model.timespanUnit && model.timespanCount !== null && dataset.timespanUnit && dataset.timespanCount != null) {
    if (
      model.timespanUnit.trim().toLowerCase() !== dataset.timespanUnit.trim().toLowerCase() ||
      Number(model.timespanCount) !== Number(dataset.timespanCount)
    ) {
      hard.push({
        field: "lookback",
        expected: `${model.timespanCount} ${model.timespanUnit}`,
        actual: `${dataset.timespanCount} ${dataset.timespanUnit}`,
        detail: `Lookback mismatch (model expects ${model.timespanCount} ${model.timespanUnit}, dataset uses ${dataset.timespanCount} ${dataset.timespanUnit})`,
      });
    }
  } else {
    missing.push("lookback window");
  }

  if (model.imageDimension !== null && dataset.imageDimension != null) {
    if (Math.round(model.imageDimension) !== Math.round(dataset.imageDimension)) {
      hard.push({
        field: "image_dimension",
        expected: `${Math.round(model.imageDimension)}px`,
        actual: `${Math.round(dataset.imageDimension)}px`,
        detail: `Image dimension mismatch (model trained at ${Math.round(model.imageDimension)}px, dataset at ${Math.round(dataset.imageDimension)}px)`,
      });
    }
  }

  if (model.useSma !== null && dataset.useSma != null) {
    if (model.useSma !== dataset.useSma) {
      hard.push({
        field: "indicator_overlay",
        expected: model.useSma ? `SMA(${model.smaLength ?? "?"})` : "no SMA overlay",
        actual: dataset.useSma ? `SMA(${dataset.smaLength ?? "?"})` : "no SMA overlay",
        detail: "Moving-average overlay mismatch between model charts and dataset charts",
      });
    } else if (model.useSma && dataset.useSma && model.smaLength !== null && dataset.smaLength != null) {
      if (Math.round(model.smaLength) !== Math.round(dataset.smaLength)) {
        hard.push({
          field: "sma_length",
          expected: `SMA(${Math.round(model.smaLength)})`,
          actual: `SMA(${Math.round(dataset.smaLength)})`,
          detail: `SMA period mismatch (model expects SMA(${Math.round(model.smaLength)}), dataset uses SMA(${Math.round(dataset.smaLength)}))`,
        });
      }
    }
  }

  const labelChecks: Array<{
    field: string;
    label: string;
    mv: number | null;
    dv: number | null | undefined;
    isPct: boolean;
  }> = [
    { field: "take_profit", label: "Take-profit", mv: model.takeProfitFraction, dv: dataset.takeProfitFraction, isPct: true },
    { field: "stop_loss", label: "Stop-loss", mv: model.stopLossFraction, dv: dataset.stopLossFraction, isPct: true },
    { field: "horizon_bars", label: "Prediction horizon", mv: model.horizonBars, dv: dataset.horizonBars, isPct: false },
  ];
  for (const c of labelChecks) {
    if (c.mv !== null && c.dv != null) {
      if (Math.abs(c.mv - c.dv) > 1e-6) {
        const exp = c.isPct ? `${+(c.mv * 100).toFixed(4)}%` : `${Math.round(c.mv)} bars`;
        const act = c.isPct ? `${+(c.dv * 100).toFixed(4)}%` : `${Math.round(c.dv)} bars`;
        hard.push({
          field: c.field,
          expected: exp,
          actual: act,
          detail: `${c.label} mismatch (model trained on ${exp}, dataset labeled at ${act})`,
        });
      }
    } else {
      missing.push(c.label.toLowerCase());
    }
  }

  // Methodological disclosures (never treated as hard incompatibility)
  if (model.trainingDatasetId && dataset.datasetId && model.trainingDatasetId === dataset.datasetId) {
    notes.push({
      code: "in_sample_dataset",
      severity: "warning",
      detail: "Same dataset used to train the model (in-sample evaluation, not independent).",
    });
  } else if (dataset.kind === "training") {
    notes.push({
      code: "training_dataset_kind",
      severity: "warning",
      detail: "Training dataset selected rather than a dedicated test set; check chronological separation.",
    });
  }

  if (model.trainingPeriodStart && model.trainingPeriodEnd && dataset.periodStart && dataset.periodEnd) {
    const dsStart = String(dataset.periodStart).slice(0, 10);
    const dsEnd = String(dataset.periodEnd).slice(0, 10);
    const trStart = String(model.trainingPeriodStart).slice(0, 10);
    const trEnd = String(model.trainingPeriodEnd).slice(0, 10);
    if (dsStart <= trEnd && dsEnd >= trStart) {
      notes.push({
        code: "period_overlap",
        severity: "warning",
        detail: `Dataset period (${dsStart} → ${dsEnd}) overlaps model training dates (${trStart} → ${trEnd}).`,
      });
    }
  }

  const mSyms = parseSymbols(model.symbols);
  const dSyms = parseSymbols(dataset.symbols);
  if (mSyms.length > 0 && dSyms.length > 0) {
    const outside = dSyms.filter((s) => !mSyms.includes(s));
    if (outside.length > 0) {
      notes.push({
        code: "cross_asset_universe",
        severity: "info",
        detail: `Cross-asset generalisation test: model trained on ${mSyms.join(", ")}, evaluating on ${dSyms.join(", ")}.`,
      });
    }
  }

  if (model.priceAdjustment && dataset.priceAdjustment && model.priceAdjustment !== dataset.priceAdjustment) {
    notes.push({
      code: "price_adjustment_difference",
      severity: "warning",
      detail: `Price adjustment differs (model: ${model.priceAdjustment}, dataset: ${dataset.priceAdjustment}).`,
    });
  }

  if (hard.length > 0) {
    return {
      status: "incompatible",
      source: "client",
      hardMismatches: hard,
      methodologicalNotes: notes,
      missingFields: missing,
      summary: `${hard.length} requirement mismatch${hard.length === 1 ? "" : "es"}: ${hard.map((m) => m.detail).join("; ")}`,
    };
  }
  if (missing.length > 0) {
    return {
      status: "insufficient_metadata",
      source: "client",
      hardMismatches: [],
      methodologicalNotes: notes,
      missingFields: missing,
      summary: `No conflicts detected; ${missing.join(", ")} could not be verified from list metadata.`,
    };
  }
  return {
    status: "compatible",
    source: "client",
    hardMismatches: [],
    methodologicalNotes: notes,
    missingFields: [],
    summary: "Compatible with the model's recorded chart and labeling requirements.",
  };
}
