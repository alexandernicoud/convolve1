# Convolve workspace system

The Trainer configuration is the reference for this module's configuration layout. Colour roles, chart semantics, and public versus technical presentation are defined in `docs/design/convolve-brand-system.md`. That document is authoritative. Search Hub is the reference for technical density. The Research Command Centre is not a visual reference. Archive pages under `/archive` keep their classic layout and do not import this module. Marketing pages do not import it.

Scientific rules stay in each tool. These components display values the tool has already computed.

## Philosophy

Show the measurement, the comparison, and the action. Put definitions in an information control. Keep a blocking condition or a scientific limitation visible. Do not add a score, a placeholder card, or a chart that is not computed from recorded data.

## Tokens

Source: `src/features/workspace/tokens.ts`. CSS variables exist only under `.cv-workspace` in `src/features/workspace/workspace.css`. Add that class when a migrated screen starts reading the variables. Do not add it to the application shell.

| Role | Value |
| --- | --- |
| Canvas | `#050505` |
| Panel surface | `#0D0D0D` |
| Elevated surface | `#141414` |
| Border | `#2E2E2E` |
| Primary text | `#FAFAFA` |
| Secondary text | white at 70% |
| Muted text | white at 55% |
| Accent | `#A6ECC8` |
| Comparison | `#C4B5FD` |
| Warning | `#FCD34D` |
| Error | `#FCA5A5` |
| Positive financial | `#6EE7B7` |
| Focus ring | mint at 70% |
| Chart grid | white at 8% |
| Chart axis | white at 22% |
| Panel radius | 12px (`rounded-xl`) |
| Section radius | 16px (`rounded-2xl`) |
| Card gap | 8px |

Global Tailwind tokens in `src/index.css` and chart tokens in `src/lib/viz/tokens.ts` stay as they are. `VIZ.validation` is blue and is the classic chart language. Workspace charts use mint for the held-out series. Do not merge those two palettes.

Sequential and diverging scales stay in `src/lib/viz/heatScale.ts`. Do not use the attribution gradient on a line chart.

## Typography

Inter is the UI face. Outfit (`font-digits`) is for numbers that are compared. Roles are class strings in `src/features/workspace/typography.ts`, taken from the pilot:

- Page title: 18px semibold, tight tracking.
- Page metadata: 12.5px at 55% white.
- Section heading: 17px semibold.
- Panel heading: 13px medium.
- Primary metric: 26px Outfit.
- Secondary metric: 22px Outfit.
- Control label: 13px medium at 70% white.
- Table value: 13px Outfit.
- Chart annotation: 12px at 55% white.
- Explanation: 13px at 70% white.

Do not shrink these to force a layout to fit.

## Application shell

Every canonical authenticated workspace uses `TechnicalLayout` and the same `DashboardTopBar`. The page title is the `h1` in that bar, from `getPipelineTitle`. Do not add a second page title, an eyebrow, or a duplicate tool name in the content.

Assistance is the header control immediately before Explain from 1280px. Below that, Assistance, Explain, Account, Earn, Launch Bot and Start Research live in the header menu, so the page title stays intact beside the sidebar. Explain stays available. The shell mounts one `AssistanceDrawer`. A page publishes context with `useAssistanceContext` and does not mount another drawer. Trainer result evidence is registered with `setEvidenceFor`.

Do not show Classic or Pilot controls on a canonical page. Archive routes stay available at `/archive`.

The shell reserves empty regions for a later guided research workflow. They render nothing until a page publishes into them. The contract is under Guided research workflow. Do not add a second header or a tool-specific popup in their place.

From 768px the header and sidebar stay fixed. Below 768px the sidebar is replaced by the bottom navigation in `MobileNav`, portaled to the document so the shell cannot clip it. The shell height is `100dvh` minus the safe-area top inset. The scroll pane leaves room for the bottom navigation plus the safe-area bottom inset.

