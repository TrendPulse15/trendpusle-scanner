// TrendPulse watcher — paste this WHOLE file into your Cloudflare Worker. Built from engine.js + alerts/worker-main.js
/* TrendPulse engine — the maths behind both scanners.
   Ports the TradingView indicators (Pine v6) to JavaScript.
   Candles: [{t: unixSeconds, o, h, l, c, v}] oldest → newest. The newest one may still be forming. */
(function (root) {
  'use strict';
  const N = NaN;
  const fin = Number.isFinite;
  const clamp = (x) => (fin(x) ? Math.max(-1, Math.min(1, x)) : 0);

  // ───── Core indicators (TradingView-style seeding) ─────
  function sma(src, n) {
    const out = new Array(src.length).fill(N);
    let s = 0, cnt = 0;
    for (let i = 0; i < src.length; i++) {
      if (!fin(src[i])) { s = 0; cnt = 0; continue; }
      s += src[i]; cnt++;
      if (cnt > n) { s -= src[i - n]; cnt = n; }
      if (cnt === n) out[i] = s / n;
    }
    return out;
  }
  function smooth(src, n, alpha) {                 // EMA / RMA seeded with an SMA, like ta.ema / ta.rma
    const out = new Array(src.length).fill(N);
    const seed = sma(src, n);
    let prev = N;
    for (let i = 0; i < src.length; i++) {
      if (!fin(prev)) { if (fin(seed[i])) prev = seed[i]; out[i] = prev; continue; }
      prev = fin(src[i]) ? alpha * src[i] + (1 - alpha) * prev : prev;
      out[i] = prev;
    }
    return out;
  }
  const ema = (src, n) => smooth(src, n, 2 / (n + 1));
  const rma = (src, n) => smooth(src, n, 1 / n);

  function trueRange(C) {
    return C.map((k, i) => i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - C[i - 1].c), Math.abs(k.l - C[i - 1].c)));
  }
  const atr = (C, n) => rma(trueRange(C), n);

  function rsi(src, n) {
    const up = src.map((x, i) => i === 0 ? N : Math.max(x - src[i - 1], 0));
    const dn = src.map((x, i) => i === 0 ? N : Math.max(src[i - 1] - x, 0));
    const u = rma(up, n), d = rma(dn, n);
    return u.map((x, i) => !fin(x) || !fin(d[i]) ? N : d[i] === 0 ? 100 : x === 0 ? 0 : 100 - 100 / (1 + x / d[i]));
  }
  function macdHist(src) {
    const f = ema(src, 12), s = ema(src, 26);
    const line = f.map((x, i) => x - s[i]);
    const sig = ema(line, 9);
    return line.map((x, i) => x - sig[i]);
  }
  function adx(C, n) {
    const tr = trueRange(C).map((x, i) => i === 0 ? N : x);
    const pdm = C.map((k, i) => { if (i === 0) return N; const u = k.h - C[i - 1].h, d = C[i - 1].l - k.l; return u > d && u > 0 ? u : 0; });
    const mdm = C.map((k, i) => { if (i === 0) return N; const u = k.h - C[i - 1].h, d = C[i - 1].l - k.l; return d > u && d > 0 ? d : 0; });
    const trur = rma(tr, n), p = rma(pdm, n), m = rma(mdm, n);
    const dx = trur.map((t, i) => { const pl = 100 * p[i] / t, mi = 100 * m[i] / t, s = pl + mi; return fin(pl) && fin(mi) ? Math.abs(pl - mi) / (s === 0 ? 1 : s) : N; });
    return rma(dx, n).map((x) => 100 * x);
  }
  function supertrend(C, factor, n) {               // returns dir: -1 = up, 1 = down (TradingView convention)
    const a = atr(C, n);
    const dir = new Array(C.length).fill(N), st = new Array(C.length).fill(N);
    let pU = 0, pL = 0, pST = N;
    for (let i = 0; i < C.length; i++) {
      const src = (C[i].h + C[i].l) / 2;
      let U = src + factor * a[i], L = src - factor * a[i];
      const pc = i > 0 ? C[i - 1].c : N;
      L = (L > pL || pc < pL) ? L : pL;
      U = (U < pU || pc > pU) ? U : pU;
      let d;
      if (i === 0 || !fin(a[i - 1])) d = 1;
      else if (pST === pU) d = C[i].c > U ? -1 : 1;
      else d = C[i].c < L ? 1 : -1;
      const s = d === -1 ? L : U;
      dir[i] = d; st[i] = s;
      pU = fin(U) ? U : 0; pL = fin(L) ? L : 0; pST = s;
    }
    return { dir, st };
  }
  const emaTrend = (fast, slow, c) => !fin(fast) || !fin(slow) || !fin(c) ? 0 : (fast > slow ? 0.5 : -0.5) + (c > fast ? 0.5 : -0.5);

  // ───── Helpers ─────
  function indexByTime(C) { const m = new Map(); C.forEach((k, i) => m.set(k.t, i)); return m; }
  // US stock-market clock (New York time, with daylight saving)
  function nyTime(t) {
    const d = new Date(t * 1000), y = d.getUTCFullYear();
    const sun = (month, nth) => { const first = new Date(Date.UTC(y, month, 1)).getUTCDay(); return 1 + ((7 - first) % 7) + 7 * (nth - 1); };
    const dstStart = Date.UTC(y, 2, sun(2, 2), 7) / 1000, dstEnd = Date.UTC(y, 10, sun(10, 1), 6) / 1000;
    const ny = new Date((t + (t >= dstStart && t < dstEnd ? -4 : -5) * 3600) * 1000);
    return { w: ny.getUTCDay(), m: ny.getUTCHours() * 60 + ny.getUTCMinutes() };
  }
  function session(t, kind) {
    if (kind === 'index') {
      const { w, m } = nyTime(t);
      const wkd = w === 6 || (w === 0 && m < 20 * 60) || (w === 5 && m >= 20 * 60);
      const open = m >= 570 && m < 960, pre = m >= 240 && m < 570, post = m >= 960 && m < 1200;
      return wkd ? { name: 'Weekend', mult: 0.6, wkd: true }
        : open ? { name: 'US market open', mult: 1.05, wkd: false }
        : pre ? { name: 'Pre-market', mult: 0.9, wkd: false }
        : post ? { name: 'After-hours', mult: 0.85, wkd: false }
        : { name: 'Overnight', mult: 0.8, wkd: false };
    }
    const isGold = kind === 'gold';
    const d = new Date(t * 1000), h = d.getUTCHours(), w = d.getUTCDay();
    const goldShut = w === 6 || (w === 0 && h < 22) || (w === 5 && h >= 21);
    const cryptoWk = w === 6 || w === 0;
    const lon = h >= 7 && h < 16, ny = h >= 13 && h < 21;
    const wkd = isGold ? goldShut : cryptoWk;
    const name = wkd ? 'Weekend' : lon && ny ? 'London + NY' : lon ? 'London' : ny ? 'New York' : 'Asia';
    const mult = isGold ? (goldShut ? 0.6 : lon && ny ? 1.05 : lon || ny ? 1.0 : 0.85) : (cryptoWk ? 0.85 : lon || ny ? 1.0 : 0.95);
    return { name, mult, wkd };
  }
  // ───── US news calendar: official BLS (CPI, jobs report) and Federal Reserve (rate decision) schedules ─────
  // Release times in minutes since 1970 (UTC): CPI and jobs report at 8:30 am New York time, Fed decisions at 2:00 pm.
  // Tested Dec 2026: skipping new 15m signals from 1 h before to 1 h after a release never hurt any brain or market
  // on unseen months, and the skipped signals lost on BTC and S&P (Fed days worst). Calendar runs to Jan 2028.
  const NEWS_T = [27387060,27399690,27408330,27440010,27448650,27457560,27480270,27496110,27528120,27530670,27537870,27570990,27581070,27588600,27621390,27628590,27649080,27661710,27668910,27702030,27717870,27729720,27752430,27761070,27790200,27792750,27801450,27833130,27848970,27850740,27883530,27892170,27921300,27923850,27939690,27974250,27979950,27991800,28014510,28021710,28052280,28054830,28062030,28095150,28110990,28112760,28145550,28152750,28173240,28185870,28194510,28226190,28243470,28253880,28276590,28285230,28314360,28316910,28332810,28367370,28373130,28374900,28407690,28416330,28445460,28448010,28463850,28498410,28504110,28515960,28538670,28545870,28576440,28578990,28596270,28629390,28636590,28636920,28669710,28678350,28707480,28710030,28727310,28760430,28767630,28778040,28800750,28809390,28841070,28850100,28858410,28891530,28898730,28909140,28941930,28949130,28969620,28982250,28989450,29022570,29029710,29040120,29062830,29071470,29103150,29110680,29118990,29153550,29160750,29171160,29192430,29209710,29231640,29234190,29250030,29284590,29293230,29302200,29355150,29362680,29394090,29423220,29431530,29434410,29466090,29471850,29493780,29513610,29516490,29546730,29553870,29564280,29586990,29597070,29624760,29637390,29643150,29677710,29684910,29695320,29716590,29733870,29755800,29768430,29775630,29808750,29818830,29826360,29849070,29866350,29886840,29899530,29905290,29939850,29947380,29948490,29990250,29997450,30017940,30030570,30039210,30070890,30078090,30088440,30111150,30126990,30148920,30161550,30168750,30201870,30209400,30210510,30242190,30259470,30279960,30292590,30299790,30332910,30348750,30350520,30383310,30391950,30423630,30430890,30441300,30464010,30474090,30542100].map((m) => m * 60);
  const NEWS_K = 'fjcjcfjcfjcjcfjcfjcjcfjcfjcjcfjcfjcjcfjcfjcjcfjcfjcjcfjcfjcjcfjcfjcjcfjcfjcjcfjcfjcjcfjcjfcjcfjcfjcjcfjcjfcjcfjcfjcjcfcfjfjcjcfjcjcfjcfjcjcfjcfjcjcfjcfjcjfcjcfjcjcfjcfjcjfcjcfjcjcfjcjcfjcf';
  const NEWS_NAME = { c: 'US inflation (CPI)', j: 'US jobs report', f: 'Fed rate decision' };
  const NEWS_PRE = 3600, NEWS_POST = 3600;
  function newsIdx(t) { let lo = 0, hi = NEWS_T.length; while (lo < hi) { const m = (lo + hi) >> 1; if (NEWS_T[m] < t - NEWS_POST) lo = m + 1; else hi = m; } return lo; }
  const newsEv = (i) => (i < NEWS_T.length ? { t: NEWS_T[i], kind: NEWS_K[i], name: NEWS_NAME[NEWS_K[i]], from: NEWS_T[i] - NEWS_PRE, to: NEWS_T[i] + NEWS_POST } : null);
  function newsAt(t) { const i = newsIdx(t); return i < NEWS_T.length && NEWS_T[i] - NEWS_PRE <= t ? newsEv(i) : null; }   // pause covering time t
  const nextNews = (t) => newsEv(newsIdx(t));                                    // the current or next release
  const newsCalEnd = NEWS_T[NEWS_T.length - 1];
  const grade = (c) => c >= 75 ? 'A' : c >= 55 ? 'B' : c >= 35 ? 'C' : 'D';

  // ───── Win chance: how often past signals with the same score actually won (after fees) ─────
  // Built Dec 2026 from every signal on Kraken history under the current rules: [from, to, win %, signals, avg R]
  // Checked on months it wasn't built from: within about ±4 points for most bands (S&P rougher: one year of data).
  // Win-chance tables, rebuilt Dec 2026 with the 50-day trend rule on gold and BTC (S&P unchanged)
  const CAL = {"quick":{"gold":[[40,50,44.8,4310,0.069],[50,60,48.6,3825,0.199],[60,70,48.6,2894,0.199],[70,75,48.6,952,0.199],[75,80,51.1,508,0.308],[80,90,51.1,740,0.308],[90,101,51.4,236,0.332]],"btc":[[40,50,42.2,3757,0.062],[50,60,42.4,4117,0.073],[60,70,43.6,3688,0.086],[70,75,43.6,1833,0.089],[75,80,44.2,1471,0.089],[80,90,44.4,2346,0.099],[90,101,44.4,2199,0.099]],"spx":[[40,50,37.7,2214,-0.279],[50,60,37.7,1669,-0.279],[60,70,37.7,1177,-0.271],[70,75,37.7,458,-0.237],[75,80,37.7,295,-0.184],[80,90,42.3,414,-0.184],[90,101,43.2,269,-0.093]]},"tp15":{"gold":[[60,70,39.3,298,0.066],[70,80,47.1,196,0.324],[80,90,47.1,107,0.324],[90,101,47.1,63,0.324]],"btc":[[80,101,32.7,652,0.222]],"spx":[[60,70,29.0,103,-0.357],[70,80,41.6,51,0.035],[80,90,41.6,40,0.035],[90,101,41.7,45,0.076]]},"span":{"gold":"Aug 2023 \u2013 Dec 2026","btc":"Dec 2022 \u2013 Dec 2026","spx":"Dec 2025 \u2013 Dec 2026"},"v3":{"btc":[44.5,128,0.341,"Jul 2021 \u2013 Dec 2026"],"gold":[47.7,88,0.44,"Aug 2023 \u2013 Dec 2026"]}};
  function winChance(brain, market, score) {
    const rows = CAL[brain] && CAL[brain][market];
    if (!rows || !fin(score)) return null;
    for (const [lo, hi, p, n, avgR] of rows) if (score >= lo && score < hi) return { p, n, avgR, lo, hi: Math.min(hi - 1, 100), span: CAL.span[market] };
    return null;
  }
  const trackV3 = (market) => { const v = CAL.v3[market]; return v ? { p: v[0], n: v[1], avgR: v[2], span: v[3] } : null; };

  // ───── Following one trade candle by candle (the History tab's replay) ─────
  // Same order as the backtests: stop first (conservative), then target, then the stop ladder, then the time limit.
  function newTrade(o) {
    const { d, e, risk, tpR, fee } = o;
    return { d, e, risk, sl: e - d * risk, sl0: e - d * risk, tp: e + d * risk * tpR, best: e, n: 0, ladder: o.ladder || [], maxBars: o.maxBars || 0, fee };
  }
  function stepTrade(s, x) {                         // x = the next CLOSED 15m candle; returns null while the trade is open
    s.n++;
    const done = (px, why) => ({ px, why, t: x.t + 900, R: (px - s.e) * s.d / s.risk - 2 * (s.fee / 100) * s.e / s.risk });
    if (s.d === 1 ? x.l <= s.sl : x.h >= s.sl) return done(s.sl, s.sl === s.sl0 ? 'stop' : 'ladder stop');
    if (s.d === 1 ? x.h >= s.tp : x.l <= s.tp) return done(s.tp, 'target');
    s.best = s.d === 1 ? Math.max(s.best, x.h) : Math.min(s.best, x.l);
    const gain = (s.best - s.e) * s.d / s.risk;
    for (const [trig, lock] of s.ladder) if (gain >= trig) { const n = s.e + s.d * lock * s.risk; s.sl = s.d === 1 ? Math.max(s.sl, n) : Math.min(s.sl, n); }
    if (s.maxBars && s.n >= s.maxBars) return done(x.c, 'time');
    return null;
  }
  const QUICK_EXIT = { slMult: 3, tpR: 4, ladder: [[1.5, 0.5], [2.5, 1.5], [3.5, 2.5]], maxBars: 96 };   // tested Dec 2026

  // ───── Main analysis ─────
  function analyze(o) {
    // TP15 settings per market. BTC (tested Dec 2026 on 4 years): only confidence 80%+ with a 3R target made money
    // on unseen months and in every year; gold and S&P keep 60%+ and 2R.
    const TPC = o.market === 'btc' ? { minConf: 80, rr: 3 } : { minConf: 60, rr: 2 };
    const { c15: C, c60, c240, eur15, market, now } = o;
    const isGold = market === 'gold';
    const isIndex = market === 'spx';
    const kind = isGold ? 'gold' : isIndex ? 'index' : 'crypto';
    const mode = o.mode || 'Quick';
    const thr = mode === 'Strict' ? 75 : mode === 'Balanced' ? 55 : 40;     // Strict (75) is the tested setting
    const n = C.length;
    const forming = C[n - 1].t + 900 > now;
    const k = forming ? n - 2 : n - 1;           // last CLOSED candle
    const f = n - 1;                              // newest candle (forming or closed)

    // 50-day trend (tested Dec 2026 on gold and BTC, 2023–2026): BUY signals only above the 50-day average of daily closes,
    // SELL signals only below it. Gold 2026: profit factor 1.36 → 1.49; BTC 2026: 1.21 → 1.51. S&P is left as it was.
    const TREND_ON = market === 'gold' || market === 'btc';
    const big = trend50(C, o.c1d);
    const agree = (i, d) => !TREND_ON || big.side[i] === d;

    const close = C.map((x) => x.c), vol = C.map((x) => x.v || 0);
    const atr14 = atr(C, 14), atr10 = atr(C, 10);
    const e9 = ema(close, 9), e21 = ema(close, 21), r14 = rsi(close, 14), hist = macdHist(close);
    const adx14 = adx(C, 14), volSma = sma(vol, 20);

    // Daily VWAP (UTC day)
    const vwap = new Array(n).fill(N);
    let pv = 0, vv = 0, day = -1;
    for (let i = 0; i < n; i++) {
      const d = Math.floor(C[i].t / 86400);
      if (d !== day) { pv = 0; vv = 0; day = d; }
      pv += (C[i].h + C[i].l + C[i].c) / 3 * vol[i]; vv += vol[i];
      vwap[i] = vv > 0 ? pv / vv : N;
    }

    // Higher timeframes: value of the previous CLOSED 1H / 4H candle
    const h1c = c60.map((x) => x.c), h4c = c240.map((x) => x.c);
    const h1f = ema(h1c, 20), h1s = ema(h1c, 50), h4f = ema(h4c, 20), h4s = ema(h4c, 50);
    const st1 = supertrend(c60, 3, 10);
    const m60 = indexByTime(c60), m240 = indexByTime(c240);
    const prevIdx = (map, t, sec) => { const j = map.get(t - (t % sec)); return j === undefined ? -1 : j - 1; };

    // Dollar proxy for gold: EUR/USD up = dollar down = good for gold
    let eurChg = new Array(n).fill(0);
    if (isGold && eur15 && eur15.length) {
      const me = indexByTime(eur15);
      eurChg = C.map((x) => { const j = me.get(x.t); if (j === undefined || j < 4) return 0; return (eur15[j].c - eur15[j - 4].c) / eur15[j - 4].c * 100; });
    }

    // Per-candle factor votes (lite mode only scores the recent candles an alert needs)
    const F = [];
    const fStart = o.lite ? Math.max(0, n - 170) : 0;
    for (let i = 0; i < fStart; i++) F.push(null);
    for (let i = fStart; i < n; i++) {
      const t = C[i].t, x = C[i];
      const j1 = prevIdx(m60, t, 3600), j4 = prevIdx(m240, t, 14400);
      const vH1 = j1 >= 0 ? emaTrend(h1f[j1], h1s[j1], h1c[j1]) : 0;
      const vH4 = j4 >= 0 ? emaTrend(h4f[j4], h4s[j4], h4c[j4]) : 0;
      const stDir = j1 >= 0 ? st1.dir[j1] : N;
      const stUp = stDir < 0, stDn = stDir > 0;
      const vFlow = (e9[i] > e21[i] ? 0.5 : -0.5) + (x.c > e9[i] ? 0.5 : -0.5);
      const vRsi = clamp((r14[i] - 50) / 15);
      const hs = hist[i], hp = i > 0 ? hist[i - 1] : N;
      const vMacd = hs > 0 ? (hs > hp ? 1 : 0.3) : hs < 0 ? (hs < hp ? -1 : -0.3) : 0;
      const vVwap = fin(vwap[i]) && atr14[i] > 0 ? clamp((x.c - vwap[i]) / (0.5 * atr14[i])) : 0;
      const rng = x.h - x.l, bodyR = rng > 0 ? Math.abs(x.c - x.o) / rng : 0;
      const pH = i > 0 ? C[i - 1].h : N, pL = i > 0 ? C[i - 1].l : N;
      const vCdlQ = x.c > x.o ? (bodyR >= 0.5 ? (x.c > pH ? 1 : 0.6) : 0.2) : x.c < x.o ? (bodyR >= 0.5 ? (x.c < pL ? -1 : -0.6) : -0.2) : 0;
      const vCdlT = x.c > x.o ? (bodyR >= 0.5 ? 1 : 0.3) : x.c < x.o ? (bodyR >= 0.5 ? -1 : -0.3) : 0;
      const vDxy = isGold ? clamp(eurChg[i] / 0.06) : 0;
      const ss = session(t, kind);
      const vr = volSma[i] > 0 ? vol[i] / volSma[i] : N;
      const adxM = adx14[i] < 15 ? 0.75 : adx14[i] < 25 ? 0.9 : 1.0;
      const volM = !fin(vr) ? 1 : vr >= 1.3 ? 1.1 : vr < 0.6 ? 0.9 : 1.0;
      const q = adxM * volM * ss.mult;

      // Quick score (weights: trend 20, EMA 15, RSI 12, MACD 12, VWAP 10, candle 11, dollar 10 on gold)
      const vHTF = 0.6 * vH1 + 0.4 * vH4;
      const qRaw = (20 * vHTF + 15 * vFlow + 12 * vRsi + 12 * vMacd + 10 * vVwap + 11 * vCdlQ + 10 * vDxy) / (isGold ? 90 : 80) * 100;
      const qConf = Math.min(100, Math.abs(qRaw) * q);
      const spike = rng > 3 * (fin(atr14[i - 1]) ? atr14[i - 1] : atr14[i]);
      const wkdBlock = ss.wkd;                       // weekends lost money in testing on every market
      const news = newsAt(t + 900);                  // candle closes inside a US news pause
      const buyOK = qRaw > 0 && qConf >= thr && x.c > x.o && r14[i] < 78 && !spike && !wkdBlock && !news;
      const sellOK = qRaw < 0 && qConf >= thr && x.c < x.o && r14[i] > 22 && !spike && !wkdBlock && !news;

      // Trend Pulse 15 confidence (weights: 1H ST 15, 4H 10, EMA 12, RSI 10, MACD 10, VWAP 8, breakout 10, candle 10, dollar 8 on gold)
      const lo = Math.max(0, i - 10);
      let hh = -Infinity, ll = Infinity;
      for (let z = lo; z < i; z++) { hh = Math.max(hh, C[z].h); ll = Math.min(ll, C[z].l); }
      if (i < 10) { hh = N; ll = N; }
      const a10 = atr10[i];
      const brkUp = x.c > hh && a10 > 0 ? Math.min(1, (x.c - hh) / (0.5 * a10)) : 0;
      const brkDn = x.c < ll && a10 > 0 ? Math.min(1, (ll - x.c) / (0.5 * a10)) : 0;
      const vST = stUp ? 1 : stDn ? -1 : 0;
      const tRaw = (15 * vST + 10 * vH4 + 12 * vFlow + 10 * vRsi + 10 * vMacd + 8 * vVwap + 10 * (brkUp - brkDn) + 10 * vCdlT + 8 * vDxy) / (isGold ? 93 : 85) * 100;
      const confUp = Math.min(100, Math.max(0, tRaw * q)), confDn = Math.min(100, Math.max(0, -tRaw * q));

      F.push({ t, vH1, vH4, vHTF, vFlow, vRsi, vMacd, vVwap, vCdl: vCdlQ, vDxy, eurChg: eurChg[i], rsi: r14[i], hist: hs, e9: e9[i], e21: e21[i],
        vwap: vwap[i], adx: adx14[i], volR: vr, sess: ss, qRaw, qConf, spike, wkdBlock, news, buyOK, sellOK,
        stUp, stDn, hh, ll, atr10: a10, atr14: atr14[i], confUp, confDn,
        longCond: stUp && x.c > hh, shortCond: stDn && x.c < ll, big: TREND_ON ? big.side[i] : null,
        // tested filters (Dec 2026 research): only confidence 60%+, no weekends, no US news pause, with the 50-day trend
        tpLong: stUp && x.c > hh && confUp >= TPC.minConf && !ss.wkd && !news && agree(i, 1),
        tpShort: stDn && x.c < ll && confDn >= TPC.minConf && !ss.wkd && !news && agree(i, -1) });
    }

    return { C, F, k, f, forming, thr, mode, isGold, ema21: e21, quick: quickVerdict(), tp15: tp15Sim(), quickHist: o.lite ? [] : quickHistory(),
      trend: { on: TREND_ON, side: TREND_ON ? big.side[f] : 0, avg: big.val[f], ok: big.ok }, brk: o.noBrk ? null : breakoutBrains(o, { C, atr14, big }),
      news: { now: newsAt(now), next: nextNews(now), calEnd: newsCalEnd } };

    // ───── Quick scanner: verdict on the last closed candle ─────
    function quickVerdict() {
      const v = F[k], x = C[k];
      const d0 = v.buyOK ? 1 : v.sellOK ? -1 : 0;
      const d = d0 && agree(k, d0) ? d0 : 0;
      const lean = v.qRaw >= 0 ? 'BUY' : 'SELL';
      let reason;
      if (d !== 0) reason = 'Confirmed on the last closed candle';
      else if (d0 !== 0) reason = big.side[k] === 0 ? `${d0 === 1 ? 'BUY' : 'SELL'} skipped · no 50-day trend data yet`
        : `${d0 === 1 ? 'BUY' : 'SELL'} skipped · against the 50-day trend (${big.side[k] === 1 ? 'up: only BUYs count' : 'down: only SELLs count'})`;
      else if (v.news) reason = `News pause · ${v.news.name} · no new signals 1 h before to 1 h after`;
      else if (v.spike) reason = 'Spike candle · sit this one out';
      else if (v.wkdBlock) reason = isGold ? 'Weekend · the gold market is closed' : 'Weekend · the US stock market is closed';
      else if (v.qConf < thr) reason = `Leaning ${lean} · score ${Math.round(v.qConf)}, needs ${thr}`;
      else if ((v.qRaw > 0 && v.rsi >= 78) || (v.qRaw < 0 && v.rsi <= 22)) reason = 'Too stretched · don’t chase';
      else reason = 'Candle didn’t confirm';
      // tested (Dec 2026): stop 3 ATR, target 4R, stop ladder like TP 4H, close after 24 h
      const a = v.atr14, slMult = 3, tpR = 4, ladder = [[1.5, 0.5], [2.5, 1.5], [3.5, 2.5]];
      // How long the same verdict has held: count back over closed candles with the same answer
      const dirAt = (i) => { if (!F[i]) return null; const r = F[i].buyOK ? 1 : F[i].sellOK ? -1 : 0; return r && agree(i, r) ? r : 0; };
      let s = k;
      while (s - 1 >= 0 && dirAt(s - 1) === d) s--;
      return {
        wc: winChance('quick', market, v.qConf), streakN: k - s + 1, streakSince: C[s].t + 900, streakAtLeast: s === 0 || F[s - 1] === null,
        d, conf: v.qConf, grade: grade(v.qConf), lean, reason, thr, news: v.news,
        ref: x.c, atr: a,
        edge: d ? x.c + d * 0.25 * a : N, bail: d ? x.c - d * 0.5 * a : N,
        tp: d ? x.c + d * slMult * a * tpR : N, sl: d ? x.c - d * slMult * a : N,
        tpPct: slMult * a * tpR / x.c * 100, slPct: slMult * a / x.c * 100,
        candleEnd: C[k].t + 1800, holdH: 24, f: v,
        steps: d ? ladder.map(([tr, lk]) => ({ trig: tr, lock: lk, trigP: x.c + d * tr * slMult * a, lockP: x.c + d * lk * slMult * a })) : [],
      };
    }

    // ───── Quick history: the first candle of every BUY/SELL run, followed with the tested exits ─────
    function quickHistory() {
      const out = [], fee = isGold ? 0.02 : 0.04, dirAt = (i) => (F[i] ? (F[i].buyOK ? 1 : F[i].sellOK ? -1 : 0) : 0);
      for (let i = Math.max(60, fStart); i <= k; i++) {
        const d = dirAt(i);
        if (!d || dirAt(i - 1) === d || !agree(i, d)) continue;        // first candle of a run, and with the 50-day trend
        let run = 1; while (i + run <= k && dirAt(i + run) === d) run++;
        const st = newTrade({ d, e: C[i].c, risk: QUICK_EXIT.slMult * F[i].atr14, tpR: QUICK_EXIT.tpR, ladder: QUICK_EXIT.ladder, maxBars: QUICK_EXIT.maxBars, fee });
        let res = null;
        for (let j = i + 1; j <= k && !res; j++) res = stepTrade(st, C[j]);
        out.push({ t: C[i].t + 900, i, dir: d, e: C[i].c, sl: st.sl0, tp: st.tp, conf: F[i].qConf, run, res });
      }
      return out;
    }

    // ───── Trend Pulse 15: replay the indicator's one-trade-at-a-time logic ─────
    function tp15Sim() {
      const slMult = 3, rr = TPC.rr, latePct = 50, maxBars = 4;   // tested: gold/S&P target 2R, BTC 3R
      const fee = isGold ? 0.02 : 0.04;
      let tDir = 0, tE = N, tSL = N, tTP = N, tBar = -1, tTime = 0, tConf = N, zoneOn = false, missReason = '';
      let since = C[Math.max(60, fStart)].t, sinceApprox = false, sinceAtLeast = true;   // when the current state began
      let wins = 0, losses = 0, hiW = 0, hiL = 0, loW = 0, loL = 0, sigs = 0, netPct = 0, last = null;
      const marks = [], hist = [];
      const start = Math.max(60, fStart);
      for (let i = start; i <= f; i++) {
        const x = C[i], v = F[i], closed = i <= k;
        let tpHit = false, slHit = false;
        if (tDir !== 0 && i > tBar) {
          slHit = tDir === 1 ? x.l <= tSL : x.h >= tSL;
          tpHit = !slHit && (tDir === 1 ? x.h >= tTP : x.l <= tTP);
          if (slHit || tpHit) {
            const pct = (tpHit ? Math.abs(tTP - tE) : -Math.abs(tE - tSL)) / tE * 100 - 2 * fee;
            const hi = tConf >= 60;
            if (tpHit) { wins++; hi ? hiW++ : loW++; } else { losses++; hi ? hiL++ : loL++; }
            netPct += pct;
            last = { win: tpHit, pct, t: x.t };
            marks.push({ i, type: tpHit ? 'tp' : 'sl', dir: tDir, pct });
            if (hist.length) hist[hist.length - 1].res = { px: tpHit ? tTP : tSL, why: tpHit ? 'target' : 'stop', t: x.t + 900, R: pct / (Math.abs(tE - tSL) / tE * 100), pct };
            tDir = 0;
            since = x.t; sinceApprox = true; sinceAtLeast = false;          // hit somewhere inside this candle
          }
        }
        const buySig = closed && tDir === 0 && v.tpLong;
        const sellSig = closed && tDir === 0 && v.tpShort && !buySig;
        if (zoneOn) {
          const late = tE + (tTP - tE) * latePct / 100;
          const tooLate = tDir === 1 ? x.h >= late : tDir === -1 ? x.l <= late : false;
          const expired = i - tBar > maxBars;
          if (slHit || tpHit || tooLate || expired || tDir === 0) {
            missReason = tooLate ? 'price already ran toward TP' : expired ? 'entry window ended' : '';
            zoneOn = false;
            if (tDir !== 0) {                                                 // trade still running → MISSED starts now
              if (expired && !tooLate) { since = tTime + (maxBars + 1) * 900; sinceApprox = false; }
              else { since = x.t; sinceApprox = true; }
              sinceAtLeast = false;
            }
          }
        }
        if (buySig || sellSig) {
          tDir = buySig ? 1 : -1; tE = x.c;
          tSL = x.c - tDir * slMult * v.atr10; tTP = x.c + tDir * slMult * v.atr10 * rr;
          tBar = i; tTime = x.t; tConf = buySig ? v.confUp : v.confDn; missReason = ''; zoneOn = true; sigs++;
          since = x.t + 900; sinceApprox = false; sinceAtLeast = false;      // signal confirmed when its candle closed
          marks.push({ i, type: 'sig', dir: tDir, conf: tConf });
          hist.push({ t: x.t + 900, i, dir: tDir, e: tE, sl: tSL, tp: tTP, conf: tConf, res: null });
        }
      }
      const vf = F[f];
      const state = zoneOn ? 'enter' : tDir !== 0 ? 'missed' : 'waiting';
      const lean = vf.stUp ? vf.confUp : vf.stDn ? vf.confDn : 0;
      const daysCovered = (C[f].t - C[start].t) / 86400;
      return {
        state, dir: tDir, entry: tE, sl: tSL, tp: tTP, conf: tConf, grade: fin(tConf) ? grade(tConf) : '–',
        late: tE + (tTP - tE) * latePct / 100, missReason, windowEnd: tTime + (maxBars + 1) * 900,
        tpPct: Math.abs(tTP - tE) / tE * 100, slPct: Math.abs(tE - tSL) / tE * 100,
        trendUp: vf.stUp, trendDn: vf.stDn, trigHigh: vf.hh, trigLow: vf.ll, lean,
        wins, losses, hiW, hiL, loW, loL, sigs, netPct, last, marks, hist, days: daysCovered, fee, h4: vf.vH4,
        wcTrade: winChance('tp15', market, tConf), wcLean: winChance('tp15', market, lean),
        since, sinceApprox, sinceAtLeast, big: TREND_ON ? big.side[f] : null,
      };
    }

  }

  // ───── Breakout brains (tested Dec 2026 on Kraken gold and BTC 2023–2026, with the 50-day trend) ─────
  // Day breakout (Larry Williams): the day's first 15m close beyond today's open ± 30% of yesterday's range,
  // stop half of yesterday's range, out at midnight UTC. 2-day breakout (Turtles): a close beyond the last
  // 2 days' high/low. Both: Monday–Friday (UTC), no US news pause, one trade at a time.
  function breakoutBrains(o, pre) {
    const market = o.market, isGold = market === 'gold', now = o.now;
    if (!(market === 'gold' || market === 'btc')) return null;
    const C = pre ? pre.C : o.c15, n = C.length, k = C[n - 1].t + 900 > now ? n - 2 : n - 1, f = n - 1;
    const atr14 = pre ? pre.atr14 : atr(C, 14), big = pre ? pre.big : trend50(C, o.c1d);
    const cfg = BRK[market], fee = (isGold ? 0.02 : 0.04) / 100, nowDay = Math.floor(now / 86400);
    const wk = (i) => { const w = new Date(C[i].t * 1000).getUTCDay(); return w >= 1 && w <= 5; };
    const okAt = (i, d) => d !== 0 && wk(i) && !newsAt(C[i].t + 900) && big.side[i] === d;
    function sim(sig, stopd, tpR, maxBars, exitL, exitS, flat, start) {   // same order as the backtest: stop, target, exits
      const out = []; let busyTo = -1;
      for (let i = start; i <= k; i++) {
        const d = sig[i];
        if (!d || i <= busyTo || !(stopd[i] > 0)) continue;
        const e = C[i].c, risk = stopd[i], sl = e - d * risk, tp = tpR > 0 ? e + d * tpR * risk : N;
        let res = null, j = i + 1;
        for (; j <= k; j++) {
          const x = C[j]; let px = N, why = '';
          if (d === 1 ? x.l <= sl : x.h >= sl) { px = sl; why = 'stop'; }
          else if (tpR > 0 && (d === 1 ? x.h >= tp : x.l <= tp)) { px = tp; why = 'target'; }
          else if (exitL && (d === 1 ? exitL[j] : exitS[j])) { px = x.c; why = 'trend turned'; }
          else if (flat && flat[j]) { px = x.c; why = 'day end'; }
          else if (j - i >= maxBars) { px = x.c; why = 'time'; }
          if (why) { res = { px, why, t: x.t + 900, R: (px - e) * d / risk - 2 * fee * e / risk }; break; }
        }
        busyTo = res ? j : k;
        out.push({ i, t: C[i].t + 900, T: C[i].t, dir: d, e, sl, tp, risk, res, end: res ? res.t : NaN, maxBars });
      }
      return out;
    }
    const openOf = (tr) => { const x = tr[tr.length - 1]; return x && !x.res ? x : null; };
    const pause = newsAt(now), weekendNow = (() => { const w = new Date(now * 1000).getUTCDay(); return w === 0 || w === 6; })();

    // Day breakout
    const dop = new Array(n).fill(N), prng = new Array(n).fill(N);
    { let dd = null, nd = -1, op = N, ch = -Infinity, cl = Infinity, ph = N, pl = N;
      for (let i = 0; i < n; i++) {
        const dy = Math.floor(C[i].t / 86400);
        if (dy !== dd) { if (dd !== null) { ph = ch; pl = cl; } dd = dy; nd++; op = C[i].o; ch = -Infinity; cl = Infinity; }
        ch = Math.max(ch, C[i].h); cl = Math.min(cl, C[i].l); dop[i] = op; prng[i] = nd >= 2 ? ph - pl : N;   // day 1 of the window may be partial
      } }
    const day = { on: !!cfg.day, rec: REC[market].day };
    if (cfg.day) {
      const sig = new Array(n).fill(0), seen = new Set();
      for (let i = 0; i <= k; i++) {
        if (!fin(prng[i])) continue;
        const raw = C[i].c > dop[i] + 0.3 * prng[i] ? 1 : C[i].c < dop[i] - 0.3 * prng[i] ? -1 : 0;
        if (!okAt(i, raw)) continue;
        const dy = Math.floor(C[i].t / 86400); if (seen.has(dy)) continue;
        seen.add(dy); sig[i] = raw;
      }
      day.trades = sim(sig, prng.map((r) => 0.5 * r), 0, 1e9, null, null, C.map((x) => x.t % 86400 === 85500), 0);
      day.open = openOf(day.trades);
      day.today = day.trades.find((x) => Math.floor(x.T / 86400) === nowDay) || null;
      const ti = Math.floor(C[f].t / 86400) === nowDay ? f : -1;
      day.up = ti >= 0 ? dop[ti] + 0.3 * prng[ti] : N; day.dn = ti >= 0 ? dop[ti] - 0.3 * prng[ti] : N; day.open0 = ti >= 0 ? dop[ti] : N;
      day.stopDist = ti >= 0 ? 0.5 * prng[ti] : N; day.ends = (nowDay + 1) * 86400;
      day.state = day.open ? 'open' : day.today ? 'done' : weekendNow ? 'weekend' : !big.ok ? 'nodata' : !fin(day.up) ? 'warming' : pause ? 'news' : 'waiting';
      day.newSig = day.trades.find((x) => x.i === k) || null;
    }

    // 2-day breakout
    const W = 192, { hi, lo } = priorHiLo(C, W);
    const sig2 = new Array(n).fill(0);
    for (let i = W; i <= k; i++) { const raw = C[i].c > hi[i] ? 1 : C[i].c < lo[i] ? -1 : 0; if (okAt(i, raw)) sig2[i] = raw; }
    const c2 = cfg.two;
    let exL = null, exS = null;
    if (c2.exit96) {                                   // BTC: ride it until price closes past the last day's opposite extreme
      const d1 = priorHiLo(C, 96);
      exL = C.map((x, j) => fin(d1.lo[j]) && x.c < d1.lo[j]); exS = C.map((x, j) => fin(d1.hi[j]) && x.c > d1.hi[j]);
    }
    const two = { on: true, rec: REC[market].two, stopMult: c2.stop, tpR: c2.tpR, exit96: !!c2.exit96 };
    two.trades = sim(sig2, atr14.map((a) => c2.stop * a), c2.tpR, 768, exL, exS, null, W);
    two.open = openOf(two.trades);
    { let a = -Infinity, b = Infinity; for (let z = Math.max(0, k - W + 1); z <= k; z++) { a = Math.max(a, C[z].h); b = Math.min(b, C[z].l); } two.up = a; two.dn = b; }
    if (two.open && c2.exit96) { let a = -Infinity, b = Infinity; for (let z = Math.max(0, k - 95); z <= k; z++) { a = Math.max(a, C[z].h); b = Math.min(b, C[z].l); } two.exitLvl = two.open.dir === 1 ? b : a; }
    two.atr = atr14[k];
    two.state = two.open ? 'open' : weekendNow ? 'weekend' : !big.ok ? 'nodata' : pause ? 'news' : 'waiting';
    two.newSig = two.trades.find((x) => x.i === k) || null;
    return { day, two, side: big.side[f], avg: big.val[f] };
  }

  // Highest high / lowest low of the W candles BEFORE each candle (monotonic queues: fast enough for the watcher)
  function priorHiLo(C, W) {
    const n = C.length, hi = new Array(n).fill(N), lo = new Array(n).fill(N), qh = [], ql = [];
    let hh = 0, hl = 0;
    for (let i = 0; i < n; i++) {
      if (i >= W) {
        while (qh[hh] < i - W) hh++;
        while (ql[hl] < i - W) hl++;
        hi[i] = C[qh[hh]].h; lo[i] = C[ql[hl]].l;
      }
      while (qh.length > hh && C[qh[qh.length - 1]].h <= C[i].h) qh.pop();
      qh.push(i);
      while (ql.length > hl && C[ql[ql.length - 1]].l >= C[i].l) ql.pop();
      ql.push(i);
    }
    return { hi, lo };
  }
  // 50-day average of COMPLETED daily closes, compared with each 15m close: 1 above, −1 below, 0 = not enough days
  function trend50(C, D) {
    const n = C.length, side = new Array(n).fill(0), val = new Array(n).fill(N);
    if (!D || !D.length) return { side, val, ok: false };
    const e = ema(D.map((x) => x.c), 50);
    let p = 0;
    for (let i = 0; i < n; i++) {
      const day0 = C[i].t - (C[i].t % 86400);
      while (p < D.length && D[p].t < day0) p++;
      const v = p > 0 ? e[p - 1] : N;
      val[i] = v; side[i] = fin(v) ? (C[i].c > v ? 1 : C[i].c < v ? -1 : 0) : 0;
    }
    return { side, val, ok: fin(val[n - 1]) };
  }
  const BRK = { gold: { day: true, two: { stop: 5, tpR: 3 } }, btc: { day: false, two: { stop: 3, tpR: 0, exit96: true } } };
  // Tested record with the 50-day trend, after fees (Kraken gold Aug 2023 – Dec 2026, BTC Dec 2022 – Dec 2026). pf = 2023-24 / 2025 / 2026
  const REC = {
    gold: { day: { n: 557, win: 46.1, avgR: 0.324, tot: 180.3, pf: [1.25, 2.41, 1.71], perDay: 0.64 }, two: { n: 280, win: 38.6, avgR: 0.395, tot: 110.5, pf: [1.14, 2.05, 1.75], perDay: 0.32 } },
    btc: { day: { n: 661, win: 41.5, avgR: 0.093, tot: 61.2, pf: [1.34, 1.05, 1.08], perDay: 0.63 }, two: { n: 380, win: 25.0, avgR: 0.554, tot: 210.7, pf: [1.81, 1.19, 2.24], perDay: 0.36 } },
  };

  // ───── Trend Pulse v3.1: 4H signals, daily trend filter, 3-step stop ladder ─────
  // Entries exactly as the TradingView v3. Changes (tested on 5.4 years of Kraken BTC and 3.3 years of gold):
  // target 5R instead of 2R, and the stop steps up: at +1.5R → lock +0.5R, at +2.5R → +1.5R, at +3.5R → +2.5R.
  const V3 = { slMult: 1.5, rr: 5, adxMin: 25, steps: [[1.5, 0.5], [2.5, 1.5], [3.5, 2.5]], lateR: 1, windowSec: 4 * 3600 };
  function analyzeV3(o) {
    const { c15, c240, c1d, now } = o;
    const fee = o.market === 'gold' ? 0.02 : 0.04;
    const H = c240.filter((x) => x.t + 14400 <= now);                  // closed 4H candles only
    const D = c1d;
    const hc = H.map((x) => x.c);
    const st = supertrend(H, 3, 10), dd = supertrend(D, 3, 10);
    const fast = ema(hc, 21), slow = ema(hc, 55), base = ema(hc, 200), r = rsi(hc, 14), a = atr(H, 10), x = adx(H, 14);
    const dayDir = new Map(D.map((k, i) => [k.t, dd.dir[i]]));
    // Signals: one check per 4H close, with the same "one signal per trend move" state machine
    const sigs = []; let state = 0;
    for (let j = 0; j < H.length; j++) {
      const T = H[j].t + 14400, day = T - (T % 86400), hd = dayDir.get(day - 86400);
      const bull = st.dir[j] < 0, bear = st.dir[j] > 0, hUp = hd < 0, hDn = hd > 0, adxOk = x[j] > V3.adxMin;
      const cond = {
        trend: bull ? 1 : -1, ema: fast[j] > slow[j] ? 1 : -1, rsi: r[j] > 50 ? 1 : r[j] < 50 ? -1 : 0,
        base: H[j].c > base[j] ? 1 : H[j].c < base[j] ? -1 : 0, daily: hUp ? 1 : hDn ? -1 : 0, adx: x[j],
      };
      const ready = fin(base[j]) && fin(x[j]) && hd !== undefined;
      const lc = ready && bull && cond.ema === 1 && cond.rsi === 1 && cond.base === 1 && hUp && adxOk;
      const sc = ready && bear && cond.ema === -1 && cond.rsi === -1 && cond.base === -1 && hDn && adxOk;
      if ((state === 1 && bear) || (state === -1 && bull)) state = 0;
      let sig = 0;
      if (lc && state !== 1) { sig = 1; state = 1; } else if (sc && state !== -1) { sig = -1; state = -1; }
      sigs.push({ T, sig, dir4h: bull ? -1 : 1, close: H[j].c, atr: a[j], cond, j });
    }
    const sigAt = new Map(sigs.map((s) => [s.T, s]));
    // Price path: 4H candles before the 15m history starts, closed 15m candles after it
    const f0 = c15.length ? c15[0].t : Infinity;
    const path = H.filter((k) => k.t + 14400 <= f0).concat(c15.filter((k) => k.t + 900 <= now));
    const trades = [], events = []; let cur = null;
    for (const b of path) {
      const s = (b.t % 14400 === 0) ? sigAt.get(b.t) : undefined;
      if (s) {
        if (cur && s.dir4h !== (cur.d === 1 ? -1 : 1)) close(cur, b.o, 'flip', b.t);
        if (!cur && s.sig) {
          const d = s.sig, risk = V3.slMult * s.atr;
          cur = { d, e: s.close, risk, sl: s.close - d * risk, tp: s.close + d * risk * V3.rr, T: s.T, best: s.close, step: 0, open: true };
          events.push({ type: 'signal', t: s.T, d, e: cur.e, sl: cur.sl, tp: cur.tp });
        }
      }
      if (!cur) continue;
      const hitSL = cur.d === 1 ? b.l <= cur.sl : b.h >= cur.sl;
      const hitTP = cur.d === 1 ? b.h >= cur.tp : b.l <= cur.tp;
      if (hitSL) { close(cur, cur.sl, cur.step ? 'stop (locked profit)' : 'stop', b.t + (b.t >= f0 ? 900 : 14400)); continue; }
      if (hitTP) { close(cur, cur.tp, 'target', b.t + (b.t >= f0 ? 900 : 14400)); continue; }
      cur.best = cur.d === 1 ? Math.max(cur.best, b.h) : Math.min(cur.best, b.l);
      V3.steps.forEach(([trig, lock], k) => {
        if (k >= cur.step && (cur.best - cur.e) * cur.d >= trig * cur.risk) {
          cur.step = k + 1; cur.sl = cur.e + cur.d * lock * cur.risk;
          events.push({ type: 'step', t: b.t + (b.t >= f0 ? 900 : 14400), d: cur.d, step: k + 1, sl: cur.sl, lockR: lock });
        }
      });
    }
    function close(tr, px, why, t) {
      const R = (px - tr.e) * tr.d / tr.risk - (2 * fee / 100 * tr.e) / tr.risk;
      trades.push({ ...tr, exit: px, why, R, tEnd: t, open: false });
      events.push({ type: 'exit', t, d: tr.d, why, R, px, T: tr.T });
      cur = null;
    }
    // Where things stand right now
    const last = sigs[sigs.length - 1], live = c15.length ? c15[c15.length - 1].c : H[H.length - 1].c;
    let state2 = 'waiting', info = {};
    if (cur) {
      const age = now - cur.T, lateLvl = cur.e + cur.d * V3.lateR * cur.risk;
      const late = cur.d === 1 ? live >= lateLvl : live <= lateLvl;
      state2 = age < V3.windowSec && cur.step === 0 && !late ? 'enter' : 'manage';
      const nx = V3.steps[cur.step];
      info = { ...cur, late: lateLvl, windowEnd: cur.T + V3.windowSec, nowR: (live - cur.e) * cur.d / cur.risk,
        nextTrig: nx ? cur.e + cur.d * nx[0] * cur.risk : NaN, nextLock: nx ? cur.e + cur.d * nx[1] * cur.risk : NaN, nextLockR: nx ? nx[1] : NaN, nextTrigR: nx ? nx[0] : NaN };
    }
    const done = trades.filter((t) => t.T >= (path[0] ? path[0].t : 0));
    const wins = done.filter((t) => t.R > 0).length;
    return {
      state: state2, trade: info, cond: last ? last.cond : null, nextCheck: H.length ? H[H.length - 1].t + 2 * 14400 : NaN,
      lastClose4h: H.length ? H[H.length - 1].t + 14400 : NaN, trades: done, wins, losses: done.length - wins,
      totR: done.reduce((s, t) => s + t.R, 0), days: path.length ? (now - path[0].t) / 86400 : 0, events, fee,
      H, emaFast: fast, sigs, rules: V3, track: trackV3(o.market),
    };
  }

  const api = { analyze, analyzeV3, breakouts: (o) => breakoutBrains(o, null), winChance, newTrade, stepTrade, QUICK_EXIT, newsAt, nextNews, newsCalEnd, ema, rma, sma, rsi, atr, adx, supertrend, macdHist, session };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TPEngine = api;
})(typeof self !== 'undefined' ? self : this);

