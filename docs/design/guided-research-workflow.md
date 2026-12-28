# Guided research workflow

This is the contract for the shared research context. The navigator and the next action are published by `WorkflowProvider` into the shell slots. The intervention manager and completion dialogs are not mounted.

Source: `src/features/workflow`. Shell regions: `src/features/workspace/guided.tsx`. The provider is mounted by `WorkspaceShell` and resolves on `/dashboard` and `/tools/*`. Archive, account, billing, and public pages do not resolve and do not fetch.

## What the user can tell

1. Which instrument is open.
2. Which research asset is the current context, and whether that context was opened or only suggested.
3. Which stages have a recorded artifact, separately from the instrument that is open.
4. The next route that already exists for that context.
5. How to carry a real dataset, model, or run id into the next tool.

Every instrument stays in the sidebar and in the phone navigation. Context offers a route. It does not hide a tool, start a job, change a configuration, spend credits, or execute a bot.

## Context

A research context is one asset:

| Field | Meaning |
| --- | --- |
| `kind` | `dataset`, `model`, `run`, or `bot` |
| `id` | The id the destination page already reads |

A ticker is not an identity. Two assets that share a symbol are not the same context. Experiment membership is a label on the asset. It is never required for guidance, and it is never invented.

`selection` says how the context was chosen:

| Selection | Meaning | Saved |
| --- | --- | --- |
| `route` | The open URL names an asset the destination page reads | Yes, for this account |
| `explicit` | A previously opened asset, still present for this account | Already saved |
| `suggestion` | Overview only, when nothing is selected. Newest running or queued job, otherwise the latest linked record | No |
| `none` | No asset. The open tool can still say what it needs | No |

A suggestion and a selected context stay distinct. Overview copy says which one is showing.

## Stages

Stages are Define, Generate, Train, Analyse, Evaluate, and Deploy. Improve is an optional branch. It is available only when the context model is trained and has a training run id. It is never a required stage.

Each stage has two independent facts:

| Field | Values |
| --- | --- |
| `workspace` | The open route is this instrument |
| `artifact` | `none`, `running`, `completed`, `attention`, `interrupted`, `unknown` |
| `availability` | `available`, `unavailable`, `optional` |
| `lineage` | `recorded`, `recovered`, `none` |

`completed` means a computation finished or a record exists. It does not mean the research succeeded. Validation accuracy is not a quality score. There is no overall completion number.

A later artifact does not mark earlier stages complete. An uploaded model leaves Train as `none`. A recovered edge leaves the linked stage `unknown`. A dataset id that is not in the loaded overview leaves Generate `unknown` rather than completed.

A lab session id (`lab_…` with a `Lab:` message) is an analysis record even when the stored tool is trainer. It does not become a trained model and it is not sent to the backtester as a training run.

A test, analysis, or backtest run keeps its own status. Other artifacts on a lineage are used when the context is that lineage's model, training run, training dataset, or bot. A side run does not inherit those stages.

## Priority

1. An asset in the current URL replaces the previous context. That is an explicit selection by navigation.
2. Otherwise the account's saved asset is kept, including across canonical tools, until the overview shows it is gone.
3. While the overview is still loading, the saved id is kept and artifacts stay unknown. It is not replaced by the latest run, model, experiment, or an unrelated live job.
4. On Overview only, with nothing selected, a suggestion is resolved. It is not written to storage.
5. Otherwise the context is empty and the open tool supplies its own requirement.

A live or interrupted run is attached only when its id, trainer id, or parent id is the context asset. Another live job is reported as `unrelatedRunId` and does not become the context.

Opening a tool does not mean that tool belongs to the previous project. The saved context remains available for a continuation link. The page's own missing input takes the primary action first. A dataset the trainer form auto-selects is registered as a form asset. It is not saved, and it is not merged into a different selected context.

The saved id is dropped when a successful overview load does not contain it.

## Provider lifecycle

`WorkflowProvider` stays mounted for the authenticated workspace shell. It resolves again when the route, the overview cache, the runs store, or the current page registration changes.

Pages call `useWorkflowPage` with:

- the instrument
- `formAsset`, which is not persisted
- `requirement`, an immediate missing input
- `evidence`, only a finding the page has already computed

Unmount clears that registration by token. It does not clear the resolved context. A late cleanup cannot erase a newer registration.

`useGuidedPublication` uses the same generation rule for shell regions. This phase publishes no navigator, prompt, or dialog. `useWorkflow()` exposes the resolved context and actions for the next phase.

Archive routes do not mount the shell slots. The provider is inactive there and does not fetch.

## Data

