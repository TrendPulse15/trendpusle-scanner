/* TrendPulse scanner app — data, live price, screens and chart. */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const fin = Number.isFinite;
  // pair = Kraken candles used for the maths · ws = Kraken futures product whose index price is shown live
  const MK = {
    gold: { pair: 'PAXGUSD', name: 'Kraken gold · XAU/USD', dp: 2, ws: 'PF_XAUUSD', word: 'gold',
      src: 'Gold signals are worked out on Kraken’s PAXG/USD candles (1 PAXG = 1 oz of gold) and shown in Kraken gold prices.' },
    btc: { pair: 'XBTUSD', name: 'Kraken bitcoin · BTC/USD', dp: 1, word: 'bitcoin', src: 'Bitcoin signals use Kraken’s BTC/USD candles.' },
    nasdaq: { pair: 'QQQxUSD', ac: 'tokenized_asset', name: 'Kraken Nasdaq 100 · US100', dp: 2, ws: 'PF_US100USD', word: 'the Nasdaq 100',
      src: 'Nasdaq signals are worked out on Kraken’s QQQx candles (tokenized Nasdaq 100 fund) and shown in Kraken’s US100 index points.' },
    spx: { pair: 'SPYxUSD', ac: 'tokenized_asset', name: 'Kraken S&P 500 · SPYx', dp: 2, word: 'the S&P 500',
      src: 'S&P 500 signals use Kraken’s SPYx candles (tokenized S&P 500 fund, about the index ÷ 10). Prices are SPYx prices; the % moves match the index.' },
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem('tp.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('tp.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };
  const S = {
    market: store.get('market', 'gold'), tab: store.get('tab', 'quick'), mode: store.get('mode', 'Quick'), auto: store.get('auto', false),
    raw: null, res: null, scanning: false, live: NaN, liveAt: 0, scale: 1, scaleFixed: false, lastAuto: 0, err: '',
  };
  if (!MK[S.market]) S.market = 'gold';

  // ───── Formatting ─────
  const fmt = (x) => fin(x) ? x.toLocaleString('en-US', { minimumFractionDigits: MK[S.market].dp, maximumFractionDigits: MK[S.market].dp }) : '—';
  const disp = (x) => x * S.scale;                          // candle price → Kraken price shown to you
  const pxE = () => fin(S.live) ? S.live / S.scale : (S.res ? S.res.C[S.res.f].c : NaN);
  const mmss = (sec) => { sec = Math.max(0, Math.floor(sec)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); };
  const hhmm = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dur = (sec) => {
    const m = Math.floor(Math.max(0, sec) / 60);
    if (m < 1) return 'under 1 min';
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60);
    return h < 24 ? h + ' h ' + String(m % 60).padStart(2, '0') + ' min' : Math.floor(h / 24) + ' d ' + (h % 24) + ' h';
  };
  const COL = { up: 'var(--bull)', dn: 'var(--bear)', mu: 'var(--mute)', au: 'var(--gold)', cy: 'var(--cyan)' };
  const HEX = { up: '#00E68A', dn: '#FF4D6D', mu: '#8892A6', au: '#FFC94A', cy: '#22D3EE' };

  // ───── Kraken data ─────
  async function ohlc(pair, iv, ac) {
    const r = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${iv}${ac ? '&asset_class=' + ac : ''}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('Kraken answered ' + r.status);
    const j = await r.json();
    if (j.error && j.error.length) throw new Error(j.error.join(', '));
    const key = Object.keys(j.result).find((k) => k !== 'last');
    return j.result[key].map((a) => ({ t: a[0], o: +a[1], h: +a[2], l: +a[3], c: +a[4], v: +a[6] }));
  }

  async function scan() {
    if (S.scanning) return;
    S.scanning = true; S.err = ''; busy(true);
    const mk = S.market, m = MK[mk];
    try {
      const jobs = [ohlc(m.pair, 15, m.ac), ohlc(m.pair, 60, m.ac), ohlc(m.pair, 240, m.ac)];
      if (mk === 'gold') jobs.push(ohlc('EURUSD', 15).catch(() => []));
      const [c15, c60, c240, eur15] = await Promise.all(jobs);
      if (mk !== S.market) return;
      S.raw = { c15, c60, c240, eur15, market: mk };
      S.scaleFixed = false;
      compute();
    } catch (e) {
      S.err = (e && e.message) || 'network error';
      render();
    } finally {
      S.scanning = false; busy(false);
    }
  }

  function compute() {
    S.res = TPEngine.analyze({ ...S.raw, now: Math.floor(Date.now() / 1000), mode: S.mode });
    S.scale = 1; S.scaleFixed = false;
    if (fin(S.live) && S.live > 0) { S.scale = S.live / S.res.C[S.res.f].c; S.scaleFixed = true; }
    render();
  }

  // ───── Live price (gold & Nasdaq: Kraken index price via WebSocket · BTC & S&P: Kraken ticker every 5 s) ─────
  let ws = null, wsTimer = 0, pollTimer = 0;
  function onLive(p) {
    S.live = p; S.liveAt = Date.now();
    if (S.res && !S.scaleFixed) { S.scale = p / S.res.C[S.res.f].c; S.scaleFixed = true; render(); return; }
    tick();
  }
  function stopLive() {
    clearTimeout(wsTimer); clearInterval(pollTimer);
    if (ws) { ws.onclose = null; try { ws.close(); } catch (e) { /* already closed */ } ws = null; }
  }
  function startLive() {
    stopLive();
    const mk = S.market, m = MK[mk];
    if (m.ws) {
      try { ws = new WebSocket('wss://futures.kraken.com/ws/v1'); } catch (e) { return; }
      ws.onopen = () => ws.send(JSON.stringify({ event: 'subscribe', feed: 'ticker', product_ids: [m.ws] }));
      ws.onmessage = (ev) => {
        let x; try { x = JSON.parse(ev.data); } catch (e) { return; }
        if (x.feed === 'ticker' && !x.event && x.product_id === m.ws && S.market === mk) { const p = +(x.index || x.markPrice || x.last); if (p > 0) onLive(p); }
      };
      ws.onclose = () => { if (S.market === mk && !document.hidden) wsTimer = setTimeout(startLive, 3000); };
    } else {
      const poll = async () => {
        try {
          const r = await fetch(`https://api.kraken.com/0/public/Ticker?pair=${m.pair}${m.ac ? '&asset_class=' + m.ac : ''}`, { cache: 'no-store' });
          const j = await r.json(); const k = Object.keys(j.result)[0];
          if (S.market === mk) onLive(+j.result[k].c[0]);
        } catch (e) { /* try again next round */ }
      };
      poll(); pollTimer = setInterval(poll, 5000);
    }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopLive(); else { startLive(); tick(); } });

  // ───── Pieces ─────
  function ring(conf, hex, small) {
    const R = 44, L = 2 * Math.PI * R, f = Math.max(0, Math.min(100, fin(conf) ? conf : 0)) / 100;
    return `<div class="ring${small ? ' mini' : ''}"><svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="${R}" fill="none" stroke="#1C2538" stroke-width="8"/>` +
      `<circle cx="50" cy="50" r="${R}" fill="none" stroke="${hex}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(L * f).toFixed(1)} ${L.toFixed(1)}" style="filter:drop-shadow(0 0 5px ${hex})"/></svg>` +
      `<b><span>${fin(conf) ? Math.round(conf) : 0}%${small ? '' : '<small>confidence</small>'}</span></b></div>`;
  }
  const arrow = (v) => v > 0.15 ? '<b class="up">▲</b>' : v < -0.15 ? '<b class="dn">▼</b>' : '<b class="mu">•</b>';
  const dirW = (v) => v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
  const chartBox = (id, cap) => `<div class="chart"><div class="cap"><span>${cap}</span><span>last 12 h · 15m</span></div><canvas id="${id}"></canvas></div>`;

  function errorCard() {
    return `<div class="card"><b class="au">Couldn't reach Kraken</b><div class="mu" style="font-size:13px;margin-top:4px">${S.err.replace(/[<>&]/g, '')}. Check your connection and tap scan again.</div></div>`;
  }

  // ───── Quick scan screen ─────
  function renderQuick() {
    const out = $('#qOut');
    if (S.err && !S.res) { out.innerHTML = errorCard(); return; }
    if (!S.res) return;
    const q = S.res.quick, v = q.f, d = q.d;
    const k = d === 1 ? 'up' : d === -1 ? 'dn' : 'mu';
    const word = d === 1 ? 'BUY' : d === -1 ? 'SELL' : 'WAIT';
    const macd = v.hist > 0 ? (v.vMacd === 1 ? 'rising' : 'fading') : v.hist < 0 ? (v.vMacd === -1 ? 'falling' : 'fading') : 'flat';
    const cdl = Math.abs(v.vCdl) >= 1 ? 'breakout' : Math.abs(v.vCdl) >= 0.6 ? 'strong' : v.vCdl !== 0 ? 'weak' : 'doji';
    const adxC = v.adx < 15 ? 'dn' : v.adx < 25 ? 'au' : 'up';
    const volC = !fin(v.volR) ? 'mu' : v.volR >= 1.3 ? 'up' : v.volR < 0.6 ? 'dn' : 'au';
    const why = [
      ['Trend 1H / 4H', arrow(v.vHTF), `${dirW(v.vH1)} / ${dirW(v.vH4)}`],
      ['EMA flow', arrow(v.vFlow), v.e9 > v.e21 ? '9 above 21' : '9 below 21'],
      ['RSI', arrow(v.vRsi), v.rsi.toFixed(1)],
      ['MACD', arrow(v.vMacd), macd],
      ['VWAP', arrow(v.vVwap), fin(v.vwap) ? (q.ref > v.vwap ? 'above' : 'below') : 'no volume'],
      ['Candle', arrow(v.vCdl), cdl],
      ...(S.res.isGold ? [['Dollar (via EUR/USD)', arrow(v.vDxy), (v.vDxy >= 0 ? 'weaker' : 'stronger') + ' dollar']] : []),
      ['Strength (ADX)', `<b class="${adxC}">●</b>`, v.adx.toFixed(0) + (v.adx < 15 ? ' choppy' : v.adx < 25 ? ' normal' : ' trending')],
      ['Volume', `<b class="${volC}">●</b>`, fin(v.volR) ? v.volR.toFixed(1) + '× avg' : 'n/a'],
      ['Session', `<b class="cy">●</b>`, v.sess.name],
    ];
    out.innerHTML =
      `<div class="card verdict">${ring(q.conf, HEX[k])}<div><div class="vword" style="color:${COL[k]}">${word}</div>` +
      `<div class="vsub">${q.reason}</div><span class="chip" style="color:${COL[k]}">GRADE ${q.grade} · ${S.mode.toUpperCase()} MODE</span>` +
      `<div class="since num" id="qSince"></div></div></div>` +
      `<div class="card rows"><div class="row"><span class="k">Best entry</span><span class="v" id="qEntry"></span></div>` +
      `<div class="row"><span class="k">Valid for</span><span class="v num" id="qValid"></span></div>` +
      `<div class="tiles"><div class="tile"><div class="k">Target</div><div class="v num up">${d ? '+' + q.tpPct.toFixed(2) + '%' : '—'}</div><div class="s num">${d ? fmt(disp(q.tp)) : 'no trade'}</div></div>` +
      `<div class="tile"><div class="k">Stop</div><div class="v num dn">${d ? '−' + q.slPct.toFixed(2) + '%' : '—'}</div><div class="s num">${d ? fmt(disp(q.sl)) : 'no trade'}</div></div></div></div>` +
      chartBox('qChart', d ? 'Entry, target and stop' : 'Price and pulse line') +
      `<details${store.get('whyOpen', false) ? ' open' : ''} id="whyBox"><summary>Why ${word}?</summary><div class="why">${why.map((w) => `<div><span>${w[0]}</span>${w[1]}<span class="num">${w[2]}</span></div>`).join('')}</div></details>`;
    $('#whyBox').addEventListener('toggle', (e) => store.set('whyOpen', e.target.open));
    drawQuickChart();
  }

  // ───── Trend Pulse 15 screen ─────
  function renderTP() {
    const out = $('#tOut');
    if (S.err && !S.res) { out.innerHTML = errorCard(); return; }
    if (!S.res) return;
    const t = S.res.tp15;
    const k = t.dir === 1 ? 'up' : t.dir === -1 ? 'dn' : 'mu';
    let html = '';
    if (t.state === 'waiting') {
      const lk = t.trendUp ? 'up' : t.trendDn ? 'dn' : 'mu';
      const trig = t.trendUp ? `<span class="up">BUY</span> if a 15m candle closes above` : t.trendDn ? `<span class="dn">SELL</span> if a 15m candle closes below` : 'No 1H trend yet';
      const lvl = t.trendUp ? t.trigHigh : t.trendDn ? t.trigLow : NaN;
      html += `<div class="status"><div class="shead"><div><div class="sword">◆ WAITING</div><div class="ssub">No trade open · watching for a breakout</div><div class="since num" id="tSince"></div></div>${ring(t.lean, HEX[lk], true)}</div></div>` +
        `<div class="card rows"><div class="row"><span class="k">${trig}</span><span class="v num">${fmt(disp(lvl))}</span></div>` +
        `<div class="row"><span class="k">1H trend</span><span class="v ${lk}">${t.trendUp ? '▲ Up' : t.trendDn ? '▼ Down' : '—'}</span></div>` +
        `<div class="row"><span class="k">4H trend</span><span class="v ${t.h4 > 0 ? 'up' : t.h4 < 0 ? 'dn' : 'mu'}">${t.h4 > 0 ? '▲ Up' : t.h4 < 0 ? '▼ Down' : 'Mixed'}</span></div>` +
        `<div class="row"><span class="k">Next candle closes in</span><span class="v num" id="tCount"></span></div></div>`;
    } else {
      const enter = t.state === 'enter';
      const cls = enter ? (t.dir === 1 ? 'buy' : 'sell') : 'miss';
      const word = enter ? (t.dir === 1 ? '▲ BUY NOW' : '▼ SELL NOW') : '✕ MISSED';
      const sub = enter ? 'Entry window open' : `Don't enter · ${t.missReason || 'trade still running'}`;
      html += `<div class="status ${cls}"><div class="shead"><div><div class="sword" style="color:${enter ? COL[k] : COL.au}">${word}</div><div class="ssub" id="tSub">${sub}</div><div class="since num" id="tSince"></div></div>${ring(t.conf, HEX[enter ? k : 'au'], true)}</div>` +
        `<div class="track"><em style="left:50%"></em><i id="tDot" style="left:50%"></i></div><div class="tlab"><span>STOP</span><span>entry</span><span>TARGET</span></div></div>` +
        `<div class="card rows"><div class="row"><span class="k">${t.dir === 1 ? 'Buy' : 'Sell'} at</span><span class="v num">${fmt(disp(t.entry))}</span></div>` +
        `<div class="row"><span class="k">Take profit</span><span class="v num up">${fmt(disp(t.tp))} · +${t.tpPct.toFixed(2)}%</span></div>` +
        `<div class="row"><span class="k">Stop loss</span><span class="v num dn">${fmt(disp(t.sl))} · −${t.slPct.toFixed(2)}%</span></div>` +
        (enter ? `<div class="row"><span class="k">Too late past</span><span class="v num au">${fmt(disp(t.late))}</span></div>` +
          `<div class="row"><span class="k">Time left to enter</span><span class="v num" id="tCount"></span></div>` : '') +
        `<div class="row"><span class="k">Confidence</span><span class="v">${Math.round(t.conf)}% · grade ${t.grade}</span></div></div>`;
    }
    html += chartBox('tChart', t.state === 'waiting' ? 'Breakout trigger and signals' : 'Trade levels and signals');
    const tot = t.wins + t.losses, hiT = t.hiW + t.hiL, loT = t.loW + t.loL;
    const wr = (w, n) => n ? Math.round(100 * w / n) + '%' : '—';
    html += `<div class="card"><h3>LAST ${Math.round(t.days)} DAYS · REPLAYED ON KRAKEN DATA</h3><div class="stats">` +
      `<div class="stat"><div class="v">${t.sigs}</div><div class="k">signals</div></div>` +
      `<div class="stat"><div class="v ${tot && t.wins / tot >= 0.5 ? 'up' : 'dn'}">${wr(t.wins, tot)}</div><div class="k">win rate · ${t.wins}W ${t.losses}L</div></div>` +
      `<div class="stat"><div class="v ${t.netPct >= 0 ? 'up' : 'dn'}">${t.netPct >= 0 ? '+' : '−'}${Math.abs(t.netPct).toFixed(1)}%</div><div class="k">total after fees</div></div></div>` +
      `<div class="rows" style="margin-top:8px"><div class="row"><span class="k">Confidence 60%+</span><span class="v">${wr(t.hiW, hiT)} win · ${hiT} trades</span></div>` +
      `<div class="row"><span class="k">Confidence under 60%</span><span class="v">${wr(t.loW, loT)} win · ${loT} trades</span></div>` +
      (t.last ? `<div class="row"><span class="k">Last finished trade</span><span class="v ${t.last.win ? 'up' : 'dn'}">${t.last.win ? '✓ TP' : '✕ SL'} · ${t.last.pct >= 0 ? '+' : '−'}${Math.abs(t.last.pct).toFixed(2)}%</span></div>` : '') +
      `</div><div class="mu" style="font-size:12px;margin-top:8px">Totals add up each trade's % move after Kraken Prop fees (${t.fee}% per side).</div></div>`;
    out.innerHTML = html;
    drawTPChart();
  }

  // ───── Live bits, refreshed every second ─────
  function tick() {
    $('#px').textContent = fin(S.live) ? fmt(S.live) : S.res ? fmt(disp(S.res.C[S.res.f].c)) : '—';
    const fresh = fin(S.live) && Date.now() - S.liveAt < 15000;
    $('#dot').className = 'dot' + (fresh ? ' on' : '');
    $('#liveTxt').textContent = fresh ? 'live' : S.res ? 'last scan' : 'offline';
    if (!S.res) return;
    const now = Date.now() / 1000, r = S.res, px = pxE();
    const candleEnd = r.C[r.f].t + 900;
    const stale = r.forming && now >= candleEnd;
    $('#qStale').classList.toggle('show', stale);
    $('#tStale').classList.toggle('show', stale);
    if (stale && S.auto && !S.scanning && S.lastAuto !== candleEnd && now >= candleEnd + 3) { S.lastAuto = candleEnd; scan(); }

    const q = r.quick, qe = $('#qEntry'), qv = $('#qValid');
    if (qe && qv) {
      let txt, cls;
      if (stale) { txt = 'Expired · scan again'; cls = 'mu'; }
      else if (!q.d) { txt = 'No trade right now'; cls = 'mu'; }
      else if ((px - q.ref) / (q.tp - q.ref) >= 0.5) { txt = 'MISSED · already moved, don’t chase'; cls = 'au'; }
      else if (q.d === 1 ? px > q.edge : px < q.edge) { txt = `WAIT · ${q.d === 1 ? 'dip' : 'bounce'} to ${fmt(disp(q.edge))}`; cls = 'au'; }
      else if (q.d === 1 ? px < q.bail : px > q.bail) { txt = 'HOLD OFF · moving against'; cls = 'au'; }
      else { txt = `NOW · ${q.d === 1 ? 'up to' : 'down to'} ${fmt(disp(q.edge))}`; cls = q.d === 1 ? 'up' : 'dn'; }
      qe.textContent = txt; qe.className = 'v num ' + cls;
      qv.textContent = stale ? '0:00' : q.d ? mmss(candleEnd - now) + ' · until candle closes' : 'next reading in ' + mmss(candleEnd - now);
    }

    // How long the current reading has held
    const qs = $('#qSince');
    if (qs) {
      const word = q.d === 1 ? 'BUY' : q.d === -1 ? 'SELL' : 'WAIT';
      qs.textContent = `⏱ ${word} for ${q.streakAtLeast ? 'at least ' : ''}${dur(now - q.streakSince)} · since ${hhmm(q.streakSince)} (${q.streakN} candle${q.streakN === 1 ? '' : 's'})`;
    }
    const ts = $('#tSince');
    if (ts) {
      const tp = r.tp15, word = tp.state === 'enter' ? (tp.dir === 1 ? 'BUY NOW' : 'SELL NOW') : tp.state === 'missed' ? 'MISSED' : 'WAITING';
      const pre = tp.sinceAtLeast ? 'at least ' : tp.sinceApprox ? 'about ' : '';
      ts.textContent = `⏱ ${word} for ${pre}${dur(now - tp.since)} · since ${tp.sinceApprox ? '~' : ''}${hhmm(tp.since)}`;
    }

    const t = r.tp15, tc = $('#tCount');
    if (tc) tc.textContent = t.state === 'enter' ? mmss(t.windowEnd - now) : mmss(candleEnd - now);
    const dot = $('#tDot');
    if (dot && t.dir) {
      const frac = t.dir === 1 ? (px - t.sl) / (t.tp - t.sl) : (t.sl - px) / (t.sl - t.tp);
      dot.style.left = (Math.max(0, Math.min(1, frac)) * 100).toFixed(1) + '%';
      const sub = $('#tSub');
      if (sub && t.state === 'enter') {
        const ranPast = t.dir === 1 ? px >= t.late : px <= t.late;
        const expired = now >= t.windowEnd;
        sub.textContent = ranPast ? 'Price already ran past the late line · don’t chase' : expired ? 'Entry window ended · scan again' : 'Entry window open';
      }
    }
    if (S.tab === 'quick' && $('#qChart')) drawQuickChart();
    if (S.tab === 'tp15' && $('#tChart')) drawTPChart();
  }

  // ───── Mini chart ─────
  function drawChart(id, levels, marks) {
    const cv = document.getElementById(id);
    if (!cv || !S.res) return;
    cv._args = [levels, marks];
    if (!cv._ro) { cv._ro = new ResizeObserver(() => drawChart(id, cv._args[0], cv._args[1])); cv._ro.observe(cv); }
    if (cv.clientWidth === 0) return;
    const r = S.res, C = r.C, nb = 48, s0 = Math.max(0, C.length - nb);
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const padR = 74, pw = W - padR, bw = pw / nb;
    let lo = Infinity, hi = -Infinity;
    for (let i = s0; i < C.length; i++) { lo = Math.min(lo, C[i].l); hi = Math.max(hi, C[i].h); }
    levels.forEach((L) => { if (fin(L.p)) { lo = Math.min(lo, L.p); hi = Math.max(hi, L.p); } });
    const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    const Y = (p) => 6 + (hi - p) / (hi - lo) * (H - 12);
    const X = (i) => (i - s0 + 0.5) * bw;
    g.font = '500 10px "JetBrains Mono", monospace'; g.textBaseline = 'middle';
    for (let z = 0; z <= 4; z++) {                       // grid
      const p = lo + (hi - lo) * z / 4, y = Y(p);
      g.strokeStyle = 'rgba(136,146,166,.10)'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, y); g.lineTo(pw, y); g.stroke();
      if (levels.some((L) => fin(L.p) && Math.abs(Y(L.p) - y) < 13)) continue;
      g.fillStyle = 'rgba(136,146,166,.7)'; g.fillText(fmt(disp(p)), pw + 6, y);
    }
    for (const [w, a] of [[7, 0.12], [2, 0.95]]) {      // glowing pulse line (EMA 21)
      for (let i = s0 + 1; i < C.length; i++) {
        const e0 = r.ema21[i - 1], e1 = r.ema21[i];
        if (!fin(e0) || !fin(e1)) continue;
        g.strokeStyle = (r.F[i].qRaw >= 0 ? 'rgba(0,230,138,' : 'rgba(255,77,109,') + a + ')';
        g.lineWidth = w; g.lineCap = 'round'; g.beginPath(); g.moveTo(X(i - 1), Y(e0)); g.lineTo(X(i), Y(e1)); g.stroke();
      }
    }
    for (let i = s0; i < C.length; i++) {                // candles
      const c = C[i], up = c.c >= c.o, col = up ? HEX.up : HEX.dn, x = X(i);
      g.globalAlpha = i === r.f && r.forming ? 0.55 : 1;
      g.strokeStyle = col; g.lineWidth = 1; g.beginPath(); g.moveTo(x, Y(c.h)); g.lineTo(x, Y(c.l)); g.stroke();
      const top = Y(Math.max(c.o, c.c)), bh = Math.max(1, Math.abs(Y(c.o) - Y(c.c)));
      g.fillStyle = col; g.fillRect(x - bw * 0.32, top, bw * 0.64, bh);
      g.globalAlpha = 1;
    }
    (marks || []).forEach((m) => {                       // signal markers
      if (m.i < s0) return;
      const x = X(m.i), c = C[m.i], up = m.dir === 1;
      if (m.type === 'sig') {
        const y = up ? Y(c.l) + 10 : Y(c.h) - 10;
        g.fillStyle = up ? HEX.up : HEX.dn; g.beginPath();
        if (up) { g.moveTo(x, y - 5); g.lineTo(x - 5, y + 4); g.lineTo(x + 5, y + 4); } else { g.moveTo(x, y + 5); g.lineTo(x - 5, y - 4); g.lineTo(x + 5, y - 4); }
        g.fill();
      } else {
        const above = (m.dir === 1) === (m.type === 'tp');
        g.fillStyle = m.type === 'tp' ? HEX.up : HEX.dn;
        g.fillText(m.type === 'tp' ? '✓' : '✕', x - 3, above ? Y(c.h) - 9 : Y(c.l) + 9);
      }
    });
    levels.forEach((L) => {                              // levels with tags
      if (!fin(L.p)) return;
      const y = Y(L.p), x0 = L.from != null ? Math.max(0, X(L.from)) : 0;
      g.strokeStyle = L.c; g.lineWidth = L.w || 1.5; g.setLineDash(L.dash || []);
      g.beginPath(); g.moveTo(x0, y); g.lineTo(pw, y); g.stroke(); g.setLineDash([]);
      const txt = L.t; const tw = g.measureText(txt).width + 10;
      g.fillStyle = L.c; g.beginPath(); g.roundRect ? g.roundRect(pw + 2, y - 9, Math.min(tw, padR - 4), 18, 5) : g.rect(pw + 2, y - 9, Math.min(tw, padR - 4), 18); g.fill();
      g.fillStyle = '#05070D'; g.fillText(txt, pw + 7, y);
    });
    const lp = pxE();                                    // live price
    if (fin(lp)) {
      const y = Y(lp); g.strokeStyle = 'rgba(232,236,244,.55)'; g.setLineDash([2, 3]); g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, y); g.lineTo(pw, y); g.stroke(); g.setLineDash([]);
    }
  }
  function drawQuickChart() {
    const q = S.res.quick, L = [];
    if (q.d) {
      L.push({ p: q.tp, c: HEX.up, t: 'TARGET' }, { p: q.sl, c: HEX.dn, t: 'STOP' }, { p: q.edge, c: HEX.cy, t: 'ENTRY ≤', dash: [5, 4] });
      L.forEach((x) => { x.from = S.res.k; });
    }
    drawChart('qChart', L, []);
  }
  function drawTPChart() {
    const t = S.res.tp15, L = [], from = S.res.f - 6;
    if (t.state === 'waiting') {
      if (t.trendUp) L.push({ p: t.trigHigh, c: HEX.up, t: 'BUY ▲', dash: [5, 4] });
      if (t.trendDn) L.push({ p: t.trigLow, c: HEX.dn, t: 'SELL ▼', dash: [5, 4] });
    } else {
      L.push({ p: t.tp, c: HEX.up, t: 'TARGET', w: 2 }, { p: t.sl, c: HEX.dn, t: 'STOP', w: 2 }, { p: t.entry, c: HEX.cy, t: 'ENTRY', dash: [5, 4] });
      if (t.state === 'enter') L.push({ p: t.late, c: HEX.au, t: 'LATE', dash: [2, 3], w: 1 });
      L.forEach((x) => { x.from = from; });
    }
    drawChart('tChart', L, t.marks);
  }

  // ───── Render + controls ─────
  function render() {
    $('#pxName').textContent = MK[S.market].name;
    $('#src').textContent = MK[S.market].src;
    document.querySelectorAll('#mkt button').forEach((b) => b.classList.toggle('on', b.dataset.m === S.market));
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === S.tab));
    document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.mode));
    $('#quick').hidden = S.tab !== 'quick'; $('#tp15').hidden = S.tab !== 'tp15';
    $('#auto').checked = !!S.auto;
    if (S.tab === 'quick') renderQuick(); else renderTP();
    tick();
  }
  function busy(on) {
    $('#scanBtn').classList.toggle('busy', on);
    $('#scanSub').textContent = on ? 'reading Kraken…' : S.res ? 'tap to scan again' : 'tap for a reading';
    $('#scanBtn2').textContent = on ? '⟳ Scanning…' : '⟳ Scan now';
  }
  function idle() {
    $('#qOut').innerHTML = `<p class="idle">Tap <b>SCAN</b> for a <b class="up">BUY</b>, <b class="dn">SELL</b> or <b>WAIT</b> reading on ${MK[S.market].word} with a confidence score.</p>`;
    $('#tOut').innerHTML = `<p class="idle">Tap <b>Scan now</b> to replay Trend Pulse 15 on the latest ${MK[S.market].word} candles.</p>`;
  }

  $('#scanBtn').addEventListener('click', scan);
  $('#scanBtn2').addEventListener('click', scan);
  $('#mkt').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.dataset.m === S.market) return;
    S.market = b.dataset.m; store.set('market', S.market);
    S.res = null; S.raw = null; S.live = NaN; S.scale = 1; S.scaleFixed = false; S.err = '';
    idle(); render(); startLive(); scan();
  });
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.tab = b.dataset.t; store.set('tab', S.tab); render();
  });
  $('#mode').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.mode = b.dataset.v; store.set('mode', S.mode);
    if (S.raw) compute(); else render();
  });
  $('#auto').addEventListener('change', (e) => { S.auto = e.target.checked; store.set('auto', S.auto); });

  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  if (ios && !standalone) $('#install').classList.add('show');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  idle(); render(); startLive();
  setInterval(tick, 1000);
})();
