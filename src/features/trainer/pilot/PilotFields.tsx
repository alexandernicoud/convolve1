/** Trainer names for the shared configuration controls. Validation stays in the Trainer. */
export {
  fieldClass as pilotField,
  fieldHint as pilotHint,
  fieldLabel as pilotLabel,
  fieldSubtle as pilotSubtle,
  KeyValueGrid as PilotMetaRows,
  NumberField as PilotNumField,
  OptionCard as PilotChoice,
  SegmentedControl as PilotSegmented,
  WarningNote as PilotWarning,
} from "@/features/workspace/fields";

export const P = {
  surface: "bg-[#0D0D0D]",
  raised: "bg-[#141414]",
  border: "border-[#2E2E2E]",
  text: "text-[#FAFAFA]",
  mint: "#A6ECC8",
} as const;
