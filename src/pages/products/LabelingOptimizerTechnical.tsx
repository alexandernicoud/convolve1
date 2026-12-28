import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { ApiError, labelingOptimizerApi } from "@/lib/api";
import { useRunsStore } from "@/state/runsStore";
import {
  confirmRun,
  chargeRunCredits,
  resolveRunStartAccepted,
  resolveRunStartConflict,
  resolveRunStartRejected,
} from "@/state/creditsStore";
import { RunCost, RunCostHint } from "@/components/RunCostHint";
import { ExperimentSelector } from "@/features/review/components/ExperimentSelector";
import {
  ExperimentContextBar,
  parseExperimentId,
  rememberRunExperimentOrigin,
  withExperimentDestination,
} from "@/features/research/laboratory";
import {
  duplicateSubmissionRunId,
  isDuplicateSubmission,
  isOperationPayloadMismatch,
  operationConflictFromError,
  OperationConflictNotice,
  SubmissionUncertainty,
  type OperationConflictState,
} from "@/features/reliability";
import { Slider } from "@/components/ui/slider";
import FieldTip from "@/components/generator/FieldTip";
import StepSection from "@/components/generator/StepSection";
import { ToolIntro, toolUI } from "@/components/workspace/ToolUI";
import SymbolBasket from "@/components/generator/SymbolBasket";
import TestPeriodTimeline from "@/components/generator/TestPeriodTimeline";
import { isoDateString, parseIsoDate, startOfLocalDay } from "@/lib/generatorDates";
import { DateIsoInput } from "@/components/forms/DateIsoInput";
import { ConfigSide, KeyValueGrid, WarningNote, configGridClass, configMainClass, configPageClass, useConfigViewport, workspaceSurface } from "@/features/workspace";
import { NextRequiredProvider, NextRequiredTarget } from "@/features/workspace/nextRequired";
import { WorkspaceInfo } from "@/features/workspace/info";
import { OptimizerConfigAssist } from "@/features/labeling/pilot/optimizerAssistance";
import { useConfigurationGuidance } from "@/features/workflow/guidance/controller";
import { FixtureMonitor, usePreviewOffer, useTerminalPreview } from "@/features/workflow/guidance/preview";
import { useWorkflowPage } from "@/features/workflow/provider";
import { WorkflowCue } from "@/features/workflow/navigator";
import { OBJECTIVE_COPY, axisIsDistinct, combinationCount, roundTripPct, searchSizeMessage, type ObjectiveKey } from "@/features/labeling/searchPlan";
import { scopedPath } from "@/features/research/pilotRoutes";

const formSchema = z
  .object({
    symbol: z.string().min(1, "Symbol is required").toUpperCase(),
    start: z.string().min(1, "Start date is required"),
    end: z.string().min(1, "End date is required"),
    timeframe: z.enum(["1d", "1wk", "1mo"]),
    tp_min_pct: z.coerce.number().gt(0).max(50),
    tp_max_pct: z.coerce.number().gt(0).max(50),
    sl_min_pct: z.coerce.number().gt(0).max(50),
    sl_max_pct: z.coerce.number().gt(0).max(50),
    horizon_min: z.coerce.number().int().min(1).max(500),
    horizon_max: z.coerce.number().int().min(1).max(500),
    min_trades: z.coerce.number().int().min(1).max(5000),
    grid_tp_steps: z.coerce.number().int().min(5).max(80),
    grid_sl_steps: z.coerce.number().int().min(5).max(80),
    fee_rate_pct: z.coerce.number().min(0).max(1),
    objective: z.enum(["max_cagr", "max_sharpe", "max_winrate", "min_drawdown"]),
    reserve_eval: z.boolean(),
    selection_end: z.string(),
  })
  .refine((data) => parseIsoDate(data.start) != null, {
    message: "Start date must be a valid calendar date",
    path: ["start"],
  })
  .refine((data) => parseIsoDate(data.end) != null, {
    message: "End date must be a valid calendar date",
    path: ["end"],
  })
  .refine(
    (data) => {
      const startDate = parseIsoDate(data.start);
      const endDate = parseIsoDate(data.end);
      return !startDate || !endDate || startDate < endDate;
    },
    { message: "Start date must be before end date", path: ["end"] },
  )
  .refine((data) => data.tp_min_pct < data.tp_max_pct, {
    message: "TP min must be less than TP max",
    path: ["tp_max_pct"],
  })
  .refine((data) => data.sl_min_pct < data.sl_max_pct, {
    message: "SL min must be less than SL max",
    path: ["sl_max_pct"],
  })
  .refine((data) => data.horizon_min <= data.horizon_max, {
    message: "Horizon min cannot exceed max",
    path: ["horizon_max"],
  })
  .refine((data) => !data.reserve_eval || researchEndProblem(data.start, data.end, data.selection_end) == null, (data) => ({
    message: researchEndProblem(data.start, data.end, data.selection_end) ?? "",
    path: ["selection_end"],
  }))
  .refine((data) => data.timeframe === "1d", {
    message: "Weekly and monthly optimisation is not available. Daily bars are the only supported timeframe.",
    path: ["timeframe"],
  })
  .refine((data) => axisIsDistinct(data.tp_min_pct, data.tp_max_pct, data.grid_tp_steps), {
    message: "These take-profit bounds and the step count produce duplicate levels. Widen the range or use fewer steps.",
    path: ["grid_tp_steps"],
  })
  .refine((data) => axisIsDistinct(data.sl_min_pct, data.sl_max_pct, data.grid_sl_steps), {
    message: "These stop-loss bounds and the step count produce duplicate levels. Widen the range or use fewer steps.",
    path: ["grid_sl_steps"],
  })
  .refine(
    (data) => searchSizeMessage(combinationCount(data.grid_tp_steps, data.grid_sl_steps, data.horizon_min, data.horizon_max)) == null,
    (data) => ({
      message: searchSizeMessage(combinationCount(data.grid_tp_steps, data.grid_sl_steps, data.horizon_min, data.horizon_max)) ?? "",
      path: ["grid_tp_steps"],
    }),
  );

