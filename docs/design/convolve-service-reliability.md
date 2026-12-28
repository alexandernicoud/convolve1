# Convolve service reliability (U6 + U7)

Service-level reliability for a professional scientific research platform. Complements the non-blank-page frontend policy in `convolve-workspace-system.md`.

## Permanent principles

1. **Communication failure is not computation failure.** A failed poll must not mark a run as failed or cancelled.
2. **Missing information is not zero.** Credits, fleet counts, metrics, and evaluations stay blank (`—`) when unavailable.
3. **Unavailable inventory is not empty inventory.** A failed overview request must not look like “no research”.
4. **Unknown bot status is not an inactive bot.** Do not pause or archive bots because status retrieval failed.
5. **Optional service failure must not blank the application.** Contain failures at panel / route / root layers.
6. **Recovery must not create duplicate scientific computations.** Never auto-retry run starts or other credit-consuming mutations. A recovery action must not create an unintended new computation.
7. **Temporary network failure must not automatically sign the user out.** Distinguishing auth expiry from auth-service outage is required.
8. **Existing research must remain protected during recovery.** Retry reloads views; it does not POST new jobs.
9. **An ambiguous submission must not be treated as a confirmed rejection.** Inspect / reconcile before minting a new operation id.
10. **Credit accounting must remain traceable to the actual operation.** Reconnect and status GET never charge.
11. **Scientific execution and optional organisation are independent.** Association soft-failures stay visible and retryable without re-running.
12. **Research destination must be explicit when inherited or assigned.** Do not infer membership from names alone.
13. **Temporary retrieval failures must not invalidate existing research.**
14. **Visual verification claims must reflect actual browser inspection.**

## Architecture reused

| Layer | Location | Role |
|-------|----------|------|
| API transport | `src/lib/api.ts` `fetchApi` / `apiRequest` | Auth headers, network errors, run-start idempotency acknowledgement |
| Classification | `src/lib/serviceFailure.ts` | Unified failure kinds + user copy |
| Frontend render recovery | `src/features/reliability/` | Root / route / component boundaries, `FrontendRecovery` |
| Backend read outage | `src/features/workspace/ServiceUnavailable.tsx` | Essential inventory / overview when no cache |
| Compact service recovery | `src/features/reliability/ServiceRecovery.tsx` | Panel-level service failures |
| Safe GET retry | `src/features/reliability/safeRead.ts` | Bounded backoff for reads only |
| Computation uncertainty | `src/features/reliability/computationStatus.ts` | Last confirmed status vs communication uncertainty |
| Availability signals | `src/features/reliability/serviceAvailability.ts` | Lightweight, event-driven scope state (no aggressive health polling) |
| Run registry | `src/state/runsStore.tsx` | Preserves runs on poll failure |
| Trainer continuity | `src/features/trainer/useTrainingRun.ts` | `reconnecting` keeps last good payload |
| Credits / idempotency | `src/state/creditsStore.tsx` | `Idempotency-Key` + restore after ambiguous network |
| Durable operations | `src/features/reliability/operationIdentity.ts` | Account-scoped local registry beyond 60s |
| Reconciliation | `GET /api/research/operations/{id}` | Read-only; never charges or dispatches |
| Association notice | `AssociationNotice` | Soft organisation failure + membership retry |
| Submission uncertainty | `SubmissionUncertainty` | Inspect / reconnect UI |
| Guidance statuses | `ComputationStatus` including `uncertain` | W5–W7 |
| Backend dedup | `duplicate_submission`, `operation_payload_mismatch`, ledger + `extra_json.request_key` | Server-side guard |

Do not introduce a second reliability stack or a global health poll that can blank the app.

## Operation identity lifecycle (U7)

1. `confirmRun` mints an `Idempotency-Key` (or reuses an open durable operation for the same account+tool).
2. The key is attached on the run-start POST; the charge ledger key is `charge:req:{uid}:{key}` when credits are enforced.
3. `pipeline_runs.extra_json` stores `request_key` and an optional `operation_fingerprint` of material params (credits on or off).
4. Network ambiguity marks the durable operation `ambiguous` and restores the in-memory key for a deliberate retry.
5. HTTP success with `run_id` → `accepted`. Confirmed refusal before run creation → `rejected`.
6. `GET /api/research/operations/{operation_id}` reconciles without charging: `accepted` | `unresolved` | `invalid`.
7. Client unresolved TTL: **30 days** in localStorage (aligned with server `OPERATION_LOOKUP_RETENTION`). Server mappings remain in the ledger / ownership row and are not auto-purged by U7/U7-R. Client prune must not make an unresolved chargeable operation look safe to repeat.
8. Reusing a key with a different fingerprint → `409 operation_payload_mismatch` (existing run unchanged, no second charge).
9. Duplicate **registration** and duplicate **charging** for the same operation id **are** prevented when the Idempotency-Key is present. Exactly-once **worker execution** is **not** claimed: durable enqueue + heal reduce orphans, but ambiguous dispatch must not be treated as confirmed non-execution.

## Execution integrity (U7-R)

### Transaction boundaries