| Source | Use | Not used for |
| --- | --- | --- |
| Review overview | Models, datasets, runs, lineages, edges, experiments, bots | A second fetch on every route |
| Runs store | Queued, running, and interrupted jobs the app already polls | A new poll |
| Page registration | Form readiness and findings that page already has | A saved project |
| Account storage | The selected asset id and experiment id | Artifacts, metrics, or files |

`overviewCache` keeps one payload per account and shares one in-flight request. Overview and the provider both read it. A terminal run asks for one refresh through the existing runs store transition. An overview failure still leaves current-tool guidance in place.

Runs outside the newest 500 can be absent. A linked backtest that is not in the payload produces no substitute asset.

## Persistence

Key: `convolve.account.<account id>.workflow-context`. The value is version 1: `{ asset: { kind, id } | null, experimentId, destination, selectedAt }`. `destination` is a `/tools` route with preview parameters removed. It is written when the user opens that asset, not when Overview suggests one. Opening a result route, or an analysis session, does not replace a different asset that was already selected. A handoff the destination already reads, such as `datasetId` or `model`, does replace it. `Use this research` is the explicit adoption of the result being inspected. `selectedAt` is when that route was opened. It is not a computation time. Another account's key is never read. Research artifacts, weights, chart images, tokens, and API payloads are not stored.

`observed-runs` keeps at most 12 runs this browser actually saw queued or running. A historical running row is not written there. `terminal-pending` keeps at most 8 unacknowledged event references: instrument, run id, status, route, and a short identity. Result figures are loaded again from the authorised record, not from this key. `terminal-events` still stores acknowledgements. Closing a dialog acknowledges the prompt. It does not delete the result or mark it scientifically reviewed.

These keys are account-scoped. Logout clears the in-memory queue and restores the same account's keys on the next sign-in in this browser. Account deletion removes every key under that account prefix. This browser store does not synchronise across devices. A local worker keeps running only when that worker was started as a detached process. Closing the browser does not create a cloud job, and a missing overview response is not treated as a finished or failed run.

Form fields are not given a new draft store. An existing saved configuration, a recorded run, and the current unsaved form stay separate. Returning does not replace an open unsaved form and does not start a computation. The device-scoped `convolve:hide-research-start` flag is not used.

## Actions

| Kind | Meaning |
| --- | --- |
| `configure` | The open tool is missing an input, or no research exists yet |
| `available` | A route the destination already accepts. Not a recommendation |
| `continuation` | The next recorded route for this asset, including an interrupted or running run |
| `evidence` | A finding the current page already computed. The resolver does not invent one |

Primary order: the page requirement, then an interrupted run for this context, then a running run for this context, then current-tool guidance when nothing is selected, then the recorded continuation. Configure paper deployment is never the primary action. A finished computation is not treated as a scientific result.

Trainer with no dataset and no selected dataset: "Select or generate a compatible training dataset", linking to Generator. That does not require a finished model or an experiment.

## Transfers the destination already reads

| Handoff | Route |
| --- | --- |
| Optimizer to Generator | `/tools/generator?src=optimizer&opt_run&symbols&tf=1d&tp&sl&h&mode` and optional `rs`, `re`, `mv`. The resolver recognises this URL. It does not rebuild label parameters from the overview, because those units are not guaranteed there |
| Dataset to Trainer | `/tools/trainer?datasetId=` |
| Trainer to Analysis | `/tools/analysis?model=trained:<training run id>` or `uploaded:<model id>` |
| Trainer to Backtester | `/tools/backtester?modelRunId=` or `modelId=` or `datasetId=` |
| Trainer research checkpoint to Backtester | `modelRunId` plus `researchEpoch` and `researchCriterion` |
| Trainer or Backtester or Analysis to Improve | `/tools/improve?model=&from=` |
| Model to Deploy | `/tools/deploy?trainingRunId=` or `modelId=` |
| Deploy to bot monitoring | `/tools/deploy/bots/<bot id>` |
| Bot monitoring to Fleet | `/tools/deploy/fleet` |

Identifiers in those routes are the recorded ids. The resolver does not substitute a newer model, dataset, or run.

## Unsupported handoffs

- A ticker, including `symbols` without `src=optimizer`, does not select a context.
- Experiment id does not select an asset and does not create membership.
- Generator does not accept a model id. Trainer does not accept a model id. Deploy does not accept a dataset id. Fleet does not accept a model or bot id.
- Improve does not accept a dataset id.
- Optimizer to Generator is not synthesised from an overview summary.
- Archive routes are not workflow targets.
- A recovered edge is not a completed stage.
- A missing finding does not become a recommendation.
- Deployment is not proposed from validation accuracy or from a completed backtest.

