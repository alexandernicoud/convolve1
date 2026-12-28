export type FeedbackOption = { id: string; label: string };
export type FeedbackQuestion = {
  id: string;
  type: "rating" | "choice" | "multi" | "text";
  prompt: string;
  min?: number;
  max?: number;
  min_length?: number;
  optional?: boolean;
  options?: FeedbackOption[];
};
export type FeedbackReward = {
  credits: number;
  remaining: number;
  /** False while credits are switched off (free beta): stored for the full launch. */
  usable_now: boolean;
  granted_at: string | null;
};
export type FeedbackGate = { threshold: number; completed_experiments: number; required: boolean };
export type ContactFollowUp = {
  /** False until the contact-permission table exists. The checkbox stays hidden. */
  available: boolean;
  /** Null when this account has no recorded choice. */
  granted: boolean | null;
  prompt?: string;
  explanation?: string;
  disclosure_version?: string;
};
export type AdminContact = {
  status: "granted" | "granted_unavailable" | "not_granted" | "historical" | "account_unavailable";
  email: string | null;
  granted_at: string | null;
  disclosure_version: string | null;
};
export type FeedbackStatus = {
  completed: boolean;
  completed_at: string | null;
  credits_granted: number;
  version: string;
  bonus_credits: number;
  questions: FeedbackQuestion[];
  reward?: FeedbackReward | null;
  gate?: FeedbackGate;
  contact_follow_up?: ContactFollowUp;
};
export type FeedbackAnswers = Record<string, string | number | string[]>;

/** Mirrors the server's TEXT_MAX; the server validates again. */
export const TEXT_MAX = 2000;

export function isComplete(questions: FeedbackQuestion[], answers: FeedbackAnswers): boolean {
  return questions.every((q) => {
    const v = answers[q.id];
    if (q.type === "text") {
      const text = typeof v === "string" ? v.trim() : "";
      if (q.optional && !text) return true;
      return text.length >= (q.min_length ?? 2) && typeof v === "string" && v.length <= TEXT_MAX;
    }
    if (q.type === "rating") return typeof v === "number" && v >= (q.min ?? 1) && v <= (q.max ?? 5);
    if (q.type === "multi") return Array.isArray(v) && v.length > 0 && v.every((x) => (q.options ?? []).some((o) => o.id === x));
    return typeof v === "string" && (q.options ?? []).some((o) => o.id === v);
  });
}

/** Adds or removes one option of a multiple-choice answer. */
export function toggleOption(current: FeedbackAnswers[string] | undefined, id: string): string[] {
  const list = Array.isArray(current) ? current : [];
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

/** Questions answered so far, for the progress line. */
export function answeredCount(questions: FeedbackQuestion[], answers: FeedbackAnswers): number {
  return questions.filter((q) => isComplete([q], answers) && !(q.optional && !answers[q.id])).length;
}

/** Answers to send: blank optional text is left out. */
export function cleanAnswers(questions: FeedbackQuestion[], answers: FeedbackAnswers): FeedbackAnswers {
  const out: FeedbackAnswers = {};
  for (const q of questions) {
    const v = answers[q.id];
    if (v === undefined) continue;
    if (q.type === "text" && typeof v === "string" && !v.trim()) continue;
    if (q.type === "multi" && Array.isArray(v) && !v.length) continue;
    out[q.id] = v;
  }
  return out;
}

/** A mail draft for an address the server already accepted. Does not send anything. */
export function contactDraftHref(email: string): string | null {
  if (!email || /[\s<>"]/.test(email) || email.split("@").length !== 2) return null;
  const subject = encodeURIComponent("Your Convolve feedback");
  return `mailto:${email}?subject=${subject}`;
}

export function rewardLine(reward: FeedbackReward | null | undefined): string | null {
  if (!reward) return null;
  return reward.usable_now
    ? `${reward.credits} bonus credits were added to your balance.`
    : `${reward.credits} bonus credits are saved to your account for the full launch. Credits are not used while charging is off.`;
}
