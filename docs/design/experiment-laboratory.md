# Experiment Laboratory architecture (E0)

Foundational contracts for connecting Convolve instruments into an integrated scientific research environment. E0 does **not** deliver nested folders, leaderboards, or comparison UIs (E1–E3).

Related product principles live in `.cursor/rules/convolve-ui-design.mdc` (Experiment Laboratory principles). Implementation modules: `src/features/research/laboratory/`.

## Two meanings of “experiment”

| Concept | Storage | Purpose |
|--------|---------|---------|
| **Research workspace folders** | `experiment_folders` / `experiment_members`; API `/api/review/experiments/*` | Soft grouping of runs, models, datasets |
| **Improve-model experiments** | Run metadata `training_config.experiment`; `ReviewRun.experiment` | Auto Improvement sessions |

E0–E3 “Experiment Laboratory” refers to **workspace folders**, not Improve sessions.

## Artifact identity

### Entity kinds

Do not treat these as interchangeable:

1. **Logical research artifact** — one scientific dataset or model as the researcher understands it  
2. **Stored representation** — archive ZIP vs extracted folder; model file on disk  
3. **Computation run** — generator / trainer / backtester / analysis / optimizer run id  
4. **Resulting model** — registered model id  
5. **Retained checkpoint** — Research Mode epoch weights / predictions  
6. **Evaluation** — a specific backtest, analysis, or validation scoring attached to a model/run  

### Datasets (archive ↔ extracted)

- Durable organisation id: extracted `dataset_id`, else generator `run_id` (never persist overview key `generated:` alone without resolving).  
- Overview keeps **separate rows** linked by `archive_key` / `extracted_as` / shared `generator_run_id`.  
- Logical merge (picker + `buildLogicalDatasets`) only when **`generator_run_id` matches**. Never merge on name/asset/config.  
- Favourites: read-path merges overlays from both organisation keys; PATCH mirrors to sibling keys when provenance is known (`main.py`). Residual divergence possible for orphan historical labels until touched.  
- ERP1 reference: folder `ERP1` members include dataset org `20261214_145512_5fb84d` (NESN.SW generator). Extracted registry id `a3c52b89` shares that `generator_run_id`. Logical dataset = one; storage rows = two.

### Models

- Logical id ≈ registered `model.id`.  
- `training_run_id` is provenance, not a second model identity.  
- Soft folder inheritance: model listed when its training run is a folder member (`overview_payload`).

## Provenance relationships

Built in `_build_review_overview` as `edges[]` (`recorded` | `recovered`) and `lineages[]`. Client graph: `src/features/review/lib/graph.ts` — **no client-side invention of edges**.

Typical chain:

Labeling Optimizer → Generator run → archive / extracted dataset → Trainer run → Model → (Analysis | Backtest | Improve | Deploy)

Missing links stay missing (`ProvenanceConfidence`). Historical uploads may lack `generator_run_id` / dataset links.

## Experiment-scoped resolution

**Implemented (contained):** `resolveExperimentResearch(overview, experimentId)` in `experimentScope.ts`.

| Layer | Meaning |
|-------|---------|
| `direct` | Explicit `ExperimentMember` |
| `expanded` | Soft expansion already in `expanded_member_ids` |
| `lineage_related` | One-hop via overview `edges` — **not** auto-membership |

Uses one overview payload (no archive/weight downloads, no per-artifact fan-out).  
E1 nested folders: pass `folderIds` for a flattened scope; do not change membership semantics.

Experiment membership **never** proves scientific independence.

## Metrics inventory (high level)

See `metricsCatalog.ts` for field-level availability.

