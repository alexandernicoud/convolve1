import { useAssistance } from "@/features/assistance/store";

function visibleField(element: HTMLElement): HTMLElement | null {
  const nodes = element.matches("input, select, textarea, [role='slider']")
    ? [element]
    : [...element.querySelectorAll("input, select, textarea, [role='slider']")];
  for (const node of nodes) {
    if (!(node instanceof HTMLElement)) continue;
    if (node instanceof HTMLInputElement && node.type === "hidden") continue;
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || node.getClientRects().length === 0) continue;
    return node;
  }
  return null;
}

/** Move the existing control into view. Does not change its value. */
export function activateGuidance(target: string): void {
  if (target === "action:monitor") {
    document.querySelector("[data-computation-progress]")?.scrollIntoView({ block: "nearest", behavior: "auto" });
    return;
  }
  if (target === "action:assist") {
    useAssistance.getState().setOpen(true);
    return;
  }
  focusGuidanceTarget(target);
}

export function focusGuidanceTarget(target: string): void {
  if (!target || typeof document === "undefined") return;
  const element = document.getElementById(target) ?? document.querySelector(target);
  if (!(element instanceof HTMLElement)) return;
  element.scrollIntoView({ block: "center", behavior: "auto" });
  const field = visibleField(element);
  if (!field) return;
  if (field.getAttribute("role") === "slider" && field.tabIndex < 0) field.tabIndex = 0;
  field.focus({ preventScroll: true });
}
