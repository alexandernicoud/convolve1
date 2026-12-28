# First-model shared dataset provisioning

Do **not** auto-launch Generator jobs from the homepage.

## Architecture

One **master** chart-image dataset per instrument (maximum supported history), plus
**year-span manifests** that list eligible image basenames. Launch materialises a
Trainer-compatible **symlink view** for the selected duration — physical PNGs are
not duplicated per year.

```
backend/shared/first_model/
  library.json
  ohlcv/<TICKER>.csv                 # split-adjusted daily cache (yfinance)
  datasets/<dataset_id>/
    images/*.png                     # master labelled charts
    provenance/{samples.jsonl,provenance.json,ohlcv/}
    summary.json
    fingerprint.json
    views/<N>y/images/               # symlinks into master (created on launch)
    views/<N>y/provenance -> …       # symlink for chronological purge
  manifests/<TICKER>/<N>y.json       # basename lists for trailing N-year windows
```

## Beginner chart config (`library.json` → `generator`)

Matches Generator UI defaults, with one required correction for master subsets:

| Setting | Value |
|--------|--------|
| Timeframe | `1d` |
| Lookback | 6 months |
| Horizon | 7 bars |
| Take profit | 2% |
| Stop loss | 1% |
| Image | 224² candlesticks |
| Indicators | none |
| Label | `tp_first_else_zero_v2` |
| Balance | **`keep_all`** (not `match_minority`) |
| Volume | by period over max coverage |

`keep_all` preserves a well-defined chronological subset for every slider year.
Global minority-matching on the master would make a 5y slice statistically unlike a
dedicated 5y generation.

## Beginner Trainer preset (`beginner-v1`)

- Architecture: `convolve-cnn-compact-v1`
- Epochs: 12 · batch: 16 · image: 224²
- Validation: chronological · purge chart windows · early stop on `val_loss`
- Selection metric: `val_loss`

## Commands

Estimate only (no generation):

```bash
cd backend
.venv/bin/python scripts/provision_first_model_datasets.py --estimate
```

Pilot — MSFT only (after explicit approval):

```bash
cd backend
.venv/bin/python scripts/provision_first_model_datasets.py --ticker MSFT --generate
```

Full library (after explicit approval):

```bash
cd backend
.venv/bin/python scripts/provision_first_model_datasets.py --all --generate
```

OHLCV cache (already done for the ten tickers):

```bash
cd backend
.venv/bin/python scripts/provision_first_model_ohlcv.py
```

## Readiness

`library.json` is updated to `ready: true` **only after** validation succeeds
(images present, provenance readable, year manifests written). OHLCV alone never
enables the homepage CTA.

## Production note

`backend/Dockerfile` copies the backend tree and does **not** dockerignore
`shared/`. Chart images must **not** ship inside the API image. Prefer the
existing `MODEL_BUCKET` / GCS artifact pattern (or an equivalent durable volume)
with a local cache on the training worker. See the Phase 3.1 completion report.