| Domain | Reliably on overview | Detail / Research Mode | Absent or rare |
|--------|----------------------|------------------------|----------------|
| Statistical | acc/loss, label-1 recall, samples, threshold | confusion, fuller AUC/F1 | — |
| Economic | `val_asv`, `val_vtr`, selection metric | VTR trade breakdown | ASV/VTR ≠ live P&L |
| Backtest | return, DD, Sharpe hint, trades, win rate, PF | equity, trades list | Sortino not first-class |
| Config | architecture, TP/SL/H, TF, LR, batch, epochs, seed | early stopping detail | — |
| Predictions | — | Research Mode checkpoint index + prediction gzip | Cross-model observation match only if shared dataset layout |
| Visual | — | Analysis Grad-CAM / charts on demand | Not via overview |

Missing values must remain missing (never coerced to zero).

## Comparison contracts

Reuse Search Hub `compare.ts`. E0 wraps classifications in `comparisonEligibility.ts`:

1. `directly_comparable`  
2. `descriptive_with_differences`  
3. `incompatible`  
4. `unknown_insufficient_metadata`  

Statistical setup diffs (dataset, labeling, horizon, image size, …) and economic/backtest diffs (symbol, period, costs, TP/SL, methodology id, evaluation_class) suppress like-for-like deltas when material.

**Multiple evaluations per model:** preserve all backtests/analyses; never silently pick max return as “the” model performance (`EVALUATION_SELECTION_RULES`).

## Scientific independence / leakage

Recorded when present: `validation_source`, `validation_dataset_id`, backtest `methodology.evaluation_class` (`independent_test` vs exploratory), train/val sample counts, periods.

Not automatically detected: overlap between training windows and later “test” periods across instruments; repeated use of the same evaluation during optimisation; selection bias from peeking. Document for later safeguards — **no engine changes in E0**.

## Analytics data architecture (proposed)

Prefer:

1. Existing `GET /api/review/overview` (+ folder enrichment) for inventory  
2. Existing asset detail / run result endpoints for deep metrics  
3. Research Mode endpoints for checkpoints/predictions  
4. Future optional `GET /api/review/experiments/{id}/research` that returns `ExperimentResearchScope`-shaped JSON **server-side** if overview size becomes a problem  

Avoid frontend downloading ZIPs/weights for dashboards. Avoid N+1 per member.

## Nested folders (E1)

Additive `experiment_folders.parent_id` (nullable). Existing folders remain roots.

| Rule | Behaviour |
|------|-----------|
| Ownership | Parent and child must share `owner_key` |
| Cycles | Rejected server-side (self-parent, move into descendant) |
| Depth | Max 8 |
| Delete | Memberships and folder rows only — never artifacts. Non-empty trees require `children_mode=reparent` or `cascade` |
| Counts | `counts` / `counts_direct` vs `counts_recursive`; `scope_folder_ids` for recursive research scopes |
| Local SQLite | `create_all` + `_sqlite_migrate` adds `parent_id` |
| Production | Alembic `e1a9c3d4f012_experiment_folder_parent_id` — apply on backup; do not run from the app against production |

`resolveExperimentResearch` unions memberships across `folderIds` / `scope_folder_ids`. Logical datasets still merge only on `generator_run_id`.

### Research context inheritance

Instrument forms reuse `ExperimentSelector` (“Research destination”) and existing `experiment_folder_id` request fields. `assign_new_run` attaches the resulting run when the destination exists and is not archived; association failure does not fail the computation. Ambiguous multi-experiment sources never auto-pick — researcher chooses.

| Instrument | Destination UI | Backend `experiment_folder_id` + soft assign |
|------------|----------------|-----------------------------------------------|
| Trainer | Yes (`ExperimentSelector`) | Yes |
| Backtester | Yes | Yes |
| Analysis | Yes | Yes |
| Generator | Yes (U7 pilot `ExperimentSelector`) | API field + assign; soft-failure notice |
| Labeling Optimizer | Yes (U7) | Backend `experiment_folder_id` + assign |
| Improve | Yes (U7 configure dialog) | Passes `experiment_folder_id` on trainer start; inherits via source run |
| Deploy | Out of scope (D2) | — |

URL `?experiment=` and Search Hub “Continue work” links carry context into Trainer/Backtester/Generator navigation where already supported. End-to-end association after a live computation completion was not verified in E1 (no new jobs).

