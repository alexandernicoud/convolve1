/**
 * Typography roles taken from the approved Trainer pilot.
 * These are class strings for opt-in workspace screens. They do not change global type.
 */

export const TYPE = {
  pageTitle: "truncate text-[18px] font-semibold leading-none tracking-[-0.03em] text-[#FAFAFA]",
  pageMeta: "mt-1 truncate text-[12.5px] leading-none text-[#FAFAFA]/55",
  sectionHeading: "text-[17px] font-semibold tracking-[-0.01em] text-[#FAFAFA]",
  panelHeading: "text-[13px] font-medium text-[#FAFAFA]",
  metric: "font-digits text-[26px] font-semibold leading-none tabular-nums tracking-[-0.03em] text-[#FAFAFA]",
  metricSecondary: "font-digits text-[22px] font-semibold leading-none tabular-nums text-[#FAFAFA]",
  controlLabel: "block text-[13px] font-medium text-[#FAFAFA]/70",
  tableValue: "font-digits text-[13px] tabular-nums text-[#FAFAFA]",
  chartAnnotation: "text-[12px] text-[#FAFAFA]/55",
  explanation: "text-[13px] leading-relaxed text-[#FAFAFA]/70",
} as const;
