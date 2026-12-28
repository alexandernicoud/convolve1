# Backend ownership

Authenticated HTTP requests use the verified Supabase user id (`sub`). A missing or blank `AUTH_REQUIRED` means authentication stays on, including when `APP_PROFILE=cloud`.

## HTTP API

The API process calls `assert_http_auth_enabled()` from FastAPI startup.

- `APP_PROFILE=cloud` with `AUTH_REQUIRED` unset, blank, or `true` starts normally.
- `APP_PROFILE=cloud` with `AUTH_REQUIRED` explicitly `false` refuses to start. A log warning is not enough.
- `APP_PROFILE=local` may set `AUTH_REQUIRED=false` for an isolated development process. That is the only profile that may skip ownership checks.

Do not change the deployed Cloud Run service from this note. The serving revision `convolve-backend-pipeline-00024-dvw` already has `AUTH_REQUIRED=true` and 100% of traffic.

## Unsafe rollback revisions

Do not send traffic to these revisions of `convolve-backend-pipeline`:

| Revisions | Configuration |
|---|---|
| `00001`–`00008` | `AUTH_REQUIRED` omitted. Those images treated a missing value as off when `APP_PROFILE=cloud`. |
| `00009` | `AUTH_REQUIRED` explicitly `false`. |

Revisions `00010`–`00024` set `AUTH_REQUIRED=true`. The unsafe revisions currently receive no traffic.

## Trusted workers

`train_worker`, `research_worker`, and `run_due_bots` do not start the HTTP API and do not call `assert_http_auth_enabled()`. They do not require an interactive user token.

The authoritative owner is the recorded row:

- Trainer and research: `pipeline_runs.user_id`, written by the API from the verified caller before the job is queued.
- Scheduled bots: `bots.user_id` on the bot row. With `AUTH_REQUIRED=true` the job runs every active bot. With `AUTH_REQUIRED=false` it only runs bots whose user id is `USER_ID` or null. Production already sets the flag true on the bots job.

A `user_id` inside the stored job body or request payload cannot replace the row. Claim returns the row owner last. The research worker writes that owner onto the payload before the tool runs. The trainer worker writes it onto the training config before it resolves datasets and artifacts.

Internal progress updates omit `owner_id`. That path is the worker that already claimed the row. An HTTP-originated update passes the memory run's user id. A different account does not change the row, and the call does not report success: `update_pipeline_run_state` returns false, and `merge_run_extra` or `record_pipeline_run` raises 404. A missing in-memory owner does not update a row that already has an owner.

## Artifact paths

After an owner is known, `run_dir_for`, `backtest_run_dir`, and `dataset_dir_for` use that account's directory when it exists. A flat historical directory is used only when no other account already has that id and any stored user id is missing or exactly this account. A conflicting stamp or another account's directory is not opened. Nothing is deleted, moved, or rewritten.

`find_backtest_dir` does not scan other accounts. `lookup_run_owner` uses the database row. On a local disk with no row, it returns an owner only when exactly one account directory holds that id.

## First-model launch

The launch key is `<user id>:<client key>`. A replay returns the stored run only when that run's recorded owner is the caller. A key that points at a missing run or another account is not given to the current account and is not migrated. A second request while the first is still starting receives 409 and does not start another trainer run. Confirmation and credit behaviour stay on `start_trainer`. A replay of an owned run does not call it again.

The map is process-local. Two API instances can still both pass the in-memory check. The trainer registration idempotency key remains the durable charge guard.