// ═══════════════ TrendPulse watcher (Cloudflare Worker) ═══════════════
// Checks Kraken a few minutes after every 15m candle closes (needs one Cron Trigger "* * * * *"; minute 1 = gold,
// 2 = BTC, 3 = gold breakouts, 4 = S&P 500, 5 = Trend Pulse 4H gold, 6 = Trend Pulse 4H BTC, 7 = BTC breakouts,
// repeating every 15 minutes) and sends alerts: new BUY/SELL signals, TP 4H "move your stop"
// steps and exits, and a heads-up before US news. Alerts go to:
//   • your phones as notifications from the TrendPulse app (needs a KV namespace bound as TP; the app signs up), and/or
//   • Telegram (optional: secrets BOT_TOKEN and CHAT_ID).
// Optional variables (Settings → Variables and Secrets):
//   QUICK_MIN  lowest Quick score that alerts, default 75. Use 101 to turn Quick alerts off.
//   MARKETS    Telegram only: default "gold,btc". All three: "gold,btc,spx". Phones pick their markets in the app.
//   RISK_USD   $ you risk per trade, used for the size in each alert. Default 20.
//   NEWS_ALERTS "off" stops the heads-up before US news (CPI, jobs report, Fed).
// New 15m signals pause from 1 h before to 1 h after US news (tested: it never hurt); TP 4H keeps running.
// Gold and BTC 15m signals (Quick, TP15, Day breakout, 2-day breakout) only count with the 50-day trend (tested Dec 2026).
// Prices: Kraken futures candles (gold = the real XAU/USD contract, the index price Kraken Prop uses). If Kraken
// futures can't be reached, it falls back to Kraken spot (PAXG for gold). It also passes those futures candles to
// the app at /k/... (browsers aren't allowed to read them from Kraken directly).

