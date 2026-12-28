/** Earning promotional credits: questionnaire, citation bonus and the ambassador programme (no React, no fetch). */
import { bindHandoff, clearHandoff, handoffKey, readHandoff, writeHandoff } from "@/session/handoff";

export type CitationClaim = {
  id: string;
  url: string | null;
  note: string | null;
  file_name: string | null;
  has_file: boolean;
  status: "pending" | "approved" | "rejected";
  review_note: string | null;
  credits_granted: number;
  created_at: string | null;
  reviewed_at: string | null;
};

/** What one invite earns, by the friend's first paid plan (from the server). */
export type ReferralReward = {
  tier_id: string;
  tier_name: string;
  referee_credits: number;
  referrer: "credits" | "free_month";
  referrer_credits: number;
  free_month_tier: string | null;
};

export type RewardsStatus = {
  questionnaire: { credits: number; completed: boolean };
  citation: { credits: number; status: "none" | CitationClaim["status"]; claims: CitationClaim[]; max_file_bytes: number };
  ambassador: {
    code: string | null;
    referee_credits: number;
    reward_tier: string | null;
    rewards: ReferralReward[];
    invited: number;
    subscribed: number;
    months_earned: number;
    credits_earned: number;
    max_rewards_per_year: number;
    free_month_until: string | null;
  };
  referred: { status: "pending" | "rewarded" | "reversed"; credits: number | null; rewards: ReferralReward[] } | null;
};

/** Consecutive plans with the same reward, e.g. [["Starter"], ["Research", "Professional"]]. */
function groups<K>(rewards: ReferralReward[], key: (r: ReferralReward) => K): { names: string[]; r: ReferralReward }[] {
  const out: { names: string[]; r: ReferralReward; k: string }[] = [];
  for (const r of rewards) {
    const k = JSON.stringify(key(r));
    const last = out[out.length - 1];
    if (last && last.k === k) last.names.push(r.tier_name);
    else out.push({ names: [r.tier_name], r, k });
  }
  return out;
}

const either = (names: string[]) => names.join(" or ");

/** "5 credits with Starter, 20 credits with Research or Professional" */
export function friendRewardText(rewards: ReferralReward[]): string {
  return groups(rewards, (r) => r.referee_credits)
    .map((g) => `${g.r.referee_credits} credits with ${either(g.names)}`)
    .join(", ");
}

/** "10 credits when they start Starter; a free month of Research when they start Research or Professional" */
export function ambassadorRewardText(rewards: ReferralReward[]): string {
  return groups(rewards, (r) => [r.referrer, r.referrer_credits])
    .map((g) =>
      g.r.referrer === "free_month"
        ? `a free month of ${g.r.free_month_tier ?? "Research"} when they start ${either(g.names)}`
        : `${g.r.referrer_credits} credits when they start ${either(g.names)}`,
    )
    .join("; ");
}

export function maxFriendCredits(rewards: ReferralReward[], fallback = 20): number {
  return rewards.length ? Math.max(...rewards.map((r) => r.referee_credits)) : fallback;
}

export const REFERRAL_PARAM = "ref";
/** Legacy unscoped key `convolve.referral` is not read. */
export const REFERRAL_STORAGE_KEY = handoffKey("referral");
/** How long a remembered invite code waits for sign-up and email confirmation. */
export const REFERRAL_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const CITATION_FILE_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"];

/** Same rules as the server: letters and digits only, 4 to 16 characters, case-insensitive. */
export function normaliseCode(raw: string | null | undefined): string | null {
  const c = (raw ?? "").replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{4,16}$/.test(c) ? c : null;
}

export function inviteLink(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, "")}/signup?${REFERRAL_PARAM}=${encodeURIComponent(code)}`;
}

export function inviteMessage(code: string, link: string, credits: number, checkoutOff = false): string {
  if (checkoutOff) {
    return (
      `I use Convolve to test whether chart patterns actually predict anything. Paid checkout is not available yet: ${link} ` +
      `(invite code ${code}). Once paid plans can be purchased, starting your first plan with my code adds up to ${credits} bonus credits.`
    );
  }
  return (
    `I use Convolve to test whether chart patterns actually predict anything. ` +
    `Sign up with my link and you get up to ${credits} bonus credits when you start a plan: ${link} (invite code ${code})`
  );
}

/** Copy for an invited account whose bonus is still pending. */
export function pendingInviteText(rewardText: string, checkoutOff: boolean): string {
  return checkoutOff
    ? `You joined through an ambassador's invite. Your bonus credits (${rewardText}) are added when you start your first paid plan; paid checkout is not available yet.`
    : `You joined through an ambassador's invite: start a plan to get your bonus credits (${rewardText}).`;
}

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const REFERRAL_HANDOFF = "referral";

export function rememberReferral(store: KV, code: string, now = Date.now(), accountId: string | null = null): void {
  writeHandoff(REFERRAL_HANDOFF, { code }, { storage: "local", store, accountId, at: now, persist: true });
}

/** The remembered invite code, or null when there is none, it has expired, or it belongs to another account. */
export function pendingReferral(store: KV, now = Date.now(), accountId: string | null = null, bind = false): string | null {
  const record = readHandoff<{ code?: string }>(REFERRAL_HANDOFF, {
    storage: "local",
    store,
    accountId,
    ttlMs: REFERRAL_TTL_MS,
    now,
    allowUnbound: true,
  });
  if (!record) return null;
  const code = normaliseCode(record.payload.code);
  if (!code) {
    clearHandoff(REFERRAL_HANDOFF, "local", store);
    return null;
  }
  if (bind && accountId && !record.accountId) {
    bindHandoff(REFERRAL_HANDOFF, accountId, { storage: "local", store, ttlMs: REFERRAL_TTL_MS, now });
  }
  return code;
}

export function forgetReferral(store: KV): void {
  clearHandoff(REFERRAL_HANDOFF, "local", store);
}

/** A claim that failed for good (invalid, own code, not a new account) is forgotten; outages and sign-in gaps are retried. */
export function shouldForgetAfter(status: number): boolean {
  return status < 500 && status !== 401 && status !== 408 && status !== 429;
}

export function citationFileProblem(file: { size: number; type: string } | null, maxBytes: number): string | null {
  if (!file) return null;
  if (!CITATION_FILE_TYPES.includes(file.type)) return "Attach a PDF, PNG, JPEG or WebP file.";
  if (file.size > maxBytes) return `Files can be up to ${Math.round(maxBytes / (1024 * 1024))} MB.`;
  return null;
}

export function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === "https:" || u.protocol === "http:") && Boolean(u.hostname);
  } catch {
    return false;
  }
}
