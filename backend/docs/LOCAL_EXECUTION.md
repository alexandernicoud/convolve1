# Local execution (MacBook research)

`APP_PROFILE=local` defaults (override with env vars in `backend/.env.local`):

| Variable | Default (local) | Role |
|----------|-----------------|------|
| `DATABASE_URL` | forced `sqlite:///./app.db` | Authoritative local registry |
| `LOCAL_USE_REMOTE_DB` | `0` | Set `1` only if you intentionally want Supabase while local |
| `TRAINER_EXECUTION` | `local_process` | Detached `python -m app.jobs.train_worker` |
| `RESEARCH_EXECUTION` | `local_process` | Detached research workers |
| `TRAINER_CHECKPOINTS` | `true` | Epoch recovery under `runs/<user>/<run>/checkpoint/` |

Workers outlive the API and the browser. Logs: `backend/runs/_worker_logs/`.

Resume uses `POST /trainer/runs/{id}/resume` (same run id, remaining epochs). Continuation is **approximate**, not bit-identical to an uninterrupted run.

To force the old in-API behaviour: `TRAINER_EXECUTION=inprocess` and `RESEARCH_EXECUTION=inprocess`.