const TPE = globalThis.TPEngine;
const APP_URL = 'https://trendpulse15.github.io/trendpusle-scanner/';
const MARKET = {
  gold: { pair: 'PAXGUSD', fut: 'PF_XAUUSD', label: 'GOLD', dp: 2, index: 'PF_XAUUSD', min: '1', edge: true, unit: 'oz', qdp: 3, fee: 0.02 },
  btc: { pair: 'XBTUSD', fut: 'PF_XBTUSD', label: 'BTC', dp: 1, min: '2', unit: 'BTC', qdp: 4, fee: 0.04 },
  spx: { pair: 'SPYxUSD', ac: 'tokenized_asset', fut: 'PF_SPYXUSD', label: 'S&P 500 (SPYx)', dp: 2, min: '4', unit: 'SPYx', qdp: 2, fee: 0.04 },
};

// Kraken addresses. Every Kraken call goes through kjson(), which turns a non-JSON or error reply into a clear error
// instead of a crash (Dec 2026: Kraken answered this watcher with "error code: 526" pages and every run died).
const FUT_HOST = 'https://futures.kraken.com', SPOT_HOST = 'https://api.kraken.com';
const KH = { Accept: 'application/json', 'User-Agent': 'TrendPulse-watcher/1.1 (+https://trendpulse15.github.io/trendpusle-scanner/)' };
async function kjson(url) {
  const r = await fetch(url, { headers: KH });
  const t = await r.text();
  if (!r.ok) throw new Error(`Kraken ${r.status} from ${new URL(url).host}: ${t.slice(0, 60).replace(/\s+/g, ' ')}`);
  try { return JSON.parse(t); } catch (e) { throw new Error(`Kraken sent no data from ${new URL(url).host}: ${t.slice(0, 60).replace(/\s+/g, ' ')}`); }
}
// Dec 2026: from Cloudflare, Kraken refuses every futures request and every spot request with a start time
// ("error code: 526"), but answers "the latest candles" (no start time) from its cache, fresh to the minute.
// So the watcher asks for the latest 720 candles and keeps the newest `bars` of them.
async function ohlc(pair, iv, bars, ac) {
  const j = await kjson(`${SPOT_HOST}/0/public/OHLC?pair=${pair}&interval=${iv}${ac ? '&asset_class=' + ac : ''}`);
  if (j.error && j.error.length) throw new Error('Kraken: ' + j.error.join(', '));
  const key = Object.keys(j.result).find((k) => k !== 'last');
  const c = j.result[key].map((a) => ({ t: a[0], o: +a[1], h: +a[2], l: +a[3], c: +a[4], v: +a[6] }));
  if (!c.length || Date.now() / 1000 - c[c.length - 1].t > 3 * iv * 60 + 600) throw new Error(`Kraken ${pair} ${iv}m candles are out of date`);
  return c.slice(-bars);
}

