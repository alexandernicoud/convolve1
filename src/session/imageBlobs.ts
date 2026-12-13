/**
 * Object URLs for account-specific images.
 * Session end revokes every URL still held, so a previous account's chart cannot stay on screen.
 */
import { captureSession, registerSessionReset, sessionOwns, type SessionStamp } from "@/session/lifecycle";

const live = new Set<string>();

export function trackAccountObjectUrl(url: string): string {
  live.add(url);
  return url;
}

/** Create an object URL only while the session that started the request is still current. */
export function openAccountImageUrl(blob: Blob, stamp: SessionStamp): string | null {
  if (!sessionOwns(stamp)) return null;
  const url = URL.createObjectURL(blob);
  if (!sessionOwns(stamp)) {
    URL.revokeObjectURL(url);
    return null;
  }
  return trackAccountObjectUrl(url);
}

export function captureImageSession(): SessionStamp {
  return captureSession();
}

export function imageSessionCurrent(stamp: SessionStamp): boolean {
  return sessionOwns(stamp);
}

export function releaseAccountObjectUrl(url: string | null): void {
  if (!url) return;
  live.delete(url);
  if (url.indexOf("blob:") === 0) URL.revokeObjectURL(url);
}

export function revokeAccountImageUrls(): void {
  live.forEach((url) => {
    URL.revokeObjectURL(url);
  });
  live.clear();
}

registerSessionReset("account-images", () => {
  revokeAccountImageUrls();
});
