
// ═══════════════ TrendPulse Telegram alerts (Cloudflare Worker) ═══════════════
// Runs a few minutes after every 15m candle closes: minute 1 = gold, 2 = BTC, 4 = S&P 500,
// 5 = Trend Pulse 4H (v3.1) gold, 6 = Trend Pulse 4H BTC: new signals, "move your stop" ladder steps and trade exits.
// Sends a Telegram message when Trend Pulse 15 fires, or Quick scan gives a grade-A BUY/SELL.
// Settings live in Cloudflare → your Worker → Settings → Variables and Secrets:
//   BOT_TOKEN  (secret)  your bot's token from @BotFather
//   CHAT_ID    (secret)  your Telegram chat ID (the /setup page sends it to you)
//   QUICK_MIN  (optional) lowest Quick confidence that alerts, default 75. Use 101 to turn Quick alerts off.
//   MARKETS    (optional) default "gold,btc". All three: "gold,btc,spx"
//   RISK_USD   (optional) $ you risk per trade, used for the size in each alert. Default 20.
//   NEWS_ALERTS (optional) "off" stops the heads-up message before US news (CPI, jobs report, Fed).
//   DB         (binding, optional) a D1 database: turns on the live track record (Settings → Bindings → D1 database).
// New 15m signals pause from 1 h before to 1 h after US news (tested: it never hurt); TP 4H keeps running.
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

async function ohlc(pair, iv, bars, ac) {
  const since = Math.floor(Date.now() / 1000) - bars * iv * 60;
  const r = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${iv}&since=${since}${ac ? '&asset_class=' + ac : ''}`);
  const j = await r.json();
  if (j.error && j.error.length) throw new Error('Kraken: ' + j.error.join(', '));
  const key = Object.keys(j.result).find((k) => k !== 'last');
  return j.result[key].map((a) => ({ t: a[0], o: +a[1], h: +a[2], l: +a[3], c: +a[4], v: +a[6] }));
}

// Kraken futures candles. tick 'spot' = the index price, 'trade' = the contract's own trades (used for volume).
const RES = { 15: '15m', 60: '1h', 240: '4h', 1440: '1d' };
async function futOhlc(sym, iv, bars, tick) {
  const from = Math.floor(Date.now() / 1000) - bars * iv * 60;
  const j = await (await fetch(`https://futures.kraken.com/api/charts/v1/${tick || 'spot'}/${sym}/${RES[iv]}?from=${from}`)).json();
  if (!j.candles || !j.candles.length) throw new Error('Kraken futures sent no candles');
  return j.candles.map((x) => ({ t: x.time / 1000, o: +x.open, h: +x.high, l: +x.low, c: +x.close, v: +x.volume || 0 }));
}
// list = [[interval, bars, wantVolume?], ...] → { src: 'futures' | 'spot', c: [candles per interval] }
async function getCandles(market, list) {
  const m = MARKET[market];
  try {
    const jobs = list.map(([iv, bars]) => futOhlc(m.fut, iv, bars));
    const vi = list.findIndex((x) => x[2]);
    const tr = vi >= 0 ? futOhlc(m.fut, list[vi][0], list[vi][1], 'trade').catch(() => []) : null;
    const c = await Promise.all(jobs);
    if (tr) { const vol = new Map((await tr).map((x) => [x.t, x.v])); for (const x of c[vi]) x.v = vol.get(x.t) || 0; }
    return { src: 'futures', c };
  } catch (e) {
    return { src: 'spot', c: await Promise.all(list.map(([iv, bars]) => ohlc(m.pair, iv, bars, m.ac))) };
  }
}

