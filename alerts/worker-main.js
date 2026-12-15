
// ═══════════════ TrendPulse Telegram alerts (Cloudflare Worker) ═══════════════
// Runs a few minutes after every 15m candle closes: minute 1 = gold, 2 = BTC, 3 = Nasdaq 100, 4 = S&P 500.
// Sends a Telegram message when Trend Pulse 15 fires, or Quick scan gives a grade-A BUY/SELL.
// Settings live in Cloudflare → your Worker → Settings → Variables and Secrets:
//   BOT_TOKEN  (secret)  your bot's token from @BotFather
//   CHAT_ID    (secret)  your Telegram chat ID (the /setup page sends it to you)
//   QUICK_MIN  (optional) lowest Quick confidence that alerts, default 75. Use 101 to turn Quick alerts off.
//   MARKETS    (optional) default "gold,btc". All four: "gold,btc,nasdaq,spx"

const TPE = globalThis.TPEngine;
const APP_URL = 'https://trendpulse15.github.io/trendpusle-scanner/';
const MARKET = {
  gold: { pair: 'PAXGUSD', label: 'GOLD', dp: 2, index: 'PF_XAUUSD', min: '1' },
  btc: { pair: 'XBTUSD', label: 'BTC', dp: 1, min: '2' },
  nasdaq: { pair: 'QQQxUSD', ac: 'tokenized_asset', label: 'NASDAQ 100', dp: 2, index: 'PF_US100USD', min: '3' },
  spx: { pair: 'SPYxUSD', ac: 'tokenized_asset', label: 'S&P 500 (SPYx)', dp: 2, min: '4' },
};

async function ohlc(pair, iv, bars, ac) {
  const since = Math.floor(Date.now() / 1000) - bars * iv * 60;
  const r = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${iv}&since=${since}${ac ? '&asset_class=' + ac : ''}`);
  const j = await r.json();
  if (j.error && j.error.length) throw new Error('Kraken: ' + j.error.join(', '));
  const key = Object.keys(j.result).find((k) => k !== 'last');
  return j.result[key].map((a) => ({ t: a[0], o: +a[1], h: +a[2], l: +a[3], c: +a[4], v: +a[6] }));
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
  const [c15, c60, c240, eur15] = await Promise.all([
    ohlc(m.pair, 15, 300, m.ac), ohlc(m.pair, 60, 300, m.ac), ohlc(m.pair, 240, 300, m.ac),
    market === 'gold' ? ohlc('EURUSD', 15, 300).catch(() => []) : Promise.resolve([]),
  ]);
  const now = Math.floor(Date.now() / 1000);
  const r = TPE.analyze({ c15, c60, c240, eur15, market, now, mode: 'Quick', lite: true });
  let scale = 1;
  if (m.index) { const p = await indexPrice(m.index); if (p > 0) scale = p / r.C[r.f].c; }
  const fmt = (x) => (x * scale).toLocaleString('en-US', { minimumFractionDigits: m.dp, maximumFractionDigits: m.dp });
  const fresh = now - (r.C[r.k].t + 900) < 600;          // the candle that just closed
  const msgs = [];

  // Trend Pulse 15: a new breakout signal on the candle that just closed
  const t = r.tp15;
  const sig = t.marks.find((x) => x.type === 'sig' && x.i === r.k);
  if (sig && (fresh || force)) {
    const buy = sig.dir === 1;
    msgs.push(`${buy ? '🟢 ▲' : '🔴 ▼'} <b>TP15 ${buy ? 'BUY' : 'SELL'} · ${m.label}</b>  ${Math.round(t.conf)}% (grade ${t.grade})\n` +
      `Entry: <b>${fmt(t.entry)}</b>  · enter within 60 min\n` +
      `Take profit: ${fmt(t.tp)}  (+${t.tpPct.toFixed(2)}%)\n` +
      `Stop loss: ${fmt(t.sl)}  (−${t.slPct.toFixed(2)}%)\n` +
      `Too late past: ${fmt(t.late)}`);
  }

  // Quick scan: only strong (grade A by default) BUY/SELL on the candle that just closed
  const q = r.quick, minQ = +(env.QUICK_MIN || 75);
  if (q.d && q.conf >= minQ && (fresh || force)) {
    const buy = q.d === 1;
    msgs.push(`⚡ <b>QUICK ${buy ? 'BUY' : 'SELL'} · ${m.label}</b>  ${Math.round(q.conf)}% (grade ${q.grade})\n` +
      `Best entry: ${buy ? 'up to' : 'down to'} <b>${fmt(q.edge)}</b>  · valid until the next candle closes\n` +
      `Target: +${q.tpPct.toFixed(2)}% (${fmt(q.tp)})\n` +
      `Stop: −${q.slPct.toFixed(2)}% (${fmt(q.sl)})`);
  }

  const status = `<b>${m.label}</b>: price ${fmt(r.C[r.f].c)} · Quick ${q.d === 1 ? 'BUY' : q.d === -1 ? 'SELL' : 'WAIT'} ${Math.round(q.conf)}% · ` +
    (t.state === 'enter' ? `TP15 ${t.dir === 1 ? 'BUY' : 'SELL'} window open` : t.state === 'missed' ? 'TP15 trade running (missed)' :
      t.trendUp ? `TP15 waiting · BUY above ${fmt(t.trigHigh)}` : t.trendDn ? `TP15 waiting · SELL below ${fmt(t.trigLow)}` : 'TP15 waiting');
  return { msgs, status };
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
    const market = Object.keys(MARKET).find((k) => MARKET[k].min === first) || 'gold';
    if (!env.BOT_TOKEN || !env.CHAT_ID || !marketsFor(env).includes(market)) return;
    ctx.waitUntil((async () => {
      const { msgs } = await check(market, env, false);
      for (const text of msgs) await tg(env, env.CHAT_ID, text);
    })());
  },

  async fetch(req, env) {
    const path = new URL(req.url).pathname;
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
        } catch (e) { lines.push(`<b>${MARKET[mk].label}</b>: couldn't reach Kraken (${String(e.message || e).replace(/[<>&]/g, '')})`); }
      }
      await tg(env, env.CHAT_ID, `🔔 <b>Test alert</b> · TrendPulse is watching:\n${lines.join('\n')}`);
      return page('<p>📨 Sent! Check Telegram.</p>');
    }

    return page(`<p>Running. Alerts go out about a minute after each 15m candle closes.</p><p>Open <b>/test</b> to get a test alert.</p>`);
  },
};
