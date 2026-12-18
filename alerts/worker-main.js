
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
