# Convolve market data dependency and commercial usage audit (MD0)

**Status:** Investigation complete — documentation only. No provider migration or new market-data infrastructure was implemented.

**Evidence date:** 2026-03-15 (repository inspection). Prior commercial notes in `backend/deploy/COMMERCIAL_LAUNCH.md` (2026-10-28) are cited where still accurate.

**Scope:** Actual implemented behaviour in this repository. Assumptions and unavailable measurements are labelled explicitly. This document is **not** a legal opinion.

---

## 1. Executive summary

1. **Sole live market-data provider in code:** Yahoo Finance via the Python package `yfinance` (`backend/requirements.txt`). No Polygon, Tiingo, Twelve Data, Databento, Alpaca, Bloomberg, or other vendor clients are implemented. Those names appear only as licensing shortlist notes.

2. **No unified market-data client.** Access control lives in `backend/app/services/market_data_access.py`. Fetches are duplicated across `generator_plan.fetch_history`, script-local loaders (`7.2.py`, `1.4_Adj_testL.py`), `bot_runner.fetch_market_data`, `fx._history`, First Model provisioning, and API preview/search routes in `main.py`.

3. **Instruments that download prices at runtime:** Labeling Optimizer, Generator (runs / estimate / preview / symbol search), test-data generation, paper bots (Deploy/Fleet), FX conversion for dashboard reporting, and Backtester **v1**. Backtester **v2**, Trainer, Analysis, Improve, and VTR consume **stored** bars or chart images and do not import `yfinance`.

4. **Stored Yahoo-derived artifacts:** Test datasets and First Model caches persist `provenance/ohlcv/<SYMBOL>.csv`. Training datasets record `data_source.provider=yfinance` but **do not** persist OHLCV CSVs; they persist PNG charts and `samples.jsonl`. Chart ZIPs are downloadable.

5. **Intervals actually supported in product paths:** `1d`, `1wk`, `1mo`. Labeling Optimizer is **daily only**. No intraday product path was found.

6. **Commercial launch blocker (pre-existing):** `COMMERCIAL_LAUNCH.md` states Convolve holds no Yahoo agreement and that selling access to Yahoo-powered features is not cleared. MD0 confirms the technical dependency remains concentrated but **not** behind a single adapter.

7. **Minimum viable commercial data (technical, not business decision):** Authorised end-of-day (and weekly/monthly) adjusted OHLCV for equities/ETFs that Yahoo symbols currently accept, plus symbol metadata search, SPY (or equivalent) benchmark series for test datasets, and FX closes for multi-currency reporting — with provenance, caching policy, and licensing covering display, derived processing, dataset/chart export, model training, and scheduled non-display inference.

---

## 2. Current provider inventory

| Provider / source | Role | Implemented? |
|-------------------|------|--------------|
| Yahoo Finance via `yfinance` | Live OHLCV, search, FX, benchmarks | **Yes — only live source** |
| Shared First Model CSV cache | Offline Yahoo-origin daily OHLCV for marketing/first-model charts | **Yes** (`backend/shared/first_model/ohlcv/`) |
| Dataset `provenance/ohlcv` | Stored bars from test-data generation | **Yes** |
| Bench pickle shim | Offline perf (`CONVOLVE_BENCH_OHLCV_DIR`) | Bench only |
| User-uploaded OHLCV API | — | **No** |
| User API credentials for third-party MD | — | **No** |
| Polygon / Tiingo / Twelve Data / etc. | Shortlisted in docs | **Not implemented** |

Dependency declaration: `yfinance>=0.1.0` in `backend/requirements.txt`. Frontend `package.json` has no market-data client.

---

## 3. Complete dependency map

### 3.1 Access gate (does not fetch)

| Location | Behaviour |
|----------|-----------|
| `backend/app/services/market_data_access.py` | `MARKET_DATA_TOOLS` = generator, labeling-optimizer, testdata, backtester, bots. `MARKET_DATA_ACCESS=open\|cohort`. |
| `backend/app/config.py` | Env `MARKET_DATA_ACCESS`, `MARKET_DATA_COHORT` |
| `backend/app/main.py` `register_run` | Calls `market_data_access.check` before charge/register for gated tools |
| Explicitly unrestricted | Training on saved datasets; model analysis; downloads of existing artifacts |

