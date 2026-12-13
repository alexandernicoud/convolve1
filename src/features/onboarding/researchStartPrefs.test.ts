import assert from "node:assert/strict";
import test from "node:test";
import { hideResearchStartKey, readHideResearchStart, writeHideResearchStart } from "./researchStartPrefs";

test("hide research start prefs round-trip", () => {
  const store = new Map<string, string>();
  const ls = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true });

  writeHideResearchStart("account-a", true);
  assert.equal(readHideResearchStart("account-a"), true);
  assert.equal(readHideResearchStart("account-b"), false);
  assert.equal(store.get(hideResearchStartKey("account-a")), "1");
  assert.equal(store.has("convolve:hide-research-start"), false);
  writeHideResearchStart("account-a", false);
  assert.equal(readHideResearchStart("account-a"), false);
  assert.equal(store.get(hideResearchStartKey("account-a")), "0");
});
