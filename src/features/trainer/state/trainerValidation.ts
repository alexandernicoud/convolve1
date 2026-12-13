import type { SplitPreviewResponse, TrainerArchitecture } from "@/lib/api";
import { optionsProblem, type AdvancedOptions } from "@/features/trainer/options";
import { STANDARD, effectiveTrainerValues, type TrainerConfig, type UploadedDataset } from "./trainerTypes";

export interface ValidateTrainerConfigParams {
  /** Basic form values (dataset folder, model name, standard configuration and hyperparameters, architecture). */
  config: TrainerConfig;
  /** Advanced training options (validation source, test fraction, optimizer, …). */
  opts: AdvancedOptions;
  /** Dataset the run trains on (manual upload, library or generator dataset); null when only a server folder is given. */
  trainingDataset: UploadedDataset | null;
  /** Catalog entry for `config.architecture`; null while the catalog is loading or the id is unknown. */
  selectedArch: TrainerArchitecture | null;
  /** True while the latest chart-generator ZIP is still being imported as the training dataset. */
  ingestingGenZip: boolean;
}

/**
 * First problem that blocks starting a run, or null when the form is valid.
 * Covers dataset, model name, hyperparameters, architecture input size, split shares and advanced options;
 * Economic Training eligibility is separate (`computeEconomicBlockedReason`).
 */
export function validateTrainerConfig({
  config,
  opts,
  trainingDataset,
  selectedArch,
  ingestingGenZip,
}: ValidateTrainerConfigParams): string | null {
  const { effValSplit } = effectiveTrainerValues(config);
  if (ingestingGenZip) return "Still importing the training dataset from your latest chart generator run.";
  if (!trainingDataset && (!config.folder_name || !config.folder_name.trim())) {
    return "No training dataset yet. Finish a chart generator run (its ZIP is loaded automatically) or upload a ZIP.";
  }
  if (!config.model_name.trim()) return "Give the model a name.";
  if (!config.model_name.endsWith(".keras")) return "Model name must end with .keras";

  if (!config.use_standard_config) {
    if (!config.image_height || config.image_height < 32 || config.image_height > 1024) {
      return "Image height must be between 32 and 1024";
    }
    if (!config.image_width || config.image_width < 32 || config.image_width > 1024) {
      return "Image width must be between 32 and 1024";
    }
    if (!config.batch_size || config.batch_size < 1) return "Batch size must be at least 1";
    if (!config.epochs || config.epochs < 1) return "Epochs must be at least 1";
    if (
      opts.validation_source !== "external_dataset" &&
      (config.val_split === undefined || config.val_split < 0 || config.val_split >= 1)
    ) {
      return "Validation split must be between 0 and 1";
    }
  }
  const size = config.use_standard_config ? STANDARD.image : Math.min(config.image_height ?? 224, config.image_width ?? 224);
  if (selectedArch?.min_input && size < selectedArch.min_input) {
    return `${selectedArch.label} needs images of at least ${selectedArch.min_input} px.`;
  }
  if (opts.validation_source !== "external_dataset" && effValSplit + opts.test_fraction >= 0.8) {
    return "Validation and test together must leave most charts for training.";
  }
  if (
    opts.validation_source === "external_dataset" &&
    opts.validation_dataset_id &&
    trainingDataset?.dataset_id === opts.validation_dataset_id
  ) {
    return "The validation dataset must be different from the training dataset.";
  }
  return optionsProblem(opts, selectedArch);
}

/**
 * Whether ASV or VTR checkpoint selection is available: needs a separate validation dataset whose split preview is ok,
 * compatible, a verified natural stream and economically ready for that metric.
 */
export function economicSelectionAllowed(
  opts: Pick<AdvancedOptions, "validation_source" | "validation_dataset_id">,
  splitPreviewData: SplitPreviewResponse | null,
  metric: "asv" | "vtr",
): boolean {
  if (opts.validation_source !== "external_dataset" || !opts.validation_dataset_id) return false;
  const c = splitPreviewData?.compatibility;
  if (!splitPreviewData?.ok || !c) return false;
  return Boolean(c.compatible && c.natural_stream?.verified && c.economic_readiness?.[metric]?.compatible);
}

export interface EconomicBlockedReasonParams {
  /** `opts.training_methodology === "economic"`; ML Training is never blocked here. */
  isEconomic: boolean;
  opts: Pick<AdvancedOptions, "validation_source" | "validation_dataset_id" | "selection_metric">;
  /** Latest split preview (`useSplitPreview`); its data is null until a preview has been requested and returned. */
  splitPreview: { data: SplitPreviewResponse | null; error: string | null };
}

/** Why an Economic Training run cannot start yet (validation dataset, split preview, compatibility, ASV/VTR readiness). */
export function computeEconomicBlockedReason({ isEconomic, opts, splitPreview }: EconomicBlockedReasonParams): string | null {
  if (!isEconomic) return null;
  if (opts.validation_source !== "external_dataset" || !opts.validation_dataset_id) {
    return "Select a separate chronological validation dataset below.";
  }
  if (!splitPreview.data?.ok) {
    // The server may send `reason` on refused previews even though the response type does not declare it.
    const reason = (splitPreview.data as (SplitPreviewResponse & { reason?: string }) | null)?.reason;
    return reason || splitPreview.error || "Validation split is not ready.";
  }
  const c = splitPreview.data.compatibility;
  if (!c?.compatible) return c?.reason || "Training and validation configurations are incompatible.";
  if (!c.natural_stream?.verified) return c.natural_stream?.reason || "Validation stream is not a verified natural chronological stream.";
  if (opts.selection_metric === "val_vtr" && !c.economic_readiness?.vtr?.compatible) {
    return c.economic_readiness?.vtr?.reason || "Validation dataset is not VTR-eligible.";
  }
  if (opts.selection_metric === "val_asv" && !c.economic_readiness?.asv?.compatible) {
    return c.economic_readiness?.asv?.reason || "Validation dataset is not ASV-eligible.";
  }
  return null;
}

/** Parameters the credits quote prices a Trainer run on (`confirmRun("trainer", …)` and `RunCost`). */
export function buildPricingParams(
  config: Pick<TrainerConfig, "use_standard_config" | "image_height" | "image_width" | "epochs" | "val_split">,
  trainingDataset: UploadedDataset | null,
) {
  return {
    use_standard_config: config.use_standard_config,
    image_height: config.image_height,
    image_width: config.image_width,
    epochs: config.epochs,
    val_split: config.val_split,
    dataset_images: trainingDataset?.summary.total_images ?? null,
  };
}