### 3.2 Live fetch call sites

| File | Function | Provider call | Fields | Interval | Callers |
|------|----------|---------------|--------|----------|---------|
| `backend/app/services/generator_plan.py` | `fetch_history` | `yf.Ticker.history` (no explicit `auto_adjust`) | OHLCV when present | `1d`/`1wk`/`1mo` | Generator script `1.3`, estimate |
| `backend/app/main.py` | `_preview_fetch_history` | `Ticker.history(period="max")` | OHLCV | same | Generator preview; **300s in-process cache** |
| `backend/app/main.py` | `yfinance_symbol_search` | `yf.Search` | symbol, name, exchange, type | n/a | UI symbol search |
| `backend/scripts/7.2.py` | `load_data` | `yf.download(..., auto_adjust=True)` | OHLC(+V) | **1d only** | Labeling Optimizer |
| `backend/scripts/7.2.py` | `fetch_benchmark_return` | `yf.download(..., auto_adjust=True)` | Close | 1d | LO vs `^GSPC`, `^NDX` |
| `backend/scripts/1.4_Adj_testL.py` | `inclusive_history` | `Ticker.history` | OHLCV | `1d`/`1wk`/`1mo` | Test-data + SPY benchmark storage |
| `backend/app/bot_runner.py` | `fetch_market_data` | `Ticker.history(..., auto_adjust=True)` | Adjusted OHLCV | bot TF | Paper bots / Fleet |
| `backend/app/services/fx.py` | `_history` | `Ticker("{pair}=X").history(..., auto_adjust=False)` | Close | 1d | Dashboard FX; **3600s cache** |
| `backend/scripts/provision_first_model_ohlcv.py` | `download` | `history(period="max", auto_adjust=True)` | OHLCV | 1d | Offline provisioning (not request path) |
| `backend/scripts/3.2_Tester_Pro_v2.py` | (v1 backtester) | live `yf.download` SPY/underlying | prices | daily | Backtester **engine=v1** only |

Legacy/root copies of scripts exist; **canonical pipelines use `backend/scripts/`**.

### 3.3 Stored-bar consumers (no live Yahoo)

| Consumer | Path | Requirement |
|----------|------|-------------|
| Backtester v2 | `backend/app/services/backtest_engine/` | `load_ohlcv` from dataset provenance |
| VTR / ASV | `backend/runners/vtr.py`, `validation_dataset.py` | Complete stored OHLCV |
| Trainer | `backend/runners/trainer_runner.py` | Images + optional validation stream; no yfinance |
| Analysis | lab / analysis runners | Images / models; no yfinance |
| Improve | Trainer start path | No separate MD fetch |
| First Model chart API | `first_model_library.load_ohlcv_daily` | Disk CSV only |

**Note:** Starting a Backtester run is still **gated** by `market_data_access` even when engine=v2 uses only stored bars.

---

## 4. Instrument-level market data requirements

