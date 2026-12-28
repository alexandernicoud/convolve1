import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyServiceFailure, failureUserCopy } from "./serviceFailure";

class FakeApiError extends Error {
  status: number;
  refusal: string | null;
  constructor(status: number, message: string, refusal: string | null = null) {
    super(message);
    this.status = status;
    this.refusal = refusal;
  }
}

test("connection TypeError is an outage", () => {
  const result = classifyServiceFailure(new TypeError("Failed to fetch"));
  assert.equal(result.kind, "connection");
  assert.equal(result.outage, true);
  assert.equal(result.retryable, true);
});

test("AbortError is a timeout, not a signed-out signal", () => {
  const result = classifyServiceFailure(new DOMException("aborted", "AbortError"));
  assert.equal(result.kind, "timeout");
  assert.equal(result.requiresSignIn, false);
});

test("503 is a confirmed unavailable outage", () => {
  const result = classifyServiceFailure(new FakeApiError(503, "Service Unavailable"));
  assert.equal(result.kind, "unavailable");
  assert.equal(result.outage, true);
  assert.equal(result.status, 503);
});

test("500 on a single endpoint is not a full-app outage", () => {
  const result = classifyServiceFailure(new FakeApiError(500, "Server error"));
  assert.equal(result.kind, "unavailable");
  assert.equal(result.outage, false);
});

test("401 and 403 are not outages", () => {
  assert.equal(classifyServiceFailure(new FakeApiError(401, "Unauthorized")).kind, "unauthorized");
  assert.equal(classifyServiceFailure(new FakeApiError(403, "Forbidden")).outage, false);
  assert.equal(classifyServiceFailure(new FakeApiError(401, "Unauthorized")).requiresSignIn, true);
});

test("404 and 422 are not outages", () => {
  assert.equal(classifyServiceFailure(new FakeApiError(404, "Not found")).kind, "missing");
  assert.equal(classifyServiceFailure(new FakeApiError(422, "Field take_profit must be positive")).kind, "invalid");
});

test("429 is rate limited", () => {
  assert.equal(classifyServiceFailure(new FakeApiError(429, "Too many requests")).kind, "rate_limited");
});

test("402 is insufficient credits", () => {
  assert.equal(classifyServiceFailure(new FakeApiError(402, "Not enough credits")).kind, "insufficient_credits");
});

test("a scientific validation message is not an outage", () => {
  const result = classifyServiceFailure(new Error("validation failed: confusion matrix incomplete"));
  assert.equal(result.kind, "scientific");
  assert.equal(result.outage, false);
});

test("duplicate submission is not auto-retryable", () => {
  const result = classifyServiceFailure(new FakeApiError(409, "Already running", "duplicate_submission"));
  assert.equal(result.retryable, false);
  assert.match(result.title, /already registered/i);
});

test("stale copy never claims research was deleted", () => {
  const copy = failureUserCopy(classifyServiceFailure(new TypeError("Failed to fetch")), { stale: true });
  assert.match(copy.body, /does not start a new computation/i);
  assert.doesNotMatch(copy.body.toLowerCase(), /deleted/);
});