Research organisation must follow the research lifecycle without compromising independent scientific work or computation reliability.

## Scientific Overview (E2)

Default experiment detail is a scientific workspace, not an artifact dump.

### Analytics retrieval

`buildExperimentAnalytics(overview, experimentId, { scopeMode, selectedBacktests })` in `experimentAnalytics.ts`:

- Reuses `resolveExperimentResearch` + E1 `scope_folder_ids` / `collectScopeFolderIds`
- Direct vs recursive scopes; logical models deduped; lineage-related artefacts are **not** auto-members
- Single overview payload for leaders, matrix, coverage, findings — no per-model fan-out
- Equity / drawdown series: lazy `GET /api/review/assets/run/{id}` only on Performance
- Inventory partiality: when overview summary run count exceeds listed runs, rankings note listed inventory only
- Must not import into Trainer/Generator page loads (Search Hub experiment route only)

### Information architecture

Tabs: **Overview** (default) · **Models** · **Performance** · **Comparisons** · **Research inventory** · **Notes**.  
Header keeps breadcrumb, counts, scope toggle, folder management. Lineage is contextual (not the default Overview body).

### Leaders and evaluation selection

| Rule | Behaviour |
|------|-----------|
| Statistical leaders | Checkpoint metrics on the saved model / training overview (`val_accuracy`, precision, F1, PR-AUC/ROC-AUC, `val_loss`) |
| Economic leaders | Explicit backtest evaluations for return / max DD / Sharpe; ASV/VTR labelled as validation, not live P&L |
| Multiple backtests | Never silent max-return as the model’s canonical performance (`EVALUATION_SELECTION_RULES`) |
| Matrix backtest columns | Auto-fill only when exactly one completed backtest; otherwise require explicit evaluation selection |
| Missing | Remain `—` / “No backtest” — never zero |

Comparability uses `assessModelComparison` / `assessBacktestComparison`. Descriptive extrema are labelled when not `directly_comparable`.

### Coverage, findings, charts

- Coverage: trained · stats · external val · analysis · backtests · improve history · unevaluated
- Findings: deterministic evidence rules (precision≠return, missing backtests, period mismatch, all-negative returns, improve deltas)
- Performance charts: persisted equity points (`strategy_indexed` / `equity`); no reconstruction from final return; mismatched periods not force-aligned

### E3 contracts

Matrix rows carry `modelId`, explicit `selectedBacktestId`, full `backtests[]`, statistical fields, and comparability classifications — feed side-by-side comparison without a second analytics stack.

No new production migration for E2.

## Direct model comparison (E3)

### Architecture

- Comparison helpers live in `src/features/research/laboratory/experimentComparison.ts`.
- UI: `ExperimentComparisonWorkspace` mounted as the **Comparisons** tab in `ExperimentDetailView`.
- Reuses Search Hub `compareModels` / `compareBacktests` (`src/features/review/lib/compare.ts`) via `modelComparisonFromSubjects` / `backtestComparisonFromSubjects` — not a second metric engine.
- Eligibility: E0 `assessModelComparison` / `assessBacktestComparison` surfaced as the Comparability inspector.
- Analytics rows and explicit evaluation selection come from E2 `buildExperimentAnalytics` / `selectedBacktests`.

### Entry points

| Source | Behaviour |
|--------|-----------|
| Overview | Compact “Compare models” control; pre-selects up to `MAX_COMPARE_MODELS` (4) when none selected |
| Models matrix | Checkboxes, select-visible, clear, Compare (n); compact action bar when selection exists on other tabs |
| Inventory | Per-model Compare / Selected toggle |
| Search Hub Compare | Unchanged library-wide compare (`CompareView`) |

Selection is session state on the experiment detail view — not a permanent workflow strip.

### Workspace sections

Summary · Configuration · Training · Economic performance · Research groups · Saved comparisons.

### Model and evaluation identity

