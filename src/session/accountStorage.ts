/**
 * Browser storage owned by one authenticated user.
 * Every account-scoped key is `convolve.account.<userId>.<name>`.
 * Callers pass a logical name. They do not invent key strings.
 *
 * An unscoped legacy value has no owner and is never read here.
 * `adoptOwnedValue` copies only a previous key that already ends with this user id.
 */

export const ACCOUNT_STORAGE_PREFIX = "convolve.account.";

export type AccountStoreKind = "local" | "session";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function accountStorageKey(userId: string, name: string): string {
  return `${ACCOUNT_STORAGE_PREFIX}${userId}.${name}`;
}

function browserStore(kind: AccountStoreKind): Store | null {
  try {
    if (typeof window === "undefined") return null;
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readAccountValue(
  userId: string | null | undefined,
  name: string,
  kind: AccountStoreKind = "local",
): string | null {
  if (!userId) return null;
  const store = browserStore(kind);
  if (!store) return null;
  try {
    return store.getItem(accountStorageKey(userId, name));
  } catch {
    return null;
  }
}

export function writeAccountValue(
  userId: string | null | undefined,
  name: string,
  value: string,
  kind: AccountStoreKind = "local",
): void {
  if (!userId) return;
  const store = browserStore(kind);
  if (!store) return;
  try {
    store.setItem(accountStorageKey(userId, name), value);
  } catch {
    /* storage unavailable */
  }
}

export function removeAccountValue(
  userId: string | null | undefined,
  name: string,
  kind: AccountStoreKind = "local",
): void {
  if (!userId) return;
  const store = browserStore(kind);
  if (!store) return;
  try {
    store.removeItem(accountStorageKey(userId, name));
  } catch {
    /* storage unavailable */
  }
}

/** Remove this account's preference keys. Other accounts and device settings stay. */
export function removeDeletedAccountStorage(userId: string | null | undefined): void {
  if (!userId) return;
  const prefix = `${ACCOUNT_STORAGE_PREFIX}${userId}.`;
  const kinds: AccountStoreKind[] = ["local", "session"];
  for (let k = 0; k < kinds.length; k += 1) {
    const kind = kinds[k];
    let store: Storage | null = null;
    try {
      store = kind === "local" ? window.localStorage : window.sessionStorage;
    } catch {
      continue;
    }
    const keys: string[] = [];
    try {
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key && key.startsWith(prefix)) keys.push(key);
      }
    } catch {
      continue;
    }
    for (let i = 0; i < keys.length; i += 1) store.removeItem(keys[i]);
  }
}

/**
 * Move one previous per-user key into the shared key.
 * `previousKey` must already identify this user. The previous key is removed
 * only after the copy succeeds.
 */
function previousKeyBelongsTo(previousKey: string, userId: string): boolean {
  const boundaries = [":", ".", "/"];
  for (let i = 0; i < boundaries.length; i += 1) {
    const suffix = boundaries[i] + userId;
    if (previousKey.length > suffix.length && previousKey.endsWith(suffix)) return true;
  }
  return false;
}

export function adoptOwnedValue(
  userId: string | null | undefined,
  name: string,
  previousKey: string,
  kind: AccountStoreKind = "local",
): void {
  if (!userId || !previousKeyBelongsTo(previousKey, userId)) return;
  const store = browserStore(kind);
  if (!store) return;
  const next = accountStorageKey(userId, name);
  try {
    if (store.getItem(next) != null) return;
    const previous = store.getItem(previousKey);
    if (previous == null) return;
    store.setItem(next, previous);
    store.removeItem(previousKey);
  } catch {
    /* the next read still prefers the shared key when it exists */
  }
}
