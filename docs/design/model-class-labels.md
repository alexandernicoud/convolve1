# Model classification labels (T0-C2B)

User-defined research classifications for logical models. Distinct from `asset_labels` (display name, favorite, freeform tags).

## Semantics

Labels are **user classifications**, not independently verified scientific facts. A “Profitable” label does not establish future profitability, significance, or live trading outcomes.

## Limits

- Max **5** labels per model (backend-enforced).
- Reusable account-level catalog with colours.
- Case-insensitive unique names per account.
- Deleting a label removes assignments only — never the model.

## Persistence

| Table | Role |
|-------|------|
| `model_class_labels` | Catalog (`id`, `user_id`, `name`, `name_key`, `color`, timestamps) |
| `model_class_assignments` | `(user_id, model_id, label_id)` unique |

Local SQLite: created by `init_db()` / `create_all`.

## Future migration (Postgres / Supabase)

Alembic revision `a1b2c3d4e5f6_model_class_labels.py`. Apply only when the owner schedules a production migration window:

```bash
cd backend && alembic upgrade head
```

Do not run production migrations during local T0-C2B work.

## API

- `GET /api/research/model-labels`
- `POST /api/research/model-labels`
- `PATCH|DELETE /api/research/model-labels/{id}`
- `POST|DELETE /api/research/models/{model_id}/labels/{label_id}`

Overview embeds `class_labels` on each model and summary counts (`labelledModels`, `favouriteModels`, `model_label_distribution`).