/** Same limits as the API (LO_MIN_RESEARCH_DAYS / LO_MIN_EVALUATION_DAYS). */
const MIN_RESEARCH_DAYS = 365;
const MIN_EVALUATION_DAYS = 60;

function researchEndProblem(start: string, end: string, sel: string): string | null {
  const s = parseIsoDate(start);
  const e = parseIsoDate(end);
  const r = parseIsoDate(sel);
  if (!s || !e || !r) return "Pick the last day of the research period";
  const days = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86_400_000);
  if (days(s, r) < MIN_RESEARCH_DAYS) return `The research period needs at least ${MIN_RESEARCH_DAYS} days`;
  if (days(r, e) < MIN_EVALUATION_DAYS) return `Leave at least ${MIN_EVALUATION_DAYS} days after it for evaluation`;
  return null;
}

function defaultResearchEnd(start: string, end: string): string {
  const s = parseIsoDate(start);
  const e = parseIsoDate(end);
  if (!s || !e) return end;
  return isoDateString(new Date(s.getTime() + (e.getTime() - s.getTime()) * 0.8));
}

type FormData = z.infer<typeof formSchema>;

const rangeSliderClass =
  "w-full py-1 [&_[data-orientation=horizontal]]:w-full [&_.bg-primary]:bg-white [&_[role=slider]]:border-white/40 [&_[role=slider]]:bg-[#0a0a0a]";

function defaultYesterdayIso(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return isoDateString(d);
}

function defaultFiveYearsAgoIso(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 5);
  return isoDateString(d);
}

