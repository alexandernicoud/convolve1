# Convolve brand system

This document is the authority for colour, typography roles, panel treatment, buttons, navigation chrome, and chart semantics. The workspace module (`docs/design/convolve-workspace-system.md`) describes layout components. If the two disagree about colour, this document wins.

Code: `src/features/workspace/tokens.ts`, `src/features/workspace/workspace.css`, and the global roles in `src/index.css` (`--background`, `--convolve-primary-button-text`). Scientific heat stays in `src/lib/viz/heatScale.ts`. Ordinary monochrome chart series stay in `src/lib/viz/tokens.ts`.

## References

Search Hub is the reference for authenticated technical workspaces: information density, hairline panels, and a technical hierarchy. Copy that density. Do not copy a generic dashboard.

The Homepage V2 hero is the reference for public brand presentation: large type, a monochrome field, white buttons, and a small mint signature. The scientific screenshots on the homepage carry the purple-to-yellow colour. Do not recolour the financial chart to match them.

The Research Command Centre is not a reference. Oversized metric cards, mint on ordinary icons, nested panels, mint activity bars, and a generic SaaS frame are rejected. Do not spread that treatment.

## Colour roles

| Role | Value | Use |
| --- | --- | --- |
| Canvas | `#050505` | Page ground. The application background is already `hsl(0 0% 2%)`. |
| Surface | `#0D0D0D` | One panel on the canvas. |
| Elevated | `#141414` | A control or a row inside a surface. Not a third nested card. |
| Border | `#2E2E2E` | Panel and control edges. |
| Primary text | `#FAFAFA` | Titles, body, and ordinary numbers. |
| Secondary text | white at 70% | Explanations. |
| Muted text | white at 55% | Metadata. Do not drop below this for something the user must read. |
| Brand accent | `#A6ECC8` | See Mint. |
| Comparison | `#C4B5FD` | A second scientific series, when the distinction is real. |
| Action | `#FAFAFA` fill, `#050505` label | The primary button. |
| Positive | `#6EE7B7` | A positive financial outcome, or a success the product has already classified. |
| Negative | `#FCA5A5` | A negative financial outcome, or an error. |
| Warning | `#FCD34D` | A scientific limitation or something that needs attention. |

Ordinary interface icons are white or neutral grey. Ordinary numbers are white. A selected control may take a mint edge. A link is white and may lighten on hover. Mint on a link is reserved for a continuation the product is offering, not for every text link.

## Mint

Mint is brand punctuation. Use it for one of these:

- A small brand mark or signature.
- The selected state of a control, as an edge or a mark, with the label still white.
- A continuation into the next research step.
- A specific active indicator, such as a live run.
- One deliberately chosen series on a scientific chart.

Do not paint every icon, link, bar, metric, and selection mint.

## Typography

Use the fonts already loaded. Do not add a new face.

Inter is the UI face. Outfit (`font-digits`) is for numbers that are compared. Public pages keep the homepage scale: large, lightly tracked headlines on black, with body copy in white at roughly 70%. Technical pages use the workspace roles in `src/features/workspace/typography.ts` (18px page title in the shell, 17px section, 13px panel and explanation, 26px metric). Do not shrink type to force a layout.

## Panels

A technical surface is one layer: `#0D0D0D`, a `#2E2E2E` border, 12px radius. A control inside it may use `#141414`. Do not put a card inside a card to create depth. Do not use a giant metric tile as the page structure. Search Hub's density is the model: the record and the action are visible, the frame is quiet.

Public frames may sit on black with a white hairline. Homepage screenshot frames that still use `#08090b` stay until a public pass. Do not recolour them as part of a technical change.

## Buttons

Primary: white fill, `#050505` label. The shared class is `accent-btn` (`--convolve-primary-button-bg`, `--convolve-primary-button-text`).

Secondary: neutral outline or transparent, white label. No mint fill.

A destructive or error action uses the negative colour only when it reports an error or an irreversible loss. It is not a style for a normal button.

## Navigation

The shell has one header and, from 768px, one sidebar. Below 768px the sidebar is the bottom navigation. Active navigation is white, not mint. The phone tabs and the sidebar labels stay neutral. Mint in the sidebar is limited to a single continuation or status mark, not the default active state.

Every research instrument remains directly reachable. A future guided workflow may offer a continuation. It may not replace the navigation. See the guided-workflow section of the workspace document.

## Chart semantics

Three palettes. Do not mix them to decorate.

**Ordinary activity and account statistics.** `ACTIVITY_SERIES` in `tokens.ts`, or `SERIES` in `src/lib/viz/tokens.ts`. White and grey only. A count of runs is not a reason to use mint.

**Scientific series.** `WORKSPACE_SERIES`. Training white, the selected held-out or primary series mint, a real comparison purple, baselines as dashed neutrals. Mint marks the series the reader should follow. It is not applied to every line.

**Quantitative fields.** `HEAT_SCALE` in `src/lib/viz/heatScale.ts`: purple through magenta and orange to yellow. Attribution, saliency, and a real search-space field only. Do not paint this gradient on a button, a card, a progress bar, or a line chart.

`VIZ` grid, axis, and tick colours stay neutral. `SEMANTIC.positive`, `SEMANTIC.negative`, and `SEMANTIC.warning` follow the same meanings as the roles above. `SEMANTIC.validation` and `CHART_ACCENT` (`#8FB3E0`) are existing scientific and financial encodings. Do not recolour them in a brand pass. Do not replace a financial series with mint or with the heat scale.

Units, normalisation, and colour encoding stay with the chart that owns the data.

## Public and technical

Public pages: the homepage's large type, black field, white buttons, and a restrained mint signature. Interactive controls and a selected instrument may use mint. The financial chart keeps its current encoding.

Technical pages: Search Hub density, workspace surfaces, white numbers, mint only where the table above allows it. Configuration uses the shared 62/38 layout. Results do not use the configuration's sticky column.

## Responsive

The shell and workspace breakpoints in `src/features/workspace/responsive.ts` still apply. Colour does not change with width. A phone uses the same roles as the desktop. Do not introduce a brighter palette to "help" a small screen. Touch targets, the single title, the compact header menu, and the bottom navigation are specified in the workspace document and the UI design rule.

## Inappropriate colour

- Mint icons on every metric, tool tile, and list row.
- A mint bar for weekly activity or another count that has no selected series.
- A mint progress track used as decoration.
- Nested cards whose only difference is a lighter fill.
- Heat-scale fills on interface chrome.
- Red or amber on a card that is not reporting an error or a limitation.
- Green used as a general success tint on a neutral count.
- Recolouring a financial series, a label colour, or a heat map to match the brand accent.
- A second page title, or a coloured eyebrow, used as brand decoration.
