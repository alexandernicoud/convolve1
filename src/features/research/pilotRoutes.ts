/**
 * Canonical application routes are the redesigned interfaces.
 * `/pilot` URLs and older optimizer paths resolve to those routes.
 * Classic interfaces live under `/archive` and are not linked from the primary app.
 */

function splitRoute(route: string): { path: string; suffix: string } {
  const hashAt = route.indexOf("#");
  const beforeHash = hashAt >= 0 ? route.slice(0, hashAt) : route;
  const fragment = hashAt >= 0 ? route.slice(hashAt) : "";
  const queryAt = beforeHash.indexOf("?");
  const path = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash;
  const suffix = (queryAt >= 0 ? beforeHash.slice(queryAt) : "") + fragment;
  return { path, suffix };
}

function join(path: string, suffix: string): string {
  return `${path}${suffix}`;
}

/** Redesigned route for a stored or legacy URL. Query and hash are kept. */
export function toCanonical(route: string): string {
  if (!route) return route;
  const { path, suffix } = splitRoute(route);
  if (path.startsWith("/archive/") || path === "/archive") return route;
  const rules: [RegExp, string][] = [
    [/^\/dashboard\/pilot$/, "/dashboard"],
    [/^\/dashboard\/bots\/([^/]+)$/, "/tools/deploy/bots/$1"],
    [/^\/tools\/deploy\/bot\/([^/]+)$/, "/tools/deploy/bots/$1"],
    [/^\/dashboard\/bots$/, "/tools/deploy/fleet/bots"],
    [/^\/dashboard\/trade-history$/, "/tools/deploy/fleet/trades"],
    [/^\/tools\/deploy\/pilot(\/.*)?$/, "/tools/deploy$1"],
    [/^\/tools\/(generator|trainer|analysis|backtester|improve|optimizer)\/pilot(\/.*)?$/, "/tools/$1$2"],
    [/^\/tools\/run-log\/pilot(\/.*)?$/, "/tools/run-log$1"],
    [/^\/products\/labeling-optimizer\/runs\/([^/]+)$/, "/tools/optimizer/run/$1"],
    [/^\/products\/labeling-optimizer\/run\/([^/]+)$/, "/tools/optimizer/run/$1"],
    [/^\/products\/labeling-optimizer\/results\/([^/]+)$/, "/tools/optimizer/results/$1"],
    [/^\/products\/labeling-optimizer\/technical$/, "/tools/optimizer"],
    [/^\/tools\/search-hub(\/.*)?$/, "/tools/run-log$1"],
    [/^\/products\/optimize-labeling$/, "/tools/optimizer"],
    [/^\/products\/live-bots$/, "/tools/deploy/fleet/bots"],
  ];
  for (const [re, to] of rules) {
    if (re.test(path)) return join(path.replace(re, to), suffix);
  }
  return route;
}

/** Classic interface. Portfolio, account and admin stay on their own routes. */
export function toArchive(route: string): string {
  if (!route) return route;
  const { path, suffix } = splitRoute(route);
  if (path.startsWith("/archive/") || path === "/archive") return route;
  if (
    path === "/dashboard/portfolio" ||
    path.startsWith("/dashboard/admin") ||
    path.startsWith("/dashboard/feedback") ||
    path.startsWith("/dashboard/community-ranking") ||
    path.startsWith("/account")
  ) {
    return route;
  }
  const classic = toClassicPath(toCanonical(path));
  if (
    classic.startsWith("/tools/") ||
    classic.startsWith("/dashboard") ||
    classic.startsWith("/products/labeling-optimizer") ||
    classic.startsWith("/products/trainer")
  ) {
    return join(`/archive${classic}`, suffix);
  }
  return route;
}

function toClassicPath(path: string): string {
  const rules: [RegExp, string][] = [
    [/^\/tools\/deploy\/fleet\/bots$/, "/dashboard/bots"],
    [/^\/tools\/deploy\/fleet\/trades$/, "/dashboard/trade-history"],
    [/^\/tools\/deploy\/fleet\/activity$/, "/dashboard"],
    [/^\/tools\/deploy\/fleet$/, "/dashboard"],
    [/^\/tools\/deploy\/bots\/([^/]+)$/, "/dashboard/bots/$1"],
    [/^\/tools\/optimizer\/run\/([^/]+)$/, "/products/labeling-optimizer/run/$1"],
    [/^\/tools\/optimizer\/results\/([^/]+)$/, "/products/labeling-optimizer/results/$1"],
    [/^\/tools\/optimizer$/, "/products/labeling-optimizer/technical"],
  ];
  for (const [re, to] of rules) {
    if (re.test(path)) return path.replace(re, to);
  }
  return path;
}

/** Primary navigation. Kept under the old name so existing call sites follow the promotion. */
export function toResearchPilot(route: string): string {
  return toCanonical(route);
}

export function scopedPath(promoted: boolean | undefined, route: string): string {
  return promoted ? toCanonical(route) : toArchive(route);
}
