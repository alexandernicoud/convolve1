#!/usr/bin/env python3
"""Provision ``backend/shared/first_model/ohlcv/<TICKER>.csv`` via yfinance.

Uses the same Yahoo Finance path as the Generator (``auto_adjust=True`` →
consistently split- and dividend-adjusted OHLC). Does not fabricate prices.

Run from the backend directory:

    .venv/bin/python scripts/provision_first_model_ohlcv.py
"""

from __future__ import annotations

import csv
import json
from pathlib import Path

import pandas as pd
import yfinance as yf

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "shared" / "first_model" / "ohlcv"
LIBRARY = ROOT / "shared" / "first_model" / "library.json"

TICKERS = ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AMD", "JPM", "COST"]


def download(symbol: str) -> pd.DataFrame:
    df = yf.Ticker(symbol).history(period="max", interval="1d", auto_adjust=True)
    if df is None or df.empty:
        raise RuntimeError(f"No history for {symbol}")
    cols = [c for c in ["Open", "High", "Low", "Close", "Volume"] if c in df.columns]
    return df[cols].dropna(subset=["Open", "High", "Low", "Close"])


def write_csv(symbol: str, df: pd.DataFrame) -> Path:
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{symbol}.csv"
    cols = list(df.columns)
    with path.open("w", newline="", encoding="utf-8") as fh:
        wr = csv.writer(fh)
        wr.writerow(["timestamp", *cols])
        for ts, row in zip(df.index, df.itertuples(index=False)):
            wr.writerow([pd.Timestamp(ts).isoformat(), *[float(v) for v in row]])
    return path


def main() -> None:
    coverage: dict[str, dict] = {}
    for sym in TICKERS:
        print(f"Downloading {sym}…", flush=True)
        df = download(sym)
        write_csv(sym, df)
        first = str(pd.Timestamp(df.index[0]).date())
        last = str(pd.Timestamp(df.index[-1]).date())
        years = (pd.Timestamp(df.index[-1]) - pd.Timestamp(df.index[0])).days / 365.25
        max_y = min(40, max(1, int(years)))
        coverage[sym] = {
            "rows": len(df),
            "coverage_start": first,
            "coverage_end": last,
            "market_max_years": max_y,
        }
        print(f"  {len(df)} bars  {first} → {last}  (slider max {max_y})")

    if LIBRARY.is_file():
        lib = json.loads(LIBRARY.read_text(encoding="utf-8"))
        for inst in lib.get("instruments") or []:
            t = str(inst.get("ticker") or "").upper()
            if t in coverage:
                inst["coverage_start"] = coverage[t]["coverage_start"]
                inst["coverage_end"] = coverage[t]["coverage_end"]
                inst["market_max_years"] = coverage[t]["market_max_years"]
        LIBRARY.write_text(json.dumps(lib, indent=2) + "\n", encoding="utf-8")
        print(f"Updated {LIBRARY}")


if __name__ == "__main__":
    main()
