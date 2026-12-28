import { useEffect, type ReactNode } from "react";
import { create } from "zustand";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAssistance } from "@/features/assistance/store";
import { usePhoneLayout } from "./responsive";

/**
 * Shell regions for guided research.
 * Context and actions live in src/features/workflow. These regions stay empty
 * until a later phase publishes a navigator, prompt, or dialog.
 * A publication token keeps one page's cleanup from clearing a newer publication.
 */

/** A research asset the page already has. Not a workflow stage. */
export type ResearchLocation = {
  experimentId?: string | null;
  runId?: string | null;
  /** The instrument the route already is. Not a stage name. */
  instrument?: string | null;
};

/** One completion or continuation dialog. The publisher supplies the words and the actions. */
export type GuidedDialog = {
  title: string;
  description?: string;
  body: ReactNode;
  actions: ReactNode;
  /** Must clear this dialog. The shell calls it when the dialog is dismissed. */
  onDismiss: () => void;
  contentClassName?: string;
  descriptionClassName?: string;
  footerClassName?: string;
  bodyClassName?: string;
};

export type GuidedPublication = {
  /** One compact line under the header from 768px. Not a second title. */
  navigator?: ReactNode | null;
  /** One compact line under the header below 768px. The desktop navigator is not shown there. */
  mobileIndicator?: ReactNode | null;
  /** At most one dismissible prompt. Include the dismiss control in the node. */
  prompt?: ReactNode | null;
  /** One next action, in document flow. Not a fixed overlay. */
  nextAction?: ReactNode | null;
  dialog?: GuidedDialog | null;
  location?: ResearchLocation | null;
};

type GuidedState = {
  navigator: ReactNode | null;
  mobileIndicator: ReactNode | null;
  prompt: ReactNode | null;
  nextAction: ReactNode | null;
  dialog: GuidedDialog | null;
  location: ResearchLocation | null;
  generation: number;
  publish: (publication: GuidedPublication) => number;
  clearIf: (generation: number) => void;
  clear: () => void;
};

let publicationGeneration = 0;

const EMPTY = {
  navigator: null,
  mobileIndicator: null,
  prompt: null,
  nextAction: null,
  dialog: null,
  location: null,
} as const;

export const useGuided = create<GuidedState>((set) => ({
  ...EMPTY,
  generation: 0,
  publish: (publication) => {
    const generation = ++publicationGeneration;
    set({
      navigator: publication.navigator ?? null,
      mobileIndicator: publication.mobileIndicator ?? null,
      prompt: publication.prompt ?? null,
      nextAction: publication.nextAction ?? null,
      dialog: publication.dialog ?? null,
      location: publication.location ?? null,
      generation,
    });
    return generation;
  },
  clearIf: (generation) =>
    set((state) => (state.generation === generation ? { ...EMPTY, generation } : state)),
  clear: () => {
    publicationGeneration += 1;
    set({ ...EMPTY, generation: publicationGeneration });
  },
}));

/**
 * Publish into the shell. Pass a memoised value.
 * Cleanup removes only this publication. A newer one is left in place.
 */
export function useGuidedPublication(publication: GuidedPublication) {
  const publish = useGuided((s) => s.publish);
  const clearIf = useGuided((s) => s.clearIf);
  useEffect(() => {
    const generation = publish(publication);
    return () => clearIf(generation);
  }, [publication, publish, clearIf]);
}

/** Open the shell's Assistance drawer. Does not mount a second drawer. */
export function openAssistance() {
  useAssistance.getState().setOpen(true);
}

const lineClass = "mb-2 flex min-h-11 min-w-0 shrink-0 flex-col";

/** Regions above the scroll pane. Renders nothing when the page has not published. */
export function GuidedHeaderSlots() {
  const phone = usePhoneLayout();
  const navigator = useGuided((s) => s.navigator);
  const mobileIndicator = useGuided((s) => s.mobileIndicator);
  const prompt = useGuided((s) => s.prompt);
  const dialog = useGuided((s) => s.dialog);
  const bar = phone ? mobileIndicator : navigator;
  return (
    <>
      {bar ? (
        <div data-guided-slot={phone ? "mobile-indicator" : "navigator"} className={lineClass}>
          {bar}
        </div>
      ) : null}
      {prompt ? (
        <div data-guided-slot="prompt" className="mb-2 shrink-0">
          {prompt}
        </div>
      ) : null}
      {dialog ? <GuidedDialogHost dialog={dialog} /> : null}
    </>
  );
}

/** One next action under the scroll pane, above the phone navigation. Renders nothing when unpublished. */
export function GuidedNextAction() {
  const nextAction = useGuided((s) => s.nextAction);
  if (!nextAction) return null;
  return (
    <div data-guided-slot="next-action" className="shrink-0 pt-2 [&_a]:min-h-11 [&_button]:min-h-11">
      {nextAction}
    </div>
  );
}

function GuidedDialogHost({ dialog }: { dialog: GuidedDialog }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) dialog.onDismiss(); }}>
      <DialogContent data-guided-slot="dialog" className={dialog.contentClassName}>
        <DialogHeader>
          <DialogTitle>{dialog.title}</DialogTitle>
          {dialog.description ? <DialogDescription className={dialog.descriptionClassName}>{dialog.description}</DialogDescription> : null}
        </DialogHeader>
        {dialog.bodyClassName ? <div className={dialog.bodyClassName}>{dialog.body}</div> : dialog.body}
        <DialogFooter className={`[&_a]:min-h-11 [&_button]:min-h-11 ${dialog.footerClassName ?? ""}`}>{dialog.actions}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
