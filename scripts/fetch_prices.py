"""Download daily closes for the Cyclicals vs Defensives basket and write docs/data/prices.json.

Cyclicals : IYT (transports), ITB (homebuilders), XRT (retail), KRE (regional banks), SMH (semis)
Defensives: XLU (utilities), XLP (staples), XLV (health care)

Prices are split-adjusted but NOT dividend-adjusted, which matches TradingView's default chart.
The app does all the math (ratio, moving average, histogram) in the browser.
"""
from __future__ import annotations

import json
import math
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
import yfinance as yf

CYCLICALS = ["IYT", "ITB", "XRT", "KRE", "SMH"]
DEFENSIVES = ["XLU", "XLP", "XLV"]
TICKERS = CYCLICALS + DEFENSIVES
OUT = Path(__file__).resolve().parent.parent / "docs" / "data" / "prices.json"


def download() -> pd.DataFrame:
    last_err: Exception | None = None
    for attempt in range(4):
        try:
            raw = yf.download(TICKERS, period="max", interval="1d", auto_adjust=False,
                              actions=False, progress=False, threads=True)
            close = raw["Close"]
            missing = [t for t in TICKERS if t not in close.columns or close[t].dropna().empty]
            if missing:
                raise RuntimeError(f"no data for {missing}")
            return close[TICKERS]
        except Exception as e:  # network hiccups, Yahoo throttling
            last_err = e
            print(f"[fetch] attempt {attempt + 1} failed: {e}", file=sys.stderr)
            time.sleep(5 * (attempt + 1))
    raise SystemExit(f"Download failed, keeping the last good file. Last error: {last_err}")


def main() -> None:
    close = download()
    close.index = pd.to_datetime(close.index).tz_localize(None)
    close = close.sort_index().dropna(how="any")  # only days where all 8 ETFs traded
    if len(close) < 1000:
        raise SystemExit(f"Only {len(close)} rows, keeping the last good file.")

    if OUT.exists():  # never overwrite good history with a shorter download
        prev = json.loads(OUT.read_text())
        if len(close) < len(prev.get("dates", [])) - 5:
            raise SystemExit("New download is shorter than the saved history, keeping the last good file.")

    data = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "cyclicals": CYCLICALS,
        "defensives": DEFENSIVES,
        "dates": [d.strftime("%Y-%m-%d") for d in close.index],
        "close": {t: [round(float(v), 4) for v in close[t]] for t in TICKERS},
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, separators=(",", ":")))

    # log the latest reading so it is visible in the Actions run
    last = close.iloc[-1]
    cyc = math.exp(sum(math.log(last[t]) for t in CYCLICALS) / len(CYCLICALS))
    dfn = math.exp(sum(math.log(last[t]) for t in DEFENSIVES) / len(DEFENSIVES))
    print(f"[fetch] {len(close)} days {data['dates'][0]} -> {data['dates'][-1]}; ratio {cyc / dfn:.4f}")


if __name__ == "__main__":
    main()