- Subjects are logical registered model ids from the E2 matrix.
- Training run / checkpoint epoch / statistical metrics / selected backtest evaluation are distinct fields on the subject row.
- Multiple backtests remain listed; researchers choose explicitly — never silent max-return.
- Missing metrics stay blank (`—`); never coerced to zero.
- Human-readable titles primary; internal ids in technical payloads / saved references.

### Configuration difference viewer

- Compares training, evaluation, and identity fields from persisted model + selected backtest metadata.
- **Differences only** filter (default).
- Status: `identical` | `differs` | `partial` | `unknown`.
- Two missing values → `unknown`, never “identical”.
- Does not claim causal performance attribution.

### Training comparison

- Lazy `GET /api/review/assets/run/{trainingRunId}` when the Training section opens.
- Overlays persisted epoch history (val loss / val accuracy); selected checkpoint epoch annotated from matrix metadata.
- No weight download; no curve extrapolation; unavailable history stated honestly.
- Retained Research Mode checkpoint comparison is limited to recorded selection metadata — no new registration or inference (full checkpoint cohort UI deferred).

### Economic comparison and overlays

- Explicit evaluation selectors per model.
- Lazy detail fetch for equity series and optional `trading_metrics` (e.g. annualised return when present).
- Equity overlay uses actual timestamps (`strategy_indexed` / `equity`); `spy_indexed` when present as benchmark series.
- Periods are not force-aligned; mismatched calendars surface as findings / eligibility warnings.
- Benchmark outperformance: only when compatible persisted series or returns exist; percentage-point vs relative % must stay explicit. Missing → limitation note.
- ASV/VTR remain validation scores, not live trading.

### Comparability inspector

Surfaces E0 classes (`directly_comparable`, `descriptive_with_differences`, `incompatible`, `unknown_insufficient_metadata`) with field-level warnings. Multi-model comparisons keep material differences visible; one matching property is not proof of full comparability. `independent_test` is not treated as proof of independence (leakage → E5/T1).

### Research group comparison

Select two or more folder scopes (current folder + subfolders). Summaries reuse E2 analytics (model / evaluation counts, leading candidates). Overlapping logical models are disclosed and not treated as independent samples. No significance tests, correlations, or distribution charts (E4+).

### Saved comparisons

- Table `experiment_saved_comparisons` (Alembic `e3b7c2d8a014`) — additive, account-scoped.
- Payload references: `modelIds`, `backtestByModel`, `scopeMode`, `folderIds`, `groupFolderIds`, `showDifferencesOnly`.
- CRUD: `GET/POST /api/review/experiments/{id}/comparisons`, `PATCH/DELETE …/comparisons/{comparison_id}`.
- Delete removes the saved comparison only — never research artifacts.
- Reopen restores selection; unavailable artifacts remain listed as missing.
- Production migration: apply `e3b7c2d8a014` when deploying; **not applied to production in E3**. Local `init_db` / alembic for local verification only.

### Findings and continuation

Deterministic findings from comparison evidence (eligibility, missing backtests, return vs drawdown, accuracy vs return, period mismatch, selection methodology). Contextual links: training run, configure backtest, Analysis, Improve — with experiment destination context. No auto-launch, billing, or champion promotion.

### Limits and reliability

- Max 4 models in visual side-by-side (`MAX_COMPARE_MODELS`).
- Lazy detail fetches only for opened Training / Economic sections; no uncontrolled fan-out of weights.
- Comparison failures must not block inventory; chart failures stay contained.
- Stale selection cleared on experiment folder change.

### Known scientific limitations (E3)

- ERP1 may have a single model — multi-model verification requires additional authorised research or Search Hub Compare.
- Annualised / benchmark metrics depend on persisted detail payloads; often absent → shown as missing.
- Retained-checkpoint deep compare without architectural work is deferred; selection metadata only.
- No statistical significance, Pareto, leakage detection, or immutable snapshots (E4–E14).

### Future (E4–E15)

