# TrendPulse Scanner

A phone-first web app that scans Kraken gold, bitcoin and the S&P 500 on the 15-minute chart.

- **Quick scan**: tap SCAN for BUY, SELL or WAIT with a confidence %, the best entry, and target/stop as percentages.
- **Trend Pulse 4H (v3.1)**: the 4-hour trend signals from Trend Pulse v3 with a tested stop ladder (target 5R; at +1.5R stop to +0.5R, at +2.5R to +1.5R, at +3.5R to +2.5R). Gold and BTC only. Tested on 5.4 years of Kraken BTC (profit factor 1.60) and 3.3 years of Kraken gold (1.82).
- **Trend Pulse 15**: replays the Trend Pulse 15 breakout rules on the latest candles. It shows whether there's a trade to enter now, the trigger price to watch, and the last 7 days of results.

- **US news pause**: a banner shows the next US inflation (CPI), jobs report or Fed rate decision in your local time. New 15m signals (Quick and TP15) pause from 1 h before to 1 h after each release; TP 4H keeps running.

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

`alerts/telegram-worker.js` is a Cloudflare Worker that checks Kraken a minute after every 15m candle closes and messages you on Telegram when Trend Pulse 15 fires, Quick scan gives a grade-A BUY/SELL, or Trend Pulse 4H signals, reaches a stop-ladder step or closes a trade (cron minutes 5 = gold, 6 = BTC). About 75 minutes before US news it sends a heads-up (set `NEWS_ALERTS` to `off` to stop it). It's built from `engine.js` + `alerts/worker-main.js` by `alerts/build.sh`. Rebuild it after changing the engine.

## Research (Dec 2026)

Both 15m brains were replayed on every candle of Kraken history (BTC Dec 2022 – Dec 2026, gold Aug 2023 – Dec 2026, S&P Dec 2025 – Dec 2026). Settings were chosen on the oldest 60% and checked on the newest 40%, which they never saw.

- Re-weighting the factors barely helped: a combined model ranked winners about as well as the existing confidence score (AUC ~0.52).
- What mattered was target size versus fees, confidence and weekends. New rules: Quick stop 3 ATR, target 2R, close after 8 h, Strict mode = 75%; TP15 target 2R (stop 3 ATR), only confidence 60%+, no weekends.
- Gold: profitable on the unseen months (TP15 profit factor 1.26, Quick Strict 1.34). BTC and S&P: no 15m setting beat the fees; the app labels them practice only. For BTC use Trend Pulse 4H.
- Win chance: the app shows, for each signal's score band, how often past signals under the current rules actually won after fees, how many there were and their average result (in R). Built from the same history; checked on months it wasn't built from (within about ±4 points for most bands; S&P rougher).
- Position size: every BUY/SELL shows how much to buy or sell so a stop-out costs exactly your risk (Kraken fees included), capped by what's left of your daily loss limit. Set risk, daily limit, account size and today's losses under "Risk & position size"; there's also a calculator for your own trades. Telegram alerts include the size at RISK_USD (default $20).
- Exits (roadmap #5): TP15 keeps stop 3 ATR / target 2R; break-even stops, partial profits and bigger targets did worse on unseen months. Quick now uses stop 3 ATR, target 4R, the same 3-step stop ladder as TP 4H (+1.5R→+0.5R, +2.5R→+1.5R, +3.5R→+2.5R) and closes after 24 h: gold Strict profit factor 1.37 → 1.60 on unseen months, better in every year; on gold Quick and Balanced modes also turned profitable. BTC Quick is about break-even.
- News pause (roadmap #6): release times come from the official BLS schedules (CPI, Employment Situation) and the Federal Reserve's FOMC calendar, Feb 2022 – Jan 2028, embedded in `engine.js`. Signals within 2 h of a release did worse than the rest (gold Quick +0.10R vs +0.25R; BTC Quick −0.18R vs +0.01R, and −0.45R around Fed decisions; BTC TP15 −0.66R). Skipping new signals from 1 h before to 1 h after never hurt any brain or market on the unseen months and trimmed drawdowns slightly (gold Quick Strict PF 1.60 → 1.61, max drawdown 65.8R → 62.6R; gold TP15 1.34 → 1.37). It only touches about 1–2% of signals, so it's a safety rule more than an accuracy boost. Backtests fill stops at the stop price, so real news slippage would make the pause more useful than these numbers show. TP 4H never entered inside a news window in testing, so it's unchanged. The calendar needs a refresh before Jan 2028.