| Step | LO / Generator (job mode) | Trainer (job mode) | Analysis / Backtester (in-process) | Improve |
|------|---------------------------|--------------------|------------------------------------|---------|
| Ownership + charge + fingerprint | Same DB TX via `record_pipeline_run` | Same | Same | Same as Trainer |
| Durable job payload | Immediately after TX (`save_payload`) | Immediately after TX (`save_job_payload` → `job/waiting`) | N/A (BackgroundTasks) | Trainer |
| Queue WAITING | `submit` sets `job/waiting` | `save_job_payload` / `submit` | N/A | Trainer |
| Worker dispatch | After WAITING (`pump_queue`) | After WAITING | After HTTP schedules task | Trainer |
| HTTP response | After enqueue attempt | After enqueue attempt | After task schedule | Trainer |

Charge without a run row is prevented (same TX). Run without durable WAITING remains possible if the process dies between commit and enqueue; U7-R heals that window.

### Dispatch states (reconcile)

`registered_undispatched` · `awaiting_dispatch` · `dispatch_requested` · `worker_accepted_or_running` · `running` · `dispatch_failure_confirmed` · `terminal` · `unknown`

Ambiguous dispatch is not confirmed non-execution. Safe redispatch (`POST /api/research/operations/{id}/recover-dispatch`) only when a durable payload exists and prior dispatch is not ambiguous; reuses the original run id; never charges.

### Orphan / heal

- Startup: `heal_undelivered` (research + trainer) then existing stale reconcile + `pump_queue`.
- Queued + payload + not WAITING/PENDING after grace → requeue to WAITING (same run).
- Queued + no payload after grace → `failed` → existing idempotent refund.
- Dead in-process `host:pid` → existing `reconcile_orphaned_pipeline_runs` → `interrupted` → refund sweep.

### Accounting

- One logical operation → at most one charge key (`charge:req:{uid}:{key}`).
- Reconcile / reconnect / recover-dispatch never charge.
- Refunds for `failed`/`interrupted` remain idempotent (`refund:{run_id}`).
- No new refund policy in U7-R; `compensation_pending` is reported when charged + refundable terminal without refund row.

### Retention

- Server lookup retention: **30 days** (advertised; rows not auto-purged by U7-R).
- Client unresolved registry: **30 days**.
- Accepted/rejected client records: 24 hours.

### Concurrency

- Ledger unique idempotency key + `DuplicateSubmission` on IntegrityError.
- Research/trainer WAITING→PENDING conditional UPDATE under queue lock.
- Worker claim conditional UPDATE.
- Sequential duplicate tests do **not** alone prove concurrent worker safety across multiple API instances; PostgreSQL + conditional updates are the production concurrency path.

### Local vs production

| Concern | Local | Production |
|---------|-------|------------|
| Persistence | SQLite | PostgreSQL |
| Research/Trainer job mode | Detached local processes | Cloud Run Jobs (when configured) |
| Heal / pump on API restart | Yes | Yes |
| Exactly-once execution | Not claimed | Not claimed |
| New migration for U7-R | None (uses `extra_json` + ledger) | None required |

## Error classification

`classifyServiceFailure` distinguishes (among others): connection, timeout, temporary unavailability, auth expired, auth service unavailable, permission denied, not found, configuration invalid, scientific compatibility, rate limit, insufficient credits, artifact unavailable, confirmed computation failure, unknown computation status, unexpected / uncertain.

Rules:

- Do not classify every failure as a generic network error.
- A single endpoint 500 is **not** a full-app outage (`outage: false`).
- 503 / transport failures may justify full-page recovery only when an essential read has **no** cached data.
- Never put tokens, cookies, or secrets in diagnostics (`sanitizeText`).

## Service availability

Scopes such as `api`, `inventory`, `credits`, `fleet`, `experiments` record last observed outcomes via `noteServiceSuccess` / `noteServiceFailure`. Availability values: `available`, `connecting`, `temporarily_unavailable`, `authentication_required`, `degraded`, `unknown`.

Health endpoint failures must not themselves cause a blank page.

## Configuration preservation

Instruments retain local / account-scoped configuration across temporary request failures where already supported (Trainer `useTrainerConfig`, Generator pilot state, Backtester workspace, Improve, Deploy forms, LO). U6 does not add an uncontrolled global persistence layer. Secrets stay out of insecure storage (`docs/security/account-storage.md`).

Where refresh-safe persistence is incomplete for an instrument, treat that as a documented limitation — not as permission to invent a second store.

## Computation lifecycle vs communication

| Confirmed lifecycle | Communication overlay |
|---------------------|----------------------|
| queued / running / succeeded / failed / cancelled / interrupted | `uncertain` when polls fail while prior confirmation exists |

Display last confirmed status, progress, and retrieval time. Do not fabricate progress. Preserve the run id. Do not claim the job is still running when state cannot be established — say status is unconfirmed.

## Local worker continuity

Detached local workers and Trainer resume remain authoritative. Browser refresh reconnects by run id via existing GET progress endpoints. Closing a tab does not stop a registered worker. Backend restart recovery remains as already implemented in the job registry — do not claim universal resume for every instrument.