| Instrument | Live fetch? | Stored bars? | Intervals | Benchmarks | User-visible prices / charts | Exports containing MD-derived info |
|------------|-------------|--------------|-----------|------------|------------------------------|------------------------------------|
| **Labeling Optimizer** | Yes (`7.2.load_data`) | Run artifacts / plots; not dataset `ohlcv/` | **1d** | `^GSPC`, `^NDX` live | Surface / CAGR charts | LO result JSON, benchmark PNGs |
| **Generator** | Yes (`fetch_history`) | Provider in provenance; **no OHLCV CSV** | 1d/1wk/1mo | n/a | Preview chart; PNGs | Downloadable chart ZIP + `samples.jsonl` + `provenance.json` |
| **Test data** | Yes (`1.4`) | **`provenance/ohlcv/*.csv`** + SPY | 1d/1wk/1mo | SPY stored | Charts | Dataset archive with OHLCV |
| **Trainer** | No | Via training images / optional val OHLCV | n/a (images) | Buy-and-hold via VTR if OHLCV present | Metrics only | Weights, predictions, checkpoints |
| **Analysis** | No | Uses selected dataset images | n/a | n/a | Grad-CAM over chart images | Analysis artifacts |
| **Backtester v2** | No (runtime) | Required; SPY if stored | Matches dataset | SPY / underlying / equal-weight / exposure-matched | Equity & trade series | CSV/JSON results |
| **Backtester v1** | Yes | Mixed | daily | Live SPY | Same family | Same |
| **Improve** | No (uses Trainer) | Inherited | — | — | — | New models |
| **Deploy / Fleet** | Yes each cycle | Not archived as OHLCV | 1d/1wk/1mo | n/a | Mark-to-market closes | Trade/equity DB rows; chart PNGs for inference |
| **Symbol search** | Yes (`yf.Search`) | No | n/a | n/a | Suggestions | None |
| **FX (dashboard)** | Yes | Memory TTL | 1d | n/a | Converted balances | None durable |
| **First Model (public)** | No at runtime | Shared CSV | 1d (+ agg) | n/a | Marketing charts | Shared assets |

### Generator chart reconstructability (technical observation)

Candlestick/line PNGs are rendered from OHLCV windows (`1.3_Adj_TrL.py`, `bot_runner.generate_chart_image`). Exact numeric reconstruction from lossy images is not guaranteed; the images and `samples.jsonl` (decision times, outcomes, labels) are clearly **derived from** source market data. MD0 does **not** conclude whether that eliminates licensing obligations.

### Trainer provenance

Training provenance records `data_source.provider=yfinance` and interval, but omits bar CSVs. Models and predictions therefore depend on originating Yahoo-derived charts without a full reproducible price archive unless a paired test dataset with OHLCV exists.

---

## 5. Market data lifecycle

```
Yahoo (yfinance)
  → fetch helpers (generator_plan / 7.2 / 1.4 / bot_runner / fx / preview / search)
  → DataFrame OHLCV (adjusted in most equity paths; FX raw)
  → cleaning/windowing (generator_plan.prepare_bars, bot completed_bars)
  → labels / outcomes (trade_outcomes)
  → chart PNG rendering
  → dataset storage (images ± provenance/ohlcv)
  → optional ZIP download
  → Trainer (images → weights / predictions / checkpoints)
  → Analysis (images + model)
  → Backtester v2 (stored OHLCV → trades / equity / benchmarks)
  → Deploy (live Yahoo → chart → inference → paper fills)
  → UI / exports / Grad-CAM overlays
```

| Stage | Retrieves | Stores source | Transforms | Displays | Distributes / exports |
|-------|-----------|---------------|------------|----------|------------------------|
| Live fetch | Yes | Rarely (test data, first-model provision) | Adjust / window | Preview | — |
| Labels | — | Outcome metadata | Yes | Indirect | samples.jsonl |
| Charts | — | PNG | Yes | Yes | ZIP download |
| Train | — | Weights / preds | Yes | Metrics | Model export |
| Backtest v2 | Stored only | Results | Yes | Equity/trades | Artifacts |
| Bots | Yes each run | Trades/equity not raw OHLCV archive | Yes | Marks | — |

---

## 6. Storage and retention

