import assert from "node:assert/strict";
import test from "node:test";
import {
  authContinuation,
  canonicalDevOrigin,
  confirmCallbackPath,
  isOrdinaryOverviewDestination,
  LOCAL_DEV_ORIGIN,
  oauthCallbackPath,
  oauthRedirectTo,
  parseOAuthCallbackError,
  safeAppPath,
  urlHasAuthCallbackParams,
} from "./authRedirect";

test("OAuth redirect in dev always uses localhost:5173, even if the tab is 127.0.0.1", () => {
  const to = oauthRedirectTo("http://127.0.0.1:5173", "/dashboard", true);
  assert.equal(to.startsWith(LOCAL_DEV_ORIGIN), true);
  assert.equal(to.includes("127.0.0.1"), false);
  assert.equal(to.includes("/auth/callback"), true);
  assert.equal(to.includes("next=%2Fdashboard"), true);
});

test("dev OAuth redirect keeps the tab's port and never uses the production site", () => {
  assert.equal(oauthRedirectTo("http://localhost:5174", "/dashboard", true), "http://localhost:5174/auth/callback?next=%2Fdashboard");
  assert.equal(oauthRedirectTo("http://127.0.0.1:5174", "/account", true), "http://localhost:5174/auth/callback?next=%2Faccount");
  assert.equal(canonicalDevOrigin("http://localhost:5173"), "http://localhost:5173");
  assert.equal(canonicalDevOrigin("http://[::1]:5173"), "http://localhost:5173");
  assert.equal(oauthRedirectTo("http://localhost:5173", "/dashboard", true).includes("tradeconvolve.com"), false);
  assert.equal(oauthRedirectTo("http://localhost:5173", "/dashboard", true).includes("we-convolve.com"), false);
});

test("OAuth callback is a public path, not a protected app route", () => {
  const path = oauthCallbackPath("/dashboard");
  assert.equal(path.startsWith("/auth/callback"), true);
  assert.equal(path.startsWith("/dashboard"), false);
  assert.equal(path.startsWith("/login"), false);
});

test("production redirect keeps the real origin", () => {
  const to = oauthRedirectTo("https://app.example.com", "/account", false);
  assert.equal(to, "https://app.example.com/auth/callback?next=%2Faccount");
});

test("safeAppPath rejects open redirects", () => {
  assert.equal(safeAppPath("/dashboard"), "/dashboard");
  assert.equal(safeAppPath("//evil.example"), "/dashboard");
  assert.equal(safeAppPath("https://evil.example"), "/dashboard");
  assert.equal(safeAppPath("dashboard"), "/dashboard");
});

test("the installed app's start URL and deep links survive sign-in; auth pages never become the target", () => {
  assert.equal(safeAppPath("/dashboard?source=pwa"), "/dashboard?source=pwa");
  assert.equal(safeAppPath("/tools/backtester?modelRunId=abc"), "/tools/backtester?modelRunId=abc");
  assert.equal(oauthCallbackPath("/dashboard?source=pwa"), "/auth/callback?next=%2Fdashboard%3Fsource%3Dpwa");
  assert.equal(safeAppPath("/login?next=%2Fdashboard"), "/dashboard");
  assert.equal(safeAppPath("/auth/callback?next=%2Flogin"), "/dashboard");
  assert.equal(safeAppPath("/signup"), "/dashboard");
  assert.equal(safeAppPath("/loginhelp"), "/loginhelp");
});

test("parseOAuthCallbackError reads query and hash errors", () => {
  assert.equal(parseOAuthCallbackError("?error=access_denied&error_description=User+denied"), "access_denied: User denied");
  assert.equal(parseOAuthCallbackError("", "#error=server_error"), "server_error");
  assert.equal(parseOAuthCallbackError(""), null);
});

test("urlHasAuthCallbackParams detects PKCE code and implicit tokens", () => {
  assert.equal(urlHasAuthCallbackParams("?code=abc"), true);
  assert.equal(urlHasAuthCallbackParams("", "#access_token=tok"), true);
  assert.equal(urlHasAuthCallbackParams("?error=access_denied"), true);
  assert.equal(urlHasAuthCallbackParams("?next=/dashboard"), false);
});

test("ordinary sign-in lands on Overview, and a public page is not a continuation", () => {
  assert.equal(authContinuation(null), "/dashboard");
  assert.equal(authContinuation(""), "/dashboard");
  assert.equal(authContinuation("/"), "/dashboard");
  assert.equal(authContinuation("/about"), "/dashboard");
  assert.equal(authContinuation("/products"), "/dashboard");
  assert.equal(authContinuation("https://evil.example/dashboard"), "/dashboard");
  assert.equal(authContinuation("//evil.example"), "/dashboard");
  assert.equal(authContinuation("/\\evil"), "/dashboard");
});

test("explicit research, account, and first-model destinations survive sign-in", () => {
  assert.equal(authContinuation("/account"), "/account");
  assert.equal(authContinuation("/tools/trainer?datasetId=ds1"), "/tools/trainer?datasetId=ds1");
  assert.equal(authContinuation("/tools/backtester/runs/run-1"), "/tools/backtester/runs/run-1");
  assert.equal(authContinuation("/first-model/launch?symbol=MSFT&years=2"), "/first-model/launch?symbol=MSFT&years=2");
  assert.equal(authContinuation("/help#tour"), "/help#tour");
  assert.equal(authContinuation("/dashboard?source=pwa"), "/dashboard?source=pwa");
  assert.equal(isOrdinaryOverviewDestination("/dashboard"), true);
  assert.equal(isOrdinaryOverviewDestination("/dashboard?source=pwa"), true);
  assert.equal(isOrdinaryOverviewDestination("/tools/generator"), false);
  assert.equal(isOrdinaryOverviewDestination("/first-model/launch"), false);
});

test("sign-up confirmation links land on the callback, flagged as a confirmation", () => {
  assert.equal(confirmCallbackPath("/tools/generator"), "/auth/callback?next=%2Ftools%2Fgenerator&confirmed=1");
  assert.equal(confirmCallbackPath(null), "/auth/callback?next=%2Fdashboard&confirmed=1");
  assert.equal(confirmCallbackPath("https://evil.example"), "/auth/callback?next=%2Fdashboard&confirmed=1");
});
