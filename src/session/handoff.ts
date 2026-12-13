/**
 * A short-lived browser handoff that must survive a sign-in redirect.
 * One slot per name. The envelope records which account may consume it.
 * An unbound envelope may be bound to the first account that is allowed to take it.
 * A legacy value that is not this envelope is left untouched and is not returned.
 */

import { registerSessionReset } from "@/session/lifecycle";

export const HANDOFF_PREFIX = "convolve.handoff.";

export type HandoffStoreKind = "local" | "session";

export type HandoffRecord<T> = {
  payload: T;
  at: number;
  accountId: string | null;
  persist: boolean;
};

type Envelope<T> = {
  v: 1;
  payload: T;
  at: number;
  accountId: string | null;
  persist?: boolean;
};

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function handoffKey(name: string): string {
  return `${HANDOFF_PREFIX}${name}`;
}

function browserStore(kind: HandoffStoreKind): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function resolveStore(kind: HandoffStoreKind, store?: Store): Store | null {
  return store ?? browserStore(kind);
}

function parseEnvelope<T>(raw: string | null): Envelope<T> | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Envelope<T>;
    if (!value || value.v !== 1 || typeof value.at !== "number") return null;
    return value;
  } catch {
    return null;
  }
}

export function writeHandoff<T>(
  name: string,
  payload: T,
  options: {
    storage: HandoffStoreKind;
    store?: Store;
    accountId: string | null;
    at?: number;
    /** Keep the slot when this account signs out, so the same account can finish it. */
    persist?: boolean;
  },
): void {
  const store = resolveStore(options.storage, options.store);
  if (!store) return;
  const envelope: Envelope<T> = {
    v: 1,
    payload,
    at: options.at ?? Date.now(),
    accountId: options.accountId,
    persist: options.persist || undefined,
  };
  try {
    store.setItem(handoffKey(name), JSON.stringify(envelope));
  } catch {
    /* storage unavailable */
  }
}

export function readHandoff<T>(
  name: string,
  options: {
    storage: HandoffStoreKind;
    store?: Store;
    accountId: string | null;
    ttlMs: number;
    now?: number;
    /** When false, an envelope with no account is ignored. */
    allowUnbound?: boolean;
  },
): HandoffRecord<T> | null {
  const store = resolveStore(options.storage, options.store);
  if (!store) return null;
  const key = handoffKey(name);
  let raw: string | null = null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    try {
      store.removeItem(key);
    } catch {
      /* storage unavailable */
    }
    return null;
  }
  if (!parsed || typeof parsed !== "object" || (parsed as Envelope<T>).v !== 1) return null;
  const envelope = parsed as Envelope<T>;
  if (typeof envelope.at !== "number") return null;
  const now = options.now ?? Date.now();
  if (now - envelope.at > options.ttlMs) {
    try {
      store.removeItem(key);
    } catch {
      /* storage unavailable */
    }
    return null;
  }
  if (envelope.accountId && envelope.accountId !== options.accountId) return null;
  if (!envelope.accountId && options.allowUnbound === false) return null;
  if (envelope.accountId && !options.accountId) return null;
  return {
    payload: envelope.payload,
    at: envelope.at,
    accountId: envelope.accountId,
    persist: envelope.persist === true,
  };
}

/** Attach an unbound handoff to an account. A handoff already bound to someone else is left alone. */
export function bindHandoff(
  name: string,
  accountId: string,
  options: { storage: HandoffStoreKind; store?: Store; ttlMs: number; now?: number },
): boolean {
  const record = readHandoff<unknown>(name, { ...options, accountId, allowUnbound: true });
  if (!record) return false;
  if (record.accountId === accountId) return true;
  if (record.accountId) return false;
  writeHandoff(name, record.payload, {
    storage: options.storage,
    store: options.store,
    accountId,
    at: record.at,
    persist: record.persist,
  });
  return true;
}

export function clearHandoff(name: string, storage: HandoffStoreKind, store?: Store): void {
  const target = resolveStore(storage, store);
  if (!target) return;
  try {
    target.removeItem(handoffKey(name));
  } catch {
    /* storage unavailable */
  }
}

/** Remove every handoff bound to this account, including ones kept across sign-out. */
export function purgeAccountHandoffs(accountId: string | null): void {
  if (!accountId) return;
  for (const kind of ["local", "session"] as const) {
    const store = browserStore(kind);
    if (!store) continue;
    const keys: string[] = [];
    try {
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key && key.startsWith(HANDOFF_PREFIX)) keys.push(key);
      }
    } catch {
      continue;
    }
    for (const key of keys) {
      try {
        const envelope = parseEnvelope(store.getItem(key));
        if (envelope && envelope.accountId === accountId) store.removeItem(key);
      } catch {
        /* leave values that cannot be read */
      }
    }
  }
}

/** Drop handoffs bound to the account that just left. Unbound sign-up continuations stay. */
export function clearBoundHandoffs(accountId: string | null): void {
  if (!accountId) return;
  for (const kind of ["local", "session"] as const) {
    const store = browserStore(kind);
    if (!store) continue;
    const keys: string[] = [];
    try {
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key && key.startsWith(HANDOFF_PREFIX)) keys.push(key);
      }
    } catch {
      continue;
    }
    for (const key of keys) {
      try {
        const envelope = parseEnvelope(store.getItem(key));
        if (envelope && envelope.accountId === accountId && envelope.persist !== true) store.removeItem(key);
      } catch {
        /* leave values that cannot be read */
      }
    }
  }
}

registerSessionReset("handoffs", ({ previousUserId }) => {
  clearBoundHandoffs(previousUserId);
});
