import { adoptOwnedValue, readAccountValue, writeAccountValue } from "@/session/accountStorage";
import { getSessionUserId } from "@/session/lifecycle";

const NAME = "profile-name";
const EMAIL = "profile-email";

export const DEFAULT_PROFILE_NAME = "Trader";
export const DEFAULT_PROFILE_EMAIL = "you@convolve.ai";

/**
 * Browser-only display cache. The account profile returned by the server is authoritative.
 * There is no cross-device copy of these two keys. An unscoped legacy value is not read.
 */
function owned(base: "convolve_profile_name" | "convolve_profile_email", name: string): string | null {
  const id = getSessionUserId();
  if (!id) return null;
  adoptOwnedValue(id, name, `${base}:${id}`);
  return id;
}

export function getProfileName(): string {
  if (typeof window === "undefined") return DEFAULT_PROFILE_NAME;
  const id = owned("convolve_profile_name", NAME);
  return (id && readAccountValue(id, NAME)?.trim()) || DEFAULT_PROFILE_NAME;
}

export function setProfileName(value: string): void {
  const id = owned("convolve_profile_name", NAME);
  if (id) writeAccountValue(id, NAME, value.trim());
}

export function getProfileEmail(): string {
  if (typeof window === "undefined") return DEFAULT_PROFILE_EMAIL;
  const id = owned("convolve_profile_email", EMAIL);
  return (id && readAccountValue(id, EMAIL)?.trim()) || DEFAULT_PROFILE_EMAIL;
}

export function setProfileEmail(value: string): void {
  const id = owned("convolve_profile_email", EMAIL);
  if (id) writeAccountValue(id, EMAIL, value.trim());
}

export function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "T";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
