# TrendPulse Scanner

A phone-first web app that scans Kraken gold, bitcoin and the S&P 500 on the 15-minute chart.

- **Quick scan**: tap SCAN for BUY, SELL or WAIT with a confidence %, the best entry, and target/stop as percentages.
- **Trend Pulse 4H (v3.1)**: the 4-hour trend signals from Trend Pulse v3 with a tested stop ladder (target 5R; at +1.5R stop to +0.5R, at +2.5R to +1.5R, at +3.5R to +2.5R). Gold and BTC only. Tested on 5.4 years of Kraken BTC (profit factor 1.60) and 3.3 years of Kraken gold (1.82).
- **Trend Pulse 15**: replays the Trend Pulse 15 breakout rules on the latest candles. It shows whether there's a trade to enter now, the trigger price to watch, and the last 7 days of results.

- **History**: every signal the rules gave on the recent candles with ✓/✕ and its result in R after fees (Quick: first candle of each BUY/SELL run; TP15; TP 4H), filterable by brain.
- **Full chart**: tap ⤢ on any mini chart (or in History) for a full-screen candlestick chart: pinch or scroll to zoom, drag to move, hold for a candle's prices, 15m / 1H / 4H / 1D, your entry, target, stop and ladder steps as lines, past signals as arrows with their result, and the newest candle moving with the live price. Built with TradingView Lightweight Charts™ (Apache 2.0, `lib/`).
- **Trade calculator** (🧮, top right): gold or BTC, Buy or Sell, entry (live price button), position size in coins or USD, take profit and stop loss in % → win and loss after Kraken fees, reward:risk, break-even win rate.
- **Extras**: the verdict animates in after each scan, a chime (and a buzz on Android) plays once for each new BUY/SELL while the app is open (Settings → Sound), and the **?** button opens a "How to read this" guide to every part of the app.
- **US news pause**: a banner shows the next US inflation (CPI), jobs report or Fed rate decision in your local time. New 15m signals (Quick and TP15) pause from 1 h before to 1 h after each release; TP 4H keeps running.

All maths runs on the phone using Kraken's public market data. No account or API key is needed; the optional watcher (below) adds real futures prices and notifications.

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

