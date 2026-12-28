import { lazy, Suspense, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Check, ChevronDown, Loader2, Sparkles, Upload } from "lucide-react";
import DatasetUploader from "@/components/DatasetUploader";
import { cx } from "@/features/review/components/primitives";
import { datasetListLabel } from "@/features/review/lib/naming";
import type { ResearchDatasetChoice } from "@/features/research/artifactIdentity";
import { ComponentErrorBoundary } from "@/features/reliability/ErrorBoundary";
import { SkeletonPickerRows } from "@/components/skeleton/Skeleton";
import { SECTION_COPY, type AdvancedOptions } from "@/features/trainer/options";
import { SplitPreviewView } from "@/features/trainer/SplitPreview";
import type { TrainerConfigState } from "@/features/trainer/state";
import { fmtInt } from "@/lib/viz/format";
import {
  PilotChoice,
  PilotMetaRows,
  PilotNumField,
  PilotWarning,
  pilotField,
  pilotHint,
  pilotLabel,
  pilotSubtle,
} from "./PilotFields";
import { PilotInfo } from "./PilotInfo";
import { PilotGroup, PilotSection } from "./PilotSection";
import { WorkflowCue } from "@/features/workflow/navigator";
import { NextRequiredTarget } from "@/features/workspace/nextRequired";
import { InheritedArtifactStatus } from "@/features/research/InheritedArtifactStatus";

const PILOT_PATH = "/tools/trainer";

/** Lazy so a picker-module failure cannot blank the Trainer form on load. */
const ResearchArtifactPickerLazy = lazy(() =>
  import("@/features/research/ResearchArtifactPicker").then((m) => ({ default: m.ResearchArtifactPicker })),
);

type PickerBridgeProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  selectedKey?: string | null;
  selectedKeys?: string[];
  excludeTrainingId?: string | null;
  requireExtracted?: boolean;
  initialExperimentId?: string | null;
  onPicked: (payload: { datasetId: string | null; generatorRunId: string | null; selectionMode: "extracted" | "archive"; totalImages: number | null }) => void;
};

function ResearchLibraryPickerBridge({
  open,
  onOpenChange,
  title,
  description,
  selectedKey,
  selectedKeys,
  excludeTrainingId,
  requireExtracted,
  initialExperimentId,
  onPicked,
}: PickerBridgeProps) {
  if (!open) return null;
  return (
    <ComponentErrorBoundary label="Research library picker" resetKey={title}>
      <Suspense
        fallback={
          <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-3">
            <SkeletonPickerRows rows={3} label="Opening research library" />
          </div>
        }
      >
        <ResearchArtifactPickerLazy
          open={open}
          onOpenChange={onOpenChange}
          category="dataset"
          datasetIntent="training"
          initialExperimentId={initialExperimentId}
          title={title}
          description={description}
          selectedKey={selectedKey}
          selectedKeys={selectedKeys}
          filter={(item) => item.category === "dataset" && item.kind !== "test"}
          eligibility={(item) => {
            if (item.category !== "dataset") return { ok: false, reason: "Not a dataset." };
            if (item.kind === "test") return { ok: false, reason: "Test sets are for backtests, not training." };
            if (requireExtracted && !item.datasetId) {
              return { ok: false, reason: "Archive only — import or extract before using for validation." };
            }
            if (excludeTrainingId && item.datasetId === excludeTrainingId) {
              return { ok: false, reason: "Already selected as the training dataset." };
            }
            if (!item.datasetId && !item.generatorRunId) {
              return { ok: false, reason: "No usable training identifier." };
            }
            return { ok: true };
          }}
          onSelect={(item) => {
            if (item.category !== "dataset") return;
            onPicked({
              datasetId: item.datasetId,
              generatorRunId: item.generatorRunId,
              selectionMode: item.selectionMode,
              totalImages: item.totalImages,
            });
            onOpenChange(false);
          }}
          emptyLabel="No matching datasets found."
        />
      </Suspense>
    </ComponentErrorBoundary>
  );
}