| Location | Data type | Provider identity | Retention | Account-scoped? | Downloadable? | Deletion |
|----------|-----------|-------------------|-----------|-----------------|---------------|----------|
| `<dataset>/provenance/ohlcv/*.csv` | OHLCV | `yfinance` / `yfinance_auto_adjust` in provenance.json | With dataset lifetime | Yes (user runs) | Via dataset/ZIP flows | Dataset delete paths exist; no MD0 policy change |
| `<dataset>/provenance/samples.jsonl` | Decision/outcome records | Via parent provenance | Same | Yes | Often in ZIP | Same |
| Training `_provenance/` | samples + provider meta; **no ohlcv/** | `yfinance` | With run | Yes | Partial | Same |
| `backend/shared/first_model/ohlcv/` | Daily adjusted OHLCV | Documented Yahoo-origin; runtime provider `shared_first_model_ohlcv` | Repo/shared | Shared across accounts by design | Via First Model APIs | Provisioning scripts |
| LO run dirs | Metrics/plots | Implicit Yahoo during run | Run artifacts | Yes | Artifact APIs | Run cleanup |
| Preview / FX caches | In-memory | Yahoo | 300s / 3600s | Process-local | No | Process restart |
| Bot DB rows | Trades, equity | Not as OHLCV archive | Account bots | Yes | UI | Bot delete |
| Model weights / checkpoints | Derived | Training config may note retention mode; not MD vendor licence field | Research retention settings | Yes | Export paths | Research policies |

**Assumption:** Production object storage (GCS durable outputs) mirrors local run/dataset layouts when enabled; MD0 did not inventory every production bucket object.

---

## 7. Existing research provenance

| Artifact class | Provider recorded? | Interval / adjustment | Retrieval timestamp | Limitations for migration |
|----------------|--------------------|----------------------|---------------------|----------------------------|
| Test datasets (`1.4`) | Yes (`data_source.provider=yfinance`) | Yes + `price_adjustment` | `created_at` on provenance | Strongest reproducibility |
| Training datasets (`1.3`) | Yes in provenance.json | Interval yes; no OHLCV files | `created_at` | Cannot re-backtest prices from archive alone |
| First Model | `shared_first_model_ohlcv` + adjustment note | 1d | Provisioning time | Shared Yahoo-origin cache |
| LO runs | Not dataset-provenance layout | Daily implied | Run time | Re-run would re-hit provider |
| Models / ERP1-style research | Model metadata / methodology; rarely MD vendor | Indirect | Training time | Weights tied to chart distribution of era |
| Backtests v2 | Inherit dataset provenance | From dataset | Run time | Mixing Yahoo-stored SPY with new provider bars is a consistency risk |

**ERP1 / NESN.SW:** MD0 did not mutate research. From architecture, NESN.SW-style Generator→Trainer→Backtest chains that used test datasets with `provenance/ohlcv` can cite Yahoo in manifests; training-only legs may only record provider without bars. **Do not assume all historical research shares identical provenance completeness.**

---

## 8. Scientific / technical requirements for a replacement provider

### Core

- OHLCV + historical timestamps (timezone-aware preferred; current CSVs store ISO with UTC offset).
- Split/dividend-adjusted OHLC consistent with current `auto_adjust=True` / `yfinance_auto_adjust` convention for equity research continuity **or** an explicit dual-series policy if raw+adj are both required.

### Market structure

- Symbol identifiers compatible with current Yahoo-style tickers (e.g. `AAPL`, `NESN.SW`, `^GSPC`, `EURUSD=X`) **or** a mapping layer.
- Exchange / quote currency metadata for search UI and FX.
- Trading calendar: today bots/backtests **do not** apply a full exchange holiday calendar (missing bar ⇒ no trade). Frontend `tradingCalendar.ts` is an **estimate-only** NYSE helper when bars are not loaded.

### History depth

- Generator/LO: often `period=max` or multi-year windows; First Model AAPL cache starts ~1980.
- Indicator/chart lookback: bot default chart span **6 months**; Generator lookback is user-configured (days/weeks/months).
- Warm-up: determined by chart history length + horizon bars, not a separate vendor “indicator pack.”

### Intervals

| Interval | Product support |
|----------|-----------------|
| Daily `1d` | Required (LO exclusive; primary bot/backtest) |
| Weekly `1wk` | Supported Generator / test data / bots |
| Monthly `1mo` | Supported Generator / test data / bots |
| Intraday | **Not** a current product requirement |

---

## 9. Asset universe and geography

| Class | Evidence | Status |
|-------|----------|--------|
| US equities | AAPL, MSFT, …; First Model ten tickers | **Practically verified** |
| Swiss / European equities | Yahoo suffixes (e.g. `NESN.SW`) used in research | **Technically accepted via Yahoo; not a separate licensed universe** |
| ETFs | SPY as benchmark | **Required for full v2 benchmark set** |
| Indices | `^GSPC`, `^NDX` in LO | **Used** |
| FX | `pair=X` via yfinance | **Dashboard reporting** |
| Crypto | No dedicated product path found | Not a launch requirement from code |
| User-defined uploads | No OHLCV upload pipeline | Not implemented |

**Benchmarks**

- LO: buy-and-hold CAGR vs `^GSPC` / `^NDX` (live).
- Backtester v2: SPY (if stored), underlying, equal-weight, exposure-matched (`benchmarks.py`).
- VTR: asset buy-and-hold from stored bars when eligible.

---

## 10. Usage and cost-driver model (assumptions explicit)

**Measured:** Not available. No production request telemetry was analysed in MD0.

**Structural request pattern (from code):**

| Activity | Typical live provider hits (order of magnitude) | Notes |
|----------|--------------------------------------------------|-------|
| Generator run | ≈ 1 history fetch **per symbol** | Plus optional preview fetches (cached 300s) |
| Generator estimate | 1 fetch per symbol estimated | |
| Symbol search | 1 search RPC per query | |
| LO run | 1 download for symbol + 2 benchmark downloads | Daily series for full history window |
| Test-data run | 1 fetch per symbol + 1 SPY | Then **persisted** — backtests reuse |
| Backtester v2 | **0** live | Uses stored OHLCV |
| Backtester v1 | Live SPY/underlying | Legacy path |
| Trainer / Analysis / Improve | **0** live | |
| Bot cycle | 1 history fetch per bot per due run | Default lookback ~6 months; schedule every 15 min job scans due bots |
| FX | 1 pair history per cache miss / hour | |

**Illustrative demand (assumptions — not measured):**

| Scenario | Active users | Assumed weekly Generator+LO starts | Assumed paper bots | Dominant cost driver |
|----------|--------------|------------------------------------|--------------------|----------------------|
| A Individual researcher | 1 | 5–20 | 0–2 | Historical pulls + LO |
| B Small beta | 10 | 50–200 | 10–50 | Historical + bot cycles |
| C Commercial 100 | 100 | 500–2000 | 100–500 | Bot polling × symbols; historical spikes |
| D Commercial 1000 | 1000 | 5k–20k | 1k–5k | Scheduled inference + cache miss rate |

**Primary cost drivers (technical):** (1) uncached historical max/period pulls per Generator/LO symbol; (2) per-bot per-cycle history refetch without durable bot OHLCV cache; (3) symbol search chatty UI; (4) storage of test-dataset OHLCV and chart ZIPs. **Reuse opportunity:** test-data provenance already avoids live hits for v2 backtests; training charts do not persist OHLCV for reuse.

MD0 does **not** convert these into vendor dollars without a verified price list.

---

## 11. Deployment vs research freshness

| Concern | Current behaviour | Launch implication |
|---------|-------------------|--------------------|
| Bot decision bar | Latest **completed** bar only (`bot_schedule.completed_bars`) | Compatible with **EOD** + delay after session close |
| Schedule | Clock time + timezone; **no** holiday calendar | Closed days ⇒ no new bar ⇒ no trade |
| Lookback | Chart span (default 6 months) each cycle | Provider must supply that history cheaply or via cache |
| Multi-asset | Per-bot symbol fetch | N bots ⇒ N fetches unless shared cache licensed |
| Real-time feeds | Not implemented | **Not** required by current paper bot design |
| Research historical | Often `period=max` | Deep history licence may differ from EOD streaming |

**Tradeoff:** An authorised EOD equity feed matches current bot semantics. Restricting the **product** to EOD-only is a business decision (MD2), not forced by code — weekly/monthly research intervals still need vendor support or aggregation rules.

---

## 12. Commercial permission requirements inventory

Classification: **I** = currently implemented · **L** = planned for commercial launch (from existing product surface) · **F** = later / roadmap · **N** = not applicable now.

| Activity | Class | Needs commercial permission confirmation? |
|----------|-------|-------------------------------------------|
| Server-side retrieval | I | Yes |
| Non-display processing (labels, metrics) | I | Yes |
| Display historical prices / preview | I | Yes |
| Candlestick chart rendering | I | Yes |
| Indicator/label generation | I | Yes |
| Dataset archive + chart ZIP download | I | Yes (redistribution/derived) |
| Training neural nets on charts | I | Yes (training-on-MD clauses vary) |
| Retain model weights / predictions | I | Yes |
| Historical backtesting on stored bars | I | Yes |
| Display trades / equity / benchmarks | I | Yes |
| Grad-CAM on charts | I | Yes (display of MD-derived imagery) |
| Automated paper inference | I | Yes |
| Email/SMS signal notifications | F (D*/notifications out of scope) | Likely if added |
| Cross-account shared cache (First Model) | I | Yes — heightened scrutiny |
| Export research reports | I/L | Yes |
| Retain after subscription end | I (artifacts remain until deleted) | Yes |
| Continue using models trained under prior licence | I (technical) | **Legal** — not decided in MD0 |
| Public marketing demos (First Model) | I | Yes |
| Charge for compute not data | I (credits) | **Does not** by itself clear MD licence |