function SearchPlan({
  symbol,
  start,
  end,
  reserve,
  selectionEnd,
  tpMin,
  tpMax,
  tpSteps,
  slMin,
  slMax,
  slSteps,
  horizonMin,
  horizonMax,
  objective,
  minTrades,
  feePct,
  blocker,
}: {
  symbol: string;
  start: string;
  end: string;
  reserve: boolean;
  selectionEnd: string;
  tpMin: number;
  tpMax: number;
  tpSteps: number;
  slMin: number;
  slMax: number;
  slSteps: number;
  horizonMin: number;
  horizonMax: number;
  objective: ObjectiveKey;
  minTrades: number;
  feePct: number;
  blocker: string | null;
}) {
  const horizons = Number.isInteger(horizonMin) && Number.isInteger(horizonMax) && horizonMax >= horizonMin ? horizonMax - horizonMin + 1 : 0;
  const requested = combinationCount(tpSteps, slSteps, horizonMin, horizonMax);
  const tooLarge = searchSizeMessage(requested);
  const objectiveCopy = OBJECTIVE_COPY[objective];
  return (
    <section className={`${workspaceSurface} space-y-3 p-3.5`} aria-label="Search plan">
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-[15px] font-semibold leading-5 text-[#FAFAFA]">Search plan</h2>
        <WorkspaceInfo label="What this plan counts">
          <p>Requested cells are take-profit steps × stop-loss steps × the number of integer horizons from the minimum through the maximum.</p>
          <p>The engine simulates that grid on daily bars. A cell is ranked only when the selected objective is finite and counted trades meet the minimum. Counted trades are take-profit and stop exits. Expiries are not counted.</p>
          <p>The credit quote uses the date window and the historical 125,000-cell grid. It does not change when this count changes, and a search above 125,000 cells is refused.</p>
        </WorkspaceInfo>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="text-[12px] text-[#FAFAFA]/45">Symbol</p>
          <p className="text-[13.5px] text-[#FAFAFA]/85">{symbol || "—"}</p>
        </div>
        <div className="min-w-0">
          <p className="text-[12px] text-[#FAFAFA]/45">Research end</p>
          <p className="text-[13.5px] text-[#FAFAFA]/85">{reserve ? selectionEnd || "—" : "Not reserved"}</p>
        </div>
        <div className="col-span-2 min-w-0">
          <p className="text-[12px] text-[#FAFAFA]/45">Window</p>
          <p className="font-digits text-[13.5px] tabular-nums text-[#FAFAFA]/85">{start && end ? `Daily bars · ${start} → ${end}` : "—"}</p>
        </div>
      </div>
      <KeyValueGrid
        cols={2}
        rows={[
          ["Requested cells", requested ? requested.toLocaleString("en-US") : "—"],
          ["Take-profit", `${tpMin}%–${tpMax}% · ${tpSteps}`],
          ["Stop-loss", `${slMin}%–${slMax}% · ${slSteps}`],
          ["Horizon", horizons ? `${horizonMin}–${horizonMax} bars · ${horizons}` : "—"],
          ["Objective", objectiveCopy ? `${objectiveCopy.direction} ${objectiveCopy.label}` : "—"],
          ["Same-bar rule", "Stop-loss first"],
          ["Minimum trades", Number.isFinite(minTrades) ? String(minTrades) : "—"],
          ["Costs", Number.isFinite(feePct) ? `${feePct}% per side · ${roundTripPct(feePct).toFixed(2)}% round trip` : "—"],
        ]}
      />
      {tooLarge ? <WarningNote>{tooLarge}</WarningNote> : null}
      <p className="text-[12.5px] leading-snug text-[#FAFAFA]/55">Weekly and monthly bars are not available. Horizon is a count of daily bars. The spread stays 0.01% per round trip.</p>
      {blocker || tooLarge ? <p className="text-[13px] text-red-300">{blocker || tooLarge}</p> : <p className="text-[13px] text-[#FAFAFA]/70">Ready to confirm. The search starts only after you choose Optimize labels.</p>}
    </section>
  );
}

export default function LabelingOptimizerTechnical({ pilot = false }: { pilot?: boolean }) {
  useConfigViewport(pilot);
  const navigate = useNavigate();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [searchParams] = useSearchParams();
  const [experimentFolderId, setExperimentFolderId] = useState(
    () => parseExperimentId(searchParams.get("experiment")) || parseExperimentId(searchParams.get("experiment_folder_id")) || "",
  );
  const [error, setError] = useState<string | null>(null);
  const [operationConflict, setOperationConflict] = useState<OperationConflictState | null>(null);
  const [lastSubmittedData, setLastSubmittedData] = useState<FormData | null>(null);
  // Independent configurations start with no ticker. Transferred / restored symbols are applied below.
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>([]);
  useWorkflowPage({
    instrument: "define",
    formAsset: null,
    requirement: selectedSymbols.length ? null : { label: "Choose a market instrument.", to: "/tools/optimizer" },
    evidence: null,
  });

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      symbol: "",
      start: defaultFiveYearsAgoIso(),
      end: defaultYesterdayIso(),
      timeframe: "1d",
      tp_min_pct: 1,
      tp_max_pct: 25,
      sl_min_pct: 1,
      sl_max_pct: 15,
      horizon_min: 1,
      horizon_max: 200,
      min_trades: 50,
      grid_tp_steps: 25,
      grid_sl_steps: 25,
      fee_rate_pct: 0.1,
      objective: "max_cagr",
      reserve_eval: false,
      selection_end: "",
    },
  });

  // Preserve explicitly transferred tickers (e.g. ?symbols=AAPL) without inventing a default.
  useEffect(() => {
    const raw = searchParams.get("symbols")?.trim() || searchParams.get("symbol")?.trim();
    if (!raw) return;
    const sym = raw.split(/[,\s]+/).map((s) => s.trim().toUpperCase()).find(Boolean);
    if (!sym || !/^[A-Z][A-Z0-9.-]{0,14}$/.test(sym)) return;
    setSelectedSymbols([sym]);
    setValue("symbol", sym, { shouldValidate: true, shouldDirty: false });
  }, [searchParams, setValue]);

  // Hydrate experiment destination from ?experiment= (T0-C3B-R). Do not overwrite an explicit form choice.
  useEffect(() => {
    const exp =
      parseExperimentId(searchParams.get("experiment")) ||
      parseExperimentId(searchParams.get("experiment_folder_id"));
    if (exp) setExperimentFolderId((prev) => prev || exp);
  }, [searchParams]);

  const tpMin = watch("tp_min_pct");
  const tpMax = watch("tp_max_pct");
  const slMin = watch("sl_min_pct");
  const slMax = watch("sl_max_pct");
  const tpSteps = watch("grid_tp_steps");
  const slSteps = watch("grid_sl_steps");
  const horizonMin = watch("horizon_min");
  const horizonMax = watch("horizon_max");
  const minTrades = watch("min_trades");
  const feePct = watch("fee_rate_pct");
  const objective = watch("objective");
  const startIso = watch("start");
  const endIso = watch("end");
  const reserveEval = watch("reserve_eval");
  const selectionEnd = watch("selection_end");
  const todayIsoMax = useMemo(() => isoDateString(startOfLocalDay(new Date())), []);
  const symbol = selectedSymbols[0] ?? "";
  const preview = usePreviewOffer("optimizer");
  const terminalPreview = useTerminalPreview("optimizer");
  useConfigurationGuidance(terminalPreview ?? preview ?? {
    active: pilot && !isSubmitting,
    items: !pilot
      ? []
      : !symbol
        ? [
            {
              id: "optimizer.market",
              instrument: "define",
              contextKey: "no-symbol",
              priority: 1,
              purpose: "The search needs a market.",
              headline: "Choose a market",
              explanation: "The search runs on one symbol and the dates on this form. No symbol is selected.",
              primaryLabel: "Choose a symbol",
              primaryTarget: "optimizer-symbol",
            },
          ]
        : [
            {
              id: "optimizer.search",
              instrument: "define",
              contextKey: `${symbol}:${startIso}:${endIso}`,
              priority: 4,
              purpose: "The grid is an in-sample search, not a trading result.",
              headline: "This grid is the search space",
              explanation: `Take-profit ${tpMin}–${tpMax}% and stop-loss ${slMin}–${slMax}% are the bounds being searched for ${symbol}. A cell that scores well in this window does not establish that it will trade profitably.`,
              primaryLabel: "Review the search space",
              primaryTarget: "[data-help='opt-grid']",
            },
          ],
  });

  const pricingParams = useMemo(() => ({ start: startIso, end: endIso }), [startIso, endIso]);
  const blocker =
    selectedSymbols.length === 0
      ? "Add a symbol."
      : errors.symbol?.message ||
        errors.start?.message ||
        errors.end?.message ||
        errors.selection_end?.message ||
        errors.timeframe?.message ||
        errors.tp_min_pct?.message ||
        errors.tp_max_pct?.message ||
        errors.sl_min_pct?.message ||
        errors.sl_max_pct?.message ||
        errors.grid_tp_steps?.message ||
        errors.grid_sl_steps?.message ||
        errors.horizon_min?.message ||
        errors.horizon_max?.message ||
        errors.min_trades?.message ||
        errors.fee_rate_pct?.message ||
        errors.objective?.message ||
        null;

  const submitOptimization = async (data: FormData, forceFreshOperation = false) => {
    setLastSubmittedData(data);
    const requestPayload = {
      symbol: data.symbol,
      start: data.start,
      end: data.end,
      timeframe: data.timeframe,
      tp_min_pct: data.tp_min_pct,
      tp_max_pct: data.tp_max_pct,
      sl_min_pct: data.sl_min_pct,
      sl_max_pct: data.sl_max_pct,
      horizon_min: data.horizon_min,
      horizon_max: data.horizon_max,
      min_trades: data.min_trades,
      grid_tp_steps: data.grid_tp_steps,
      grid_sl_steps: data.grid_sl_steps,
      fee_rate_pct: data.fee_rate_pct,
      objective: data.objective,
      ...(data.reserve_eval ? { selection_end: data.selection_end } : {}),
      ...(experimentFolderId ? { experiment_folder_id: experimentFolderId } : {}),
    };
    setOperationConflict(null);
    if (
      !(await confirmRun(
        "labeling-optimizer",
        { start: data.start, end: data.end },
        { payload: requestPayload, forceFreshOperation },
      ))
    ) {
      return;
    }
    setIsSubmitting(true);
    setError(null);

    try {
      const response = await labelingOptimizerApi.startRun(requestPayload);
      const route = withExperimentDestination(`/tools/optimizer/run/${response.run_id}`, experimentFolderId);
      rememberRunExperimentOrigin(response.run_id, experimentFolderId);
      resolveRunStartAccepted("labeling-optimizer", response.run_id, route);
      chargeRunCredits("labeling-optimizer");
      if (response.experiment_assignment?.status === "failed" && typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem(
            `convolve:assignment:${response.run_id}`,
            JSON.stringify(response.experiment_assignment),
          );
        } catch {
          /* ignore */
        }
      }

      useRunsStore.getState().registerRun({
        id: response.run_id,
        tool: "labeling-optimizer",
        status: "running",
        progress: 0,
        stage: "starting",
        message: "Initializing labeling optimizer...",
        route,
      });

      navigate(scopedPath(pilot, route));
    } catch (err) {
      const dupId = duplicateSubmissionRunId(err);
      if (isDuplicateSubmission(err) && dupId) {
        const route = withExperimentDestination(`/tools/optimizer/run/${dupId}`, experimentFolderId);
        rememberRunExperimentOrigin(dupId, experimentFolderId);
        resolveRunStartAccepted("labeling-optimizer", dupId, route);
        chargeRunCredits("labeling-optimizer");
        useRunsStore.getState().registerRun({
          id: dupId,
          tool: "labeling-optimizer",
          status: "running",
          progress: 0,
          stage: "starting",
          message: "Reconnecting to existing optimization...",
          route,
        });
        navigate(scopedPath(pilot, route));
        return;
      }
      if (isOperationPayloadMismatch(err)) {
        const conflict = operationConflictFromError(err);
        resolveRunStartConflict("labeling-optimizer", conflict?.existingRunId);
        setOperationConflict(conflict);
        setError(null);
        return;
      }
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        resolveRunStartRejected("labeling-optimizer");
      }
      setError(err instanceof Error ? err.message : "Failed to start optimization");
    } finally {
      setIsSubmitting(false);
    }
  };

  const onSubmit = (data: FormData) => void submitOptimization(data, false);

  const inputClass =
    "w-full rounded-lg border border-white/12 bg-[#0a0a0a]/70 h-10 px-3 text-[13px] text-white placeholder:text-white/35 focus:border-white/30 focus:outline-none focus:ring-1 focus:ring-white/50";
  const labelClass = toolUI.label;

  return (
    <NextRequiredProvider steps={[{ id: "symbol", done: selectedSymbols.length > 0 }]}>
    <div className={pilot ? `cv-workspace ${configPageClass} text-[#FAFAFA]` : "relative pb-8 text-white"}>
      <form onSubmit={handleSubmit(onSubmit)} className={pilot ? configGridClass : "space-y-4"}>
          <div className={pilot ? configMainClass : "contents"}>
            {preview ? <FixtureMonitor /> : null}
            {pilot ? null : <ToolIntro>Pick a symbol, set the calendar window, tune the TP/SL and horizon search grid, then run.</ToolIntro>}
            <ExperimentContextBar experimentFolderId={experimentFolderId || null} pilot={pilot} className="mb-3" />

            <NextRequiredTarget id="symbol">
            <div id="optimizer-symbol">
            <StepSection
              step={1}
              title="Choose symbol"
              status={selectedSymbols.length ? "done" : "todo"}
              description="Search Yahoo Finance the same way as the chart generator. This run uses a single ticker."
            >
              {pilot ? <WorkflowCue active={selectedSymbols.length === 0}>Choose a market instrument.</WorkflowCue> : null}
              <SymbolBasket
                selectedSymbols={selectedSymbols}
                maxSymbols={1}
                layout="split"
                tipText="Search by company or ticker. Pick a suggestion or press Enter. Choosing another ticker replaces the current one."
                placeholder="Search company or ticker"
                  onAdd={(sym) => {
                  setSelectedSymbols([sym]);
                  setValue("symbol", sym, { shouldValidate: true, shouldDirty: true });
                }}
                onRemove={() => {
                  setSelectedSymbols([]);
                  setValue("symbol", "", { shouldValidate: true, shouldDirty: true });
                }}
              />
              {errors.symbol && <p className="mt-2 text-xs text-red-400">{errors.symbol.message}</p>}
            </StepSection>
            </div>
            </NextRequiredTarget>

            <StepSection
              step={2}
              title="Set the analysis window"
              description="Drag the timeline handles or type dates — both stay in sync. Bars inside this range feed the labeling sweep."
            >
              <TestPeriodTimeline
                testStartIso={startIso}
                testEndIso={endIso}
                onTestStartChange={(iso) => setValue("start", iso, { shouldValidate: true, shouldDirty: true })}
                onTestEndChange={(iso) => setValue("end", iso, { shouldValidate: true, shouldDirty: true })}
                heading="Analysis period — drag handles"
                bandLabel="Analysis period"
                accent={pilot ? "mint" : "sky"}
                helperText={
                  pilot ? (
                    <>
                      The <span className="text-[#A6ECC8]">mint band</span> is the calendar span the optimizer
                      loads for{" "}
                      <strong className="text-white/85">{selectedSymbols[0] || "your symbol"}</strong>. Drag either
                      handle or edit the date fields below.
                    </>
                  ) : (
                    <>
                      The <span className="text-sky-200/90">blue band</span> is the calendar span the optimizer
                      loads for{" "}
                      <strong className="text-white/85">{selectedSymbols[0] || "your symbol"}</strong>. Drag either
                      handle or edit the date fields below.
                    </>
                  )
                }
              />

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" data-help="opt-window">
                <div>
                  <label className={labelClass}>
                    Start date <span className="text-[#e5e5e5]">*</span>
                    <FieldTip text="Same as the left timeline handle. Edit here or drag — both stay in sync." />
                  </label>
                  <DateIsoInput
                    value={startIso}
                    max={todayIsoMax}
                    onChange={(v) => setValue("start", v, { shouldValidate: true, shouldDirty: true })}
                    className={`${inputClass} font-mono`}
                  />
                  {errors.start && <p className="mt-1 text-xs text-red-400">{errors.start.message}</p>}
                </div>
                <div>
                  <label className={labelClass}>
                    End date <span className="text-[#e5e5e5]">*</span>
                    <FieldTip text="Same as the right timeline handle. Cannot be after today." />
                  </label>
                  <DateIsoInput
                    value={endIso}
                    max={todayIsoMax}
                    onChange={(v) => setValue("end", v, { shouldValidate: true, shouldDirty: true })}
                    className={`${inputClass} font-mono`}
                  />
                  {errors.end && <p className="mt-1 text-xs text-red-400">{errors.end.message}</p>}
                </div>
                <div className="sm:col-span-2 lg:col-span-1">
                  <label className={labelClass}>
                    Bar timeframe
                    <FieldTip text="Daily bars are the only timeframe this optimizer runs. Weekly and monthly are listed as unavailable and are rejected if submitted. Horizon is a count of daily bars." />
                  </label>
                  <select {...register("timeframe")} className={inputClass}>
                    <option value="1d">1 day</option>
                    <option value="1wk" disabled>1 week — not available</option>
                    <option value="1mo" disabled>1 month — not available</option>
                  </select>
                  <p className="mt-1 text-[11.5px] leading-snug text-white/45">Weekly and monthly optimisation is not available. This search uses daily bars.</p>
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <label className="flex items-center gap-2 text-[13px] text-white/75">
                    <input
                      type="checkbox"
                      checked={reserveEval}
                      onChange={(e) => {
                        setValue("reserve_eval", e.target.checked, { shouldValidate: true });
                        if (e.target.checked && !selectionEnd) setValue("selection_end", defaultResearchEnd(startIso, endIso), { shouldValidate: true });
                      }}
                      className="accent-white"
                    />
                    Reserve a later evaluation period
                    <FieldTip text="Candidates are ranked on the research period only. The bars after the research end are scored separately and shown next to each candidate; they never change the ranking." />
                  </label>
                  {reserveEval ? (
                    <div className="mt-3 max-w-xs">
                      <label className={labelClass}>Research period ends</label>
                      <DateIsoInput
                        value={selectionEnd}
                        max={todayIsoMax}
                        onChange={(v) => setValue("selection_end", v, { shouldValidate: true, shouldDirty: true })}
                        className={`${inputClass} font-mono`}
                      />
                      {errors.selection_end ? (
                        <p className="mt-1 text-xs text-red-400">{errors.selection_end.message}</p>
                      ) : (
                        <p className="mt-1 text-xs text-white/45">
                          Research {startIso} → {selectionEnd}; evaluation from the next trading day to {endIso}.
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            </StepSection>

            <StepSection
              step={3}
              title="Search grid & constraints"
              description="These bounds, steps, the fee, the minimum-trade rule and the objective are the search the engine runs."
            >
              <div className="space-y-5" data-help="opt-grid">
                <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-white/70">
                  Daily bars only. The grid is every take-profit step × every stop-loss step × every integer horizon in the
                  ranges below. A cell is ranked when the chosen objective is finite and counted trades meet the minimum.
                  Counted trades are take-profit and stop exits. Expiries are not counted. Searches above 125,000 cells are refused.
                </p>
                <div>
                  <div className="mb-2 flex items-center text-[12px] font-medium text-white/70">
                    Take-profit &amp; stop-loss ranges
                    <FieldTip text="Percent move from entry. The engine samples an inclusive grid between these bounds." />
                  </div>
                  <div className="grid gap-x-6 gap-y-4 lg:grid-cols-2">
                    <div>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="flex items-center text-[11px] text-[rgba(255,255,255,0.65)]">
                          Take-profit sweep
                          <FieldTip text="Inclusive take-profit levels, in percent. Duplicate levels are rejected rather than collapsed." />
                        </span>
                        <span className="font-mono text-[11px] text-[#a3a3a3]">
                          {tpMin.toFixed(1)}% — {tpMax.toFixed(1)}%
                        </span>
                      </div>
                      <Slider
                        className={rangeSliderClass}
                        min={0}
                        max={50}
                        step={0.5}
                        minStepsBetweenThumbs={1}
                        value={[tpMin, tpMax]}
                        onValueChange={(v) => {
                          setValue("tp_min_pct", v[0], { shouldValidate: true, shouldDirty: true });
                          setValue("tp_max_pct", v[1], { shouldValidate: true, shouldDirty: true });
                        }}
                      />
                      {(errors.tp_min_pct || errors.tp_max_pct) && (
                        <p className="mt-1 text-xs text-red-400">
                          {errors.tp_max_pct?.message ?? errors.tp_min_pct?.message}
                        </p>
                      )}
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="flex items-center text-[11px] text-[rgba(255,255,255,0.65)]">
                          Stop-loss sweep
                          <FieldTip text="Inclusive stop-loss levels, in percent. Duplicate levels are rejected rather than collapsed." />
                        </span>
                        <span className="font-mono text-[11px] text-[#a3a3a3]">
                          {slMin.toFixed(1)}% — {slMax.toFixed(1)}%
                        </span>
                      </div>
                      <Slider
                        className={rangeSliderClass}
                        min={0}
                        max={50}
                        step={0.5}
                        minStepsBetweenThumbs={1}
                        value={[slMin, slMax]}
                        onValueChange={(v) => {
                          setValue("sl_min_pct", v[0], { shouldValidate: true, shouldDirty: true });
                          setValue("sl_max_pct", v[1], { shouldValidate: true, shouldDirty: true });
                        }}
                      />
                      {(errors.sl_min_pct || errors.sl_max_pct) && (
                        <p className="mt-1 text-xs text-red-400">
                          {errors.sl_max_pct?.message ?? errors.sl_min_pct?.message}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  <div>
                    <label className={labelClass}>
                      Horizon min (bars)
                      <FieldTip text="Shortest horizon, in daily bars. Every integer from here through the maximum is searched." />
                    </label>
                    <input {...register("horizon_min")} type="number" className={inputClass} />
                    {errors.horizon_min && (
                      <p className="mt-1 text-xs text-red-400">{errors.horizon_min.message}</p>
                    )}
                  </div>
                  <div>
                    <label className={labelClass}>
                      Horizon max (bars)
                      <FieldTip text="Longest horizon, in daily bars. There is no separate horizon step." />
                    </label>
                    <input {...register("horizon_max")} type="number" className={inputClass} />
                    {errors.horizon_max && (
                      <p className="mt-1 text-xs text-red-400">{errors.horizon_max.message}</p>
                    )}
                  </div>
                  <div>
                    <label className={labelClass}>
                      TP grid steps
                      <FieldTip text="How many inclusive take-profit levels to evaluate between the minimum and the maximum." />
                    </label>
                    <input {...register("grid_tp_steps")} type="number" className={inputClass} />
                  </div>
                  <div>
                    <label className={labelClass}>
                      SL grid steps
                      <FieldTip text="How many inclusive stop-loss levels to evaluate between the minimum and the maximum." />
                    </label>
                    <input {...register("grid_sl_steps")} type="number" className={inputClass} />
                  </div>
                  <div>
                    <label className={labelClass}>
                      Minimum trades
                      <FieldTip text="A cell is eligible only when counted trades reach this number. Counted trades are take-profit and stop exits. Expiries are not counted. The CNN suitability flag is a separate 800-trade rule and is not this minimum." />
                    </label>
                    <input {...register("min_trades")} type="number" className={inputClass} />
                  </div>
                  <div>
                    <label className={labelClass}>
                      Fee rate (% per side)
                      <FieldTip text="Percent per side. The round trip is twice this fee plus a fixed 0.01% spread. 0.1 means 0.1% per side, which is 0.21% round trip." />
                    </label>
                    <input {...register("fee_rate_pct")} type="number" step="0.01" className={inputClass} />
                  </div>
                  <div>
                    <label className={labelClass}>
                      Objective
                      <FieldTip text="The column that ranks eligible cells. Sharpe here is a trade-level ratio, not a daily portfolio Sharpe. Take-profit share excludes expiries. Drawdown is realised linear equity." />
                    </label>
                    <select {...register("objective")} className={inputClass}>
                      <option value="max_cagr">Maximise compounded CAGR</option>
                      <option value="max_sharpe">Maximise trade-level Sharpe</option>
                      <option value="max_winrate">Maximise take-profit share</option>
                      <option value="min_drawdown">Minimise realised linear drawdown</option>
                    </select>
                  </div>
                </div>
              </div>
            </StepSection>
          </div>

          {pilot ? (
            <ConfigSide
              action={
                <div className="space-y-2">
                  <div className="mb-3 space-y-3">
                    <ExperimentSelector value={experimentFolderId} onChange={setExperimentFolderId} />
                    <SubmissionUncertainty
                      tool="labeling-optimizer"
                      resultsPath={(id) => scopedPath(pilot, `/tools/optimizer/run/${id}`)}
                    />
                    <OperationConflictNotice
                      conflict={operationConflict}
                      existingRunHref={
                        operationConflict?.existingRunId
                          ? scopedPath(pilot, `/tools/optimizer/run/${operationConflict.existingRunId}`)
                          : null
                      }
                      onRetryFresh={() => {
                        if (lastSubmittedData) void submitOptimization(lastSubmittedData, true);
                        else void handleSubmit((d) => submitOptimization(d, true))();
                      }}
                      onDismiss={() => setOperationConflict(null)}
                      busy={isSubmitting}
                    />
                  </div>
                  <NextRequiredTarget id="cta">
                  <button
                    type="submit"
                    data-help="opt-run"
                    disabled={isSubmitting || selectedSymbols.length === 0}
                    className={`${toolUI.primaryBtn} w-full border border-white/25`}
                  >
                    {isSubmitting ? (
                      <>
                        <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#0a0a0a]/30 border-t-[#0a0a0a]" />
                        Starting…
                      </>
                    ) : (
                      <>
                        Optimize labels <RunCost tool="labeling-optimizer" params={pricingParams} />
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                  </NextRequiredTarget>
                  <RunCostHint tool="labeling-optimizer" params={pricingParams} className="text-center" />
                </div>
              }
            >
              <div className="space-y-3">
                <SearchPlan
                  symbol={selectedSymbols[0] || ""}
                  start={startIso}
                  end={endIso}
                  reserve={reserveEval}
                  selectionEnd={selectionEnd}
                  tpMin={tpMin}
                  tpMax={tpMax}
                  tpSteps={tpSteps}
                  slMin={slMin}
                  slMax={slMax}
                  slSteps={slSteps}
                  horizonMin={horizonMin}
                  horizonMax={horizonMax}
                  objective={objective}
                  minTrades={minTrades}
                  feePct={feePct}
                  blocker={blocker}
                />
                {error ? (
                  <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3">
                    <p className="text-xs text-red-300">{error}</p>
                  </div>
                ) : null}
              </div>
            </ConfigSide>
          ) : (
            <div className="space-y-2">
              {error ? (
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3">
                  <p className="text-xs text-red-300">{error}</p>
                </div>
              ) : null}
              <ExperimentSelector value={experimentFolderId} onChange={setExperimentFolderId} />
              <SubmissionUncertainty
                tool="labeling-optimizer"
                resultsPath={(id) => scopedPath(pilot, `/tools/optimizer/run/${id}`)}
              />
              <OperationConflictNotice
                conflict={operationConflict}
                existingRunHref={
                  operationConflict?.existingRunId
                    ? scopedPath(pilot, `/tools/optimizer/run/${operationConflict.existingRunId}`)
                    : null
                }
                onRetryFresh={() => {
                  if (lastSubmittedData) void submitOptimization(lastSubmittedData, true);
                  else void handleSubmit((d) => submitOptimization(d, true))();
                }}
                onDismiss={() => setOperationConflict(null)}
                busy={isSubmitting}
              />
              <NextRequiredTarget id="cta">
              <button
                type="submit"
                data-help="opt-run"
                disabled={isSubmitting || selectedSymbols.length === 0}
                className={`${toolUI.primaryBtn} w-full border border-white/25`}
              >
                {isSubmitting ? (
                  <>
                    <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#0a0a0a]/30 border-t-[#0a0a0a]" />
                    Starting…
                  </>
                ) : (
                  <>
                    Optimize labels <RunCost tool="labeling-optimizer" params={pricingParams} />
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
              </NextRequiredTarget>
              <RunCostHint tool="labeling-optimizer" params={pricingParams} className="text-center" />
            </div>
          )}
      </form>
      {pilot ? <OptimizerConfigAssist /> : null}
    </div>
    </NextRequiredProvider>
  );
}
