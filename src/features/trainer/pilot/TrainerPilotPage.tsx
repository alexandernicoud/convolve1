import { ArrowLeft, ArrowRight } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import TestDataGeneratorModal from "@/components/TestDataGeneratorModal";
import { PilotAccess } from "./PilotAccess";
import { pilotSessionPath } from "./resultsModel";
import { ExperimentSelector } from "@/features/review/components/ExperimentSelector";
import { cx } from "@/features/review/components/primitives";
import { DEFAULT_ARCHITECTURE } from "@/features/trainer/architecture";
import {
  METHODOLOGY_COPY,
  SCHEDULE_LABEL,
  SELECTION_LABEL,
  describeOptions,
  type TrainingMethodology,
} from "@/features/trainer/options";
import { SplitPreviewView } from "@/features/trainer/SplitPreview";
import { STANDARD, useTrainerConfig, type TrainerConfigState } from "@/features/trainer/state";
import { fmtInt } from "@/lib/viz/format";
import { PilotDataSection } from "./PilotDataSection";
import { NextRequiredProvider, NextRequiredTarget } from "@/features/workspace/nextRequired";
import { PilotChoice, PilotMetaRows, PilotNumField, PilotSegmented, PilotWarning, pilotField, pilotHint, pilotLabel } from "./PilotFields";
import { PilotInfo } from "./PilotInfo";
import { PilotResearchSection } from "./PilotResearchSection";
import { PilotSection } from "./PilotSection";
import { PilotTrainingSection } from "./PilotTrainingSection";
import { TrainerPilotOverview, TrainerRunActions } from "./TrainerPilotOverview";
import { ConfigColumns, configPageClass } from "@/features/workspace/layout";
import { ExperimentContextBar } from "@/features/research/laboratory";
import { useWideLayout } from "@/features/workspace/responsive";
import { ComponentErrorBoundary } from "@/features/reliability/ErrorBoundary";
import { TrainerConfigAssistance } from "./trainerAssistance";
import { useConfigurationGuidance } from "@/features/workflow/guidance/controller";
import { FixtureMonitor, usePreviewOffer, useTerminalPreview } from "@/features/workflow/guidance/preview";
import { useWorkflowPage } from "@/features/workflow/provider";

const jumpTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

function MethodologySection({ s }: { s: TrainerConfigState }) {
  const { opts, setMethodology, isEconomic, economicBlockedReason } = s;
  return (
    <PilotSection
      id="pilot-methodology"
      index="01"
      title="Methodology"
      tour="train-methodology"
      help="train-methodology"
      description="How the saved checkpoint is chosen. The network always trains on binary cross-entropy."
      info={
        <PilotInfo label="About training methodology">
          <p>
            Both methodologies train the same way: the network minimises binary cross-entropy on the training charts. The
            methodology only decides which epoch's weights become the saved model.
          </p>
          <p>
            <span className="text-[#FAFAFA]">ML Training</span> picks the checkpoint by a statistical validation metric (loss,
            accuracy, AUC…), on an internal split or a separate validation dataset.
          </p>
          <p>
            <span className="text-[#FAFAFA]">Economic Training</span> picks it by the economic value of its predictions (ASV or
            VTR) on a separate, verified chronological validation dataset.
          </p>
          <p className="text-[#FAFAFA]/55">
            An economic score measured on the data used for selection is not independent evidence of profitability. Test a
            later period in the Backtester.
          </p>
        </PilotInfo>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {(["ml", "economic"] as TrainingMethodology[]).map((id) => {
          const copy = METHODOLOGY_COPY[id];
          const active = opts.training_methodology === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setMethodology(id)}
              aria-pressed={active}
              className={cx(
                "rounded-xl border px-4 py-4 text-left transition",
                active ? "border-[#FAFAFA]/70 bg-[#FAFAFA]/[0.04]" : "border-[#2E2E2E] bg-[#141414] hover:border-[#FAFAFA]/25",
              )}
            >
              <p className="flex items-center gap-2 text-[15px] font-medium text-[#FAFAFA]">
                <span
                  className={cx(
                    "h-2 w-2 rounded-full",
                    active ? "bg-[#FAFAFA]" : "border border-[#FAFAFA]/30",
                  )}
                  aria-hidden
                />
                {copy.title}
              </p>
              <p className="mt-1 text-[13.5px] text-[#FAFAFA]/70">{copy.subtitle}</p>
              <p className="mt-2 text-[13px] leading-relaxed text-[#FAFAFA]/45">{copy.description}</p>
            </button>
          );
        })}
      </div>
      {isEconomic && economicBlockedReason ? <PilotWarning>{economicBlockedReason}</PilotWarning> : null}
    </PilotSection>
  );
}