// Kraken futures candles. tick 'spot' = the index price, 'trade' = the contract's own trades (used for volume).
const RES = { 15: '15m', 60: '1h', 240: '4h', 1440: '1d' };
async function futOhlc(sym, iv, bars, tick) {
  const from = Math.floor(Date.now() / 1000) - bars * iv * 60;
  const j = await kjson(`${FUT_HOST}/api/charts/v1/${tick || 'spot'}/${sym}/${RES[iv]}?from=${from}`);
  if (!j.candles || !j.candles.length) throw new Error('Kraken futures sent no candles');
  return j.candles.map((x) => ({ t: x.time / 1000, o: +x.open, h: +x.high, l: +x.low, c: +x.close, v: +x.volume || 0 }));
}
// list = [[interval, bars, wantVolume? (true, or how many of the newest bars need volume)], ...] → { src: 'futures' | 'spot', c: [candles per interval] }
let futDownUntil = 0;                                   // futures refused: don't ask again for 6 h (saves time on every run)
async function getCandles(market, list) {
  const m = MARKET[market];
  try {
    if (Date.now() < futDownUntil) throw new Error('futures skipped (refused earlier)');
    const jobs = list.map(([iv, bars]) => futOhlc(m.fut, iv, bars));
    const vi = list.findIndex((x) => x[2]);
    const tr = vi >= 0 ? futOhlc(m.fut, list[vi][0], typeof list[vi][2] === 'number' ? list[vi][2] : list[vi][1], 'trade').catch(() => []) : null;
    const c = await Promise.all(jobs);
    if (tr) { const vol = new Map((await tr).map((x) => [x.t, x.v])); for (const x of c[vi]) x.v = vol.get(x.t) || 0; }
    return { src: 'futures', c };
  } catch (e) {
    if (/Kraken (5\d\d|4\d\d)/.test(e.message)) futDownUntil = Date.now() + 6 * 3600e3;
    try { return { src: 'spot', c: await Promise.all(list.map(([iv, bars]) => ohlc(m.pair, iv, bars, m.ac))) }; }
    catch (e2) { throw new Error(`no prices for ${market}: futures said "${e.message}", spot said "${e2.message}"`); }
  }
}

