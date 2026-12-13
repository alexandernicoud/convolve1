import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CANONICAL_ALIASES, PUBLIC_ROUTES, isNoindex, routeMeta } from "./seoRoutes";

const vercel = JSON.parse(fs.readFileSync(path.resolve("vercel.json"), "utf8")) as {
  redirects?: { source: string; destination: string }[];
};

test("the live homepage is indexable and the V2 path is only an alias", () => {
  assert.equal(routeMeta("/")?.path, "/");
  assert.equal(isNoindex("/"), false);
  assert.equal(routeMeta("/homepage-v2"), null);
  assert.ok(!PUBLIC_ROUTES.some((r) => r.path.includes("homepage-v2")));
  assert.equal(isNoindex("/homepage-v2"), true);
  assert.equal(isNoindex("/archive/homepage"), true);
  assert.equal(CANONICAL_ALIASES["/homepage-v2"], "/");
});

test("vercel redirects the homepage V2 alias to the live homepage", () => {
  assert.ok((vercel.redirects ?? []).some((r) => r.source === "/homepage-v2" && r.destination === "/"));
});
