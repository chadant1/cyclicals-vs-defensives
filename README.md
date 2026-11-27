# Cyclicals vs Defensives

A phone app that tracks whether the market's money is flowing toward **economically sensitive stocks** or **hiding in defensive sectors**, a common early tell for market turns.

**Open it:** https://chadant1.github.io/cyclicals-vs-defensives/

## What it shows

| Piece | Formula |
|---|---|
| **Ratio** (green line) | `(IYT·ITB·XRT·KRE·SMH)^(1/5) ÷ (XLU·XLP·XLV)^(1/3)` (geometric average of 5 cyclical ETFs over 3 defensive ETFs) |
| **Average** (grey line) | 200-day simple moving average of the ratio (changeable in Settings: 50 to 250) |
| **Histogram** | `(ratio ÷ average − 1) × 100`: % above (green) or below (red) the average |

Cyclicals: IYT transports, ITB homebuilders, XRT retail, KRE regional banks, SMH semiconductors.
Defensives: XLU utilities, XLP consumer staples, XLV health care.

TradingView version: `(IYT*ITB*XRT*KRE*SMH)^0.2/(XLU*XLP*XLV)^0.3333333333` with a 200-day SMA (40 bars on the weekly chart).

The app also shows:
- **Reading card**: who is leading, the % from the average, how long it has been on this side, the deepest or highest reading since when, and whether the bars are growing or shrinking.
- **D / W** bars and **1Y / 3Y / 5Y / 10Y / All** ranges. Pinch to zoom and drag to scroll, and both panes move together.
- **Arrows** where the weekly histogram crosses zero.
- **Table** of all 8 ETFs and both baskets: 1 week, 1 month and 3 months.

## Install it on your phone

- **iPhone (Safari):** Share button → *Add to Home Screen*
- **Android (Chrome):** ⋮ menu → *Install app* (or *Add to Home screen*)

It works offline with the last prices it loaded.

## How it updates

```
GitHub Actions (weeknights 22:17 UTC, after the close)
  └─ scripts/fetch_prices.py → daily closes for the 8 ETFs since 2006 (Yahoo Finance via yfinance)
                             → docs/data/prices.json
  └─ commits the data and deploys docs/ to GitHub Pages
```

The app does the math in the browser, so changing the average length needs no new download.

- **Update now:** *Actions* tab → **Update prices** → **Run workflow** (also linked at the bottom of the app).
- GitHub turns off scheduled workflows after 60 days without activity in a repo. The nightly data commits count as activity. If updates stop, re-enable the workflow in the Actions tab.

## Notes

- Prices are split-adjusted, not dividend-adjusted. That matches TradingView's default. Older ratio levels will differ slightly from a TradingView chart with dividend adjustment (ADJ) turned on, but recent readings line up.
- Data is end of day, not intraday.
- Yahoo Finance data is free and unofficial. If a download fails, the last good data stays in place.
- Charts: [TradingView Lightweight Charts](https://www.tradingview.com/lightweight-charts/) (Apache 2.0, license in `docs/vendor`).

**For education only, not financial advice.**