function ValidationDatasetSelect({ s, economic }: { s: TrainerConfigState; economic: boolean }) {
  const { opts, patchOpts, selectValidationDataset, trainingDataset, validationDatasetChoices, datasetsById } = s;
  const [pickerOpen, setPickerOpen] = useState(false);
  const selectedMeta = opts.validation_dataset_id ? datasetsById[opts.validation_dataset_id] : null;
  const selectedLabel = selectedMeta
    ? datasetListLabel(selectedMeta)
    : opts.validation_dataset_id
      ? "Selected validation dataset"
      : null;

  return (
    <div className="space-y-2">
      <label className="block">
        <span className={pilotLabel}>{economic ? "Natural chronological validation dataset" : "Validation dataset"}</span>
        <select
          className={pilotField}
          value={opts.validation_dataset_id ?? ""}
          onChange={(e) =>
            patchOpts(
              economic
                ? {
                    validation_source: "external_dataset",
                    validation_method: "chronological",
                    validation_dataset_id: e.target.value ? e.target.value : null,
                  }
                : { validation_dataset_id: e.target.value ? e.target.value : null },
            )
          }
        >
          <option value="">Select a dataset…</option>
          {validationDatasetChoices.map((d) => (
            <option key={d.dataset_id} value={d.dataset_id}>
              {datasetListLabel(d)}
              {d.kind === "test" ? " · test" : d.kind === "training" ? " · training" : ""}
              {d.total_images != null ? ` · ${fmtInt(d.total_images)} charts` : ""}
            </option>
          ))}
        </select>
      </label>
      {selectedLabel ? <p className="text-[12.5px] text-[#FAFAFA]/50">{selectedLabel}</p> : null}
      <button type="button" className={pilotSubtle} onClick={() => setPickerOpen(true)}>
        Browse research library
      </button>
      <ResearchLibraryPickerBridge
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        title={economic ? "Select chronological validation dataset" : "Select validation dataset"}
        description="Only registered extracted datasets can be used for validation. Experiment membership does not establish independence from the training set."
        selectedKey={opts.validation_dataset_id}
        excludeTrainingId={trainingDataset?.dataset_id}
        requireExtracted
        initialExperimentId={s.experimentFolderId || null}
        onPicked={(payload) => {
          if (!payload.datasetId) return;
          const choice: ResearchDatasetChoice = {
            category: "dataset",
            key: payload.datasetId,
            title: "",
            subtitle: "",
            kind: "training",
            selectionMode: "extracted",
            datasetId: payload.datasetId,
            generatorRunId: payload.generatorRunId,
            testdataRunId: null,
            overviewId: payload.datasetId,
            archiveOverviewId: null,
            orgIds: [payload.datasetId],
            favorite: false,
            archived: false,
            symbols: null,
            timeframe: null,
            periodStart: null,
            periodEnd: null,
            totalImages: payload.totalImages,
            takeProfit: null,
            stopLoss: null,
            horizonBars: null,
            timespanUnit: null,
            timespanCount: null,
            createdAt: null,
            experimentIds: [],
            experimentNames: [],
            representation: "extracted",
            searchText: "",
          };
          selectValidationDataset(choice, economic);
        }}
      />
    </div>
  );
}

function ValidationDatasetCreateControls({ s }: { s: TrainerConfigState }) {
  const { openValidationGenerator, trainingDataset, validationGenRunId, validationGenMessage, validationFittingSourceKey } = s;
  return (
    <div className="space-y-2">
      <button type="button" onClick={openValidationGenerator} disabled={!trainingDataset || !!validationGenRunId} className={pilotSubtle}>
        {validationGenRunId ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Sparkles className="h-3.5 w-3.5" aria-hidden />}
        {validationGenRunId ? "Generating validation dataset…" : "Create fitting validation dataset"}
      </button>
      <p className={pilotHint}>
        Stays on this page. Copies chart settings from your training data and builds a later period (overlap blocked). When it
        finishes, it is selected automatically.
      </p>
      {validationGenMessage ? <p className="text-[13px] text-[#FAFAFA]/65">{validationGenMessage}</p> : null}
      {!trainingDataset ? (
        <PilotWarning>Pick a training dataset above before creating validation charts.</PilotWarning>
      ) : !validationFittingSourceKey ? (
        <PilotWarning>This training dataset has no linked generator run, so settings may need confirming in the dialog.</PilotWarning>
      ) : null}
    </div>
  );
}

