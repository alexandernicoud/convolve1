# Application route migration

The redesigned interfaces are the application. The earlier interfaces remain under `/archive` and are limited to the existing admin/dev gate. Nothing was deleted.

Route choice lives in `src/features/research/pilotRoutes.ts`.

- `toCanonical` turns a `/pilot` URL, an older optimizer URL, or a former dashboard bot URL into the current application path. Query and hash are kept.
- `toArchive` is the earlier interface for the same destination. Portfolio, account, admin, feedback and community ranking are left alone.
- `scopedPath(promoted, route)` picks one of those two. Promoted screens pass true. Archived screens pass false.

## Public site

`/` is the redesigned homepage (`HomeV2Page`). It is indexable, and its canonical URL is `https://www.tradeconvolve.com/`. `/homepage-v2` redirects there and keeps the query string and hash. The earlier homepage is `/archive/homepage`, behind the same admin/dev gate as the rest of the archive, and it is not indexed.

`/products` and `/about` were already the redesigned pages. `/about2` and `/products2` still redirect to them.

## Canonical routes

| Path | Screen |
| --- | --- |
| `/dashboard` | Research Command Centre |
| `/tools/generator`, `/tools/generator/runs/:runId` | Generator and its run |
| `/tools/trainer`, `/tools/trainer/runs/:runId` | Trainer and its session |
| `/tools/analysis`, `/tools/analysis/runs/:sessionId` | Analysis and a lab session |
| `/tools/backtester`, `/tools/backtester/runs/:runId` | Backtester and a backtest |
| `/tools/optimizer`, `/tools/optimizer/run/:runId`, `/tools/optimizer/results/:runId` | Labeling optimizer, live run, results |
| `/tools/improve` | Improve |
| `/tools/run-log`, `/tools/run-log/:toolFamily` | Search Hub and one tool's history |
| `/tools/deploy` | Paper deployment |
| `/tools/deploy/fleet`, `/bots`, `/trades`, `/activity` | Fleet overview and its three views |
| `/tools/deploy/bots/:botId` | Bot monitor |
| `/products/trainer/analysis/:runId/:analysisId` | Trainer image analysis (no redesigned replacement) |
| `/dashboard/portfolio` | Portfolio (no redesigned replacement) |
| `/dashboard/admin`, `/dashboard/admin/citations`, `/dashboard/admin/feedback` | Admin |
| `/dashboard/feedback`, `/dashboard/community-ranking` | Feedback and ranking |

These routes are available to signed-in users. Authentication, ownership, entitlements and credit checks are unchanged. Fixture data and trainer replay stay limited to development builds.

## Archived routes

Open `/archive` for the index. The same admin/dev gate wraps every page under it. They are not in the sidebar.

| Path | Screen |
| --- | --- |
| `/archive/dashboard` | Earlier fleet dashboard |
| `/archive/dashboard/bots`, `/archive/dashboard/bots/:botId` | Bot directory and classic monitor |
| `/archive/dashboard/trade-history` | Trade history |
| `/archive/dashboard/demo` | Dashboard demo |
| `/archive/tools/generator`, `/runs/:runId` | Classic generator and result |
| `/archive/tools/trainer`, `/runs/:runId` | Classic trainer and session |
| `/archive/tools/analysis`, `/archive/tools/analysis/legacy` | Analysis lab and the older technical page |
| `/archive/tools/backtester`, `/runs/:runId` | Classic backtester and result |
| `/archive/products/labeling-optimizer/technical`, `/run/:runId`, `/results/:runId` | Classic optimizer |
| `/archive/tools/improve` | Classic Improve |
| `/archive/tools/run-log`, `/:toolFamily` | Classic Search Hub |
| `/archive/tools/deploy` | Classic deploy form |
| `/archive/products/trainer/analysis/:runId/:analysisId` | Same image analysis, inside the archive |

## Compatibility redirects

Old addresses redirect to the canonical path and keep the query string and hash. They do not redirect again.

- `/dashboard/pilot` → `/dashboard`
- `/tools/*/pilot` and `/tools/*/pilot/...` → the same path without `/pilot`
- `/tools/run-log/pilot` and `/tools/run-log/pilot/:toolFamily`
- `/tools/deploy/pilot`, `/tools/deploy/pilot/fleet` and its views, `/tools/deploy/pilot/bots/:botId`
- `/dashboard/bots` → `/tools/deploy/fleet/bots`
- `/dashboard/bots/:botId` → `/tools/deploy/bots/:botId`
- `/dashboard/trade-history` → `/tools/deploy/fleet/trades`
- `/products/labeling-optimizer/technical` → `/tools/optimizer`
- `/products/labeling-optimizer/run/:id` and plural `/runs/:id` → `/tools/optimizer/run/:id`
- `/products/labeling-optimizer/results/:id` → `/tools/optimizer/results/:id`
- `/products/optimize-labeling` → `/tools/optimizer`
- `/products/live-bots` → `/tools/deploy/fleet/bots`
- `/tools/search-hub` → `/tools/run-log`
- `/tools/trainer/runs/:runId/analysis` → `/tools/analysis?trainer_run=`
- `/dashboard/demo` → `/archive/dashboard/demo`
- `/tools/analysis/legacy` → `/archive/tools/analysis/legacy`

New runs record the canonical path. Older stored routes are not rewritten; the redirects above resolve them.

## Shared dependencies

Promoted and archived screens use the same forms, run state, assistance, fleet calculations and review actions. The `pilot` flag selects the redesigned presentation. `scopedPath` selects the URL. Fleet destinations, Improve navigation and Search Hub actions all go through that helper.

## Remaining limitations

- Portfolio, admin, feedback and community ranking were not redesigned. They stay on `/dashboard/...`.
- Trainer image analysis stays on `/products/trainer/analysis/:runId/:analysisId`.
- The earlier analysis technical page and the dashboard demo exist only in the archive.
- `botHref` in `src/features/fleet/lib.ts` still returns `/dashboard/bots/:id`. The fleet UI does not use it. That URL redirects to the bot monitor.

## Rollback

Restore the route table in `src/App.tsx` and the previous `toResearchPilot` behaviour, which appended `/pilot`. Leave the screen components in place. No data or schema change has to be undone.
