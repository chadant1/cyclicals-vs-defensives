"""Download daily closes for the Cyclicals vs Defensives basket and the S&P 500, then check the alert.

Cyclicals : IYT (transports), ITB (homebuilders), XRT (retail), KRE (regional banks), SMH (semis)
Defensives: XLU (utilities), XLP (staples), XLV (health care)

Writes
  docs/data/prices.json  daily closes (split-adjusted, not dividend-adjusted, like TradingView's default)
  docs/data/alerts.json  today's alert status and every past time the alert fired

Alert: the ratio closes below its 200-day average AND the S&P 500 closes the day up 4.5% or more.
When it fires on the latest day (and has not been sent yet) this script sets notify=true in
$GITHUB_OUTPUT and writes the issue text to alert.md; the workflow opens a GitHub issue from it.
"""
from __future__ import annotations

import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf

CYCLICALS = ["IYT", "ITB", "XRT", "KRE", "SMH"]
DEFENSIVES = ["XLU", "XLP", "XLV"]
INDEX = "^GSPC"
TICKERS = CYCLICALS + DEFENSIVES + [INDEX]

MA_LEN = 200            # trading days
SPX_UP_PCT = 4.5        # S&P 500 one-day gain that triggers the alert
APP_URL = "https://chadant1.github.io/cyclicals-vs-defensives/"
MENTION = "@chadant1"   # GitHub user to notify

ROOT = Path(__file__).resolve().parent.parent
PRICES = ROOT / "docs" / "data" / "prices.json"
ALERTS = ROOT / "docs" / "data" / "alerts.json"
STATE = ROOT / "scripts" / "alert_state.json"
ISSUE_MD = ROOT / "alert.md"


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


def fwd(series: pd.Series, i: int, n: int) -> float | None:
    j = i + n
    return None if j >= len(series) else round((series.iloc[j] / series.iloc[i] - 1) * 100, 2)


def output(key: str, value: str) -> None:
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a") as f:
            f.write(f"{key}={value}\n")


def main() -> None:
    close = download()
    close.index = pd.to_datetime(close.index).tz_localize(None)
    close = close.sort_index().dropna(how="any")  # only days where everything traded
    if len(close) < 1000:
        raise SystemExit(f"Only {len(close)} rows, keeping the last good file.")
    if PRICES.exists():  # never overwrite good history with a shorter download
        prev = json.loads(PRICES.read_text())
        if len(close) < len(prev.get("dates", [])) - 5:
            raise SystemExit("New download is shorter than the saved history, keeping the last good file.")

    dates = [d.strftime("%Y-%m-%d") for d in close.index]
    updated = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    prices = {
        "updated": updated,
        "cyclicals": CYCLICALS,
        "defensives": DEFENSIVES,
        "dates": dates,
        "close": {t: [round(float(v), 4) for v in close[t]] for t in CYCLICALS + DEFENSIVES},
        "spx": [round(float(v), 2) for v in close[INDEX]],
    }
    PRICES.parent.mkdir(parents=True, exist_ok=True)
    PRICES.write_text(json.dumps(prices, separators=(",", ":")))

    # ----- alert -----
    lg = np.log(close)
    ratio = np.exp(lg[CYCLICALS].mean(axis=1) - lg[DEFENSIVES].mean(axis=1))
    sma = ratio.rolling(MA_LEN).mean()
    vs_avg = (ratio / sma - 1) * 100
    spx = close[INDEX]
    spx_day = spx.pct_change() * 100
    fired = (ratio < sma) & (spx_day >= SPX_UP_PCT)

    history = []
    for i in np.flatnonzero(fired.to_numpy()):
        history.append({
            "date": dates[i], "spx_day": round(float(spx_day.iloc[i]), 2),
            "vs_avg": round(float(vs_avg.iloc[i]), 2), "spx": round(float(spx.iloc[i]), 2),
            "fwd": {"1M": fwd(spx, i, 21), "3M": fwd(spx, i, 63), "6M": fwd(spx, i, 126), "1Y": fwd(spx, i, 252)},
        })
    last = len(close) - 1
    latest = {
        "date": dates[last], "ratio": round(float(ratio.iloc[last]), 4), "sma": round(float(sma.iloc[last]), 4),
        "vs_avg": round(float(vs_avg.iloc[last]), 2), "spx": round(float(spx.iloc[last]), 2),
        "spx_day": round(float(spx_day.iloc[last]), 2),
        "below_avg": bool(ratio.iloc[last] < sma.iloc[last]), "triggered": bool(fired.iloc[last]),
    }
    ALERTS.write_text(json.dumps({
        "updated": updated, "rule": {"ma_len": MA_LEN, "spx_up_pct": SPX_UP_PCT},
        "latest": latest, "history": history,
    }, indent=1))
    print(f"[fetch] {len(close)} days {dates[0]} -> {dates[-1]}; ratio {latest['ratio']} "
          f"({latest['vs_avg']:+.2f}% vs {MA_LEN}d avg); S&P {latest['spx_day']:+.2f}% today; "
          f"alert {'FIRED' if latest['triggered'] else 'not fired'}; {len(history)} past signals")

    # ----- notify? -----
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    test = os.environ.get("TEST_ALERT") == "true"
    if not (latest["triggered"] and state.get("last_alerted") != latest["date"]) and not test:
        output("notify", "false")
        return

    def row(h: dict) -> str:
        f = h["fwd"]
        cell = lambda v: "—" if v is None else f"{v:+.1f}%"
        return f"| {h['date']} | {h['spx_day']:+.2f}% | {h['vs_avg']:+.2f}% | {cell(f['1M'])} | {cell(f['3M'])} | {cell(f['6M'])} | {cell(f['1Y'])} |"

    past = [h for h in history if h["date"] != latest["date"]]
    title = (f"TEST: Cyc/Def alert check ({latest['date']})" if test and not latest["triggered"]
             else f"Cyc/Def alert: S&P {latest['spx_day']:+.2f}% while ratio is below its {MA_LEN}-day average ({latest['date']})")
    body = [
        f"{MENTION} " + ("**This is a test** to confirm alerts reach you. The alert conditions are NOT met today."
                         if test and not latest["triggered"] else "**Alert fired at the close.**"),
        "",
        f"- S&P 500 closed **{latest['spx_day']:+.2f}%** at {latest['spx']:,.2f} (alert needs +{SPX_UP_PCT}% or more)",
        f"- Cyclicals/Defensives ratio **{latest['ratio']:.3f}**, **{latest['vs_avg']:+.2f}%** vs its {MA_LEN}-day average "
        f"{latest['sma']:.3f} ({'below' if latest['below_avg'] else 'above'})",
        "",
        f"Open the app: {APP_URL}",
        "",
        f"### Past signals ({len(past)}) and what the S&P 500 did next",
        "| Date | S&P day | Ratio vs avg | 1M | 3M | 6M | 1Y |",
        "|---|---|---|---|---|---|---|",
        *[row(h) for h in past],
        "",
        "_Not financial advice. Close this issue once you've seen it._",
    ]
    ISSUE_MD.write_text("\n".join(body))
    output("notify", "true")
    output("title", title.replace("\n", " "))
    if latest["triggered"]:
        STATE.write_text(json.dumps({"last_alerted": latest["date"]}, indent=1))


if __name__ == "__main__":
    main()