Advanced correlation / distributions / robustness, leakage detection, champion–challenger, Grad-CAM compare, controlled designs, batch execution, Auto Improvement, smart folders, hypotheses, immutable snapshots, reports, assistant.

## Experiment lifecycle and entry (T0-C3A)

### Creation navigation

`POST /api/review/experiments` returns the new folder id. The UI **awaits overview reload**, then opens `?tab=experiments&experiment=<id>` (root or subfolder). Do not leave the researcher on the listing after a successful create. Creation failures stay visible on the create form; submit stays disabled while busy to avoid duplicate posts.

### Folder deletion

Backend `DELETE /api/review/experiments/{id}?children_mode=` (E1) was always available; the UI previously exposed only **Archive**. Delete is now in:

- Experiment detail **Organise → Delete folder…**
- Experiments listing row **⋯ → Delete…**

Confirmation states that memberships/folder rows are removed — never datasets, models, runs, backtests, or analysis files. Notes, description, and saved comparisons for that folder are removed with it. Multi-membership artifacts keep other folders’ links. Active computations are not cancelled.

| Tree state | Behaviour |
|------------|-----------|
| No child folders | Direct delete |
| Has subfolders | Researcher chooses `children_mode=reparent` (keep children under parent/root) or `cascade` (delete descendant folders + memberships only) |

After delete: navigate to parent folder if any, else Experiments listing; refresh counts. Do not leave a stale detail URL.

### Maturity states (passive guidance)

Derived in `experimentMaturity.ts` from **direct/recursive membership counts** and E2 analytics — not from folder names. Unavailable overview ≠ empty.

| State | Meaning |
|-------|---------|
| `unavailable` | Overview/analytics not loaded |
| `empty` | No associated datasets, models, or runs |
| `datasets_only` | Datasets present, no trained models |
| `models_unevaluated` | Models without completed backtests |
| `evaluated` | ≥1 model with completed backtest |
| `multi_evaluated` | ≥2 evaluated models (comparison ready) |

Empty experiments show a compact **research entry** surface (identity, objective, primary/secondary CTAs). Zero-filled Coverage / Leaders dashboards are suppressed until models exist.

### Context-aware CTAs

Recommendations open configuration routes only — never auto-start jobs. Examples: empty → Labeling Optimizer / Generator / associate / edit objective; datasets → Trainer (prefill when identity known); unevaluated models → configure backtest / Analysis; multi-evaluated → Compare. Experienced users retain full instrument access.

### T0-C3B integration boundary

Empty entry reserves `data-slot="guided-research-plan"` for persistent research plans, AI/standard methodologies, stage progress, and completion evidence. T0-C3A does **not** persist plans, mount fake AI controls, or add a global workflow strip. Passive guidance only.

## Instrument reliability

Trainer and other tools must not depend on laboratory modules for basic operation. Research picker remains lazy-loaded (U5E-R1). Laboratory imports are opt-in from Search Hub / Laboratory routes. Experiment analytics and comparison must not block Research inventory when aggregation fails. Comparison detail APIs load only from the Comparisons tab sections that need them.

## Phase dependencies

| Phase | Needs |
|-------|--------|
| E1 Nested folders | Done: `parent_id`, scopes, picker hierarchy, destination selector |
| E2 Experiment overview | Done: analytics aggregation, leaders, matrix, coverage, findings, lazy equity |
| E3 Direct comparison | Done: workspace, selection, config/training/economic compare, saved comparisons, group summaries |

## ERP1 reference (observed locally)

- Folder: `ERP1` (`a95a31cf-…`)  
- Members: dataset org `20261214_145512_5fb84d`; runs `20261214_160805_b50995`, `20261214_162642_deef7c`, `097f9cb5-…`  
- Extracted training dataset `a3c52b89` linked by `generator_run_id`  
- Logical dataset count should be 1 for that generator lineage; storage representations 2 (archive + extracted)  

Do not regenerate research to fill gaps.
