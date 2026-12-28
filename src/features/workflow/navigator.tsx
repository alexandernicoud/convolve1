/**
 * Field cue for a missing input on an open tool.
 * Permanent workflow strip, phone sheet, and footer are rejected.
 */
export function WorkflowCue({ active, children }: { active: boolean; children: string }) {
  if (!active) return null;
  return (
    <p data-workflow-cue className="mb-3 border-l-2 border-[#A6ECC8] pl-3 text-[13px] leading-snug text-[#FAFAFA]">
      {children}
    </p>
  );
}