// 1,234.56 — same as toLocaleString('en-US'), without the slow first call of the built-in formatter (CPU limit)
function money(x, dp) {
  if (!Number.isFinite(x)) return '–';
  const [i, f] = Math.abs(x).toFixed(dp).split('.');
  return (x < 0 && +x.toFixed(dp) !== 0 ? '-' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f ? '.' + f : '');
}

// When Kraken's gold index can't be read, gold prices in alerts are PAXG (the gold token): say so, the % distances still hold.
function spotNote(msgs, market, src, scale) {
  if (market !== 'gold' || src !== 'spot' || scale !== 1) return msgs;
  return msgs.map((t) => t + '\n<i>Prices are Kraken PAXG (≈ gold). On Kraken gold, use the % distances.</i>');
}

async function indexPrice(product) {
  if (Date.now() < futDownUntil) return NaN;
  try {
    const j = await kjson(`${FUT_HOST}/derivatives/api/v3/tickers/${product}`);
    const p = +(j.ticker.indexPrice || j.ticker.markPrice || j.ticker.last);
    return p > 0 ? p : NaN;
  } catch (e) { if (/Kraken (5\d\d|4\d\d)/.test(e.message)) futDownUntil = Date.now() + 6 * 3600e3; return NaN; }
}

async function tg(env, chatId, text) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [[{ text: 'Open TrendPulse', url: APP_URL }]] },
    }),
  });
  return r.ok;
}