---

## 13. Legacy Yahoo-derived research — technical options

| Strategy | Technical meaning | MD0 constraint |
|----------|-------------------|----------------|
| Preserve with explicit provenance | Keep artifacts; surface provider=`yfinance` / incomplete provenance | Preferred default until counsel/MD2 |
| Restrict legacy to authorised contexts | Gate download/train of Yahoo-era datasets | Not implemented |
| Regenerate datasets under new provider | Re-run Generator/test-data | Owner/MD3; expensive; may change science |
| Retrain models | New weights on new charts | May be required by some licences |
| Re-backtest on consistent bars | v2 needs matching OHLCV | Prevent mixing providers in one study |
| Quarantine incomplete provenance | Training sets without ohlcv | Flag in UI later |

**MD0 does not delete, regenerate, or legally clear legacy research.**

---

## 14. Provider-independent architecture (proposal only — MD3+)

```
┌─────────────────────────────────────────────────────────┐
│  Instruments (LO, Generator, Testdata, Bots, Search, FX) │
└───────────────────────────┬─────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────┐
│  MarketDataService (provider-agnostic)                    │
│  - get_ohlcv(symbol, interval, start, end, adjust)        │
│  - search_symbols(query)                                  │
│  - get_fx(pair, start, end)                               │
│  - get_calendar / map_symbol (optional)                   │
│  - provenance stamp: provider_id, retrieved_at, adjust    │
│  - cache + rate limit + licence capability flags          │
└───────────────┬─────────────────────┬────────────────────┘
                │                     │
     ┌──────────▼──────────┐   ┌──────▼──────────────┐
     │ YahooAdapter (legacy)│   │ CommercialAdapter(s) │
     └─────────────────────┘   └─────────────────────┘
                │
     ┌──────────▼──────────┐
     │ ProvenanceWriter / dataset_provenance (unchanged layout) │
     └─────────────────────┘
```