| Instrument | Continuity |
|------------|------------|
| Trainer | Strong: poll + resume + `reconnecting` |
| Generator / LO / Backtester / Analysis / Improve | Poll / reopen by run id; resume varies |
| Deploy / Fleet | Status reads only in U6; scheduling is D0–D10 |

## Duplicate submission safeguards

1. Frontend attaches `Idempotency-Key` + `X-Expected-Credits` on run-start POSTs after `confirmRun`.
2. After the key is sent, an HTTP response clears the short-lived in-memory slot; a **network** failure restores the same key and marks the durable operation ambiguous.
3. While an open durable operation exists for the account+tool, `confirmRun` **reuses** that id instead of inventing a second chargeable submission after the 60s window.
4. Backend refuses `duplicate_submission` (same key / same fingerprint) and `operation_payload_mismatch` (same key, different params). Both return the existing `run_id` when known.
5. **Never** automatically retry training, generation, backtest, analysis, improve, bot creation, or other non-idempotent mutations.
6. Status / reconcile GET endpoints never deduct credits. Reconnecting to an existing run does not charge again.

## Safe retries

`safeRead` may retry GET-like loaders with bounded attempts and backoff. Cancel via `AbortSignal` on navigation. Manual “Try again” always retries the failed read only.

## Authentication

- 401 → sign-in required (session invalid).
- Auth provider transport failures → `auth_service` (retry; do not treat as automatic sign-out).
- Network timeouts on ordinary API calls must not call `signOut`.
- Reuse Supabase session refresh; avoid refresh storms.
- Browser verification uses normal owner sign-in only — no credential injection.

## Instrument recovery matrix

| Area | Implemented | Notes |
|------|-------------|-------|
| Shared classification + copy | Yes | `serviceFailure.ts` |
| ServiceUnavailable / ServiceRecovery | Yes | Full-page vs compact |
| Safe read retry helper | Yes | Opt-in |
| Trainer poll uncertainty | Yes / verified in prior UX | Strongest resume support |
| Generator session | U7: last-confirmed + Retry status; poll fail ≠ failed | Resume = reopen by run id |
| LO / Backtester / Analysis / Improve | Terminal `uncertain` + shared helpers; Improve uses trainer runs | Resume varies; only Trainer claims checkpoint resume |
| Search Hub inventory | Yes | Stale vs empty; availability notes |
| Experiment Laboratory | Yes | Analytics / comparison containment from E2–E3 |
| Account credits | Yes | Unavailable ≠ zero |
| Fleet bots | Yes | Unavailable ≠ empty / inactive |
| Deploy scheduling | Out of scope | D0–D10 |
| Auth navigation flash | Deferred (P2) | Contained fix not shipped in U7 |
| Global health banner | No | Intentionally avoided |

## Research destination coverage (U7)

| Instrument | Destination UI | Persist / associate | Notes |
|------------|----------------|---------------------|-------|
| Trainer / Analysis / Backtester | Existing `ExperimentSelector` | Existing | E1 |
| Generator | Wired (pilot) | Backend field + assign + soft-failure notice | Transfer preserves `?experiment=` |
| Labeling Optimizer | Wired | Backend field + assign | Transfer to Generator carries destination |
| Improve | Wired in configure dialog | `experiment_folder_id` on trainer start | Inheritance via source run |
| Deploy | Out of scope | D2 | |

Association failure: computation succeeds; `experiment_assignment.status=failed` surfaces `AssociationNotice` with membership retry (no recompute, no credit).

## Verification

- TypeScript: `npm run typecheck` must exit 0 (T5B permanent gate).
- Backend: `backend/tests/test_u7_operation_identity.py`, `backend/tests/test_u7r_execution_integrity.py` (duplicate charge, mismatch, heal, redispatch, refund idempotency, isolation).
- Node: `src/features/reliability/operationIdentity.test.ts` (including 30-day unresolved TTL).
- Browser: normal sign-in; if blocked, owner manual checklist (no token injection).
- Do not stop workers or the backend to simulate outages in ordinary verification.

## Outstanding T0 / T1 / T2 / T7

- Controlled fault-injection scenarios (offline, 503, auth expiry, multi-instance concurrent dispatch) under T0/T2/T7.
- Live post-computation association and multi-model comparison acceptance remain owner scientific acceptance.
- Independence / leakage verification remains T1 / E5.
- Production multi-instance concurrent worker safety remains a T7 acceptance requirement (conditional UPDATEs exist; not proven by single-process SQLite tests alone).
- Pipeline / deployment reliability beyond local detached workers (D*).
- Auth public-nav flash (P2) deferred.
- Production: no new migration required for U7/U7-R (uses `extra_json` + existing ledger). If a dedicated operations table is added later, apply only after explicit production migration approval.

## Related docs

- `docs/design/convolve-workspace-system.md` — non-blank-page / workspace
- `docs/design/experiment-laboratory.md` — E0–E3 containment
- `backend/docs/LOCAL_EXECUTION.md` — local workers
- `.cursor/rules/convolve-service-reliability.mdc` — permanent agent rule