- **Real futures prices (with your watcher):** paste your Cloudflare Worker's address in Settings → Watcher link. The app then reads Kraken's futures candles through it (gold PF_XAUUSD, BTC PF_XBTUSD, S&P PF_SPYXUSD: the index price Kraken Prop uses, with the contract's traded volume), because Kraken doesn't let browsers read them directly. If the watcher can't be reached, the app falls back to Kraken spot candles below. Live prices come from Kraken's futures feed on all three markets.
- Without the watcher, gold signals are calculated on Kraken's PAXG/USD candles (1 PAXG = 1 oz of gold) because browsers can't read Kraken's gold-futures history directly. Prices are shown in Kraken's gold index price via its live feed.
- S&P 500 signals use Kraken's tokenized SPYx candles and are shown in SPYx prices (Kraken has no S&P 500 index price); the % moves match the index. It gets the US market clock (open, pre-market, after-hours, overnight, weekend).
- The dollar factor for gold uses Kraken EUR/USD. US yields and silver from the TradingView version are left out.

For learning and paper trading only. Not financial advice.

## Notifications: the watcher (Cloudflare Worker)

`alerts/trendpulse-watcher.js` is one file you paste into a free Cloudflare Worker. With one Cron Trigger `* * * * *`, a few minutes after every 15m candle closes (minute 1 = gold, 2 = BTC, 3 = gold breakouts, 4 = S&P, 5 = TP 4H gold, 6 = TP 4H BTC, 7 = BTC breakouts) it checks Kraken and sends new BUY/SELL signals (Quick, TP15, Day breakout, 2-day breakout) (Quick only on the first candle of each run), TP 4H "move your stop" steps and exits, and a heads-up about 75 minutes before US news.

- **Phone notifications** (Web Push): bind a KV namespace to the Worker as `TP`. In the app: Settings → Watcher link, then Notifications → pick markets → Turn on. The watcher makes its own signing key on first use (VAPID, kept in KV), encrypts each alert for each phone (RFC 8291 aes128gcm) and sends it through Apple's or Google's push service. On iPhone this needs iOS 16.4+ and the app opened from the Home Screen icon. Tapping a notification opens the app on that market and tab. Only push-service addresses are accepted, up to 10 phones. Tested: an independent library (`http_ece`) decrypts every message and the VAPID signature verifies against the watcher's key.
- **Telegram** (optional): secrets `BOT_TOKEN` and `CHAT_ID` (open `/setup` after adding the token).
- The Worker also passes Kraken futures candles to the app at `/k/{spot|trade}/{contract}/{15m|1h|4h|1d}?from=…` and shows its status at `/`; `/test` sends a test to everything that's on.
- It's built from `engine.js` + `alerts/worker-main.js` by `alerts/build.sh`. Rebuild it after changing the engine.

## Research (Dec 2026)

Both 15m brains were replayed on every candle of Kraken history (BTC Dec 2022 – Dec 2026, gold Aug 2023 – Dec 2026, S&P Dec 2025 – Dec 2026). Settings were chosen on the oldest 60% and checked on the newest 40%, which they never saw.

- Re-weighting the factors barely helped: a combined model ranked winners about as well as the existing confidence score (AUC ~0.52).
- What mattered was target size versus fees, confidence and weekends. New rules: Quick stop 3 ATR, target 2R, close after 8 h, Strict mode = 75%; TP15 target 2R (stop 3 ATR), only confidence 60%+, no weekends.
- Gold: profitable on the unseen months (TP15 profit factor 1.26, Quick Strict 1.34). BTC and S&P: no 15m setting beat the fees; the app labels them practice only. For BTC use Trend Pulse 4H.
- Win chance: the app shows, for each signal's score band, how often past signals under the current rules actually won after fees, how many there were and their average result (in R). Built from the same history; checked on months it wasn't built from (within about ±4 points for most bands; S&P rougher).
- Exits (roadmap #5): TP15 keeps stop 3 ATR / target 2R; break-even stops, partial profits and bigger targets did worse on unseen months. Quick now uses stop 3 ATR, target 4R, the same 3-step stop ladder as TP 4H (+1.5R→+0.5R, +2.5R→+1.5R, +3.5R→+2.5R) and closes after 24 h: gold Strict profit factor 1.37 → 1.60 on unseen months, better in every year; on gold Quick and Balanced modes also turned profitable. BTC Quick is about break-even.
- News pause (roadmap #6): release times come from the official BLS schedules (CPI, Employment Situation) and the Federal Reserve's FOMC calendar, Feb 2022 – Jan 2028, embedded in `engine.js`. Signals within 2 h of a release did worse than the rest (gold Quick +0.10R vs +0.25R; BTC Quick −0.18R vs +0.01R, and −0.45R around Fed decisions; BTC TP15 −0.66R). Skipping new signals from 1 h before to 1 h after never hurt any brain or market on the unseen months and trimmed drawdowns slightly (gold Quick Strict PF 1.60 → 1.61, max drawdown 65.8R → 62.6R; gold TP15 1.34 → 1.37). It only touches about 1–2% of signals, so it's a safety rule more than an accuracy boost. Backtests fill stops at the stop price, so real news slippage would make the pause more useful than these numbers show. TP 4H never entered inside a news window in testing, so it's unchanged. The calendar needs a refresh before Jan 2028.
- Real gold (roadmap #7): Kraken's gold contract PF_XAUUSD only started on 5 Aug 2026, so it can't replace the 3.3-year PAXG tests. PAXG tracks it closely (15m moves correlate 0.975, price gap 0.16% on average; the gold index also moves on weekends). Over 26 Aug – 16 Dec 2026, scoring every trade on the real gold price after fees: Quick Strict made +66.4R from real-gold candles vs +24.9R from PAXG candles (PF 1.49 vs 1.19, better in both halves); TP15 −7.1R vs +8.9R (PF 0.92 vs 1.13, within noise for ~115 trades); TP 4H +1.6R (11 trades) vs −2.8R (8). Together +60.9R vs +31.0R, so the app uses real gold when the watcher is connected. Win-chance tables are still the PAXG ones. Kraken has no S&P index contract (PF_SPXUSD is a meme coin); the S&P perpetual PF_SPYXUSD is what the S&P research already used.

The chart uses TradingView Lightweight Charts™ v5.4.0, Copyright (c) 2026 TradingView, Inc., licensed under the Apache License 2.0 (`lib/lightweight-charts-LICENSE.txt`).
- BTC TP15 (Dec 2026): 56 pre-set variations tested on the older 60% of 4 years of BTC 15m data, checked on the newest 40%. Kept: confidence 80%+ with a 3R target (was 60%+ and 2R). In the app's engine: 1,023 trades, +48R after fees (was −78R), positive every year 2023–2026, but only just on the unseen months (PF 1.08 older / 1.03 newest; worst losing stretch 30R). Labelled "small edge". Quick on BTC stays practice only: its best variation (score 85+ with the 4H trend) lost money in 2024 and 2025.
- Accuracy tests (Dec 2026, gold Quick Strict, first candle of each run, old data to Aug 2025 / unseen after, after fees): (1) waiting for a limit entry 0.1–0.5 ATR better raised the average trade a little (unseen PF 1.55 → 1.62) but missed enough trades that total profit stayed the same or fell, so no change; (2) skipping New York hours, Fridays and Wednesdays looked good on old data but those were all profitable on unseen months, so no change; (3) signals where the 4H trend and the 15m SuperTrend agree averaged +0.33R on unseen months vs +0.13R for the rest (old data: +0.19R vs +0.15R); the rest still made money, so the app shows a "trends agree" badge instead of filtering; (4) the EUR/USD dollar check (Apr 2025 onward, the only history Kraken has) gave more signals of the same quality in both halves (+207.6R vs +159.9R, +76.5R vs +54.1R), so it stays.

### Pro-trader strategies, combinations and the 50-day trend (Dec 2026)

Lab: `lab/pro/` (numba simulator, entry at the signal candle's close, stop first inside a candle, Kraken Prop fees).
Splits fixed in advance: choose settings on 2023-24, check on 2025, final exam on 2026 (looked at once; gold fell 17% and BTC 50% in 2026).

- **11 strategies, 138 settings each, on gold and BTC 15m:** Turtle channel breakout, Larry Williams volatility breakout,
  London breakout, London sweep, New York opening range, Raschke Holy Grail, Connors RSI-2, Turtle Soup, TTM squeeze,
  VWAP pullback, Crabel NR7. Only the two breakout families held up after fees; pullback, reversal, session and mean-reversion ideas lost.
- **Filters from those traders' ideas** on Quick and TP15 (Donchian state, day breakout, today's open, yesterday's midpoint,
  ADX, 8-day trend, stretch, yesterday's candle, week's open, VWAP; 20/50-day averages; Turtle 20/55-day state):
  short-term ones changed little. The **50-day average** was the one rule that helped both markets.
- **Final exam, 2026** (profit factor, after fees):

| | 2023-24 | 2025 | 2026 | trades a weekday (2026) |
|---|---|---|---|---|
| Gold now (Quick + TP15) | 1.04 | 1.80 | 1.33 | 3.5 |
| Gold Quick + TP15 + Day breakout + 2-day breakout, with the 50-day trend (as built) | 1.05 | 2.24 | 1.49 | 3.7 |
| BTC TP15 alone | 1.08 | 1.07 | 1.14 | 0.9 |
| BTC TP15 + 2-day breakout + Day breakout, with the 50-day trend | 1.44 | 1.16 | 1.51 | 1.7 |

  Real Kraken gold (PF_XAUUSD, Aug–Dec 2026): Quick + TP15 PF 1.15 (+33R) → all four with the trend rule PF 1.40 (+76R) at about the same number of trades.
- **Per brain with the trend rule (2023-24 / 2025 / 2026):** gold Quick 1.01 / 2.50 / 1.43, gold TP15 0.93 / 1.86 / 1.36,
  gold Day breakout 1.25 / 2.41 / 1.71, gold 2-day breakout 1.14 / 2.05 / 1.75; BTC TP15 1.28 / 1.22 / 1.40,
  BTC 2-day breakout 1.81 / 1.19 / 2.24, BTC Day breakout 1.34 / 1.05 / 1.08 (switched off), BTC Quick 1.11 / 0.94 / 1.42 (practice only).
- **Rejected:** a "13+ of 15 ideas agree" filter (PF 1.61 on gold 2026 but a third fewer trades; most of its effect is the trend rule),
  one trade at a time across brains (1.0 trade a day, PF 1.34), Saturday gold (real gold's 15m candles move 0.03% on Saturday vs 0.15% on weekdays; the round trip costs 0.04%).
- **Cross-check:** the app's engine and the lab give the same trades for the new brains over all history (gold Day breakout 515 of 516, 2-day 265 of 265 plus 1, BTC 2-day 293 of 293; R identical).
- Win-chance tables for Quick and TP15 on gold and BTC were rebuilt with the trend rule.
- Watcher: breakout alerts run at their own minute (3 = gold, 7 = BTC) so every run stays light (about 5 ms; the 15m runs about 9 ms, as before).

### Watcher fix (Dec 18 2026)

From Cloudflare Workers, Kraken refuses every futures request and every spot request with a start time (`error code: 526`),
so every watcher run since setup crashed before it could send an alert (the app's `/k/` futures route got the same error,
and the app quietly used spot prices). Kraken does answer "the latest candles" (spot OHLC with no `since`) from its cache,
fresh to the minute, so the watcher now asks for those and keeps the newest bars. Futures are skipped for 6 h after a refusal,
every Kraken error is caught instead of crashing the run, and the phone is told once if prices stay unreachable for 45 minutes
(and again when they're back). Gold alert prices are PAXG when the gold index can't be read, and say so; the % distances hold.