## Scientific limits

A succeeded, failed, cancelled, or interrupted status describes the computation. It does not describe whether the research is sound. In-sample label search stays in-sample. A label-payoff estimate stays an estimate. Paper deployment stays a configuration route.

## Visible navigation

The sidebar is the primary instrument navigation. The permanent workflow strip, phone workflow sheet, and global `WorkflowNext` footer are rejected and must not return without explicit user approval.

Canonical sidebar order: Overview · Research (Labeling Optimizer, Generator, Trainer, Analysis, Backtester, Improve) · Execution (Deploy, Fleet) · Library (Search Hub).

`WorkflowCue` may still mark a missing input on an open tool. Configuration prompts and completion dialogs remain contextual. Research guidance is contextual, not permanent navigation. Overview is a research dashboard, not a workflow diagram.

## Scientific observations

`src/features/workflow/evidence.ts` publishes at most one observation from evidence the open page has already loaded. It does not score model quality, readiness, or profitability.

Observations belong beside the evidence they interpret on the result page. Completion dialogs may carry the same concise note. Explicit adoption uses **Use as current research** on an inspection route. Opening a historical result does not silently replace a selected asset.

Accuracy is quoted with a confusion matrix only when it matches `(true positives + true negatives) / n` within 0.001. That check is consistency, not a quality cutoff. A missing count stays missing. Precision with no positive predictions is described as undefined. Annualised Signal Value is not an annualised portfolio return. Validation Trading Return is not an independent backtest. A drawdown is quoted with its recorded sign and is not an investment return. Overlapping headline dates are not treated as leakage, and they do not establish independence.

## Account and availability

Sign out is directly accessible from the account menu and account settings. Account settings follow user intentions: Profile, Credits and billing, Preferences, Security, Data and privacy, Support.

Essential backend reads use a branded unavailable state. Connection failures and confirmed 503 responses may show a full-page unavailable presentation when no same-account cache exists. Stale same-account data may remain visible with a refresh action. Try again retries the failed GET only.

## Later phases

Configuration inactivity, waiting guidance, and terminal dialogs publish through the same slots. They do not launch a job. An evidence-supported investigation is separate from the mechanically available continuation.

## W9 verification backlog

Resolved only where the check was actually observed. Presentation fixtures are not live execution.

W4, still open: actual hidden-tab suppression, Assistance opened over an active configuration prompt, optimizer grid focus, and live dynamic configuration-condition changes.

W5, still open: a genuine computation observed for 60 seconds, live waiting-guidance removal at a real terminal state, and mobile safe-area behaviour on a live job. The 360 waiting fixture was inspected separately. Its stand-in Cancel sat above the bottom navigation.

W6, still open: a genuine active-to-terminal transition, Improve completion, paper-deployment completion, a terminal dialog held because Assistance is open, and cross-account event isolation. Analysis completion now replaces an empty development preview when the session's recorded job loads. The backtest result page no longer crashes on a duplicate `trades` binding, so its existing status publication can render. Neither was a live active-to-terminal run.

W7, still open: browser closure and return while a previously observed computation is still running, a fresh interactive sign-in welcome, account switching, and acknowledgement that survives a new browser session. Isolated checks cover destination validation, one return milestone, and the rule that a historical result which was not observed does not become a dialog.

W8, isolated inputs: zero predicted positives, zero predicted negatives, undefined precision, a missing class count, majority-share equivalence, a missing matrix, disagreeing accuracy, missing selection epochs, overlapping and non-overlapping periods, a missing period endpoint, a tied search score, a negative net return, a missing benchmark, an incompatible variant comparison, a missing analysis artifact, unknown deployment evidence, and a loss difference that is not called overfitting. Each check is a pure function over a supplied record. None of these values were written into `backend/app.db`.

W8, verified in the signed-in application against loaded historical records, not as a live completion: CR-001-P00 validation classifications at the recorded threshold (all negative, precision undefined, accuracy matching negative-class prevalence), the MSFT generated dataset class shares, the INTC labeling search tie, the COST net return against its recorded SPY benchmark with the signed drawdown, and the COST Grad-CAM attribution limitation. Each observation names its loaded source. The classification investigation opens the existing evaluation tab. Train and validation headline dates for that model do not overlap, so no overlap or independence claim is published. Improve publishes nothing because no comparable variant is stored. Deployment evidence is not inferred from an empty overview.

W8, still open: account-specific evidence isolation with a second account, a genuine active-to-terminal dialog carrying an observation, and a variant comparison against two recorded results. The completion dialog inspected here was a labeled development preview.