**Migration complexity:** Moderate. Fetch sites are finite but **duplicated**. Hardest parts: (1) symbol mapping for `NESN.SW`-style and indices; (2) adjustment parity vs historical Yahoo research; (3) First Model shared cache relicensing; (4) bot refetch pattern vs licensed cache sharing; (5) Backtester v1 live path vs v2 stored-only.

**Do not implement in MD0.**

---

## 15. Product strategy feasibility (technical)

| Strategy | UX | Scientific consistency | Cost scaling | Complexity |
|----------|----|------------------------|--------------|------------|
| **A** Central licence included | Best | High if one provider | Vendor scales with platform | Ops + licence negotiation |
| **B** User API keys | Friction; support burden | Per-user divergence | Shifts cost to user; **permission still required** | High (keys, isolation) |
| **C** User-uploaded history | Power users only | User-controlled quality | Low vendor $ | Validation, calendar, no live bots |
| **D** Hybrid A+C | Flexible | Must prevent silent mixing | Medium | Provenance enforcement |
| **E** EOD equities first, expand later | Matches bots | Good if intervals aggregated carefully | Contained | Aligns with current semantics |

MD2 chooses business model after enquiries. MD0 notes **B does not automatically authorise commercial SaaS use.**

---

## 16. Recommended provider enquiry questions