// Scan one market. force = report even if the signal candle isn't brand new (used by /test).
async function check(market, env, force) {
  const m = MARKET[market];
  const eurP = market === 'gold' ? ohlc('EURUSD', 15, 300).catch(() => []) : Promise.resolve([]);
  const trendOn = market === 'gold' || market === 'btc';           // daily candles for the 50-day trend
  const { src, c: [c15, c60, c240, c1d] } = await getCandles(market, [[15, 300, true], [60, 300], [240, 300], ...(trendOn ? [[1440, 300]] : [])]);
  const eur15 = await eurP;
  const now = Math.floor(Date.now() / 1000);
  const r = TPE.analyze({ c15, c60, c240, c1d: c1d || [], eur15, market, now, mode: 'Quick', lite: true, noBrk: true });   // breakouts run at their own minute
  let scale = 1;
  if (src === 'spot' && m.index) { const p = await indexPrice(m.index); if (p > 0) scale = p / r.C[r.f].c; }
  const fmt = (x) => money(x * scale, m.dp);
  const fresh = now - (r.C[r.k].t + 900) < 600;          // the candle that just closed
  const msgs = [];
  const tag = m.edge ? '' : '\n<i>Practice only: no tested edge on this market at 15m.</i>';
  const tpTag = m.edge || market === 'btc' ? '' : tag;               // BTC TP15 with the 50-day trend: profit factor 1.28 / 1.22 / 1.40

  // Trend Pulse 15: a new breakout signal on the candle that just closed
  const t = r.tp15;
  const sig = t.marks.find((x) => x.type === 'sig' && x.i === r.k);
  if (sig && (fresh || force)) {
    const buy = sig.dir === 1;
    const wc = t.wcTrade, wcl = wc ? `Win chance <b>${wc.p.toFixed(0)}%</b> · ${wc.n} past signals like this averaged ${wc.avgR >= 0 ? '+' : '−'}${Math.abs(wc.avgR).toFixed(2)}R\n` : '';
    msgs.push(`${buy ? '🟢 ▲' : '🔴 ▼'} <b>TP15 ${buy ? 'BUY' : 'SELL'} · ${m.label}</b>  score ${Math.round(t.conf)} (${t.grade})\n` + wcl +
      `Entry: <b>${fmt(t.entry)}</b>  · enter within 60 min\n` +
      `Take profit: ${fmt(t.tp)}  (+${t.tpPct.toFixed(2)}%)\n` +
      `Stop loss: ${fmt(t.sl)}  (−${t.slPct.toFixed(2)}%)\n` +
      `Too late past: ${fmt(t.late)}` + sizeLine(m, env, t.entry * scale, t.sl * scale) + tpTag);
  }

  // Quick scan: only strong (grade A by default) BUY/SELL on the candle that just closed
  const q = r.quick, minQ = +(env.QUICK_MIN || 75), pv = r.F[r.k - 1];
  const sameRun = pv && pv.qConf >= minQ && (q.d === 1 ? pv.buyOK : pv.sellOK);   // alert once per BUY/SELL run
  if (q.d && q.conf >= minQ && (force || (fresh && !sameRun))) {
    const buy = q.d === 1;
    const wc = q.wc, wcl = wc ? `Win chance <b>${wc.p.toFixed(0)}%</b> · ${wc.n} past signals like this averaged ${wc.avgR >= 0 ? '+' : '−'}${Math.abs(wc.avgR).toFixed(2)}R\n` : '';
    msgs.push(`⚡ <b>QUICK ${buy ? 'BUY' : 'SELL'} · ${m.label}</b>  score ${Math.round(q.conf)} (${q.grade})\n` + wcl +
      `Best entry: ${buy ? 'up to' : 'down to'} <b>${fmt(q.edge)}</b>  · valid until the next candle closes\n` +
      `Stop: −${q.slPct.toFixed(2)}% (${fmt(q.sl)})\n` +
      `Lock profit: ${q.steps.map((s) => `when up +${(s.trig * q.slPct).toFixed(2)}% (${fmt(s.trigP)}) → stop to +${(s.lock * q.slPct).toFixed(2)}%`).join(' · ')}\n` +
      `Stretch target: +${q.tpPct.toFixed(2)}% (${fmt(q.tp)}), few trades reach it\nStill open after ${q.holdH} h? Close it.` + sizeLine(m, env, q.ref * scale, q.sl * scale) + tag);
  }

  const status = `<b>${m.label}</b>: price ${fmt(r.C[r.f].c)} · Quick ${q.d === 1 ? 'BUY' : q.d === -1 ? 'SELL' : 'WAIT'} (score ${Math.round(q.conf)}${q.wc ? ', ' + q.wc.p.toFixed(0) + '% win chance' : ''}) · ` +
    (t.state === 'enter' ? `TP15 ${t.dir === 1 ? 'BUY' : 'SELL'} window open` : t.state === 'missed' ? 'TP15 trade running (missed)' :
      t.trendUp ? `TP15 waiting · BUY above ${fmt(t.trigHigh)}` : t.trendDn ? `TP15 waiting · SELL below ${fmt(t.trigLow)}` : 'TP15 waiting') +
    (r.trend.on ? ` · 50-day trend ${r.trend.side === 1 ? 'up' : r.trend.side === -1 ? 'down' : 'unknown'}` : '') +
    (src === 'futures' ? ` · <i>${m.fut} futures prices</i>` : ' · <i>spot prices (Kraken futures refuse Cloudflare)</i>');
  return { msgs: spotNote(msgs, market, src, scale), status };
}