function DatasetSources({ s }: { s: TrainerConfigState }) {
  const navigate = useNavigate();
  const {
    config,
    setConfig,
    setError,
    trainingDataset,
    manualUploadedDataset,
    setManualUploadedDataset,
    libraryDataset,
    setLibraryDataset,
    ingestingGenZip,
    loadedGeneratorRunIdRef,
    preferredGeneratorRunId,
    setPreferredGeneratorRunId,
    chartGenRunsWithZip,
    latestCompletedChartGen,
    genRunLabel,
    datasetsById,
    datasetCardMeta,
    selectResearchDataset,
    importPinnedGenerator,
    pinnedGeneratorNeedsImport,
    setShowUpload,
    showChangeDataset,
    setShowChangeDataset,
    showServerFolder,
    setShowServerFolder,
    uploadModeOpen,
    usingLatestGenerated,
    convolveDatasetReady,
  } = s;
  const [pickerOpen, setPickerOpen] = useState(false);

  const inspectHref = datasetCardMeta?.datasetId
    ? `/tools/run-log?tab=datasets&inspect=${encodeURIComponent(`dataset:${datasetCardMeta.datasetId}`)}`
    : datasetCardMeta?.generatorRunId
      ? `/tools/run-log?tab=datasets&inspect=${encodeURIComponent(`dataset:generated:${datasetCardMeta.generatorRunId}`)}`
      : null;
  const originalHref = datasetCardMeta?.generatorRunId
    ? `/tools/generator/runs/${encodeURIComponent(datasetCardMeta.generatorRunId)}`
    : null;

  return (
    <NextRequiredTarget id="dataset">
    <div className="space-y-3" data-tour="train-dataset" data-help="train-dataset">
      {s.inheritedResolving && !manualUploadedDataset ? (
        <InheritedArtifactStatus
          loading
          loadingText="Loading your generated dataset..."
          name={
            (s.wantedDatasetId && (datasetsById[s.wantedDatasetId]?.display_name || datasetsById[s.wantedDatasetId]?.name)) ||
            null
          }
          instrument={(s.wantedDatasetId && datasetsById[s.wantedDatasetId]?.symbols) || null}
          onChooseAnother={() => {
            s.setInheritedCancelled(true);
            s.setLibraryDataset(null);
          }}
        />
      ) : s.inheritedLoadError && !manualUploadedDataset ? (
        <InheritedArtifactStatus
          loading={false}
          error={s.inheritedLoadError}
          loadingText="Loading your generated dataset..."
          onRetry={() => void s.refreshDatasets()}
          onChooseAnother={() => {
            s.setInheritedCancelled(true);
            s.setLibraryDataset(null);
          }}
        />
      ) : ingestingGenZip && !manualUploadedDataset ? (
        <p className="flex items-center gap-2 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3.5 py-3 text-[13.5px] text-[#FAFAFA]/70">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
          Importing generator dataset…
        </p>
      ) : null}

      {!uploadModeOpen && convolveDatasetReady && datasetCardMeta ? (
        <div className="rounded-xl border border-[#2E2E2E] bg-[#141414] px-4 py-4" data-help="train-dataset-selected">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[13px] text-[#FAFAFA]/80">
                <Check className="h-3.5 w-3.5" aria-hidden />
                {usingLatestGenerated ? "Latest generated dataset · ready to train" : "Selected dataset · ready to train"}
              </p>
              <p className="mt-1.5 truncate text-[15px] font-medium text-[#FAFAFA]">{datasetCardMeta.name}</p>
            </div>
            <button
              type="button"
              data-help="train-dataset-change"
              onClick={() => setShowChangeDataset((v) => !v)}
              className={pilotSubtle}
              aria-expanded={showChangeDataset}
            >
              {showChangeDataset ? "Hide picker" : "Change dataset"}
            </button>
          </div>
          <div className="mt-4">
            <PilotMetaRows
              rows={(
                [
                  ["Stock(s)", datasetCardMeta.symbols],
                  ["Timeframe", datasetCardMeta.timeframe],
                  ["Historical period", datasetCardMeta.period],
                  ["Chart window", datasetCardMeta.lookback],
                  ["TP / SL", datasetCardMeta.tpSl],
                  ["Horizon", datasetCardMeta.horizon],
                  ["Images", fmtInt(datasetCardMeta.images)],
                ] as [string, string | null][]
              )
                .filter(([, v]) => v != null && v !== "")
                .map(([k, v]) => [k, v as string])}
            />
          </div>
          {datasetCardMeta.labeling ? <p className="mt-3 text-[13px] text-[#FAFAFA]/45">{datasetCardMeta.labeling}</p> : null}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
            {inspectHref ? (
              <Link to={inspectHref} className="text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]">
                Inspect in Search Hub
              </Link>
            ) : null}
            {originalHref ? (
              <Link to={originalHref} className="text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]">
                Open original research
              </Link>
            ) : null}
            <button type="button" className="text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]" onClick={() => setPickerOpen(true)}>
              Browse research library
            </button>
          </div>
        </div>
      ) : null}

      {!uploadModeOpen && !convolveDatasetReady && !ingestingGenZip && !s.inheritedResolving && !s.inheritedLoadError ? (
        <div className="space-y-2">
          <p className="text-[13.5px] text-[#FAFAFA]/60">
            {chartGenRunsWithZip.length === 0
              ? "No completed chart generator run with a dataset yet. Generate one first, or upload an external ZIP."
              : pinnedGeneratorNeedsImport
                ? "This generator run has no registered dataset yet. Importing it creates the training record. Opening this page does not."
                : "Choose a generator dataset below, browse your research library, or upload an external ZIP."}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={pilotSubtle} onClick={() => setPickerOpen(true)}>
              Browse research library
            </button>
            {pinnedGeneratorNeedsImport ? (
              <button type="button" className={pilotSubtle} onClick={importPinnedGenerator}>
                Import this generated dataset
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!uploadModeOpen && (showChangeDataset || !convolveDatasetReady) ? (
        <div className="space-y-3" data-help="train-dataset-picker">
          {chartGenRunsWithZip.length > 0 ? (
            <label className="block">
              <span className={pilotLabel}>Dataset from generator run</span>
              <select
                value={preferredGeneratorRunId ?? ""}
                onChange={(e) => {
                  const v = e.target.value.trim();
                  loadedGeneratorRunIdRef.current = null;
                  setPreferredGeneratorRunId(v === "" ? null : v);
                  if (libraryDataset) {
                    setLibraryDataset(null);
                    navigate(PILOT_PATH, { replace: true });
                  }
                }}
                className={pilotField}
              >
                <option value="">
                  Latest completed
                  {latestCompletedChartGen ? ` (${genRunLabel(latestCompletedChartGen)})` : ""}
                </option>
                {chartGenRunsWithZip.map((r) => (
                  <option key={r.id} value={r.id}>
                    {genRunLabel(r)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {libraryDataset ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3.5 py-2.5 text-[13.5px] text-[#FAFAFA]/75">
              <span className="min-w-0 truncate">
                From your library:{" "}
                {datasetsById[libraryDataset.dataset_id]?.display_name ||
                  datasetsById[libraryDataset.dataset_id]?.name ||
                  libraryDataset.dataset_id}
              </span>
              <button
                type="button"
                className="shrink-0 text-[13px] text-[#FAFAFA]/50 hover:text-[#FAFAFA]"
                onClick={() => {
                  setLibraryDataset(null);
                  navigate(PILOT_PATH, { replace: true });
                }}
              >
                Clear library dataset
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <ResearchLibraryPickerBridge
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        title="Select training dataset"
        description="Browse favorites and experiments. Archive-only generator outputs can be selected and imported for training."
        selectedKey={datasetCardMeta?.datasetId ?? preferredGeneratorRunId}
        initialExperimentId={s.experimentFolderId || null}
        selectedKeys={[
          datasetCardMeta?.datasetId,
          datasetCardMeta?.generatorRunId,
          preferredGeneratorRunId,
          preferredGeneratorRunId ? `generated:${preferredGeneratorRunId}` : null,
        ].filter(Boolean) as string[]}
        onPicked={(payload) => {
          const choice: ResearchDatasetChoice = {
            category: "dataset",
            key: payload.datasetId || (payload.generatorRunId ? `generated:${payload.generatorRunId}` : "unknown"),
            title: "",
            subtitle: "",
            kind: "training",
            selectionMode: payload.selectionMode,
            datasetId: payload.datasetId,
            generatorRunId: payload.generatorRunId,
            testdataRunId: null,
            overviewId: payload.datasetId || (payload.generatorRunId ? `generated:${payload.generatorRunId}` : ""),
            archiveOverviewId: payload.generatorRunId ? `generated:${payload.generatorRunId}` : null,
            orgIds: [payload.datasetId, payload.generatorRunId].filter(Boolean) as string[],
            favorite: false,
            archived: false,
            symbols: null,
            timeframe: null,
            periodStart: null,
            periodEnd: null,
            totalImages: payload.totalImages,
            takeProfit: null,
            stopLoss: null,
            horizonBars: null,
            timespanUnit: null,
            timespanCount: null,
            createdAt: null,
            experimentIds: [],
            experimentNames: [],
            representation: payload.datasetId ? "extracted" : "archive",
            searchText: "",
          };
          selectResearchDataset(choice);
        }}
      />

      {uploadModeOpen ? (
        <div className="space-y-3 rounded-xl border border-[#2E2E2E] bg-[#141414] px-4 py-4" data-help="train-dataset-upload">
          {manualUploadedDataset ? (
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-[13px] text-[#FAFAFA]/80">
                  <Check className="h-3.5 w-3.5" aria-hidden /> Uploaded ZIP selected · ready to train
                </p>
                <p className="mt-1.5 text-[13.5px] text-[#FAFAFA]/70">
                  This external ZIP is the training input ({fmtInt(manualUploadedDataset.summary.total_images)} images). It
                  takes precedence over Convolve datasets.
                </p>
              </div>
              <button
                type="button"
                data-help="train-dataset-use-convolve"
                onClick={() => {
                  setManualUploadedDataset(null);
                  setShowUpload(false);
                }}
                className={pilotSubtle}
              >
                Use Convolve dataset instead
              </button>
            </div>
          ) : (
            <div>
              <p className="text-[14px] font-medium text-[#FAFAFA]">Upload external dataset</p>
              <p className={pilotHint}>Alternative to a Convolve generator or library dataset. Drop a labeled chart ZIP here.</p>
            </div>
          )}
          <DatasetUploader
            onDatasetUploaded={(dataset) => {
              setManualUploadedDataset(dataset);
              setShowUpload(true);
              setError(null);
            }}
            onDatasetRemoved={() => {
              setManualUploadedDataset(null);
              setShowUpload(false);
            }}
            uploadedDataset={manualUploadedDataset}
          />
          {!manualUploadedDataset ? (
            <button type="button" onClick={() => setShowUpload(false)} className="text-[13px] text-[#FAFAFA]/50 hover:text-[#FAFAFA]">
              Cancel — use Convolve dataset
            </button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <button
            type="button"
            data-help="train-dataset-upload-open"
            onClick={() => {
              setShowUpload(true);
              setShowChangeDataset(false);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[#2E2E2E] px-3 py-2 text-[13px] text-[#FAFAFA]/60 transition hover:border-[#FAFAFA]/30 hover:text-[#FAFAFA]/85"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden /> Upload external dataset
          </button>
          {!trainingDataset ? (
            <button
              type="button"
              data-help="train-dataset-folder"
              onClick={() => setShowServerFolder((v) => !v)}
              aria-expanded={showServerFolder}
              className="flex items-center gap-1.5 text-[13px] text-[#FAFAFA]/50 hover:text-[#FAFAFA]/80"
            >
              <ChevronDown className={cx("h-3.5 w-3.5 transition", showServerFolder && "rotate-180")} aria-hidden />
              Or a folder path on the server
            </button>
          ) : null}
        </div>
      )}

      {!trainingDataset && showServerFolder && !uploadModeOpen ? (
        <input
          type="text"
          aria-label="Server folder path"
          value={config.folder_name}
          onChange={(e) => setConfig({ ...config, folder_name: e.target.value })}
          placeholder="/path/to/labeled/images"
          className={pilotField}
        />
      ) : null}
    </div>
    </NextRequiredTarget>
  );
}

function ValidationChoice({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts, isEconomic, econCompatSummary, economicBlockedReason } = s;

  if (isEconomic) {
    return (
      <div className="space-y-4" data-help="train-validation-method">
        <p className="text-[13.5px] leading-relaxed text-[#FAFAFA]/60">
          Economic Training requires a verified natural chronological validation stream. Internal random and internal
          percentage splits are not available for this methodology.
        </p>
        <ValidationDatasetSelect s={s} economic />
        <ValidationDatasetCreateControls s={s} />
        {econCompatSummary ? (
          <div className="rounded-lg border border-[#2E2E2E] px-3.5 py-3.5">
            <PilotMetaRows rows={econCompatSummary} cols={2} />
          </div>
        ) : null}
        {economicBlockedReason ? (
          <PilotWarning>{economicBlockedReason}</PilotWarning>
        ) : (
          <p className={pilotHint}>Neither ASV nor VTR is independent out-of-sample evidence. Use the Backtester for later market tests.</p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3" data-help="train-validation-method">
      <div className="grid gap-2">
        <PilotChoice
          type="radio"
          name="pilot_validation_source"
          checked={opts.validation_source === "internal" && opts.validation_method === "chronological"}
          onChange={() => patchOpts({ validation_source: "internal", validation_method: "chronological", validation_dataset_id: null })}
          title="Internal · most recent period (recommended)"
          detail="Hold out the latest share of the training dataset. Prefer this over random splitting."
        />
        <PilotChoice
          type="radio"
          name="pilot_validation_source"
          checked={opts.validation_source === "internal" && opts.validation_method === "random"}
          onChange={() => patchOpts({ validation_source: "internal", validation_method: "random", validation_dataset_id: null })}
          title="Internal · random sample"
          detail="Hold out a random share of the training charts."
        />
        <PilotChoice
          type="radio"
          name="pilot_validation_source"
          checked={opts.validation_source === "external_dataset"}
          onChange={() => patchOpts({ validation_source: "external_dataset", validation_method: "chronological" })}
          title="Separate chronological validation dataset"
          detail="Use an existing dataset only for validation and checkpoint selection — never for gradient updates."
        />
      </div>
      {opts.validation_source === "internal" && opts.validation_method === "random" ? (
        <PilotWarning>
          Neighbouring charts overlap, so random validation scores read higher than on a later period. Prefer chronological
          validation when possible.
        </PilotWarning>
      ) : null}
      {opts.validation_source === "external_dataset" ? (
        <div className="space-y-3 pt-1">
          <ValidationDatasetSelect s={s} economic={false} />
          <ValidationDatasetCreateControls s={s} />
        </div>
      ) : null}
    </div>
  );
}

function SplitAndPurging({ s }: { s: TrainerConfigState }) {
  const { opts, patchOpts, splitPreview, trainingDataset } = s;
  return (
    <>
      <label className="block" data-help="train-test-fraction">
        <span className={pilotLabel}>Test period (latest charts, kept apart)</span>
        <select
          value={String(opts.test_fraction)}
          onChange={(e) => patchOpts({ test_fraction: Number(e.target.value), evaluate_test: Number(e.target.value) > 0 && opts.evaluate_test })}
          className={pilotField}
        >
          {[0, 0.1, 0.15, 0.2, 0.25, 0.3].map((f) => (
            <option key={f} value={f}>
              {f === 0 ? "None (default)" : `Latest ${Math.round(f * 100)}%`}
            </option>
          ))}
        </select>
        <span className={cx(pilotHint, "block")}>
          The test period is never used to pick the epoch, settings or thresholds. Look at it once, at the end; every further
          look that changes your choices makes it less independent.
        </span>
      </label>
      <PilotChoice
        type="checkbox"
        help="train-evaluate-test"
        checked={opts.evaluate_test && opts.test_fraction > 0}
        disabled={opts.test_fraction <= 0}
        onChange={(checked) => patchOpts({ evaluate_test: checked })}
        title="Evaluate the test period after training"
        detail="Off: the charts are reserved but not scored, so you can still use them later for one final check."
      />
      <PilotChoice
        type="checkbox"
        help="train-purge-chart-windows"
        checked={opts.purge_chart_windows}
        onChange={(checked) => patchOpts({ purge_chart_windows: checked })}
        title="Also leave out charts whose window overlaps a later period"
        detail="Those charts show candles that also appear in validation or test charts. Charts whose outcome window reaches a later period are always left out."
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <PilotNumField
          label="Embargo (bars after each outcome window)"
          help="train-embargo"
          min={0}
          max={500}
          step={1}
          integer
          value={opts.embargo_bars}
          onChange={(v) => {
            if (v == null) return;
            patchOpts({ embargo_bars: Math.max(0, Math.round(v)) });
          }}
        />
        <PilotNumField
          label="Label horizon (bars)"
          help="train-label-horizon"
          min={1}
          max={1000}
          step={1}
          integer
          emptyAs="null"
          value={opts.label_horizon_bars}
          placeholder={
            splitPreview.data?.label_window.label_horizon_source === "generator_config"
              ? `${splitPreview.data.label_window.label_horizon_bars} (generator settings)`
              : "From the generator settings"
          }
          onChange={(v) => patchOpts({ label_horizon_bars: v == null ? null : Math.round(v) })}
        />
        {opts.label_horizon_bars != null ? (
          <label className="block sm:col-start-2">
            <span className={pilotLabel}>Bar size of the horizon</span>
            <select
              value={opts.label_timeframe}
              onChange={(e) => patchOpts({ label_timeframe: e.target.value as AdvancedOptions["label_timeframe"] })}
              className={pilotField}
            >
              <option value="1d">Daily bars</option>
              <option value="1wk">Weekly bars</option>
              <option value="1mo">Monthly bars</option>
            </select>
          </label>
        ) : null}
      </div>
      <div className="rounded-lg border border-[#2E2E2E] bg-[#141414]/60 px-3.5 py-3.5">
        <p className="mb-2.5 text-[13px] font-medium text-[#FAFAFA]/60">Split for these settings</p>
        {trainingDataset ? <SplitPreviewView {...splitPreview} /> : <p className="text-[13px] text-[#FAFAFA]/45">Choose a dataset to see the partitions.</p>}
      </div>
    </>
  );
}

export function PilotDataSection({ s }: { s: TrainerConfigState }) {
  const { opts, isEconomic, trainingDataset, splitRefused } = s;
  const [splitOpen, setSplitOpen] = useState(false);

  const splitSummary = [
    opts.test_fraction > 0
      ? `Test: latest ${Math.round(opts.test_fraction * 100)}%${opts.evaluate_test ? ", evaluated" : ", reserved"}`
      : "No test period",
    opts.purge_chart_windows ? "overlapping windows purged" : "outcome windows purged only",
    opts.embargo_bars > 0 ? `embargo ${opts.embargo_bars} bars` : null,
    opts.label_horizon_bars != null ? `horizon ${opts.label_horizon_bars} bars` : "horizon from generator",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <PilotSection
      id="pilot-data"
      index="02"
      title="Training and validation data"
      description="The charts the network learns from, and the charts that decide which epoch is kept."
      aside={
        trainingDataset ? (
          <span className="font-digits text-[13px] text-[#FAFAFA]">{fmtInt(trainingDataset.summary.total_images)} charts</span>
        ) : (
          <span className="text-[13px] text-[#FAFAFA]/45">Not selected</span>
        )
      }
      info={
        <PilotInfo label="About training and validation data">
          <p>{SECTION_COPY.validation.effect}</p>
          <p className="text-[#FAFAFA]/55">{SECTION_COPY.validation.cost}</p>
        </PilotInfo>
      }
    >
      <div>
        <h3 className="mb-3 text-[14px] font-medium text-[#FAFAFA]/85">Training dataset</h3>
        <WorkflowCue active={!trainingDataset}>Select or generate a training dataset.</WorkflowCue>
        <DatasetSources s={s} />
      </div>

      <div className="border-t border-[#2E2E2E] pt-5">
        <h3 className="mb-3 text-[14px] font-medium text-[#FAFAFA]/85">
          {isEconomic ? "Economic validation dataset" : "Validation source"}
        </h3>
        <ValidationChoice s={s} />
      </div>

      {splitRefused ? <PilotWarning>This split cannot be built; change the validation settings or the dataset.</PilotWarning> : null}

      <div className="border-t border-[#2E2E2E]">
        <PilotGroup
          title="Split and purging"
          summary={splitSummary}
          changed={opts.test_fraction > 0 || !opts.purge_chart_windows || opts.embargo_bars > 0 || opts.label_horizon_bars != null}
          open={splitOpen}
          onToggle={() => setSplitOpen((v) => !v)}
          help="train-adv-validation"
        >
          <SplitAndPurging s={s} />
        </PilotGroup>
      </div>
    </PilotSection>
  );
}