async function indexPrice(product) {
  try {
    const j = await (await fetch(`https://futures.kraken.com/derivatives/api/v3/tickers/${product}`)).json();
    const p = +(j.ticker.indexPrice || j.ticker.markPrice || j.ticker.last);
    return p > 0 ? p : NaN;
  } catch (e) { return NaN; }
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
  const { src, c: [c15, c60, c240] } = await getCandles(market, [[15, 300, true], [60, 300], [240, 300]]);
  const eur15 = await eurP;
  const now = Math.floor(Date.now() / 1000);
  const r = TPE.analyze({ c15, c60, c240, eur15, market, now, mode: 'Quick', lite: true });
  let scale = 1;
  if (src === 'spot' && m.index) { const p = await indexPrice(m.index); if (p > 0) scale = p / r.C[r.f].c; }
  const fmt = (x) => (x * scale).toLocaleString('en-US', { minimumFractionDigits: m.dp, maximumFractionDigits: m.dp });
  const fresh = now - (r.C[r.k].t + 900) < 600;          // the candle that just closed
  const msgs = [];
  const tag = m.edge ? '' : '\n<i>Practice only: no tested edge on this market at 15m.</i>';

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
      `Too late past: ${fmt(t.late)}` + sizeLine(m, env, t.entry * scale, t.sl * scale) + tag);
  }

  // Quick scan: only strong (grade A by default) BUY/SELL on the candle that just closed
  const q = r.quick, minQ = +(env.QUICK_MIN || 75);
  if (q.d && q.conf >= minQ && (fresh || force)) {
    const buy = q.d === 1;
    const wc = q.wc, wcl = wc ? `Win chance <b>${wc.p.toFixed(0)}%</b> · ${wc.n} past signals like this averaged ${wc.avgR >= 0 ? '+' : '−'}${Math.abs(wc.avgR).toFixed(2)}R\n` : '';
    msgs.push(`⚡ <b>QUICK ${buy ? 'BUY' : 'SELL'} · ${m.label}</b>  score ${Math.round(q.conf)} (${q.grade})\n` + wcl +
      `Best entry: ${buy ? 'up to' : 'down to'} <b>${fmt(q.edge)}</b>  · valid until the next candle closes\n` +
      `Target: +${q.tpPct.toFixed(2)}% (${fmt(q.tp)})\n` +
      `Stop: −${q.slPct.toFixed(2)}% (${fmt(q.sl)})\n` +
      `Stop ladder: ${q.steps.map((s) => `at ${fmt(s.trigP)} → stop ${fmt(s.lockP)}`).join(' · ')}\nIf nothing is hit, close after ${q.holdH} hours.` + sizeLine(m, env, q.ref * scale, q.sl * scale) + tag);
  }

  try { await recordRun(env, market, src, r, now); } catch (e) { console.log('record', e && e.message); }

  const status = `<b>${m.label}</b>: price ${fmt(r.C[r.f].c)} · Quick ${q.d === 1 ? 'BUY' : q.d === -1 ? 'SELL' : 'WAIT'} (score ${Math.round(q.conf)}${q.wc ? ', ' + q.wc.p.toFixed(0) + '% win chance' : ''}) · ` +
    (t.state === 'enter' ? `TP15 ${t.dir === 1 ? 'BUY' : 'SELL'} window open` : t.state === 'missed' ? 'TP15 trade running (missed)' :
      t.trendUp ? `TP15 waiting · BUY above ${fmt(t.trigHigh)}` : t.trendDn ? `TP15 waiting · SELL below ${fmt(t.trigLow)}` : 'TP15 waiting') +
    (src === 'futures' ? ` · <i>${m.fut} futures prices</i>` : ' · <i>spot prices (futures unreachable)</i>');
  return { msgs, status };
}

