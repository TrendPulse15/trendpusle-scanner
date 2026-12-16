# TrendPulse Scanner

A phone-first web app that scans Kraken gold, bitcoin and the S&P 500 on the 15-minute chart.

- **Quick scan**: tap SCAN for BUY, SELL or WAIT with a confidence %, the best entry, and target/stop as percentages.
- **Trend Pulse 4H (v3.1)**: the 4-hour trend signals from Trend Pulse v3 with a tested stop ladder (target 5R; at +1.5R stop to +0.5R, at +2.5R to +1.5R, at +3.5R to +2.5R). Gold and BTC only. Tested on 5.4 years of Kraken BTC (profit factor 1.60) and 3.3 years of Kraken gold (1.82).
- **Trend Pulse 15**: replays the Trend Pulse 15 breakout rules on the latest candles. It shows whether there's a trade to enter now, the trigger price to watch, and the last 7 days of results.

All maths runs on the phone using Kraken's public market data. No account, API key or server is needed.

## Install on iPhone

Open the site in **Safari** → **Share** → **Add to Home Screen**.

## Files

| File | What it does |
|---|---|
| `index.html` | Screens and styling |
| `app.js` | Kraken data, live price, scan button, mini chart |
| `engine.js` | Indicators (EMA, RSI, MACD, ATR, ADX, SuperTrend, VWAP) and both TrendPulse rule sets |
| `sw.js`, `manifest.webmanifest`, `icon-*.png` | Makes it installable as a home-screen app |

## Data notes

- Gold signals are calculated on Kraken's PAXG/USD candles (1 PAXG = 1 oz of gold) because browsers can't read Kraken's gold-futures history directly. Prices are shown in Kraken's gold index price via its live feed.
- S&P 500 signals use Kraken's tokenized SPYx candles and are shown in SPYx prices (Kraken has no S&P 500 index price); the % moves match the index. It gets the US market clock (open, pre-market, after-hours, overnight, weekend).
- The dollar factor for gold uses Kraken EUR/USD. US yields and silver from the TradingView version are left out.

For learning and paper trading only. Not financial advice.

## Telegram alerts (optional)

`alerts/telegram-worker.js` is a Cloudflare Worker that checks Kraken a minute after every 15m candle closes and messages you on Telegram when Trend Pulse 15 fires, Quick scan gives a grade-A BUY/SELL, or Trend Pulse 4H signals, reaches a stop-ladder step or closes a trade (cron minutes 5 = gold, 6 = BTC). It's built from `engine.js` + `alerts/worker-main.js` by `alerts/build.sh`. Rebuild it after changing the engine.