1. Does the licence cover **SaaS commercial non-display** processing and **display** of historical OHLCV and derived candlestick images to paying end users?
2. Are **downloadable chart images** and **dataset ZIP / OHLCV CSV exports** permitted? Under what redistribution terms?
3. Is **training ML models** on charts derived from your data allowed? May weights and predictions be retained after subscription end?
4. May we **cache** bars server-side? Per-account only or shared across accounts (First Model style)?
5. Coverage: US equities, Swiss/EU listings, ETFs (SPY), indices (S&P 500, Nasdaq 100), FX?
6. History depth and adjusted vs unadjusted OHLC methodology; corporate actions audit trail?
7. EOD availability latency after session close; support for weekly/monthly bars or aggregation rules?
8. Symbol search / metadata API; rate limits; bulk historical vs per-symbol pricing?
9. Benchmark series licensing for SPY / index comparisons in exported research?
10. Transition: continued use of **models trained on prior Yahoo-era data** when switching vendors?
11. Written confirmation that listed plan tier matches Convolve’s usage matrix (Section 12).

---

## 17. MD1 / MD2 prerequisites and MD3 boundaries

### MD1 (provider shortlist evaluation)

- Use this audit’s enquiry matrix.
- Obtain written licence excerpts for I/L activities.
- Compare coverage for US + at least one non-US equity suffix used in existing research.
- Price historical + EOD + cache rights separately from “display API” marketing pages.

### MD2 (owner business decision)

- Choose strategy A–E (or hybrid).
- Decide legacy Yahoo research policy with counsel.
- Decide whether Backtester v1 remains supported.
- Decide First Model shared-cache fate.

### MD3 (implementation — out of MD0)

- Introduce `MarketDataService` + one commercial adapter; keep Yahoo adapter only if still licensed for non-commercial/dev.
- Route all live fetches through the service; stamp provenance on every new dataset.
- Add capability flags (export allowed, shared cache allowed, training allowed).
- Bot OHLCV cache respecting licence.
- Do **not** silently reprocess owner research.

---

## 18. Assumptions and limitations

- No paid vendor API calls were made; no new Yahoo pulls for this audit beyond reading committed First Model CSVs.
- Request volumes are structural estimates, not telemetry.
- Legal sufficiency of “derived images / weights” is **out of scope**.
- Production GCS inventory not exhaustively listed.
- Root-level duplicate scripts were noted but not treated as runtime paths.
- U7-R was not reopened; no critical new execution defect was found in this MD inspection.

---

## 19. File index (primary)

- `backend/requirements.txt` — yfinance
- `backend/app/services/market_data_access.py` — access gate
- `backend/app/services/generator_plan.py` — `fetch_history`
- `backend/app/services/dataset_provenance.py` — OHLCV storage contract
- `backend/app/bot_runner.py` — bot OHLCV + chart render
- `backend/app/services/fx.py` — FX
- `backend/app/services/backtest_engine/benchmarks.py` — SPY/underlying benchmarks
- `backend/scripts/7.2.py` — LO
- `backend/scripts/1.3_Adj_TrL.py` — Generator
- `backend/scripts/1.4_Adj_testL.py` — test data + SPY storage
- `backend/scripts/provision_first_model_ohlcv.py` — shared cache
- `backend/deploy/COMMERCIAL_LAUNCH.md` — commercial blocker notes
- `src/components/generator/SymbolBasket.tsx` / `src/lib/api.ts` — search UI
- `src/lib/tradingCalendar.ts` — estimate-only calendar
