import assert from "node:assert/strict";
import test from "node:test";
import { contactDraftHref } from "./model";

test("contact draft addresses only a single plain email", () => {
  assert.equal(
    contactDraftHref("researcher@university.edu"),
    "mailto:researcher@university.edu?subject=Your%20Convolve%20feedback",
  );
  assert.equal(contactDraftHref("a@b.com?bcc=other@evil.test"), null);
  assert.equal(contactDraftHref("a@b.com\nBcc: other@evil.test"), null);
  assert.equal(contactDraftHref(""), null);
  assert.equal(contactDraftHref("not-an-email"), null);
});