// Breakout brains (gold and BTC): their own run, 720 × 15m candles like the app, so open trades are seen the same way
async function checkBrk(market, env, force) {
  const m = MARKET[market];
  const { src, c: [c15, c1d] } = await getCandles(market, [[15, 720], [1440, 300]]);
  const now = Math.floor(Date.now() / 1000);
  const b = TPE.breakouts({ c15, c1d, market, now });
  let scale = 1;
  if (src === 'spot' && m.index) { const p = await indexPrice(m.index); if (p > 0 && c15.length) scale = p / c15[c15.length - 1].c; }
  const fmt = (x) => money(x * scale, m.dp);
  const k = c15[c15.length - 1].t + 900 > now ? c15.length - 2 : c15.length - 1, fresh = now - (c15[k].t + 900) < 600;
  const msgs = [];
  // a new signal on the candle that just closed (Day breakout: gold only)
  const pc = (p, e) => (Math.abs(p - e) / e * 100).toFixed(2) + '%';
  if (b) for (const [x, nm] of [[b.day, 'DAY BREAKOUT'], [b.two, '2-DAY BREAKOUT']]) {
    const s = x.on ? x.newSig : null;
    if (!s || !(fresh || force)) continue;
    const buy = s.dir === 1;
    msgs.push(`${buy ? '🟢 ▲' : '🔴 ▼'} <b>${nm} ${buy ? 'BUY' : 'SELL'} · ${m.label}</b>  with the 50-day trend\n` +
      `Entry: <b>${fmt(s.e)}</b>  · within 15 min\nStop loss: ${fmt(s.sl)}  (−${pc(s.sl, s.e)})\n` +
      (Number.isFinite(s.tp) ? `Take profit (${x.tpR}R): ${fmt(s.tp)}  (+${pc(s.tp, s.e)})\nClose after 8 days if nothing is hit.` :
        x === b.day ? 'No target: close it at midnight UTC.' : `No target: close when a 15m candle closes past the last day's ${buy ? 'low' : 'high'} (8 days at most).`) +
      `\nTested 2023–2026: ${x.rec.win.toFixed(0)}% won · average +${x.rec.avgR.toFixed(2)}R after fees`);
  }

  const status = `<b>${m.label} breakouts</b>: 50-day trend ${b.side === 1 ? 'up' : b.side === -1 ? 'down' : 'unknown'} · ` +
    [[b.day, 'Day'], [b.two, '2-day']].filter(([x]) => x.on).map(([x, nm]) => `${nm} ${x.open ? (x.open.dir === 1 ? 'long' : 'short') + ' running' : x.state === 'done' ? 'done for today' : x.state === 'waiting' ? (b.side === 1 ? 'BUY above ' + fmt(x.up) : 'SELL below ' + fmt(x.dn)) : x.state}`).join(' · ');
  return { msgs: spotNote(msgs, market, src, scale), status };
}

// If Kraken can't be reached for 45 minutes, tell the phones once (then at most every 12 h), and again when it's back.
// KV is written only when this changes, so it stays far inside the free plan's daily writes.
async function health(env, subs, err) {
  if (!env.TP) return;
  try {
    const now = Math.floor(Date.now() / 1000), raw = await env.TP.get('health'), h = raw ? JSON.parse(raw) : null;
    if (!err) {
      if (h) {
        await env.TP.delete('health');
        if (h.told) await pushOut(env, subs, null, ['✅ <b>TrendPulse alerts are back</b>\nThe watcher can read Kraken prices again.']);
      }
      return;
    }
    if (!h) { await env.TP.put('health', JSON.stringify({ since: now, err: String(err.message).slice(0, 140) })); return; }
    if (now - h.since >= 2700 && (!h.told || now - h.told >= 43200)) {
      await pushOut(env, subs, null, [`⚠️ <b>TrendPulse alerts are paused</b>\nThe watcher hasn't been able to read Kraken prices since ${new Date(h.since * 1000).toISOString().slice(11, 16)} UTC, so no signal alerts can go out. The app itself still works.`]);
      await env.TP.put('health', JSON.stringify({ ...h, told: now }));
    }
  } catch (e) { console.error('health note failed: ' + e.message); }
}

// ═══════════════ Phone notifications (Web Push) ═══════════════
// The app signs a phone up at /push/subscribe. The watcher keeps its own signing key in KV (made on first use),
// encrypts each alert for that phone (RFC 8291) and hands it to Apple's or Google's push service, signed with
// its key (VAPID, RFC 8292). Nothing about the alert can be read on the way except by the phone.
const PUSH_CONTACT = 'https://trendpulse15.github.io';                 // Apple wants a contact with every push
const PUSH_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//i;
const te = new TextEncoder();
const b64e = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64d = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