Dashboard pages (`/dashboard`, fleet, account) scroll inside their own pane. Do not give them the configuration split viewport.

Responsive behaviour lives in `src/features/workspace/responsive.ts` and the shell. Do not add a tool-specific breakpoint for navigation, the header, configuration columns, or assistance.

| Width | Shell |
| --- | --- |
| Below 768px | Bottom navigation. Compact header menu. |
| 768px and up | Persistent sidebar. |
| Below 1024px | One configuration column. Review is an expandable summary. Assistance is full screen. |
| 1024px and up | 62/38 configuration. The left column scrolls and the overview stays in place. Assistance is a side panel. The header still uses the compact action menu until 1280px. |
| 1280px and up | Header actions are inline: Assistance, Explain, Account, Earn, Launch Bot, Start Research. |

The page itself does not scroll horizontally. A wide scientific table scrolls inside the element that directly contains it. Charts use the width of their panel. Inputs, selects, and sliders keep a 44px target below 1024px, and text fields use 16px type there so a phone does not zoom the page on focus.

## Configuration layout

Generator, Trainer, Backtester, Optimizer and Deploy configuration screens use `ConfigColumns` in `src/features/workspace/layout.tsx`, or the `configGridClass` / `configMainClass` / `configOverviewClass` / `configActionClass` strings from that same module when the form is shared with the archive page.

- From 1024px, two columns, `minmax(0, 62fr)` and `minmax(0, 38fr)`. Below that, one column.
- The left column is the sequential configuration. The right column is the live overview or review.
- Both columns start at the same vertical position on desktop. Do not centre the grid and do not leave an empty row above the sections.
- From 1024px the shell scroll pane does not scroll. `useConfigViewport` marks it, and the left column is the only configuration scroller. The overview is a sibling with its own scroll when it is taller than the viewport. The primary action is the footer of that column, not a sticky element and not a scroll-driven translation. The previous rebound came from `position: sticky` on an overview that was also `overflow-y: auto`, inside the scrolling pane, with a second sticky action inside it. Wheel events chained between those scrollports and the sticky box released at the end of its grid area.
- Below 1024px the same overview is a collapsed Review disclosure at the top of the form. The primary action follows the fields in normal flow, with a 44px target, and is not a fixed bar over the inputs.
- The overview must not overlap or cover a configuration field.
- Results dashboards, the command centre, fleet, and run history do not use this configuration viewport.

## Layout

`src/features/workspace/layout.tsx`

- `workspaceSurface` is the panel.
- `focusRing` is the keyboard ring.
- `usePaneRemainder` measures the space from an element to the bottom of the scrolling pane. The Trainer overview uses it so the chart row can use leftover height. It does not set a fixed page height.
- `BalancedRows` measures its own width and calls `rowPlan`.

`rowPlan(count, width, minCard, gap, maxColumns = 5)`:

- Fits as many columns as `minCard` allows, and never more than `maxColumns`.
- A single row is used when everything fits.
- Otherwise items are split into rows whose lengths differ by at most one, longest row first.
- Each row is `repeat(n, minmax(0, 1fr))` where `n` is that row's item count, so the last row has no empty cell.
- Eight items with `max` 4 become 4 and 4. Five items on a narrow row become 3 and 2. Four wide cards can be one row of four.

Pass comparable cards only. Do not put a chart and a one-line note in the same `BalancedRows` just to equalise their height. `stretch` is for a collection that should share leftover viewport height, as the findings row does. It is not a way to inflate an unrelated panel.

The Trainer pilot re-exports these names from `src/features/trainer/pilot/PilotLayout.tsx`.

## Metric strip

`MetricStrip` in `src/features/workspace/metrics.tsx`.

The tool passes `{ id, label, value, note, emphasis, tone, unavailable }`. Emphasis draws the mint top edge on the metric that selected a checkpoint. `tone: "negative"` uses the error colour for a signed result the tool has already classified. A truthy `unavailable` mutes the value and can show `note`. Five or more metrics use five columns from the `md` breakpoint. The optional `info` slot is a `WorkspaceInfo` control. The strip does not contain metric definitions.