function ModelSection({ s }: { s: TrainerConfigState }) {
  const { config, setConfig, opts, patchOpts, catalog, selectedArch, previewArch } = s;
  const archOptions =
    catalog?.architectures.filter((a) => a.listed !== false || a.id === config.architecture) ?? [
      { id: DEFAULT_ARCHITECTURE, label: "Original (v1)" },
    ];
  return (
    <PilotSection
      id="pilot-model"
      index="03"
      title="Model"
      help="train-network"
      description="Name the saved model and choose the network it trains."
      aside={
        <span className="font-digits text-[13px] tabular-nums text-[#FAFAFA]/50">
          {previewArch.totalParams != null ? `${fmtInt(previewArch.totalParams)} parameters` : "image too small"}
        </span>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="block">
          <span className={pilotLabel}>
            Model name <span className="text-[#FAFAFA]/55">*</span>
          </span>
          <span className="relative block">
            <input
              type="text"
              value={config.model_name.replace(/\.keras$/i, "")}
              onChange={(e) => {
                const base = e.target.value.replace(/\.keras$/i, "").trim();
                setConfig({ ...config, model_name: base ? `${base}.keras` : "" });
              }}
              placeholder="e.g. aapl_daily_cnn"
              className={cx(pilotField, "pr-20")}
            />
            <span className="pointer-events-none absolute right-3 top-[calc(50%+3px)] -translate-y-1/2 rounded-md bg-[#FAFAFA]/[0.07] px-2 py-0.5 font-mono text-[12.5px] text-[#FAFAFA]/55">
              .keras
            </span>
          </span>
        </label>
        <label className="block" data-help="train-architecture">
          <span className={pilotLabel}>Network</span>
          <select
            value={config.architecture}
            onChange={(e) => {
              const next = catalog?.architectures.find((a) => a.id === e.target.value);
              setConfig({ ...config, architecture: e.target.value });
              if (!next?.supports_transfer && opts.transfer.mode !== "scratch") patchOpts({ transfer: { ...opts.transfer, mode: "scratch" } });
            }}
            className={pilotField}
          >
            {archOptions.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
                {"default" in a && a.default ? " · default" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="rounded-lg border border-[#2E2E2E] bg-[#141414]/60 px-3.5 py-3.5">
        <p className="text-[13.5px] leading-relaxed text-[#FAFAFA]/65">
          {selectedArch?.description ?? "The original Convolve CNN."}
          {selectedArch?.status_note ? ` ${selectedArch.status_note}` : ""}
          {config.architecture !== DEFAULT_ARCHITECTURE ? " Saved under its own identifier; existing models and bots are unaffected." : ""}
        </p>
        <div className="mt-3">
          <PilotMetaRows
            rows={[
              ["Model", selectedArch?.label ?? "Original (v1)"],
              ["Parameters", previewArch.totalParams != null ? fmtInt(previewArch.totalParams) : "image too small"],
              ["Input", `${previewArch.input[0]} × ${previewArch.input[1]} × 3`],
            ]}
          />
        </div>
        <details className="group mt-3 border-t border-[#2E2E2E] pt-3">
          <summary className="flex cursor-pointer list-none items-center justify-between text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]/85 [&::-webkit-details-marker]:hidden">
            {previewArch.stages ? "Stages" : `Layer by layer · ${previewArch.layers.length} layers`}
            <span className="text-[#FAFAFA]/40 group-open:hidden">Show</span>
            <span className="hidden text-[#FAFAFA]/40 group-open:inline">Hide</span>
          </summary>
          {previewArch.stages ? (
            <ol className="mt-2 space-y-1.5 text-[13px]">
              {previewArch.stages.map((st) => (
                <li key={st} className="border-t border-[#2E2E2E] pt-1.5 text-[#FAFAFA]/75">
                  {st}
                </li>
              ))}
            </ol>
          ) : (
            <table className="mt-2 w-full text-[13px]">
              <tbody>
                {previewArch.layers.map((l, i) => (
                  <tr key={i} className="border-t border-[#2E2E2E]">
                    <td className="py-1.5 text-[#FAFAFA]/80">{l.name}</td>
                    <td className="py-1.5 text-right font-digits tabular-nums text-[#FAFAFA]/50">{l.shape.join(" × ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </details>
      </div>

      {catalog?.accelerators.includes("gpu") ? (
        <div data-help="train-accelerator">
          <span className={pilotLabel}>Hardware</span>
          <PilotSegmented
            ariaLabel="Hardware"
            value={config.accelerator}
            options={[
              ["cpu", "CPU (standard)"],
              ["gpu", "GPU"],
            ]}
            onChange={(acc) => setConfig({ ...config, accelerator: acc })}
          />
          <p className={pilotHint}>
            Same network and float32 arithmetic on either; GPU results can differ from CPU in the last decimal places.
          </p>
        </div>
      ) : null}

      <div className="border-t border-[#2E2E2E] pt-5" data-help="train-transfer">
        <p className="mb-3 text-[14px] font-medium text-[#FAFAFA]/85">Starting weights</p>
        {selectedArch?.supports_transfer ? (
          <div className="space-y-3">
            <div className="grid gap-2">
              {(
                [
                  ["scratch", "From scratch", "Random initial weights, like every other network here."],
                  ["frozen", "ImageNet, frozen", "Only the new output layer trains. Fast, but ImageNet features describe photographs, not charts."],
                  ["fine_tune", "ImageNet, fine-tuned", "The last layers adapt to charts too. Batch normalization statistics stay frozen."],
                ] as const
              ).map(([mode, title, text]) => (
                <PilotChoice
                  key={mode}
                  type="radio"
                  name="pilot_transfer_mode"
                  checked={opts.transfer.mode === mode}
                  onChange={() => patchOpts({ transfer: { ...opts.transfer, mode } })}
                  title={title}
                  detail={text}
                />
              ))}
            </div>
            {opts.transfer.mode === "fine_tune" ? (
              <div className="sm:w-1/2">
                <PilotNumField
                  label="Layers to fine-tune (from the top)"
                  min={1}
                  max={300}
                  step={1}
                  integer
                  value={opts.transfer.trainable_layers}
                  onChange={(v) => {
                    if (v == null) return;
                    patchOpts({ transfer: { ...opts.transfer, trainable_layers: Math.round(v) } });
                  }}
                />
              </div>
            ) : null}
            <p className={pilotHint}>
              The network converts chart pixels to the input range the ImageNet weights expect inside the model, so Analysis Lab
              and the Backtester feed it exactly like any other model.
            </p>
          </div>
        ) : (
          <p className={pilotHint}>From scratch. Pretrained starting weights are available for EfficientNet-B0 only.</p>
        )}
      </div>
    </PilotSection>
  );
}

function ExperimentSection({ s }: { s: TrainerConfigState }) {
  const { experimentFolderId, setExperimentFolderId, trainingDataset, lineageGeneratorRunId } = s;
  return (
    <PilotSection
      id="pilot-experiment"
      index="06"
      title="Experiment"
      description="File the run in an experiment folder. Suggested from the dataset's lineage; you can change or leave it unassigned."
    >
      <div className="max-w-md">
        <ExperimentSelector
          value={experimentFolderId}
          onChange={setExperimentFolderId}
          sourceRefs={
            [
              trainingDataset?.dataset_id ? { kind: "dataset", asset_id: trainingDataset.dataset_id } : null,
              lineageGeneratorRunId ? { kind: "run", asset_id: lineageGeneratorRunId } : null,
            ].filter(Boolean) as { kind: string; asset_id: string }[]
          }
        />
      </div>
    </PilotSection>
  );
}

function ReviewPanel({ s }: { s: TrainerConfigState }) {
  const {
    config,
    opts,
    isEconomic,
    trainingDataset,
    datasetsById,
    selectedArch,
    previewArch,
    effEpochs,
    effValSplit,
    effSeed,
    economicBlockedReason,
    splitPreview,
    splitRefused,
    splitCountsText,
    changed,
    setReviewing,
  } = s;
  const rows: [string, string][] = [
    ["Methodology", isEconomic ? "Economic Training" : "ML Training"],
    ["Training objective", "Binary cross-entropy"],
    ["Checkpoint selection", SELECTION_LABEL[opts.selection_metric] ?? opts.selection_metric],
    [
      "Dataset",
      trainingDataset
        ? `${datasetsById[trainingDataset.dataset_id]?.display_name || datasetsById[trainingDataset.dataset_id]?.name || "Selected dataset"} · ${fmtInt(trainingDataset.summary.total_images)} charts`
        : config.folder_name || "—",
    ],
    ["Model file", config.model_name],
    ["Network", `${selectedArch?.label ?? "Original (v1)"}${previewArch.totalParams != null ? ` · ${fmtInt(previewArch.totalParams)} parameters` : ""}`],
    [
      "Training",
      `${previewArch.input[0]} × ${previewArch.input[1]} px · batch ${config.use_standard_config ? STANDARD.batch : config.batch_size} · up to ${effEpochs} epochs`,
    ],
    [
      "Validation",
      opts.validation_source === "external_dataset"
        ? `Separate dataset · ${
            opts.validation_dataset_id
              ? datasetsById[opts.validation_dataset_id]?.display_name ||
                datasetsById[opts.validation_dataset_id]?.name ||
                "Selected validation dataset"
              : "not selected"
          }`
        : `${opts.validation_method === "chronological" ? "Most recent period" : "Random sample"} · ${Math.round(effValSplit * 100)}% of training charts`,
    ],
    [
      "Early stopping",
      opts.early_stopping.enabled
        ? `${SELECTION_LABEL[opts.early_stopping.monitor] ?? opts.early_stopping.monitor} · patience ${opts.early_stopping.patience}`
        : "Disabled",
    ],
    ["LR schedule", SCHEDULE_LABEL[opts.lr_schedule.name] ?? opts.lr_schedule.name],
    ...(isEconomic
      ? ([
          ["Prediction threshold", String(opts.prediction_threshold)],
          ["Transaction costs", `${opts.economic_costs.commission_pct}% + ${opts.economic_costs.slippage_pct}% / side`],
          ["Economic eligibility", economicBlockedReason ? `Blocked — ${economicBlockedReason}` : "Ready"],
          ...(opts.selection_metric === "val_vtr"
            ? ([
                [
                  "VTR execution",
                  `capital ${opts.execution.starting_capital} · ${opts.execution.position_size_pct}% · max ${opts.execution.max_concurrent_positions} pos`,
                ],
              ] as [string, string][])
            : []),
        ] as [string, string][])
      : []),
    ["Hardware", config.accelerator === "gpu" ? "GPU" : "CPU"],
  ];

  return (
    <section
      className="space-y-5 rounded-2xl border border-[#2E2E2E] bg-[#0D0D0D] px-5 py-5 md:px-6"
      data-help="train-review"
      aria-label="Review before training"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[17px] font-semibold text-[#FAFAFA]">Review before training</h2>
        <button
          type="button"
          onClick={() => setReviewing(false)}
          className="flex items-center gap-1 text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Change settings
        </button>
      </div>
      <PilotMetaRows rows={rows} cols={2} />
      {trainingDataset ? (
        <details className="group border-t border-[#2E2E2E] pt-4" open={splitRefused}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[13.5px] text-[#FAFAFA]/75 [&::-webkit-details-marker]:hidden">
            <span>
              <span className="mr-2 text-[12.5px] text-[#FAFAFA]/45">Images</span>
              {splitCountsText}
            </span>
            <span className="shrink-0 text-[13px] text-[#FAFAFA]/45 group-open:hidden">Split details</span>
            <span className="hidden shrink-0 text-[13px] text-[#FAFAFA]/45 group-open:inline">Hide</span>
          </summary>
          <div className="mt-3">
            <SplitPreviewView {...splitPreview} />
          </div>
        </details>
      ) : (
        <p className="text-[13px] text-[#FAFAFA]/50">Server folder: the split is computed when training starts.</p>
      )}
      <details className="group border-t border-[#2E2E2E] pt-4">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[13.5px] text-[#FAFAFA]/75 [&::-webkit-details-marker]:hidden">
          <span>
            <span className="mr-2 text-[12.5px] text-[#FAFAFA]/45">Settings</span>
            {changed.size ? `${changed.size} section${changed.size === 1 ? "" : "s"} changed from the defaults` : "Defaults"}
          </span>
          <span className="shrink-0 text-[13px] text-[#FAFAFA]/45 group-open:hidden">Show all</span>
          <span className="hidden shrink-0 text-[13px] text-[#FAFAFA]/45 group-open:inline">Hide</span>
        </summary>
        <ul className="mt-2 list-disc space-y-1 pl-4 text-[13px] leading-relaxed text-[#FAFAFA]/65">
          {describeOptions(opts, effSeed).map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </details>
      {splitRefused ? <PilotWarning>Change the validation settings above; this split would make the run fail.</PilotWarning> : null}
      <p className="text-[13px] text-[#FAFAFA]/50">
        Press Train model in the overview to start. Training continues on the server if you leave this page.
      </p>
    </section>
  );
}

function PilotHeader() {
  const link = "text-[13px] text-[#FAFAFA]/55 transition hover:text-[#FAFAFA]";
  return (
    <nav aria-label="Trainer links" className="mb-4 flex flex-wrap justify-end gap-x-5 gap-y-2">
      <Link to="/tools/trainer?new=1" className={link}>
        Your models
      </Link>
      <Link to="/tools/run-log/trainer" className={link}>
        Previous runs
      </Link>
    </nav>
  );
}

function TrainerPilot() {
  const wide = useWideLayout();
  const [searchParams] = useSearchParams();
  const s = useTrainerConfig({ alwaysSplitPreview: true, stayOnForm: true, resultsPath: pilotSessionPath });
  const pinnedDataset = searchParams.get("datasetId");
  useWorkflowPage({
    instrument: "train",
    formAsset: s.trainingDataset?.dataset_id ? { kind: "dataset", id: s.trainingDataset.dataset_id } : null,
    requirement: s.trainingDataset || pinnedDataset
      ? null
      : { label: "Select or generate a training dataset.", to: "/tools/generator" },
    evidence: null,
  });
  const datasetKey = s.trainingDataset?.dataset_id || pinnedDataset || "";
  const validationMethod = s.opts.validation_method;
  const preview = usePreviewOffer("trainer");
  const terminalPreview = useTerminalPreview("trainer");
  useConfigurationGuidance(terminalPreview ?? preview ?? {
    active: !s.reviewing && !s.activeTrainerRun,
    items: !datasetKey
      ? [
          {
            id: "trainer.dataset",
            instrument: "train",
            contextKey: "none",
            priority: 1,
            purpose: "Training needs an existing dataset.",
            headline: "Select a training dataset",
            explanation: "Training reads a dataset already in your library. Opening this page does not create one, and it does not choose an architecture.",
            primaryLabel: "Select a dataset",
            primaryTarget: "pilot-data",
          },
        ]
      : validationMethod === "random"
        ? [
            {
              id: "trainer.validation",
              instrument: "train",
              contextKey: `${datasetKey}:random`,
              priority: 3,
              purpose: "Random holdout mixes neighbouring charts.",
              headline: "Random validation mixes the period",
              explanation: "This holdout is a random share of the same dataset. Neighbouring charts overlap, so the score reads higher than a later period. It is not an economic result.",
              primaryLabel: "Review validation",
              primaryTarget: "[data-help='train-validation-method']",
            },
          ]
        : [
            {
              id: "trainer.validation",
              instrument: "train",
              contextKey: `${datasetKey}:${validationMethod}`,
              priority: 4,
              purpose: "A validation score is not a trading result.",
              headline: "The validation score is not a trading result",
              explanation: "The most recent share of this dataset is held out for the validation score. That score does not measure trading profit and does not make the model ready to deploy.",
              primaryLabel: "Review validation",
              primaryTarget: "[data-help='train-validation-method']",
            },
          ],
  });
  const {
    activeTrainerRun,
    error,
    reviewing,
    reviewRef,
    validationGenOpen,
    setValidationGenOpen,
    validationFittingSourceKey,
    setValidationGenRunId,
    setValidationGenMessage,
  } = s;

  return (
    <NextRequiredProvider steps={[{ id: "dataset", done: Boolean(s.trainingDataset), pending: Boolean(s.inheritedResolving) }]}>
    <div className={`${configPageClass} font-sans text-[#FAFAFA]`}>
      {preview ? <FixtureMonitor /> : null}
      <ExperimentContextBar experimentFolderId={s.experimentFolderId || null} className="mb-3" />
      <div className="shrink-0"><PilotHeader /></div>
      <TrainerConfigAssistance state={s} />

      {activeTrainerRun ? (
        <Link
          to={pilotSessionPath(activeTrainerRun.id)}
          className="mb-5 flex shrink-0 items-center justify-between gap-3 rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-4 py-3 text-[13.5px] text-[#FAFAFA]/80 transition hover:border-[#FAFAFA]/30"
        >
          <span className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#A6ECC8]" aria-hidden />
            A training run is in progress. A new run may wait in the queue until it finishes.
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap text-[#FAFAFA]">
            Open session <ArrowRight className="h-4 w-4" aria-hidden />
          </span>
        </Link>
      ) : null}

      <ConfigColumns
        action={<NextRequiredTarget id="cta"><TrainerRunActions s={s} framed={!wide} /></NextRequiredTarget>}
        main={<div className="space-y-5">
          <MethodologySection s={s} />
          <ComponentErrorBoundary label="Training and validation data" resetKey="pilot-data">
            <PilotDataSection s={s} />
          </ComponentErrorBoundary>
          <ModelSection s={s} />
          <PilotTrainingSection s={s} />
          <PilotResearchSection s={s} />
          <ExperimentSection s={s} />

          {error ? (
            <div className="rounded-xl border border-red-400/25 bg-red-400/[0.06] px-4 py-3 text-[13.5px] text-red-100/90" role="alert">
              {error}
            </div>
          ) : null}

          {reviewing ? (
            <div ref={reviewRef}>
              <ReviewPanel s={s} />
            </div>
          ) : null}
        </div>}
        overview={<TrainerPilotOverview s={s} onJump={jumpTo} actions={false} />}
      />

      <TestDataGeneratorModal
        isOpen={validationGenOpen}
        onClose={() => setValidationGenOpen(false)}
        purpose="validation"
        defaultSourceKey={validationFittingSourceKey}
        onGenerationStarted={(runId) => {
          setValidationGenRunId(runId);
          setValidationGenMessage("Generating validation dataset…");
        }}
      />
    </div>
    </NextRequiredProvider>
  );
}

/** Pilot of the redesigned Trainer configuration (`/tools/trainer`); dev builds and admins only. */
export default function TrainerPilotPage() {
  return (
    <PilotAccess>
      <TrainerPilot />
    </PilotAccess>
  );
}