async function vapidKeys(env) {
  let v = await env.TP.get('vapid', 'json');
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const priv = await crypto.subtle.exportKey('jwk', kp.privateKey);
    v = { priv, pub: b64e(cat([4], b64d(priv.x), b64d(priv.y))) };
    await env.TP.put('vapid', JSON.stringify(v));
  }
  return v;
}
const jwtCache = new Map();
async function vapidAuth(env, endpoint) {
  const aud = new URL(endpoint).origin, now = Math.floor(Date.now() / 1000), hit = jwtCache.get(aud);
  if (hit && hit.exp - now > 3600) return hit.h;
  const v = await vapidKeys(env), exp = now + 12 * 3600;
  const part = (o) => b64e(te.encode(JSON.stringify(o)));
  const unsigned = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud, exp, sub: PUSH_CONTACT });
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: v.priv.x, y: v.priv.y, d: v.priv.d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(unsigned));
  const h = `vapid t=${unsigned}.${b64e(sig)}, k=${v.pub}`;
  jwtCache.set(aud, { h, exp });
  return h;
}
async function hkdf(salt, ikm, info, bytes) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8));
}
async function encryptPush(sub, text) {                    // RFC 8291 "aes128gcm", one record
  const uaPub = b64d(sub.keys.p256dh), auth = b64d(sub.keys.auth);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ej = await crypto.subtle.exportKey('jwk', eph.publicKey), asPub = cat([4], b64d(ej.x), b64d(ej.y));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, secret, cat(te.encode('WebPush: info'), [0], uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, cat(te.encode('Content-Encoding: aes128gcm'), [0]), 16);
  const nonce = await hkdf(salt, ikm, cat(te.encode('Content-Encoding: nonce'), [0]), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, cat(te.encode(text), [2])));
  const rs = new Uint8Array(4); new DataView(rs.buffer).setUint32(0, 4096);
  return cat(salt, rs, [65], asPub, ct);
}
async function sendPush(env, sub, msg) {                     // → the push service's HTTP status (201 = delivered to it)
  const body = await encryptPush(sub, JSON.stringify(msg));
  const r = await fetch(sub.endpoint, { method: 'POST', body, headers: {
    Authorization: await vapidAuth(env, sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '3600', Urgency: 'high' } });
  return r.status;
}
const validSub = (s) => s && typeof s.endpoint === 'string' && PUSH_HOSTS.test(s.endpoint) && s.keys && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string';
const plain = (h) => String(h).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function toPush(html, market) {                            // Telegram-style message → notification title + text
  const lines = plain(html).split('\n').map((l) => l.trim()).filter(Boolean);
  const title = lines[0] || 'TrendPulse';
  const tab = /TP 4H/.test(title) ? 'v3' : /TP15/.test(title) ? 'tp15' : 'quick';
  return { title, body: lines.slice(1).join('\n'), market: market || null, tab };
}
async function readSubs(env) { return env.TP ? ((await env.TP.get('subs', 'json')) || []) : []; }
async function pushOut(env, subs, market, msgs) {          // market null = every phone (news heads-up)
  if (!env.TP || !msgs.length) return;
  const gone = [];
  for (const s of subs) {
    if (market && !(s.markets || []).includes(market)) continue;
    for (const m of msgs) {
      const st = await sendPush(env, s, toPush(m, market)).catch(() => 0);
      if (st === 404 || st === 410) { gone.push(s.endpoint); break; }   // the phone dropped this sign-up
    }
  }
  if (gone.length) await env.TP.put('subs', JSON.stringify((await readSubs(env)).filter((s) => !gone.includes(s.endpoint))));
}
const tgOn = (env) => !!(env.BOT_TOKEN && env.CHAT_ID);

// Heads-up before US news. Sent by the first market's run only, when the pause starts within the next 15 minutes,
// so it goes out once per release. Times are relative because the worker doesn't know your time zone.
function newsHeadsUp(now) {
  const e = TPE.nextNews(now);
  if (!e || !(e.from > now && e.from <= now + 900)) return null;
  const mins = Math.round((e.t - now) / 300) * 5;
  return `📅 <b>US news in about ${mins} min: ${e.name}</b>\n⏸ No new 15m signals from 1 h before until 1 h after it (TP 4H alerts keep running).\n` +
    `If you're in a trade, prices can jump through stops when it comes out.`;
}
const utcText = (t) => new Date(t * 1000).toUTCString().replace(':00 GMT', ' UTC').replace(/^(\w+), 0?/, '$1 ');

// Trend Pulse 4H (v3.1): alert on anything that happened in the 15 minutes before this run
async function checkV3(market, env, force) {
  const m = MARKET[market];
  const { src, c: [c15, c240, c1d] } = await getCandles(market, [[15, 120], [240, 400], [1440, 120]]);
  const now = Math.floor(Date.now() / 1000);
  const v = TPE.analyzeV3({ c15, c240, c1d, now, market });
  let scale = 1;
  if (src === 'spot' && m.index) { const p = await indexPrice(m.index); if (p > 0 && c15.length) scale = p / c15[c15.length - 1].c; }
  const fmt = (x) => money(x * scale, m.dp);
  const pc = (a, b) => (Math.abs(a - b) / b * 100).toFixed(2) + '%';
  const msgs = [];
  const recent = v.events.filter((e) => e.t > now - 900 && e.t <= now);
  const tr = v.trade, side = (d) => (d === 1 ? 'long' : 'short');
  for (const e of recent) {
    if (e.type === 'signal') {
      const risk = Math.abs(e.e - e.sl), late = e.e + e.d * risk;
      msgs.push(`${e.d === 1 ? '🟢 ▲' : '🔴 ▼'} <b>TP 4H ${e.d === 1 ? 'BUY' : 'SELL'} · ${m.label}</b> (v3.1)\n` +
        `Entry: <b>${fmt(e.e)}</b> · within 4 hours, not past ${fmt(late)}\n` +
        `Stop: ${fmt(e.sl)} (−${pc(e.sl, e.e)})\nTarget (5R): ${fmt(e.tp)} (+${pc(e.tp, e.e)})\n` +
        `Stop ladder: at ${fmt(e.e + e.d * 1.5 * risk)} → stop to ${fmt(e.e + e.d * 0.5 * risk)}` +
        (v.track ? `\nWin chance ${v.track.p.toFixed(0)}% · ${v.track.n} past trades averaged +${v.track.avgR.toFixed(2)}R` : '') + sizeLine(m, env, e.e * scale, e.sl * scale));
    } else if (e.type === 'step') {
      msgs.push(`🪜 <b>TP 4H · ${m.label} ${side(e.d)}</b>: step ${e.step} of 3 reached.\nMove your stop to <b>${fmt(e.sl)}</b> (locks +${e.lockR}R).`);
    } else if (e.type === 'exit') {
      const why = e.why === 'target' ? 'target hit 🎯' : e.why === 'flip' ? 'the 4H trend flipped' : e.why;
      msgs.push(`🏁 <b>TP 4H · ${m.label} ${side(e.d)} closed</b>: ${why} · ${e.R >= 0 ? '+' : '−'}${Math.abs(e.R).toFixed(2)}R after fees`);
    }
  }
  const status = `<b>${m.label} TP 4H</b>: ` + (v.state === 'waiting' ? 'waiting for a signal' :
    `${side(tr.d)} ${v.state === 'enter' ? 'entry window open' : 'running'} · stop ${fmt(tr.sl)} · target ${fmt(tr.tp)}`);
  return { msgs: spotNote(force && !msgs.length ? [] : msgs, market, src, scale), status };
}

// Position size so that a stop-out costs exactly the risk, Kraken fees included
function sizeLine(m, env, entry, stop) {
  const risk = +(env.RISK_USD || 20), fee = m.fee / 100, dist = Math.abs(entry - stop);
  if (!(risk > 0) || !(dist > 0)) return '';
  const qty = risk / (dist + fee * (entry + stop));
  return `\nSize at $${risk} risk: <b>${qty.toFixed(m.qdp)} ${m.unit}</b> (≈ $${money(Math.round(qty * entry), 0)} position)`;
}

function marketsFor(env) {
  return String(env.MARKETS || 'gold,btc').split(',').map((s) => s.trim().toLowerCase()).filter((s) => MARKET[s]);
}


export default {
  async scheduled(event, env, ctx) {
    // One "* * * * *" trigger is enough: the minute picks the job (1 gold, 2 BTC, 3 gold breakouts, 4 S&P, 5 TP 4H gold, 6 TP 4H BTC, 7 BTC breakouts, then every 15 min).
    // Separate triggers like "1-59/15 * * * *" still work too: their first digit picks the job.
    const cron = String(event.cron).trim(), now = Math.floor(Date.now() / 1000);
    const first = cron[0] === '*' ? ({ 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7' })[new Date(event.scheduledTime || Date.now()).getUTCMinutes() % 15] : cron[0];
    if (!first) return;
    let subs0 = [];
    ctx.waitUntil((async () => {
      const subs = subs0 = await readSubs(env);
      const wantTg = (mk) => tgOn(env) && marketsFor(env).includes(mk);
      const wants = (mk) => wantTg(mk) || subs.some((s) => (s.markets || []).includes(mk));
      const deliver = async (mk, msgs) => {
        if (!msgs.length) return;
        if (mk === null ? tgOn(env) : wantTg(mk)) for (const text of msgs) await tg(env, env.CHAT_ID, text);
        await pushOut(env, subs, mk, msgs);
      };
      if (first === '1' && String(env.NEWS_ALERTS || '').toLowerCase() !== 'off') {   // news heads-up: once, from the gold run
        const heads = newsHeadsUp(now);
        if (heads) await deliver(null, [heads]);
      }
      if (first === '3' || first === '7') {
        const mk = first === '3' ? 'gold' : 'btc';
        if (wants(mk)) await deliver(mk, (await checkBrk(mk, env, false)).msgs);
        return;
      }
      if (first === '5' || first === '6') {                                         // one market per run keeps each run light
        const mk = first === '5' ? 'gold' : 'btc';
        if (wants(mk)) await deliver(mk, (await checkV3(mk, env, false)).msgs);
        return;
      }
      const market = Object.keys(MARKET).find((k) => MARKET[k].min === first);
      if (market && wants(market)) await deliver(market, (await check(market, env, false)).msgs);
    })().then(() => health(env, subs0, null), (e) => { console.error('watcher job ' + first + ' failed: ' + e.message); return health(env, subs0, e); }));
  },

  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname;

    // Kraken futures candles for the app (read-only, these contracts and timeframes only)
    const k = path.match(/^\/k\/(spot|trade)\/(PF_XAUUSD|PF_XBTUSD|PF_SPYXUSD)\/(15m|1h|4h|1d)$/);
    if (k) {
      const from = Math.max(0, Math.floor(+url.searchParams.get('from') || 0));
      const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-type': 'application/json' };
      try {
        const r = await fetch(`${FUT_HOST}/api/charts/v1/${k[1]}/${k[2]}/${k[3]}${from ? '?from=' + from : ''}`, { headers: KH });
        const t = await r.text();
        if (!r.ok || t[0] !== '{') return new Response(JSON.stringify({ error: `Kraken futures ${r.status}` }), { status: 502, headers: cors });
        return new Response(t, { status: 200, headers: cors });
      } catch (e) { return new Response('{"error":"Kraken futures unreachable"}', { status: 502, headers: cors }); }
    }

    // Phone notifications: the app signs up, changes markets, tests, or signs off
    if (path.startsWith('/push/')) {
      const hd = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'cache-control': 'no-store', 'content-type': 'application/json' };
      const out = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: hd });
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: hd });
      if (!env.TP) return out({ ok: false, need: 'kv' });
      try {
        if (path === '/push/key') return out({ ok: true, key: (await vapidKeys(env)).pub });
        const j = await req.json().catch(() => ({}));
        if (!validSub(j.sub)) return out({ ok: false, error: 'not a phone sign-up' }, 400);
        const sub = { endpoint: j.sub.endpoint, keys: { p256dh: j.sub.keys.p256dh, auth: j.sub.keys.auth } };
        if (path === '/push/subscribe') {
          const markets = (Array.isArray(j.markets) ? j.markets : []).filter((m) => MARKET[m]);
          const list = (await readSubs(env)).filter((s) => s.endpoint !== sub.endpoint);
          list.push({ ...sub, markets, at: Math.floor(Date.now() / 1000) });
          await env.TP.put('subs', JSON.stringify(list.slice(-10)));                 // up to 10 phones
          return out({ ok: true, markets, phones: Math.min(list.length, 10) });
        }
        if (path === '/push/unsubscribe') {
          await env.TP.put('subs', JSON.stringify((await readSubs(env)).filter((s) => s.endpoint !== sub.endpoint)));
          return out({ ok: true });
        }
        if (path === '/push/test') {
          const nx = TPE.nextNews(Math.floor(Date.now() / 1000));
          const st = await sendPush(env, sub, { title: '🔔 TrendPulse notifications are on', market: null, tab: 'quick',
            body: 'You’ll get new BUY/SELL signals, TP 4H stop moves and a heads-up before US news, even with the app closed.' + (nx ? `\nNext US news: ${nx.name}, ${utcText(nx.t)}.` : '') });
          return out({ ok: st >= 200 && st < 300, status: st });
        }
        return out({ ok: false, error: 'unknown' }, 404);
      } catch (e) { return out({ ok: false, error: String(e.message || e) }, 500); }
    }

    const html = (body) => new Response(`<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><title>TrendPulse watcher</title>` +
      `<body style="font:17px/1.5 system-ui;background:#070A12;color:#E8ECF4;padding:28px;max-width:560px;margin:auto"><h2 style="color:#22D3EE">⚡ TrendPulse watcher</h2>${body}</body>`,
      { headers: { 'content-type': 'text/html; charset=utf-8' } });

    if (path === '/setup') {                                                          // Telegram (optional)
      if (!env.BOT_TOKEN) return html('<p>Telegram is optional. To use it, add your bot token as a secret named <b>BOT_TOKEN</b>, then reload.</p>');
      if (env.CHAT_ID) return html('<p>✅ Telegram is set up. Open <b>/test</b> to send yourself a test alert.</p>');
      const j = await (await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getUpdates`)).json();
      const ids = [...new Set((j.result || []).map((u) => u.message && u.message.chat && u.message.chat.type === 'private' ? u.message.chat.id : null).filter(Boolean))];
      if (!ids.length) return html('<p>Open Telegram, send any message (like <b>hi</b>) to your new bot, then reload this page.</p>');
      for (const id of ids) await tg(env, id, `✅ <b>TrendPulse is connected!</b>\nYour chat ID is <code>${id}</code>\nAdd it in Cloudflare as a secret named <b>CHAT_ID</b>.`);
      return html('<p>📨 Check Telegram: your bot just sent you your chat ID.</p>');
    }

    const subs = await readSubs(env);
    if (path === '/test') {
      const mks = [...new Set([...(tgOn(env) ? marketsFor(env) : []), ...subs.flatMap((s) => s.markets || [])])];
      const lines = [];
      for (const mk of mks) {
        try {
          const { msgs, status } = await check(mk, env, true);
          if (tgOn(env) && marketsFor(env).includes(mk)) for (const text of msgs) await tg(env, env.CHAT_ID, text);
          lines.push(status);
          if (mk === 'gold' || mk === 'btc') { lines.push((await checkV3(mk, env, true)).status); lines.push((await checkBrk(mk, env, true)).status); }
        } catch (e) { lines.push(`<b>${MARKET[mk].label}</b>: couldn't reach Kraken (${String(e.message || e).replace(/[<>&]/g, '')})`); }
      }
      const nx = TPE.nextNews(Math.floor(Date.now() / 1000));
      if (nx) lines.push(`📅 Next US news: <b>${nx.name}</b> · ${utcText(nx.t)} · new 15m signals pause 1 h before to 1 h after`);
      const summary = `🔔 <b>Test alert</b> · TrendPulse is watching:\n${lines.join('\n')}`;
      if (tgOn(env)) await tg(env, env.CHAT_ID, summary);
      await pushOut(env, subs, null, [summary]);
      return html(`<p>📨 Sent to ${subs.length} phone${subs.length === 1 ? '' : 's'}${tgOn(env) ? ' and Telegram' : ''}.</p><p>${lines.join('<br>')}</p>`);
    }

    return html(`<p>✅ Running. Kraken is checked a few minutes after every 15-minute candle closes.</p>` +
      `<p>📱 Phone notifications: ${env.TP ? `on · ${subs.length} phone${subs.length === 1 ? '' : 's'} signed up${subs.length ? ' (' + [...new Set(subs.flatMap((s) => s.markets || []))].map((m) => MARKET[m].label).join(', ') + ')' : ' · turn them on in the app’s Settings'}` : 'storage missing · bind a KV namespace to this Worker as <b>TP</b>'}</p>` +
      `<p>✈️ Telegram: ${tgOn(env) ? 'on' : 'off (optional)'}</p><p>Open <b>/test</b> to send a test to everything that’s on.</p>`);
  },
};