The Trainer overview adapter is `CheckpointMetrics` in `TrainerPilotResultsOverview.tsx`. It still supplies the checkpoint, ASV, and VTR explanations.

## Configuration

`src/features/workspace/section.tsx` and `fields.tsx`. The Trainer names remain in `PilotSection.tsx` and `PilotFields.tsx`.

- `ConfigSection` — numbered section, one-sentence description, info control, aside.
- `ConfigGroup` — collapsed summary, “Changed” when the tool says the group differs from its standard.
- `NumberField` — wraps the existing `NumericInput`. It does not invent bounds.
- `OptionCard` — radio or checkbox. Mint when selected.
- `SegmentedControl` — a short enumeration.
- `KeyValueGrid` — two or three compact pairs. Use a table when the rows are a real record.
- `WarningNote` — always visible. Blocking conditions and scientific limitations use this, not `WorkspaceInfo`.

Validation, defaults, and request bodies stay in the tool. `validateConfig` is still Trainer code.

## Evidence

`src/features/workspace/evidence.tsx`

- `ComparisonMeter` — one measured share on a 0–1 track.
- `AllocationBar` — two recorded quantities as proportions.
- `ReferenceScale` — a 0–1 marker, an optional recorded interval, and a real reference such as chance at 0.5.

`src/features/trainer/pilot/PilotResultsFindings.tsx` still decides which finding gets which picture, and still computes the values from the session. The card title, severity, action, and health rules stay there. There is no generic health score.

## Progress

`src/features/workspace/progress.tsx`

- `EpochTrack` — completed-run selected, completed, and configured epochs.
- `EpochBlocks` — live “best so far” marks. Mint does not mean the epoch was saved.
- `EpochStrip` — selected epoch and later completed epochs on a finding card.
- `StageList` — named stages with done, active, pending, or stopped.

These are epoch and stage pictures. Generator, Analysis, Backtester, and Labeling Optimizer have different progress models. They should pass their own stage names to `StageList` or build a different adapter. Do not pretend those jobs have epochs. The Trainer poller stays in `useTrainingRun`. This module does not poll.

## Charts

Ordinary workspace series are `WORKSPACE_SERIES`: training white, validation mint, comparison purple, baseline and zero as dashed neutrals. `PilotResultsCharts.tsx` exports them as `PILOT_SERIES` and still draws with Recharts through `src/components/viz/chartKit.tsx` (`ChartFrame`, `axisProps`, `ChartTooltip`). Smoothing stays in `src/lib/viz/smoothing.ts`. CSV export stays with the chart that owns the rows.

Do not force one aspect ratio. The Trainer chart row uses the pane remainder and caps the plot at `24rem` so a tall window does not make a disproportionate chart. A confusion matrix, histogram, equity curve, and attribution image keep their own geometry.

`ChartFrame` remains the shared frame for tools that have not migrated. Do not change `VIZ` or `SEMANTIC` to the workspace palette.

## Information and warnings

`WorkspaceInfo` (`src/features/workspace/info.tsx`) wraps `ChartInfo`. Click, focus, Enter, or Space opens it. Escape closes it. The Trainer name is `PilotInfo`.

Use `WarningNote` for anything the user must see without asking: a refused split, a missing validation dataset, a cancelled run, a non-independence caveat. Use `WorkspaceInfo` for a definition.

## Assistance

The assistance layer is `src/features/assistance/`. Canonical workspaces open it from the application header, or from the compact header menu below 1280px. The shell renders the one drawer. From 1024px it is a side panel. Below that it is a full-screen sheet with safe-area padding. Close, tabs, and topic controls are at least 44px tall.

A tool:

1. Builds an `AssistanceContext` from state it already has (`types.ts`): tool, page, title, topics, findings, recommendations.
2. Calls `useAssistanceContext` from `store.ts`.
3. Does not render a second `AssistanceButton` or `AssistanceDrawer`. Result evidence, when a page has it, is passed through `setEvidenceFor`.

The drawer does not fetch, poll, or score. Topics should come from existing explanations. Findings should come from existing deterministic checks. Recommendations should come from an existing preset or workspace link. If there is no recommendation, omit the Improve tab by passing an empty list. Explain mode stays in `src/features/help/ExplainMode.tsx`. There is no internal language model.

A guided next action that needs an explanation calls `openAssistance()`. That opens this drawer. It does not mount another one. Publishing a completion or continuation dialog closes the drawer so the two cannot cover each other.

## Guided research workflow

The workflow contract is `docs/design/guided-research-workflow.md`. The resolver and provider live in `src/features/workflow`. Shell slots stay in `src/features/workspace/guided.tsx`.

`TechnicalLayout` mounts `GuidedHeaderSlots` under the header on canonical pages only. Archive routes do not mount them. The permanent navigator strip, phone workflow sheet, and `GuidedNextAction` footer are rejected. Configuration prompts and completion dialogs may still publish through the guided slots. When those publications are empty, the regions add no vertical space.

`useGuidedPublication` keeps a generation token. Cleanup removes only that publication. A page unmount does not clear a newer one. A tool does not mount its own navigator, prompt, or completion dialog. Context resolution belongs to `WorkflowProvider`, not to a page-local publication. The sidebar remains the primary instrument navigation.

Every research instrument stays directly reachable from the sidebar and from the phone navigation, including More. Context may offer a continuation. It may not remove or replace an instrument.

| Region | Where it sits | Rule |
| --- | --- | --- |
| Navigator | One line under the header from 768px | Not a second page title. One line, 44px, horizontal scroll if the path is wider than the pane. |
| Mobile indicator | That same line below 768px | The desktop navigator is not shown on a phone. Publish a short indicator separately. |
| Prompt | Under that line, above the scroll pane | At most one. The publisher includes the dismiss control. It is in the page flow, not a toast and not a fixed layer. Capped at four lines. |
| Next action | Under the scroll pane, above the phone navigation | One action. In the document flow, so it stays reachable without covering a field, the keyboard, or the bottom navigation. |
| Dialog | The shared `Dialog` | Completion and continuation only. The publisher supplies the title, body, and actions. Dismissing calls `onDismiss`, which must clear the dialog. |

The navigator and the mobile indicator never stack. A phone shows the indicator only. A wider window shows the navigator only.

Do not publish a step count, a percent, or a "current stage" unless that state is computed from a recorded run, folder, or transfer. An empty publication is the idle state. Do not show a placeholder path.

## Expandable collections

Long research inventories must not permanently expand across an entire page.

Use `ExpandableCollection` (`src/features/workspace/collections.tsx`):

- Clickable section header with count.
- Compact preview (about 3–5 items).
- Show all / Show less; force-expanded while a search filter is active so matches stay reachable.
- Session-scoped expanded state via `persistenceScope`.
- Pagination for large expanded lists (do not mount hundreds of hidden nodes).
- No nested full-page scroll cages as a substitute for collapse.

Applies to Experiment Research inventory, dataset/model/run lists, recent research, and lineage member listings.

## Call-to-action hierarchy

Primary (filled), secondary (outline), tertiary (text/compact), destructive (separated + confirmed). One dominant primary action per relevant workspace state. Selecting research or opening a continuation route must not start a computation.

## Experiment Laboratory

Architectural foundations (logical identity, experiment scope, metrics inventory, comparison eligibility) are documented in `docs/design/experiment-laboratory.md` and implemented as opt-in modules under `src/features/research/laboratory/`. Instrument pages must not depend on laboratory analytics to load.

## Research artifact selection

Instrument configuration must select research through the shared picker in `src/features/research/`, not through opaque id dropdowns when a library inventory exists.

Permanent requirements:

1. Internal identifiers are not primary user-facing artifact names. Resolve titles with `src/features/review/lib/naming.ts` (user-defined name, then meaningful title, then metadata-derived label, then a neutral fallback). Technical ids stay available in details.
2. Research selection interfaces must respect the user's existing research organisation: search, favorites, and experiment folders from the Search Hub overview.
3. Favorites and experiments must be practically usable across instruments that select datasets or models.
4. Storage representations must not unnecessarily complicate selection. Archive-only and extracted siblings that share an explicit `generator_run_id` appear as one logical dataset in the picker; do not merge on name or asset alone.
5. Scientific compatibility remains independent of research organisation. Experiment membership does not establish train/validation independence or override eligibility checks.

The picker loads metadata only (`reviewApi.getOverview`). It must not download chart archives or model weights to render the list. Inventory retrieval failures must not clear a valid current selection.

Trainer (canonical) uses this picker for the training dataset and for external validation datasets. Broader instrument roll-out reuses the same module.

## Non-blank-page reliability

Unexpected frontend failures must not ordinarily leave a completely blank application.

Containment is layered:

1. Root boundary in `src/main.tsx` (`RootErrorBoundary`) for otherwise unhandled render failures, with a minimal bootstrap fallback when branded recovery itself cannot render.
2. Route boundary in `WorkspaceShell` and around authenticated/public route trees (`RouteErrorBoundary`) so a failed instrument keeps the shell, sidebar, and other routes available. Navigating to another route resets the boundary.
3. Component boundaries (`ComponentErrorBoundary`) around failure-prone, nonessential result surfaces such as dataset samples, finding cards, and evaluation charts.

Use `FrontendRecovery` for frontend rendering failures. Keep it distinct from `ServiceUnavailable` / `ServiceRecovery`, which cover backend connectivity and panel-level service failures. A display failure must not claim that research was deleted, and retry must not automatically POST a new computation. Sanitised diagnostics and Copy diagnostics live in `src/features/reliability/`.

Bootstrap and selective async handlers in `src/features/reliability/bootstrap.ts` cover initialisation and chunk-load failures without turning every rejected promise into a fatal state. `index.html` keeps a meaningful pre-React loading message inside `#root`.

Service-level reliability (error classification, computation vs communication uncertainty, safe GET retries, idempotent run-start keys, inventory/credits/fleet honesty) is documented in `docs/design/convolve-service-reliability.md` (U6).

Future instruments, routes, and result interfaces must respect this architecture. Computation state and presentation state remain distinct: a frontend render failure does not mark a completed run as failed. A failed status poll does not mark a computation as failed.

## What not to use

- Do not put `BalancedRows` around unrelated panels.
- Do not use `MetricStrip` for one number that needs a plot beside it.
- Do not encode a scientific threshold inside a shared component.
- Do not use `WORKSPACE_SERIES` for a heatmap or a signed financial scale. Use `heatScale` or `SEMANTIC.positive` / `SEMANTIC.negative`.
- Do not hide a material warning in `WorkspaceInfo`.
- Do not use `EpochTrack` for a job that has no epochs.
- Do not add `.cv-workspace` to a classic or archive page.
- Do not rebuild the 62/38 configuration layout inside a tool. Use `ConfigColumns`.
- Do not put a second page title under the application header.
- Do not replace `chartKit` in this phase.
- Do not add a workflow bar, a progress indicator, or a tool-specific popup outside `useGuidedPublication`.
- Do not show guided regions on an archive page.

## Visual check

A screen that uses this module is not done until it has been opened in the browser at 100% zoom. Inspect the rendered interface at 360×800, 390×844, 430×932, 768×1024, 1024×768, 1280×800, 1440×900, and 1920×1080, plus the native desktop viewport. A build or an HTTP response is not that inspection. The permanent rule is `.cursor/rules/convolve-ui-design.mdc`. Mobile responsiveness is an acceptance criterion for every later visual change.