// ═══════════════ Live track record ═══════════════
// Every new signal (Quick Strict, TP15, TP 4H) is written to the D1 database the moment the watcher sees it, then
// followed candle by candle with the tested exits until it closes. Rows are only ever added, and each one carries a
// SHA-256 fingerprint of itself plus the row before it, so a changed or deleted row breaks the chain (the app checks).
const REC_FIELDS = ['at', 'kind', 'sig', 'market', 'brain', 't', 'dir', 'entry', 'sl', 'tp', 'score', 'src', 'px', 'r', 'why'];
const recLine = (e) => REC_FIELDS.map((k) => (e[k] === null || e[k] === undefined ? '' : String(e[k]))).join('|');
const r4 = (x) => Math.round(x * 1e4) / 1e4;
let dbReady = false;
async function recDb(env) {
  if (!env.DB) return null;
  if (!dbReady) {
    await env.DB.batch([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,
        sig INTEGER, market TEXT NOT NULL, brain TEXT NOT NULL, t INTEGER NOT NULL, dir INTEGER, entry REAL, sl REAL, tp REAL, score REAL,
        src TEXT, px REAL, r REAL, why TEXT, prev TEXT NOT NULL, h TEXT NOT NULL)`),
      env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS one_signal ON events (market, brain, t, dir) WHERE kind = 'signal'`),
      env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS one_result ON events (sig) WHERE kind = 'result'`),
      env.DB.prepare(`CREATE INDEX IF NOT EXISTS find_events ON events (kind, market, brain, t)`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS open_trades (sig INTEGER PRIMARY KEY, market TEXT NOT NULL, brain TEXT NOT NULL, state TEXT NOT NULL)`),
    ]);
    dbReady = true;
  }
  return env.DB;
}
async function sha256(text) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function recAppend(D, e) {                      // returns the new row's id, or null if it was already recorded
  const last = await D.prepare('SELECT h FROM events ORDER BY id DESC LIMIT 1').first();
  e.prev = last ? last.h : 'start';
  e.h = await sha256(e.prev + '|' + recLine(e));
  const cols = [...REC_FIELDS, 'prev', 'h'];
  const res = await D.prepare(`INSERT OR IGNORE INTO events (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .bind(...cols.map((k) => (e[k] === undefined ? null : e[k]))).run();
  return res.meta && res.meta.changes ? res.meta.last_row_id : null;
}
async function recOpen(D, id, market, brain, state) {
  await D.prepare('INSERT OR IGNORE INTO open_trades (sig, market, brain, state) VALUES (?, ?, ?, ?)').bind(id, market, brain, JSON.stringify(state)).run();
}
const recent = (t, now) => t <= now && now - t <= 3600;    // catch up on a missed run, never fill in older history

// Quick (Strict, first candle of each run) and TP15 for one market, using the analysis the alert check just made
async function recordRun(env, market, src, r, now) {
  const D = await recDb(env); if (!D) return;
  const m = MARKET[market], C = r.C, F = r.F, Q = TPE.QUICK_EXIT;
  const strict = (i) => (F[i] && F[i].qConf >= 75 ? (F[i].buyOK ? 1 : F[i].sellOK ? -1 : 0) : 0);
  // 1) follow every open Quick / TP15 trade over the candles that closed since it was last checked
  const open = (await D.prepare(`SELECT sig, brain, state FROM open_trades WHERE market = ? AND brain IN ('quick', 'tp15')`).bind(market).all()).results || [];
  for (const o of open) {
    const st = JSON.parse(o.state);
    if (st.src !== src) continue;                                        // wait until the same price feed is back
    let res = null;
    for (const x of C) { if (x.t <= st.lastT || x.t + 900 > now) continue; res = TPE.stepTrade(st, x); st.lastT = x.t; if (res) break; }
    if (res) {
      await recAppend(D, { at: now, kind: 'result', sig: o.sig, market, brain: o.brain, t: res.t, px: r4(res.px), r: Math.round(res.R * 1000) / 1000, why: res.why });
      await D.prepare('DELETE FROM open_trades WHERE sig = ?').bind(o.sig).run();
    } else await D.prepare('UPDATE open_trades SET state = ? WHERE sig = ?').bind(JSON.stringify(st), o.sig).run();
  }
  // 2) new Quick signals (each is its own trade, as in the backtests)
  for (let i = r.k - 3; i <= r.k; i++) {
    const d = strict(i);
    if (!d || strict(i - 1) === d || !recent(C[i].t + 900, now)) continue;
    const st = TPE.newTrade({ d, e: C[i].c, risk: Q.slMult * F[i].atr14, tpR: Q.tpR, ladder: Q.ladder, maxBars: Q.maxBars, fee: m.fee });
    const id = await recAppend(D, { at: now, kind: 'signal', market, brain: 'quick', t: C[i].t + 900, dir: d, entry: r4(st.e), sl: r4(st.sl0), tp: r4(st.tp), score: Math.round(F[i].qConf * 10) / 10, src });
    if (id) await recOpen(D, id, market, 'quick', { ...st, src, lastT: C[i].t });
  }
  // 3) new TP15 signal: one trade at a time, judged by the record's own open trade (not a replay window)
  const busy = await D.prepare(`SELECT COUNT(*) AS n FROM open_trades WHERE market = ? AND brain = 'tp15'`).bind(market).first();
  const lastExit = await D.prepare(`SELECT MAX(t) AS t FROM events WHERE kind = 'result' AND market = ? AND brain = 'tp15'`).bind(market).first();
  if (!busy.n) {
    for (let i = r.k - 3; i <= r.k; i++) {
      const v = F[i], t = C[i].t + 900;
      if (!v || !(v.tpLong || v.tpShort) || !recent(t, now) || (lastExit && lastExit.t && t < lastExit.t)) continue;
      const d = v.tpLong ? 1 : -1, risk = 3 * v.atr10;
      const st = TPE.newTrade({ d, e: C[i].c, risk, tpR: 2, fee: m.fee });
      const id = await recAppend(D, { at: now, kind: 'signal', market, brain: 'tp15', t, dir: d, entry: r4(st.e), sl: r4(st.sl0), tp: r4(st.tp), score: Math.round((d === 1 ? v.confUp : v.confDn) * 10) / 10, src });
      if (id) await recOpen(D, id, market, 'tp15', { ...st, src, lastT: C[i].t });
      break;
    }
  }
}

// TP 4H: the engine replays its own trades, so a recorded signal's result is the replayed trade with the same start
async function recordV3(env, market, src, v, now) {
  const D = await recDb(env); if (!D) return;
  for (const e of v.events) {
    if (e.type !== 'signal' || !recent(e.t, now)) continue;
    const id = await recAppend(D, { at: now, kind: 'signal', market, brain: 'v3', t: e.t, dir: e.d, entry: r4(e.e), sl: r4(e.sl), tp: r4(e.tp), src });
    if (id) await recOpen(D, id, market, 'v3', { T: e.t, src });
  }
  const open = (await D.prepare(`SELECT sig, state FROM open_trades WHERE market = ? AND brain = 'v3'`).bind(market).all()).results || [];
  for (const o of open) {
    const st = JSON.parse(o.state), tr = st.src === src && v.trades.find((x) => x.T === st.T);
    if (!tr) continue;
    await recAppend(D, { at: now, kind: 'result', sig: o.sig, market, brain: 'v3', t: tr.tEnd, px: r4(tr.exit), r: Math.round(tr.R * 1000) / 1000, why: tr.why });
    await D.prepare('DELETE FROM open_trades WHERE sig = ?').bind(o.sig).run();
  }
}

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
  try { await recordV3(env, market, src, v, now); } catch (e) { console.log('record v3', e && e.message); }
  let scale = 1;
  if (src === 'spot' && m.index) { const p = await indexPrice(m.index); if (p > 0 && c15.length) scale = p / c15[c15.length - 1].c; }
  const fmt = (x) => (x * scale).toLocaleString('en-US', { minimumFractionDigits: m.dp, maximumFractionDigits: m.dp });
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
  return { msgs: force && !msgs.length ? [] : msgs, status };
}

// Position size so that a stop-out costs exactly the risk, Kraken fees included
function sizeLine(m, env, entry, stop) {
  const risk = +(env.RISK_USD || 20), fee = m.fee / 100, dist = Math.abs(entry - stop);
  if (!(risk > 0) || !(dist > 0)) return '';
  const qty = risk / (dist + fee * (entry + stop));
  return `\nSize at $${risk} risk: <b>${qty.toFixed(m.qdp)} ${m.unit}</b> (≈ $${Math.round(qty * entry).toLocaleString('en-US')} position)`;
}

function marketsFor(env) {
  return String(env.MARKETS || 'gold,btc').split(',').map((s) => s.trim().toLowerCase()).filter((s) => MARKET[s]);
}

const page = (body) => new Response(`<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><title>TrendPulse alerts</title>` +
  `<body style="font:17px/1.5 system-ui;background:#070A12;color:#E8ECF4;padding:28px;max-width:560px;margin:auto"><h2 style="color:#22D3EE">⚡ TrendPulse alerts</h2>${body}</body>`,
  { headers: { 'content-type': 'text/html; charset=utf-8' } });

export default {
  async scheduled(event, env, ctx) {
    const first = String(event.cron).trim()[0];
    if (first === '5' || first === '6') {                          // one market per run keeps each run light
      const mk = first === '5' ? 'gold' : 'btc';
      if (!env.BOT_TOKEN || !env.CHAT_ID || !marketsFor(env).includes(mk)) return;
      ctx.waitUntil((async () => {
        const { msgs } = await checkV3(mk, env, false);
        for (const text of msgs) await tg(env, env.CHAT_ID, text);
      })());
      return;
    }
    const market = Object.keys(MARKET).find((k) => MARKET[k].min === first);
    if (!market || !env.BOT_TOKEN || !env.CHAT_ID || !marketsFor(env).includes(market)) return;
    ctx.waitUntil((async () => {
      const heads = market === marketsFor(env)[0] && String(env.NEWS_ALERTS || '').toLowerCase() !== 'off' ? newsHeadsUp(Math.floor(Date.now() / 1000)) : null;
      if (heads) await tg(env, env.CHAT_ID, heads);
      const { msgs } = await check(market, env, false);
      for (const text of msgs) await tg(env, env.CHAT_ID, text);
    })());
  },

  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname;

    // The live track record for the app (read-only)
    if (path === '/record') {
      const hd = { 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-type': 'application/json' };
      if (!env.DB) return new Response('{"ok":false,"need":"db"}', { headers: hd });
      try {
        const D = await recDb(env);
        const rows = ((await D.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 3000').all()).results || []).reverse();
        return new Response(JSON.stringify({ ok: true, now: Math.floor(Date.now() / 1000), rows }), { headers: hd });
      } catch (e) { return new Response(JSON.stringify({ ok: false, error: String(e.message || e) }), { status: 500, headers: hd }); }
    }

    // Kraken futures candles for the app (read-only, these contracts and timeframes only)
    const k = path.match(/^\/k\/(spot|trade)\/(PF_XAUUSD|PF_XBTUSD|PF_SPYXUSD)\/(15m|1h|4h|1d)$/);
    if (k) {
      const from = Math.max(0, Math.floor(+url.searchParams.get('from') || 0));
      const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-type': 'application/json' };
      try {
        const r = await fetch(`https://futures.kraken.com/api/charts/v1/${k[1]}/${k[2]}/${k[3]}${from ? '?from=' + from : ''}`);
        return new Response(r.body, { status: r.status, headers: cors });
      } catch (e) { return new Response('{"error":"Kraken futures unreachable"}', { status: 502, headers: cors }); }
    }
    if (!env.BOT_TOKEN) return page('<p>Step missing: add your bot token as a secret named <b>BOT_TOKEN</b>, then reload.</p>');

    if (path === '/setup') {
      if (env.CHAT_ID) return page('<p>✅ Already set up. Open <b>/test</b> to send yourself a test alert.</p>');
      const j = await (await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getUpdates`)).json();
      const ids = [...new Set((j.result || []).map((u) => u.message && u.message.chat && u.message.chat.type === 'private' ? u.message.chat.id : null).filter(Boolean))];
      if (!ids.length) return page('<p>Open Telegram, send any message (like <b>hi</b>) to your new bot, then reload this page.</p>');
      for (const id of ids) await tg(env, id, `✅ <b>TrendPulse is connected!</b>\nYour chat ID is <code>${id}</code>\nAdd it in Cloudflare as a secret named <b>CHAT_ID</b>.`);
      return page('<p>📨 Check Telegram: your bot just sent you your chat ID.</p>');
    }

    if (path === '/test') {
      if (!env.CHAT_ID) return page('<p>Open <b>/setup</b> first.</p>');
      const lines = [];
      for (const mk of marketsFor(env)) {
        try {
          const { msgs, status } = await check(mk, env, true);
          for (const text of msgs) await tg(env, env.CHAT_ID, text);
          lines.push(status);
          if (mk === 'gold' || mk === 'btc') lines.push((await checkV3(mk, env, true)).status);
        } catch (e) { lines.push(`<b>${MARKET[mk].label}</b>: couldn't reach Kraken (${String(e.message || e).replace(/[<>&]/g, '')})`); }
      }
      if (env.DB) {
        try {
          const D = await recDb(env), c = await D.prepare(`SELECT COUNT(*) AS n, MIN(at) AS since FROM events WHERE kind = 'signal'`).first();
          lines.push(`📒 Live record on · ${c.n} signal${c.n === 1 ? '' : 's'} saved${c.n ? ' since ' + utcText(c.since).replace(/ \d\d:\d\d UTC$/, '') : ''}`);
        } catch (e) { lines.push(`📒 Live record: database error (${String(e.message || e).replace(/[<>&]/g, '')})`); }
      } else lines.push('📒 Live record off · add a D1 database binding named DB');
      const nx = TPE.nextNews(Math.floor(Date.now() / 1000));
      if (nx) lines.push(`📅 Next US news: <b>${nx.name}</b> · ${utcText(nx.t)} · new 15m signals pause 1 h before to 1 h after`);
      await tg(env, env.CHAT_ID, `🔔 <b>Test alert</b> · TrendPulse is watching:\n${lines.join('\n')}`);
      return page('<p>📨 Sent! Check Telegram.</p>');
    }

    return page(`<p>Running. Alerts go out about a minute after each 15m candle closes.</p><p>Open <b>/test</b> to get a test alert.</p>`);
  },
};
