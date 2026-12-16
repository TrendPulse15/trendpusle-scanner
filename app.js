/* TrendPulse scanner app — data, live price, screens and chart. */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const fin = Number.isFinite;
  // pair = Kraken candles used for the maths · ws = Kraken futures product whose index price is shown live
  const MK = {
    gold: { pair: 'PAXGUSD', fut: 'PF_XAUUSD', futName: 'gold (XAU/USD)', name: 'Kraken gold · XAU/USD', dp: 2, ws: 'PF_XAUUSD',
      futNote: 'Kraken’s real gold contract only started in Aug 2026. On those 4 months, Quick did better on its candles than on PAXG (+66R vs +25R after fees) and TP15 a bit worse (−7R vs +9R); the long tests above used PAXG.', word: 'gold', edge: true, unit: 'oz', qdp: 3, fee: 0.02,
      quickTest: 'Tested on 3.3 years of Kraken gold: Strict signals were profitable on months the settings never saw (profit factor 1.60).',
      quickOther: 'Quick and Balanced were profitable on gold in testing too (profit factor 1.25 and 1.46), but Strict earned the most per trade.',
      tpTest: 'Tested on 3.3 years of Kraken gold: profitable on months the settings never saw (profit factor 1.26), every year positive.',
      v3: 'Tested on 3.3 years of Kraken gold (Aug 2023 – Dec 2026): 88 trades, profit factor 1.82, +38.7R after fees.',
      src: 'Gold signals are worked out on Kraken’s PAXG/USD candles (1 PAXG = 1 oz of gold) and shown in Kraken gold prices.' },
    btc: { pair: 'XBTUSD', fut: 'PF_XBTUSD', futName: 'bitcoin', ws: 'PF_XBTUSD', name: 'Kraken bitcoin · BTC/USD', dp: 1, word: 'bitcoin', edge: false, unit: 'BTC', qdp: 4, fee: 0.04,
      quickTest: 'Practice only: on 4 years of Kraken BTC, Quick came out about break-even after fees. For BTC, use TP 4H.',
      tpTest: 'Practice only: on 4 years of Kraken BTC no 15m setting beat the fees. For BTC, use TP 4H.',
      v3: 'Tested on 5.4 years of Kraken BTC (Jul 2021 – Dec 2026): 128 trades, profit factor 1.60, +43.6R after fees, every year profitable.', src: 'Bitcoin signals use Kraken’s BTC/USD candles.' },
    spx: { pair: 'SPYxUSD', ac: 'tokenized_asset', fut: 'PF_SPYXUSD', futName: 'S&P 500 (SPYx perpetual)', ws: 'PF_SPYXUSD', name: 'Kraken S&P 500 · SPYx', dp: 2, word: 'the S&P 500', edge: false, unit: 'SPYx', qdp: 2, fee: 0.04,
      quickTest: 'Practice only: on a year of Kraken S&P data no 15m setting beat the fees.',
      tpTest: 'Practice only: on a year of Kraken S&P data no 15m setting beat the fees.',
      src: 'S&P 500 signals use Kraken’s SPYx candles (tokenized S&P 500 fund, about the index ÷ 10). Prices are SPYx prices; the % moves match the index.' },
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem('tp.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('tp.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };
  const S = {
    market: store.get('market', 'gold'), tab: store.get('tab', 'quick'), mode: store.get('mode2', 'Strict'), auto: store.get('auto', false),
    watch: store.get('watch', ''), feed: '', sound: store.get('sound', true), hFilter: store.get('hFilter', 'all'), raw: null, res: null, scanning: false, live: NaN, liveAt: 0, scale: 1, scaleFixed: false, lastAuto: 0, err: '',
  };
  { // opened from a notification: #m=gold&t=tp15
    const h = new URLSearchParams(location.hash.slice(1));
    if (MK[h.get('m')]) S.market = h.get('m');
    if (['quick', 'tp15', 'v3', 'hist'].includes(h.get('t'))) S.tab = h.get('t');
    if (MK[h.get('m')]) S.fromNote = true;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }
  if (!MK[S.market]) S.market = 'gold';
  // Risk settings: risk per trade, daily loss limit (Kraken Prop: 3% of starting balance), account size, loss so far today
  const utcDay = () => new Date().toISOString().slice(0, 10);
  S.risk = Object.assign({ usd: 20, limit: 150, acct: 5000 }, store.get('risk', {}));
  S.lost = store.get('lost', { d: utcDay(), usd: 0 });
  if (S.lost.d !== utcDay()) S.lost = { d: utcDay(), usd: 0 };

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
  // US news pause: the current or next release whose pause hasn't ended (signals resume at the candle after the window)
  const newsEv = (now) => (TPEngine.nextNews ? TPEngine.nextNews(now - 900) : null);
  const newsBack = (e) => e.to + 900;
  const pauseNow = (now) => { const e = newsEv(now); return e && now >= e.from && now < newsBack(e) ? e : null; };
  const dayName = (t) => new Date(t * 1000).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  function newsBar(now) {
    const el = $('#news'); if (!el) return;
    const e = newsEv(now);
    if (!e) { el.className = 'news'; el.innerHTML = '📅 The news calendar has run out · ask Claude for an update'; return; }
    const today = new Date(e.t * 1000).toDateString() === new Date(now * 1000).toDateString();
    const when = (today ? 'today ' : dayName(e.t) + ' · ') + hhmm(e.t);
    let cls = 'news', html;
    if (now >= e.from) {
      cls = 'news on';
      html = `<b>⏸️ NEWS PAUSE</b> · ${e.name} ${now < e.t ? `at ${hhmm(e.t)} (in ${dur(e.t - now)})` : `came out at ${hhmm(e.t)}`}` +
        `<span class="nl">No new 15m signals until ${hhmm(newsBack(e))} · ${dur(newsBack(e) - now)} left. Prices can jump through stops around the release. TP 4H is not paused.</span>`;
    } else if (e.from - now < 12 * 3600) {
      cls = 'news soon';
      html = `<b>📅 ${e.name}</b> ${when} (in ${dur(e.t - now)})` +
        `<span class="nl">New 15m signals pause from ${hhmm(e.from)} to ${hhmm(newsBack(e))}.</span>`;
    } else html = `📅 Next US news: <b>${e.name}</b> · ${when} (in ${dur(e.t - now)})`;
    if (el.className !== cls) el.className = cls;
    if (el.innerHTML !== html) el.innerHTML = html;
  }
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

  // Kraken futures candles (the contract Kraken Prop prices), passed through your Cloudflare watcher because
  // Kraken doesn't let browsers read them directly. tick 'spot' = index price, 'trade' = the contract's trades.
  async function futC(tick, sym, res, sec, n, base) {
    const from = Math.floor(Date.now() / 1000) - n * sec;
    const opt = { cache: 'no-store' };
    if (window.AbortSignal && AbortSignal.timeout) opt.signal = AbortSignal.timeout(9000);
    const r = await fetch(`${base || S.watch}/k/${tick}/${sym}/${res}?from=${from}`, opt);
    if (!r.ok) throw new Error('watcher answered ' + r.status);
    const j = await r.json();
    if (!j.candles || !j.candles.length) throw new Error('no candles');
    return j.candles.map((x) => ({ t: x.time / 1000, o: +x.open, h: +x.high, l: +x.low, c: +x.close, v: +x.volume || 0 }));
  }
  async function futSet(m) {
    const [s15, t15, h1, h4, d1] = await Promise.all([futC('spot', m.fut, '15m', 900, 720), futC('trade', m.fut, '15m', 900, 720).catch(() => []),
      futC('spot', m.fut, '1h', 3600, 720), futC('spot', m.fut, '4h', 14400, 720), m.v3 ? futC('spot', m.fut, '1d', 86400, 720) : Promise.resolve([])]);
    const vol = new Map(t15.map((x) => [x.t, x.v]));
    for (const x of s15) x.v = vol.get(x.t) || 0;                    // volume from the contract's own trades
    return [s15, h1, h4, d1];
  }

  async function scan() {
    if (S.scanning) return;
    S.scanning = true; S.err = ''; busy(true);
    const mk = S.market, m = MK[mk];
    try {
      const eurP = mk === 'gold' ? ohlc('EURUSD', 15).catch(() => []) : Promise.resolve([]);
      let c15, c60, c240, c1d, feed = 'spot';
      if (S.watch && m.fut) {
        try { [c15, c60, c240, c1d] = await futSet(m); feed = 'fut'; } catch (e) { /* watcher not reachable: use Kraken spot */ }
      }
      if (feed === 'spot') {
        [c15, c60, c240, c1d] = await Promise.all([ohlc(m.pair, 15, m.ac), ohlc(m.pair, 60, m.ac), ohlc(m.pair, 240, m.ac),
          m.v3 ? ohlc(m.pair, 1440, m.ac) : Promise.resolve([])]);
      }
      const eur15 = await eurP;
      if (mk !== S.market) return;
      S.feed = feed;
      S.raw = { c15, c60, c240, eur15, market: mk }; S.c1d = c1d;
      S.scaleFixed = false;
      compute();
      reveal(); newSignals();
    } catch (e) {
      S.err = (e && e.message) || 'network error';
      render();
    } finally {
      S.scanning = false; busy(false);
    }
  }

  function compute() {
    const now = Math.floor(Date.now() / 1000);
    S.res = TPEngine.analyze({ ...S.raw, now, mode: S.mode });
    S.v3 = MK[S.market].v3 && S.c1d && S.c1d.length ? TPEngine.analyzeV3({ c15: S.raw.c15, c240: S.raw.c240, c1d: S.c1d, now, market: S.market }) : null;
    S.scale = 1; S.scaleFixed = false;
    if (fin(S.live) && S.live > 0) { S.scale = S.live / S.res.C[S.res.f].c; S.scaleFixed = true; }
    render();
    if (FC.open && FC.chart) fcDraw(false);
  }

  // ───── Live price (gold: Kraken index price via WebSocket · BTC & S&P: Kraken ticker every 5 s) ─────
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
  function ring(conf, hex, small, label) {
    const R = 44, L = 2 * Math.PI * R, f = Math.max(0, Math.min(100, fin(conf) ? conf : 0)) / 100;
    return `<div class="ring${small ? ' mini' : ''}"><svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="${R}" fill="none" stroke="#1C2538" stroke-width="8"/>` +
      `<circle cx="50" cy="50" r="${R}" fill="none" stroke="${hex}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(L * f).toFixed(1)} ${L.toFixed(1)}" style="filter:drop-shadow(0 0 5px ${hex})"/></svg>` +
      `<b><span>${fin(conf) ? Math.round(conf) : 0}%${small ? '' : `<small>${label || 'confidence'}</small>`}</span></b></div>`;
  }
  const arrow = (v) => v > 0.15 ? '<b class="up">▲</b>' : v < -0.15 ? '<b class="dn">▼</b>' : '<b class="mu">•</b>';
  const dirW = (v) => v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
  const chartBox = (id, cap, span) => `<div class="chart"><div class="cap"><span>${cap} · ${span || 'last 12 h · 15m'}</span><button class="cfull" type="button">⤢ Full chart</button></div><canvas id="${id}"></canvas></div>`;

  function errorCard() {
    return `<div class="card"><b class="au">Couldn't reach Kraken</b><div class="mu" style="font-size:13px;margin-top:4px">${S.err.replace(/[<>&]/g, '')}. Check your connection and tap scan again.</div></div>`;
  }

  // ───── Position size ─────
  const usd = (x) => '$' + x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function sizeCalc(entry, stop, target) {
    const m = MK[S.market], fee = m.fee / 100, dist = Math.abs(entry - stop);
    if (!(entry > 0) || !(dist > 0)) return null;
    if (S.lost.d !== utcDay()) S.lost = { d: utcDay(), usd: 0 };
    const room = Math.max(0, S.risk.limit - S.lost.usd);
    const risk = Math.min(S.risk.usd, room);
    const qty = risk / (dist + fee * (entry + stop));              // loss at the stop, both fees included = risk
    const win = fin(target) ? qty * Math.abs(target - entry) - qty * fee * (entry + target) : NaN;
    return { qty, pos: qty * entry, risk, win, room, capped: risk < S.risk.usd, blocked: room <= 0, lev: qty * entry / S.risk.acct,
      left: S.risk.usd > 0 ? Math.floor(room / S.risk.usd) : 0, fees: qty * fee * 2 * entry };
  }
  function sizeHtml(entry, stop, target, side) {
    const z = sizeCalc(entry, stop, target), m = MK[S.market];
    if (!z) return '';
    if (z.blocked) return `<div class="size bad"><b>Daily loss limit reached</b><div>You've lost ${usd(S.lost.usd)} today, the full ${usd(S.risk.limit)} limit. No more trades today.</div></div>`;
    return `<div class="size${z.capped ? ' warn' : ''}"><div class="szk">Position size at ${usd(z.risk)} risk</div>` +
      `<div class="szv num">${side} ${z.qty.toLocaleString('en-US', { maximumFractionDigits: m.qdp, minimumFractionDigits: m.qdp })} ${m.unit}</div>` +
      `<div class="szs">≈ ${usd(z.pos)} position${z.lev > 1 ? ` · <b class="au">${z.lev.toFixed(1)}× your account (needs leverage)</b>` : ` · ${(z.lev * 100).toFixed(0)}% of your account`}</div>` +
      `<div class="szs">Lose <b class="dn">${usd(z.risk)}</b> at the stop · win <b class="up">${fin(z.win) ? usd(z.win) : '—'}</b> at the target · fees included</div>` +
      (z.capped ? `<div class="szs au">Only ${usd(z.room)} left before today's ${usd(S.risk.limit)} limit, so the size is cut to fit.</div>` :
        `<div class="szs mu">${usd(z.room)} left today before the ${usd(S.risk.limit)} daily limit · room for ${z.left} full loss${z.left === 1 ? '' : 'es'}</div>`) + '</div>';
  }

  // ───── Win chance wording ─────
  function wcText(wc, ifTaken, brain) {
    if (!wc) return brain === 'tp15' ? 'Scores under 60 aren\u2019t traded, so there\u2019s no track record for them.' : 'Too weak to trade: no track record at this score.';
    const r = (wc.avgR >= 0 ? '+' : '−') + Math.abs(wc.avgR).toFixed(2) + 'R';
    const n = wc.n.toLocaleString('en-US');
    const flat = brain === 'quick' && S.market === 'btc' ? ' On BTC the score doesn\u2019t change the odds.' : '';
    return `${ifTaken ? 'If taken: ' : ''}${wc.p.toFixed(0)}% of ${n} past ${MK[S.market].word} signals scored ${wc.lo}–${wc.hi} won · average ${r} per trade after fees (${wc.span}).${flat} ` +
      `<span class="mu">${brain === 'quick' ? 'Wins include trades closed by the stop ladder at a locked profit, so watch the average result.' : 'Targets are 2× the stop, so about 36% wins breaks even.'}</span>`;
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
      ['US news', `<b class="${v.news ? 'dn' : 'up'}">●</b>`, v.news ? 'pause' : 'clear'],
    ];
    const reason = q.news ? `News pause · ${q.news.name} at ${hhmm(q.news.t)} · new signals back at ${hhmm(newsBack(q.news))}` : q.reason;
    out.innerHTML =
      `<div class="card verdict">${q.wc ? ring(q.wc.p, HEX[k], false, 'win chance') : ring(q.conf, HEX.mu, false, 'score')}<div><div class="vword" style="color:${COL[k]}">${word}</div>` +
      `<div class="vsub">${reason}</div><span class="chip" style="color:${COL[k]}">SCORE ${Math.round(q.conf)} · GRADE ${q.grade} · ${S.mode.toUpperCase()}</span>` +
      `<div class="wcline">${wcText(q.wc, d === 0, 'quick')}</div>` +
      `<div class="since num" id="qSince"></div></div></div>` +
      `<div class="card rows"><div class="row"><span class="k">Best entry</span><span class="v" id="qEntry"></span></div>` +
      `<div class="row"><span class="k">Valid for</span><span class="v num" id="qValid"></span></div>` +
      `<div class="tiles"><div class="tile"><div class="k">Target</div><div class="v num up">${d ? '+' + q.tpPct.toFixed(2) + '%' : '—'}</div><div class="s num">${d ? fmt(disp(q.tp)) : 'no trade'}</div></div>` +
      `<div class="tile"><div class="k">Stop</div><div class="v num dn">${d ? '−' + q.slPct.toFixed(2) + '%' : '—'}</div><div class="s num">${d ? fmt(disp(q.sl)) : 'no trade'}</div></div></div>` +
      (d ? `<div class="steps">${q.steps.map((s, i) => `<div>at ${fmt(disp(s.trigP))}<b>stop → ${fmt(disp(s.lockP))}</b></div>`).join('')}</div>` +
        `<div class="mu" style="font-size:12px;margin-top:8px">Stop ladder: when price reaches each level, move your stop there (locks +0.5R, +1.5R, +2.5R). If nothing is hit, close the trade after ${q.holdH} hours.</div><div id="qSize"></div>` : '') +
      `<div class="edge ${MK[S.market].edge && S.mode === 'Strict' ? 'ok' : 'no'}">${MK[S.market].edge && S.mode !== 'Strict' ? MK[S.market].quickOther : MK[S.market].quickTest}</div></div>` +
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
      const pz = pauseNow(Date.now() / 1000);
      const lk = t.trendUp ? 'up' : t.trendDn ? 'dn' : 'mu';
      const trig = t.trendUp ? `<span class="up">BUY</span> if a 15m candle closes above (and confidence 60%+)` : t.trendDn ? `<span class="dn">SELL</span> if a 15m candle closes below (and confidence 60%+)` : 'No 1H trend yet';
      const lvl = t.trendUp ? t.trigHigh : t.trendDn ? t.trigLow : NaN;
      html += `<div class="status"><div class="shead"><div><div class="sword">◆ WAITING</div><div class="ssub">${pz ? `No trade open · news pause until ${hhmm(newsBack(pz))}` : 'No trade open · watching for a breakout'}</div><div class="since num" id="tSince"></div></div>${t.wcLean ? ring(t.wcLean.p, HEX[lk], true) : ring(t.lean, HEX.mu, true)}</div></div>` +
        `<div class="card rows"><div class="row"><span class="k">${trig}</span><span class="v num">${fmt(disp(lvl))}</span></div>` +
        `<div class="row"><span class="k">1H trend</span><span class="v ${lk}">${t.trendUp ? '▲ Up' : t.trendDn ? '▼ Down' : '—'}</span></div>` +
        `<div class="row"><span class="k">4H trend</span><span class="v ${t.h4 > 0 ? 'up' : t.h4 < 0 ? 'dn' : 'mu'}">${t.h4 > 0 ? '▲ Up' : t.h4 < 0 ? '▼ Down' : 'Mixed'}</span></div>` +
        `<div class="row"><span class="k">Next candle closes in</span><span class="v num" id="tCount"></span></div></div>`;
    } else {
      const enter = t.state === 'enter';
      const cls = enter ? (t.dir === 1 ? 'buy' : 'sell') : 'miss';
      const word = enter ? (t.dir === 1 ? '▲ BUY NOW' : '▼ SELL NOW') : '✕ MISSED';
      const sub = enter ? 'Entry window open' : `Don't enter · ${t.missReason || 'trade still running'}`;
      html += `<div class="status ${cls}"><div class="shead"><div><div class="sword" style="color:${enter ? COL[k] : COL.au}">${word}</div><div class="ssub" id="tSub">${sub}</div><div class="since num" id="tSince"></div></div>${ring(t.wcTrade ? t.wcTrade.p : t.conf, HEX[enter ? k : 'au'], true)}</div>` +
        `<div class="track"><em style="left:50%"></em><i id="tDot" style="left:50%"></i></div><div class="tlab"><span>STOP</span><span>entry</span><span>TARGET</span></div></div>` +
        `<div class="card rows"><div class="row"><span class="k">${t.dir === 1 ? 'Buy' : 'Sell'} at</span><span class="v num">${fmt(disp(t.entry))}</span></div>` +
        `<div class="row"><span class="k">Take profit</span><span class="v num up">${fmt(disp(t.tp))} · +${t.tpPct.toFixed(2)}%</span></div>` +
        `<div class="row"><span class="k">Stop loss</span><span class="v num dn">${fmt(disp(t.sl))} · −${t.slPct.toFixed(2)}%</span></div>` +
        (enter ? `<div class="row"><span class="k">Too late past</span><span class="v num au">${fmt(disp(t.late))}</span></div>` +
          `<div class="row"><span class="k">Time left to enter</span><span class="v num" id="tCount"></span></div><div id="tSize"></div>` : '') +
        `<div class="row"><span class="k">Win chance</span><span class="v">${t.wcTrade ? t.wcTrade.p.toFixed(0) + '% · ' : ''}score ${Math.round(t.conf)} (${t.grade})</span></div>` +
        `<div class="wcline" style="padding:0 4px">${wcText(t.wcTrade, false, 'tp15')}</div></div>`;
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
      `</div><div class="mu" style="font-size:12px;margin-top:8px">Totals add up each trade's % move after Kraken Prop fees (${t.fee}% per side). Rules: stop 3 ATR, target 2R, confidence 60%+, no weekends, no new signals 1 h either side of US news.</div>` +
      `<div class="edge ${MK[S.market].edge ? 'ok' : 'no'}">${MK[S.market].tpTest}</div></div>`;
    out.innerHTML = html;
    drawTPChart();
  }

  // ───── Trend Pulse 4H (v3.1) screen ─────
  function v3Unavailable() {
    return `<div class="card"><b class="au">Not available for the S&amp;P 500</b><div class="mu" style="font-size:13px;margin-top:6px">Trend Pulse 4H lost money on Kraken's S&amp;P data in testing (profit factor 0.33 over the past year), so it's switched off here. Use it on gold or BTC.</div></div>`;
  }
  function renderV3() {
    const out = $('#vOut');
    if (!MK[S.market].v3) { out.innerHTML = v3Unavailable(); return; }
    if (S.err && !S.v3) { out.innerHTML = errorCard(); return; }
    if (!S.v3) return;
    const v = S.v3, t = v.trade, rules = v.rules;
    const exits = v.events.filter((e) => e.type === 'exit');
    v.lastExit = exits.length ? exits[exits.length - 1].t : (v.H[0] ? v.H[0].t : 0);
    let html = '';
    if (v.state === 'waiting') {
      const c = v.cond, want = c ? c.trend : 0, ok = (x) => x === want;
      const rows = c ? [
        ['4H trend (SuperTrend)', true, want === 1 ? '▲ up' : '▼ down'],
        ['EMA 21 vs EMA 55', ok(c.ema), c.ema === 1 ? '21 above 55' : '21 below 55'],
        ['RSI vs 50', ok(c.rsi), c.rsi === 1 ? 'above 50' : 'below 50'],
        ['Price vs EMA 200', ok(c.base), c.base === 1 ? 'above' : 'below'],
        ['Daily trend agrees', ok(c.daily), c.daily === 1 ? '▲ up' : c.daily === -1 ? '▼ down' : '—'],
        ['Trend strength (ADX over 25)', c.adx > 25, c.adx.toFixed(0)],
      ] : [];
      const n = rows.filter((x) => x[1]).length, side = want === 1 ? 'BUY' : 'SELL';
      html += `<div class="status"><div class="shead"><div><div class="sword">◆ WAITING</div><div class="ssub">No open trade · next 4H check in <span class="num" id="vNext"></span></div><div class="since num" id="vSince"></div></div>${ring(n / 6 * 100, HEX[want === 1 ? 'up' : 'dn'], true)}</div></div>` +
        `<div class="card"><h3>NEXT ${side} NEEDS ALL 6 · ${n} OF 6 RIGHT NOW</h3><div class="cond">` +
        rows.map((x) => `<div><span>${x[0]}</span><span class="${x[1] ? 'up' : 'dn'}">${x[1] ? '✓' : '✕'} ${x[2]}</span></div>`).join('') + '</div>' +
        (n === 6 ? `<div class="mu" style="font-size:12px;margin-top:8px">All 6 agree, but this trend move already had its signal. The next one comes after the 4H trend flips.</div>` : '') + '</div>';
    } else {
      const d = t.d, k = d === 1 ? 'up' : 'dn', word = d === 1 ? 'Buy' : 'Sell';
      const pc = (p) => (Math.abs(p - t.e) / t.e * 100).toFixed(2) + '%';
      const enter = v.state === 'enter';
      const head = enter ? (d === 1 ? '▲ BUY NOW' : '▼ SELL NOW') : (d === 1 ? '▲ LONG RUNNING' : '▼ SHORT RUNNING');
      const sub = enter ? '4H signal · entry window open' : 'In a trade · manage it, don’t open a new one';
      html += `<div class="status ${d === 1 ? 'buy' : 'sell'}"><div class="shead"><div><div class="sword" style="color:${COL[k]}">${head}</div><div class="ssub">${sub}</div><div class="since num" id="vSince"></div>${v.track ? `<div class="wcline">Win chance ${v.track.p.toFixed(0)}%: that's how many of ${v.track.n} past TP 4H ${MK[S.market].word} trades won · average ${v.track.avgR >= 0 ? '+' : '−'}${Math.abs(v.track.avgR).toFixed(2)}R (${v.track.span}).</div>` : ''}</div>` +
        `<div style="text-align:right;flex:none"><div class="num" id="vNowR" style="font-size:24px;font-weight:700"></div><div class="mu" style="font-size:11px">profit now</div></div></div>` +
        `<div class="track"><em style="left:${(100 / (rules.rr + 1)).toFixed(1)}%"></em><i id="vDot" style="left:0%"></i></div><div class="tlab"><span>STOP −1R</span><span>entry</span><span>TARGET +${rules.rr}R</span></div>` +
        `<div class="alertline" id="vAlert"></div></div>` +
        `<div class="card rows"><div class="row"><span class="k">${word} at</span><span class="v num">${fmt(disp(t.e))}</span></div>` +
        `<div class="row"><span class="k">Stop ${t.step ? 'now (moved up)' : 'loss'}</span><span class="v num ${t.step ? 'up' : 'dn'}">${fmt(disp(t.sl))} · ${t.step ? 'locks +' + rules.steps[t.step - 1][1] + 'R' : '−' + pc(t.sl)}</span></div>` +
        `<div class="row"><span class="k">Target (${rules.rr}R)</span><span class="v num up">${fmt(disp(t.tp))} · +${pc(t.tp)}</span></div>` +
        (fin(t.nextTrig) ? `<div class="row"><span class="k">Next step</span><span class="v num au">at ${fmt(disp(t.nextTrig))} → stop to ${fmt(disp(t.nextLock))}</span></div>` : '') +
        (enter ? `<div class="row"><span class="k">Too late past</span><span class="v num au">${fmt(disp(t.late))}</span></div><div class="row"><span class="k">Time left to enter</span><span class="v num" id="vCount"></span></div>` : '') +
        (enter ? '<div id="vSize"></div>' : '') + `<div class="steps">${rules.steps.map((s, i) => `<div class="${t.step > i ? 'hit' : ''}">${t.step > i ? '✓ ' : ''}at +${s[0]}R<b>stop → +${s[1]}R</b></div>`).join('')}</div></div>`;
    }
    html += chartBox('vChart', 'TP 4H levels and signals', 'last 7 days · 4H');
    const n = v.trades.length, wr = n ? Math.round(100 * v.wins / n) + '%' : '—';
    html += `<div class="card"><h3>LAST ${Math.round(v.days)} DAYS · REPLAYED ON KRAKEN DATA</h3><div class="stats">` +
      `<div class="stat"><div class="v">${n}</div><div class="k">trades</div></div>` +
      `<div class="stat"><div class="v ${n && v.wins / n >= 0.4 ? 'up' : 'mu'}">${wr}</div><div class="k">${v.wins}W ${v.losses}L</div></div>` +
      `<div class="stat"><div class="v ${v.totR >= 0 ? 'up' : 'dn'}">${v.totR >= 0 ? '+' : '−'}${Math.abs(v.totR).toFixed(1)}R</div><div class="k">after fees</div></div></div>` +
      `<div class="mu" style="font-size:12px;margin-top:8px">${MK[S.market].v3} R = what you risk per trade: at $20 risk, +1R is +$20.</div></div>` +
      `<details><summary>How Trend Pulse 4H trades</summary><ul class="rules">` +
      `<li>Checks once every 4 hours, when a 4H candle closes.</li>` +
      `<li><b>BUY</b> when all 6 agree: 4H SuperTrend up, EMA 21 above EMA 55, RSI above 50, price above EMA 200, daily SuperTrend up, ADX over 25. <b>SELL</b> is the mirror. One signal per trend move.</li>` +
      `<li>Stop: 1.5 × ATR (−1R). Target: ${rules.rr}R.</li>` +
      `<li>Stop ladder: at +1.5R move the stop to +0.5R, at +2.5R to +1.5R, at +3.5R to +2.5R.</li>` +
      `<li>Exit early if the 4H trend flips. Don't enter after 4 hours, or once price is already 1R in your favour.</li></ul></details>`;
    out.innerHTML = html;
    drawV3Chart();
  }
  function drawV3Chart() {
    const v = S.v3; if (!v || !v.H.length) return;
    const H = v.H, L = [], last = H.length - 1;
    if (v.state !== 'waiting') {
      const t = v.trade, from = Math.max(0, last - Math.floor((H[last].t - t.T) / 14400) - 1);
      L.push({ p: t.tp, c: HEX.up, t: 'TARGET', w: 2 }, { p: t.sl, c: HEX.dn, t: t.step ? 'STOP ↑' : 'STOP', w: 2 }, { p: t.e, c: HEX.cy, t: 'ENTRY', dash: [5, 4] });
      if (fin(t.nextTrig)) L.push({ p: t.nextTrig, c: HEX.au, t: 'STEP ' + (t.step + 1), dash: [2, 3], w: 1 });
      L.forEach((x) => { x.from = from; });
    }
    const marks = [];
    v.sigs.forEach((s) => { if (s.sig) marks.push({ i: s.j, type: 'sig', dir: s.sig }); });
    v.trades.forEach((tr) => {
      let i = last; while (i > 0 && H[i].t >= tr.tEnd) i--;
      marks.push({ i, type: tr.R > 0 ? 'tp' : 'sl', dir: tr.d });
    });
    drawChart('vChart', L, marks, { C: H, n: 42, line: v.emaFast, up: (i) => (v.sigs[i] ? v.sigs[i].dir4h === -1 : true), forming: -1 });
  }

  // ───── Live bits, refreshed every second ─────
  function tick() {
    $('#px').textContent = fin(S.live) ? fmt(S.live) : S.res ? fmt(disp(S.res.C[S.res.f].c)) : '—';
    const fresh = fin(S.live) && Date.now() - S.liveAt < 15000;
    $('#dot').className = 'dot' + (fresh ? ' on' : '');
    $('#liveTxt').textContent = fresh ? 'live' : S.res ? 'last scan' : 'offline';
    newsBar(Date.now() / 1000);
    if (!S.res) return;
    const now = Date.now() / 1000, r = S.res, px = pxE();
    const candleEnd = r.C[r.f].t + 900;
    const stale = r.forming && now >= candleEnd;
    $('#qStale').classList.toggle('show', stale);
    $('#tStale').classList.toggle('show', stale);
    $('#vStale').classList.toggle('show', stale && !!S.v3);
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
    // Trend Pulse 4H live bits
    const v = S.v3;
    if (v && S.tab === 'v3') {
      const tr = v.trade, vn = $('#vNext'), vs = $('#vSince'), vc = $('#vCount');
      if (vn) vn.textContent = dur(v.nextCheck - now);
      if (vs) {
        const since = v.state === 'waiting' ? v.lastExit : tr.T;
        const word = v.state === 'waiting' ? 'WAITING' : v.state === 'enter' ? (tr.d === 1 ? 'BUY NOW' : 'SELL NOW') : 'In this trade';
        vs.textContent = `⏱ ${word} for ${dur(now - since)} · since ${hhmm(since)}`;
      }
      if (vc) vc.textContent = mmss(tr.windowEnd - now);
      if (tr && fin(tr.e)) {
        const nowR = (px - tr.e) * tr.d / tr.risk, nr = $('#vNowR');
        if (nr) { nr.textContent = (nowR >= 0 ? '+' : '−') + Math.abs(nowR).toFixed(2) + 'R'; nr.style.color = nowR >= 0 ? COL.up : COL.dn; }
        const dt = $('#vDot'); if (dt) dt.style.left = (Math.max(0, Math.min(1, (nowR + 1) / (v.rules.rr + 1))) * 100).toFixed(1) + '%';
        const al = $('#vAlert');
        if (al) {
          let msg = '';
          if (tr.d === 1 ? px <= tr.sl : px >= tr.sl) msg = 'Price is at your stop: the trade has likely closed. Scan again.';
          else if (fin(tr.nextTrig) && (tr.d === 1 ? px >= tr.nextTrig : px <= tr.nextTrig)) msg = `Price reached +${tr.nextTrigR}R: move your stop to ${fmt(disp(tr.nextLock))} now.`;
          else if (v.state === 'enter' && (tr.d === 1 ? px >= tr.late : px <= tr.late)) msg = 'Price already ran past the late line: don’t chase this one.';
          else if (v.state === 'enter' && now >= tr.windowEnd) msg = 'The 4-hour entry window has ended: don’t enter now.';
          al.textContent = msg; al.classList.toggle('show', !!msg);
        }
      }
    }
    // Position sizes follow the live price
    const qz = $('#qSize'); if (qz && q.d && !stale) qz.innerHTML = sizeHtml(disp(px), disp(q.sl), disp(q.tp), q.d === 1 ? 'Buy' : 'Sell');
    const tz = $('#tSize'); if (tz && t.dir) tz.innerHTML = sizeHtml(disp(px), disp(t.sl), disp(t.tp), t.dir === 1 ? 'Buy' : 'Sell');
    const vz = $('#vSize'); if (vz && v && v.trade && v.trade.d) vz.innerHTML = sizeHtml(disp(px), disp(v.trade.sl), disp(v.trade.tp), v.trade.d === 1 ? 'Buy' : 'Sell');
    if (S.tab === 'quick' && $('#qChart')) drawQuickChart();
    if (S.tab === 'tp15' && $('#tChart')) drawTPChart();
    if (S.tab === 'v3' && $('#vChart')) drawV3Chart();
    fcLive();
  }

  // ───── Mini chart ─────
  function drawChart(id, levels, marks, src) {
    const cv = document.getElementById(id);
    if (!cv || !S.res) return;
    cv._args = [levels, marks, src];
    if (!cv._ro) { cv._ro = new ResizeObserver(() => drawChart(id, cv._args[0], cv._args[1], cv._args[2])); cv._ro.observe(cv); }
    if (cv.clientWidth === 0) return;
    const r = S.res, C = src ? src.C : r.C, nb = src ? src.n : 48, s0 = Math.max(0, C.length - nb);
    const line = src ? src.line : r.ema21, upAt = src ? src.up : (i) => r.F[i].qRaw >= 0, formingI = src ? src.forming : (r.forming ? r.f : -1);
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
        const e0 = line[i - 1], e1 = line[i];
        if (!fin(e0) || !fin(e1)) continue;
        g.strokeStyle = (upAt(i) ? 'rgba(0,230,138,' : 'rgba(255,77,109,') + a + ')';
        g.lineWidth = w; g.lineCap = 'round'; g.beginPath(); g.moveTo(X(i - 1), Y(e0)); g.lineTo(X(i), Y(e1)); g.stroke();
      }
    }
    for (let i = s0; i < C.length; i++) {                // candles
      const c = C[i], up = c.c >= c.o, col = up ? HEX.up : HEX.dn, x = X(i);
      g.globalAlpha = i === formingI ? 0.55 : 1;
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

  // ───── History tab: every recent signal, replayed with the tested exits ─────
  const BRAIN = { quick: 'QUICK', tp15: 'TP15', v3: 'TP 4H' };
  const WHY = { target: 'target hit', stop: 'stopped out', 'ladder stop': 'ladder stop · profit locked', 'stop (locked profit)': 'ladder stop · profit locked', time: '24 h limit', flip: '4H trend flipped' };
  const when = (t) => `${dayName(t)} · ${hhmm(t)}`;
  const rTxt = (R) => (R >= 0 ? '+' : '−') + Math.abs(R).toFixed(2) + 'R';
  function hrow(o) {                 // o: {brain, dir, t, e, res: {R, why, t} | null, nowR}
    const side = o.dir === 1 ? '<b class="up">▲ BUY</b>' : '<b class="dn">▼ SELL</b>';
    const right = o.res
      ? `<b class="${o.res.R > 0 ? 'up' : 'dn'}">${o.res.R > 0 ? '✓' : '✕'} ${rTxt(o.res.R)}</b><div class="ht">${WHY[o.res.why] || o.res.why}${o.res.t ? ' · ' + hhmm(o.res.t) : ''}</div>`
      : `<b class="cy">⏳ open</b><div class="ht">${fin(o.nowR) ? 'now ' + rTxt(o.nowR) : 'still running'}</div>`;
    return `<div class="hrow"><div>${side} <span class="tag">${BRAIN[o.brain]}</span><div class="ht">${when(o.t)} · at ${o.price}</div></div><div class="hr">${right}</div></div>`;
  }
  function hsum(list) {
    const done = list.filter((x) => x.res), w = done.filter((x) => x.res.R > 0).length, tot = done.reduce((s, x) => s + x.res.R, 0);
    return { n: list.length, done: done.length, w, l: done.length - w, open: list.length - done.length, tot };
  }
  const sumLine = (s) => s.n ? `${s.n} signal${s.n === 1 ? '' : 's'} · <b class="up">${s.w} ✓</b> <b class="dn">${s.l} ✕</b>${s.open ? ` · ${s.open} open` : ''} · <b class="${s.tot >= 0 ? 'up' : 'dn'}">${rTxt(s.tot)}</b> after fees` : 'no signals yet';

  // Replayed history (#10): the same rules worked out on the candles from the last scan
  function replayList() {
    const r = S.res, out = [], px = pxE();
    if (!r) return out;
    const nowR = (h) => (fin(px) ? (px - h.e) * h.dir / Math.abs(h.e - h.sl) : NaN);
    for (const h of r.quickHist) out.push({ brain: 'quick', dir: h.dir, t: h.t, e: h.e, price: fmt(disp(h.e)), res: h.res, nowR: h.res ? NaN : nowR(h) });
    for (const h of r.tp15.hist) out.push({ brain: 'tp15', dir: h.dir, t: h.t, e: h.e, price: fmt(disp(h.e)), res: h.res, nowR: h.res ? NaN : nowR(h) });
    if (S.v3) {
      for (const tr of S.v3.trades) out.push({ brain: 'v3', dir: tr.d, t: tr.T, e: tr.e, price: fmt(disp(tr.e)), res: { R: tr.R, why: tr.why, t: tr.tEnd } });
      const c = S.v3.trade;
      if (c && fin(c.e)) out.push({ brain: 'v3', dir: c.d, t: c.T, e: c.e, price: fmt(disp(c.e)), res: null, nowR: fin(px) ? (px - c.e) * c.d / c.risk : NaN });
    }
    return out.sort((a, b) => b.t - a.t);
  }
  function replayCard() {
    const head = '<div class="hhead"><h3>SIGNAL HISTORY · REPLAYED</h3><button class="cfull" type="button">⤢ On the chart</button></div>';
    if (!S.res) return `<div class="card">${head}<p class="mu" style="font-size:13px;margin:0">Tap <b>Refresh</b> to replay the recent signals.</p></div>`;
    const all = replayList(), f = S.hFilter || 'all', list = f === 'all' ? all : all.filter((x) => x.brain === f);
    const span = S.res.C.length > 60 ? Math.round((S.res.C[S.res.k].t - S.res.C[60].t) / 86400) : 0;
    const chips = [['all', 'All'], ['quick', 'Quick'], ['tp15', 'TP15'], ...(MK[S.market].v3 ? [['v3', 'TP 4H']] : [])]
      .map(([k, l]) => `<button data-h="${k}" class="${k === f ? 'on' : ''}">${l}</button>`).join('');
    return `<div class="card">${head}<div class="seg hseg" id="hFilter">${chips}</div>` +
      `<div class="mu" style="font-size:12px;margin:10px 0">Every signal the rules gave on the last ${span} days of ${MK[S.market].word} candles (TP 4H: its last months), followed with the tested exits after fees. Quick uses your ${S.mode} mode and counts the first candle of each BUY/SELL run. Worked out afterwards from the candles, so it’s a replay, not proof.</div>` +
      `<div class="rsum">${sumLine(hsum(list))}</div>` +
      (list.length ? `<div class="hlist">${list.slice(0, S.histAll ? 1000 : 25).map(hrow).join('')}</div>` + (list.length > 25 && !S.histAll ? `<button class="rbtn more" id="histMore">Show all ${list.length}</button>` : '') : '') + '</div>';
  }
  function renderHist() {
    $('#hOut').innerHTML = replayCard();
    const hm = $('#histMore'); if (hm) hm.addEventListener('click', () => { S.histAll = true; renderHist(); });
    const hf = $('#hFilter'); if (hf) hf.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.hFilter = b.dataset.h; store.set('hFilter', S.hFilter); S.histAll = false; renderHist(); });
  }

  // ───── Sound when a new BUY or SELL appears ─────
  let actx = null;
  function unlockAudio() {
    try {
      if (!actx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC(); }
      if (actx && actx.state === 'suspended') actx.resume();
    } catch (e) { /* no audio */ }
  }
  document.addEventListener('pointerdown', unlockAudio, { passive: true });
  function chime(dir) {
    if (navigator.vibrate) try { navigator.vibrate([90, 60, 90]); } catch (e) { /* not allowed */ }
    if (!actx) return;
    const t0 = actx.currentTime + 0.02, notes = dir === -1 ? [880, 698.5, 523.3] : [523.3, 698.5, 880];
    notes.forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain(), at = t0 + i * 0.13;
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.28, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
      o.connect(g); g.connect(actx.destination); o.start(at); o.stop(at + 0.5);
    });
  }
  S.heard = store.get('heard', []);
  function newSignals() {                  // one chime per new signal (a Quick run, a TP15 entry, a TP 4H entry)
    const r = S.res, mk = S.market, now = Date.now() / 1000, keys = [];
    if (!r) return;
    if (r.quick.d && now - (r.C[r.k].t + 900) < 900) keys.push([`${mk}:q:${r.quick.streakSince}:${r.quick.d}`, r.quick.d]);
    const h = r.tp15.hist[r.tp15.hist.length - 1];
    if (r.tp15.state === 'enter' && h) keys.push([`${mk}:t:${h.t}`, h.dir]);
    if (S.v3 && S.v3.state === 'enter' && S.v3.trade) keys.push([`${mk}:v:${S.v3.trade.T}`, S.v3.trade.d]);
    const fresh = keys.filter(([k]) => !S.heard.includes(k));
    if (!fresh.length) return;
    S.heard = S.heard.concat(fresh.map(([k]) => k)).slice(-60); store.set('heard', S.heard);
    if (S.sound) chime(fresh[0][1]);
  }

  // ───── Reveal animation after a scan ─────
  function reveal() {
    const id = S.tab === 'quick' ? '#qOut' : S.tab === 'tp15' ? '#tOut' : S.tab === 'v3' ? '#vOut' : '#hOut';
    const el = $(id); if (!el) return;
    el.classList.remove('reveal'); void el.offsetWidth; el.classList.add('reveal');
    clearTimeout(el._rv); el._rv = setTimeout(() => el.classList.remove('reveal'), 1600);
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.querySelectorAll('.ring b span').forEach((sp) => {                // count the ring's number up
      const m = sp.firstChild && sp.firstChild.nodeType === 3 ? sp.firstChild.nodeValue.match(/^(\d+)%$/) : null;
      if (!m) return;
      const to = +m[1], t0 = performance.now();
      const step = (t) => { const k = Math.min(1, (t - t0) / 900), e = 1 - Math.pow(1 - k, 3); sp.firstChild.nodeValue = Math.round(to * e) + '%'; if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
  }

  // ───── Help sheet ─────
  function helpOpen(on) {
    $('#help').hidden = !on; document.body.style.overflow = on ? 'hidden' : '';
    if (on) { $('#help .sheet-in').scrollTop = 0; $('#helpClose').focus(); }
  }
  $('#helpBtn').addEventListener('click', () => helpOpen(true));
  $('#helpLink').addEventListener('click', (e) => { e.preventDefault(); helpOpen(true); });
  $('#helpClose').addEventListener('click', () => helpOpen(false));
  $('#help').addEventListener('click', (e) => { if (e.target.id === 'help') helpOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#help').hidden) helpOpen(false); });

  // ───── Full interactive chart (TradingView Lightweight Charts, Apache 2.0, kept in lib/) ─────
  const TFN = { 15: '15m', 60: '1H', 240: '4H', 1440: '1D' };
  const FC = { chart: null, candles: null, vol: null, ema: null, markers: null, lines: [], tf: 15, open: false, data: [], byTime: new Map() };
  let lwcLoading = null;
  function loadLwc() {
    if (window.LightweightCharts) return Promise.resolve();
    if (!lwcLoading) lwcLoading = new Promise((ok, bad) => {
      const sc = document.createElement('script'); sc.src = 'lib/lightweight-charts.js';
      sc.onload = ok; sc.onerror = () => { lwcLoading = null; bad(new Error('chart library')); };
      document.head.appendChild(sc);
    });
    return lwcLoading;
  }
  const tzShift = (t) => t - new Date(t * 1000).getTimezoneOffset() * 60;   // the chart library shows UTC, so shift to your time
  async function tfCandles(tf) {
    const r = S.raw, m = MK[S.market];
    if (tf === 15) return r.c15;
    if (tf === 60) return r.c60;
    if (tf === 240) return r.c240;
    if (S.c1d && S.c1d.length) return S.c1d;
    if (!S.d1x || S.d1x.key !== S.market + S.feed) {
      const c = S.feed === 'fut' ? await futC('spot', m.fut, '1d', 86400, 720) : await ohlc(m.pair, 1440, m.ac);
      S.d1x = { key: S.market + S.feed, c };
    }
    return S.d1x.c;
  }
  function makeChart() {
    const L = window.LightweightCharts;
    FC.chart = L.createChart($('#fcChart'), {
      autoSize: true,
      layout: { background: { type: 'solid', color: '#0B1120' }, textColor: '#8892A6', fontSize: 11, attributionLogo: true },
      grid: { vertLines: { color: 'rgba(28,37,56,.55)' }, horzLines: { color: 'rgba(28,37,56,.55)' } },
      rightPriceScale: { borderColor: '#1C2538', scaleMargins: { top: 0.08, bottom: 0.2 } },
      timeScale: { borderColor: '#1C2538', timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: 0 },
      handleScale: { pinch: true, mouseWheel: true, axisPressedMouseMove: true, axisDoubleClickReset: true },
      handleScroll: { horzTouchDrag: true, vertTouchDrag: false, mouseWheel: true, pressedMouseMove: true },
      kineticScroll: { touch: true, mouse: false },
    });
    FC.candles = FC.chart.addSeries(L.CandlestickSeries, { upColor: '#00E68A', downColor: '#FF4D6D', borderVisible: false, wickUpColor: '#00E68A', wickDownColor: '#FF4D6D',
      autoscaleInfoProvider: (base) => {                 // keep entry, target and stop on screen with the candles
        const r = base();
        if (r && r.priceRange && FC.lvl) { r.priceRange.minValue = Math.min(r.priceRange.minValue, FC.lvl[0]); r.priceRange.maxValue = Math.max(r.priceRange.maxValue, FC.lvl[1]); }
        return r;
      } });
    FC.vol = FC.chart.addSeries(L.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    FC.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    FC.ema = FC.chart.addSeries(L.LineSeries, { color: 'rgba(34,211,238,.8)', lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    FC.markers = L.createSeriesMarkers(FC.candles, []);
    FC.chart.subscribeCrosshairMove((p) => fcLegend(p && p.time !== undefined ? FC.byTime.get(p.time) : null));
  }
  function fcLegend(bar) {
    const b = bar || FC.data[FC.data.length - 1]; if (!b) return;
    const ch = (b.close - b.open) / b.open * 100, f = (x) => fmt(x);
    $('#fcLegend').innerHTML = `${dayName(b._t)} ${hhmm(b._t)} · O ${f(b.open)} H ${f(b.high)} L ${f(b.low)} C <b class="${b.close >= b.open ? 'up' : 'dn'}">${f(b.close)}</b> <span class="${ch >= 0 ? 'up' : 'dn'}">${ch >= 0 ? '+' : '−'}${Math.abs(ch).toFixed(2)}%</span>`;
  }
  // Signals of the brain you opened it from (History: what the filter shows), as arrows with their result
  function fcMarks() {
    const tfs = FC.tf * 60, first = FC.data.length ? FC.data[0]._t : Infinity, out = [];
    const brains = S.tab === 'hist' ? (S.hFilter === 'all' ? ['quick', 'tp15', 'v3'] : [S.hFilter]) : [S.tab];
    const label = { quick: 'Q', tp15: 'T', v3: '4H' };
    for (const x of replayList()) {
      if (!brains.includes(x.brain)) continue;
      const bt = Math.floor((x.t - 1) / tfs) * tfs;                       // the candle the signal closed on
      if (bt < first) continue;
      out.push({ time: tzShift(bt), position: x.dir === 1 ? 'belowBar' : 'aboveBar', shape: x.dir === 1 ? 'arrowUp' : 'arrowDown',
        color: x.dir === 1 ? '#00E68A' : '#FF4D6D', text: label[x.brain] + (x.res ? ' ' + rTxt(x.res.R) : ' open') });
    }
    return out.sort((a, b) => a.time - b.time);
  }
  // The levels of what's on screen now
  function fcLevels() {
    const r = S.res, L = [], add = (p, title, color, style) => { if (fin(p)) L.push({ price: disp(p), title, color, lineStyle: style, lineWidth: 1, axisLabelVisible: true }); };
    const tab = S.tab;
    if (tab === 'quick' && r.quick.d) {
      const q = r.quick; add(q.ref, 'Entry', '#22D3EE', 2); add(q.tp, 'Target', '#00E68A', 0); add(q.sl, 'Stop', '#FF4D6D', 0);
      q.steps.forEach((s, i) => add(s.trigP, `Step ${i + 1} → stop ${fmt(disp(s.lockP))}`, 'rgba(136,146,166,.8)', 1));
    } else if (tab === 'tp15') {
      const t = r.tp15;
      if (t.dir) { add(t.entry, 'Entry', '#22D3EE', 2); add(t.tp, 'Target', '#00E68A', 0); add(t.sl, 'Stop', '#FF4D6D', 0); if (t.state === 'enter') add(t.late, 'Too late', '#FFC94A', 1); }
      else if (t.trendUp) add(t.trigHigh, 'BUY above', '#00E68A', 1); else if (t.trendDn) add(t.trigLow, 'SELL below', '#FF4D6D', 1);
    } else if (tab === 'v3' && S.v3 && S.v3.trade && fin(S.v3.trade.e)) {
      const c = S.v3.trade; add(c.e, 'Entry', '#22D3EE', 2); add(c.tp, 'Target 5R', '#00E68A', 0); add(c.sl, 'Stop', '#FF4D6D', 0);
      if (fin(c.nextTrig)) add(c.nextTrig, `Next step → stop ${fmt(disp(c.nextLock))}`, 'rgba(136,146,166,.8)', 1);
    }
    return L;
  }
  async function fcDraw(fit) {
    const tf = FC.tf, m = MK[S.market];
    document.querySelectorAll('#fcTf button').forEach((b) => b.classList.toggle('on', +b.dataset.tf === tf));
    $('#fcTitle').textContent = `${S.market === 'spx' ? 'S&P 500' : S.market.toUpperCase()} · ${TFN[tf]}`;
    let C;
    try { C = await tfCandles(tf); } catch (e) { $('#fcNote').textContent = `Couldn’t load the ${TFN[tf]} candles. Try again.`; return; }
    if (!FC.open || tf !== FC.tf) return;
    const sc = S.scale;
    FC.data = C.map((x) => ({ time: tzShift(x.t), _t: x.t, open: x.o * sc, high: x.h * sc, low: x.l * sc, close: x.c * sc, v: x.v || 0 }));
    FC.byTime = new Map(FC.data.map((b) => [b.time, b]));
    FC.candles.applyOptions({ priceFormat: { type: 'price', precision: m.dp, minMove: Math.pow(10, -m.dp) } });
    FC.candles.setData(FC.data.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
    const vol = FC.data.some((b) => b.v > 0);
    FC.vol.setData(vol ? FC.data.map((b) => ({ time: b.time, value: b.v, color: b.close >= b.open ? 'rgba(0,230,138,.25)' : 'rgba(255,77,109,.25)' })) : []);
    const e = TPEngine.ema(FC.data.map((b) => b.close), 21);
    FC.ema.setData(FC.data.map((b, i) => (fin(e[i]) ? { time: b.time, value: e[i] } : { time: b.time })));
    FC.markers.setMarkers(fcMarks());
    FC.lines.forEach((l) => FC.candles.removePriceLine(l));
    const lv = fcLevels();
    FC.lvl = lv.length ? [Math.min(...lv.map((o) => o.price)), Math.max(...lv.map((o) => o.price))] : null;
    FC.lines = lv.map((o) => FC.candles.createPriceLine(o));
    if (fit) { const n = FC.data.length; FC.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 110), to: n + 3 }); }
    $('#fcNote').textContent = 'Pinch or scroll to zoom · drag to move · hold for a candle’s prices · cyan line = EMA 21';
    fcLegend(null);
  }
  async function openChart() {
    if (!S.res || !S.raw) return;
    FC.tf = store.get('fcTf_' + S.tab, S.tab === 'v3' ? 240 : 15);
    $('#fc').hidden = false; document.body.style.overflow = 'hidden'; FC.open = true;
    $('#fcNote').textContent = 'Loading the chart…';
    try { await loadLwc(); } catch (e) { $('#fcNote').textContent = 'Couldn’t load the chart. Check your connection and try again.'; return; }
    if (!FC.chart) makeChart();
    await fcDraw(true);
  }
  function closeChart() { $('#fc').hidden = true; document.body.style.overflow = ''; FC.open = false; }
  function fcLive() {                                     // keep the newest candle moving with the live price
    if (!FC.open || !FC.data.length || !fin(S.live) || Date.now() - S.liveAt > 15000) return;
    const tfs = FC.tf * 60, now = Math.floor(Date.now() / 1000), p = S.live;
    let b = FC.data[FC.data.length - 1];
    if (now >= b._t + tfs) {
      const t0 = now - (now % tfs);
      b = { time: tzShift(t0), _t: t0, open: b.close, high: p, low: p, close: p, v: 0 };
      FC.data.push(b); FC.byTime.set(b.time, b);
    }
    b.close = p; b.high = Math.max(b.high, p); b.low = Math.min(b.low, p);
    FC.candles.update({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close });
  }
  document.addEventListener('click', (e) => { if (e.target.closest('.cfull') || e.target.closest('.chart canvas')) openChart(); });
  $('#fcClose').addEventListener('click', closeChart);
  $('#fcFit').addEventListener('click', () => { if (FC.chart) { const n = FC.data.length; FC.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 110), to: n + 3 }); } });
  $('#fcTf').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !FC.chart) return;
    FC.tf = +b.dataset.tf; store.set('fcTf_' + S.tab, FC.tf); fcDraw(true);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && FC.open) closeChart(); });

  // ───── Phone notifications (Web Push through your watcher) ─────
  const pushable = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const inApp = () => window.navigator.standalone === true || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MKN = { gold: 'Gold', btc: 'BTC', spx: 'S&P 500' };
  const mkNames = (l) => l.map((m) => MKN[m]).join(', ');
  const b64bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
  S.nMk = store.get('nMk', ['gold']);
  function nMsg(html, cls) { const el = $('#nMsg'); el.innerHTML = html; el.className = 'wmsg ' + (cls || 'mu'); }
  function nButtons(on) { $('#nOn').textContent = on ? 'Turn on again' : 'Turn on'; $('#nTest').hidden = !on; $('#nOff').hidden = !on; }
  function nMarkets() { document.querySelectorAll('#nMk button').forEach((b) => b.classList.toggle('on', S.nMk.includes(b.dataset.m))); }
  async function pushSub() { if (!pushable()) return null; const reg = await navigator.serviceWorker.ready; return reg.pushManager.getSubscription(); }
  async function postW(path, body) {
    const opt = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    if (window.AbortSignal && AbortSignal.timeout) opt.signal = AbortSignal.timeout(12000);
    return (await fetch(S.watch + path, opt)).json();
  }
  async function nTurnOn() {
    if (!S.watch) return nMsg('Add your watcher link above first (Save &amp; test).', 'dn');
    if (isIOS && !inApp()) return nMsg('On iPhone, notifications only work in the installed app: in Safari tap <b>Share → Add to Home Screen</b>, open TrendPulse from that icon, then tap Turn on here.', 'dn');
    if (!pushable()) return nMsg('This browser can’t show notifications. iPhone needs iOS 16.4 or newer; on Samsung use Chrome.', 'dn');
    if (!S.nMk.length) return nMsg('Pick at least one market.', 'dn');
    const perm = await Notification.requestPermission();          // first thing after the tap: iPhone insists
    if (perm !== 'granted') {
      return nMsg(isIOS ? 'Notifications are blocked. Open iPhone <b>Settings → Notifications → TrendPulse</b>, turn on Allow Notifications, then tap Turn on again.'
        : 'Notifications are blocked. Open the app’s info (or tap the icon left of the address) → <b>Permissions → Notifications → Allow</b>, then tap Turn on again.', 'dn');
    }
    nMsg('Signing this phone up…');
    try {
      const k = await (await fetch(S.watch + '/push/key', { cache: 'no-store' })).json();
      if (!k.ok) return nMsg(k.need === 'kv' ? 'Your watcher needs its storage first: in Cloudflare, bind a KV namespace to your Worker with the name <b>TP</b>, then tap Turn on again.' : 'Your watcher answered with an error. Paste the newest watcher code into Cloudflare.', 'dn');
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (sub && store.get('pushKey', '') !== k.key) { await sub.unsubscribe().catch(() => {}); sub = null; }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64bytes(k.key) });
      store.set('pushKey', k.key);
      const j = await postW('/push/subscribe', { sub: sub.toJSON(), markets: S.nMk });
      if (!j.ok) throw new Error(j.error || 'sign-up refused');
      store.set('nOn', true); store.set('nAt', Date.now()); nButtons(true);
      nMsg(`✓ On · this phone gets ${esc(mkNames(S.nMk))} alerts, even with the app closed. Tap <b>Send a test</b>.`, 'up');
    } catch (e) {
      nMsg(`✕ Couldn’t sign up (${esc(e && e.message || 'no answer')}). Check the watcher link, and that your watcher has the newest code.`, 'dn');
    }
  }
  async function nTest() {
    nMsg('Sending a test…');
    try {
      const sub = await pushSub(); if (!sub) { nButtons(false); return nMsg('This phone isn’t signed up any more. Tap Turn on.', 'dn'); }
      const j = await postW('/push/test', { sub: sub.toJSON() });
      nMsg(j.ok ? '✓ Sent. It should pop up within a few seconds. Nothing? Check Focus / Do Not Disturb and that notifications are allowed for TrendPulse.'
        : `✕ The push service refused it (${esc(j.status || j.error || '?')}). Tap Turn on again.`, j.ok ? 'up' : 'dn');
    } catch (e) { nMsg('✕ Couldn’t reach your watcher.', 'dn'); }
  }
  async function nTurnOff() {
    try { const sub = await pushSub(); if (sub) { await postW('/push/unsubscribe', { sub: sub.toJSON() }).catch(() => {}); await sub.unsubscribe(); } } catch (e) { /* already gone */ }
    store.set('nOn', false); nButtons(false); nMsg('Off · this phone gets no notifications.');
  }
  async function nStart() {                                 // on opening: show the state, and re-confirm the sign-up once a day
    nMarkets();
    if (!store.get('nOn', false)) { nButtons(false); nMsg(pushable() || isIOS ? 'Off.' : 'This browser can’t show notifications.'); return; }
    try {
      const sub = await pushSub();
      if (!sub || Notification.permission !== 'granted') { store.set('nOn', false); nButtons(false); return nMsg('Notifications were switched off on this phone. Tap Turn on to sign up again.', 'dn'); }
      nButtons(true); nMsg(`✓ On · ${esc(mkNames(S.nMk))}`, 'up');
      if (S.watch && Date.now() - store.get('nAt', 0) > 86400000) {
        const k = await (await fetch(S.watch + '/push/key', { cache: 'no-store' })).json();
        if (k.ok && k.key !== store.get('pushKey', '')) return nMsg('Your watcher has a new key. Tap <b>Turn on again</b> to keep getting alerts.', 'dn');
        if (k.ok) { await postW('/push/subscribe', { sub: sub.toJSON(), markets: S.nMk }); store.set('nAt', Date.now()); }
      }
    } catch (e) { /* offline: try next time */ }
  }
  $('#nOn').addEventListener('click', nTurnOn);
  $('#nTest').addEventListener('click', nTest);
  $('#nOff').addEventListener('click', nTurnOff);
  $('#nMk').addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const m = b.dataset.m; S.nMk = S.nMk.includes(m) ? S.nMk.filter((x) => x !== m) : S.nMk.concat(m);
    store.set('nMk', S.nMk); nMarkets();
    if (store.get('nOn', false) && S.nMk.length) {
      try { const sub = await pushSub(); if (sub) { await postW('/push/subscribe', { sub: sub.toJSON(), markets: S.nMk }); nMsg(`✓ Updated · ${esc(mkNames(S.nMk))}`, 'up'); } } catch (x) { nMsg('✕ Couldn’t reach your watcher to update.', 'dn'); }
    } else if (store.get('nOn', false)) nMsg('No market picked: you’ll only get the US news heads-up.', 'au');
  });
  // A tapped notification opens the app on its market and tab
  function openFrom(m, t) {
    if (t && ['quick', 'tp15', 'v3', 'hist'].includes(t) && t !== S.tab) { S.tab = t; store.set('tab', t); }
    if (m && MK[m] && m !== S.market) $(`#mkt button[data-m="${m}"]`).click(); else { render(); scan(); }
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => { const d = e.data || {}; if (d.type === 'open') { closeChart(); helpOpen(false); openFrom(d.market, d.tab); } });

  // ───── Trade calculator (🧮): gold or BTC, size in coins or USD, TP / SL in %, result after fees ─────
  const CK = { gold: { name: 'Gold', unit: 'oz', dp: 2, qdp: 3, fee: 0.02, fut: 'PF_XAUUSD', spot: 'PAXGUSD' }, btc: { name: 'BTC', unit: 'BTC', dp: 1, qdp: 5, fee: 0.04, fut: 'PF_XBTUSD', spot: 'XBTUSD' } };
  const C0 = Object.assign({ mk: 'gold', dir: 1, unit: 'coin', size: '', tp: '', sl: '', entry: {} }, store.get('calc', {}));
  const money = (x) => (x < 0 ? '−' : '') + '$' + Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pxf = (x, dp) => x.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  function cSave() { store.set('calc', C0); }
  async function cLivePrice(mk) {
    const k = CK[mk];
    if (mk === S.market && fin(S.live) && Date.now() - S.liveAt < 20000) return { p: S.live, note: S.feed === 'fut' || MK[mk].ws ? 'Kraken live price' : 'Kraken live price' };
    if (S.watch) { try { const c = await futC('spot', k.fut, '15m', 900, 2); return { p: c[c.length - 1].c, note: `Kraken ${k.fut} index price` }; } catch (e) { /* fall back to spot */ } }
    const r = await fetch(`https://api.kraken.com/0/public/Ticker?pair=${k.spot}`, { cache: 'no-store' });
    const j = await r.json(), v = j.result[Object.keys(j.result)[0]];
    return { p: +v.c[0], note: mk === 'gold' ? 'Kraken PAXG price (real gold is usually within 0.2%)' : 'Kraken BTC price' };
  }
  async function cFillLive() {
    const mk = C0.mk; $('#cLiveNote').textContent = 'Getting the live price…';
    try {
      const { p, note } = await cLivePrice(mk);
      if (C0.mk !== mk) return;
      C0.entry[mk] = +p.toFixed(CK[mk].dp); $('#cEntry').value = C0.entry[mk]; $('#cLiveNote').textContent = note; cSave(); cCalc();
    } catch (e) { $('#cLiveNote').textContent = 'Couldn’t get the live price. Type it in.'; }
  }
  function cUI() {
    const k = CK[C0.mk];
    document.querySelectorAll('#cMk button').forEach((b) => b.classList.toggle('on', b.dataset.m === C0.mk));
    document.querySelectorAll('#cDir button').forEach((b) => b.classList.toggle('on', +b.dataset.d === C0.dir));
    document.querySelectorAll('#cUnit button').forEach((b) => { b.classList.toggle('on', b.dataset.u === C0.unit); if (b.dataset.u === 'coin') b.textContent = k.unit; });
    $('#cEntry').value = C0.entry[C0.mk] || ''; $('#cSize').value = C0.size; $('#cTp').value = C0.tp; $('#cSl').value = C0.sl;
    $('#cSize').placeholder = C0.unit === 'usd' ? 'e.g. 1000' : C0.mk === 'gold' ? 'e.g. 0.5' : 'e.g. 0.01';
    cCalc();
  }
  function cCalc() {
    const k = CK[C0.mk], e = +C0.entry[C0.mk], sz = +C0.size, tp = +C0.tp, sl = +C0.sl, d = C0.dir, f = k.fee / 100;
    const out = $('#cOut');
    if (!(e > 0)) { $('#cSizeNote').textContent = ''; out.innerHTML = '<p class="cnote">Enter the entry price (or tap ↻ Live).</p>'; return; }
    const qty = C0.unit === 'usd' ? sz / e : sz, notional = qty * e;
    $('#cSizeNote').textContent = sz > 0 ? (C0.unit === 'usd' ? `= ${pxf(qty, k.qdp)} ${k.unit}` : `= ${money(notional)}`) : '';
    if (!(sz > 0)) { out.innerHTML = '<p class="cnote">Enter your position size.</p>'; return; }
    if (!(tp > 0) && !(sl > 0)) { out.innerHTML = '<p class="cnote">Enter your take profit and stop loss in %.</p>'; return; }
    const side = (px) => notional * f + qty * px * f;                        // fees in and out
    const tpPx = e * (1 + d * tp / 100), slPx = e * (1 - d * sl / 100);
    const win = tp > 0 ? qty * (tpPx - e) * d - side(tpPx) : NaN, loss = sl > 0 ? qty * (slPx - e) * d - side(slPx) : NaN;
    let html = '<div class="cres">';
    if (tp > 0) html += `<div class="cbox win"><div class="sub">✓ If take profit hits at ${pxf(tpPx, k.dp)}</div><div class="big ${win >= 0 ? 'up' : 'dn'}">${win >= 0 ? '+' : ''}${money(win)}</div><div class="sub">after ${money(side(tpPx))} fees</div></div>`;
    if (sl > 0) html += `<div class="cbox loss"><div class="sub">✕ If stop loss hits at ${pxf(slPx, k.dp)}</div><div class="big dn">${money(loss)}</div><div class="sub">after ${money(side(slPx))} fees</div></div>`;
    html += '</div><div class="cnote">';
    if (tp > 0 && sl > 0 && win > 0) {
      const be = -loss / (win - loss) * 100;
      html += `Reward : risk <b>1 : ${(win / -loss).toFixed(2)}</b> after fees · you need to win <b>${be.toFixed(0)}%</b> of trades like this to break even.<br>`;
    } else if (tp > 0 && !(win > 0)) html += '<b class="dn">The target is too close: fees eat the whole win.</b><br>';
    html += `${C0.dir === 1 ? 'Buy' : 'Sell'} ${pxf(qty, k.qdp)} ${k.unit} (${money(notional)}) at ${pxf(e, k.dp)} · fees ${k.fee}% per side.`;
    if (sl > 0) {
      if (S.lost.d !== utcDay()) S.lost = { d: utcDay(), usd: 0 };
      const room = Math.max(0, S.risk.limit - S.lost.usd), L = -loss;
      html += `<br>${L > room ? `<b class="dn">⚠️ A stop-out (${money(L)}) is more than the ${money(room)} you have left of today’s ${money(S.risk.limit)} limit.</b>` : `A stop-out uses ${(L / Math.max(S.risk.limit, 1e-9) * 100).toFixed(0)}% of your ${money(S.risk.limit)} daily limit${S.lost.usd ? ` (${money(room)} left today)` : ''}.`}`;
    }
    out.innerHTML = html + '</div>';
  }
  function calcOpen(on) {
    $('#calc').hidden = !on; document.body.style.overflow = on ? 'hidden' : '';
    if (on) { if (!C0.entry[C0.mk] && S.market === C0.mk && fin(S.live)) C0.entry[C0.mk] = +S.live.toFixed(CK[C0.mk].dp); cUI(); if (!C0.entry[C0.mk]) cFillLive(); }
  }
  $('#calcBtn').addEventListener('click', () => { if (S.market !== 'spx' && C0.mk !== S.market && !C0.size) C0.mk = S.market; calcOpen(true); });
  $('#calcClose').addEventListener('click', () => calcOpen(false));
  $('#calc').addEventListener('click', (e) => { if (e.target.id === 'calc') calcOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#calc').hidden) calcOpen(false); });
  $('#cMk').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; C0.mk = b.dataset.m; cSave(); cUI(); if (!C0.entry[C0.mk]) cFillLive(); });
  $('#cDir').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; C0.dir = +b.dataset.d; cSave(); cUI(); });
  $('#cUnit').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.dataset.u === C0.unit) return;
    const ep = +C0.entry[C0.mk], sz = +C0.size;                          // keep the same position when switching units
    if (ep > 0 && sz > 0) C0.size = b.dataset.u === 'usd' ? +(sz * ep).toFixed(2) : +(sz / ep).toFixed(CK[C0.mk].qdp);
    C0.unit = b.dataset.u; cSave(); cUI();
  });
  $('#cLive').addEventListener('click', cFillLive);
  [['#cEntry', (v) => { C0.entry[C0.mk] = v; }], ['#cSize', (v) => { C0.size = v; }], ['#cTp', (v) => { C0.tp = v; }], ['#cSl', (v) => { C0.sl = v; }]]
    .forEach(([id, set]) => $(id).addEventListener('input', (e) => { set(e.target.value); cSave(); cCalc(); }));

  // ───── Render + controls ─────
  function render() {
    $('#pxName').textContent = MK[S.market].name + (S.feed === 'fut' ? ' · futures' : '');
    $('#src').textContent = srcText();
    document.querySelectorAll('#mkt button').forEach((b) => b.classList.toggle('on', b.dataset.m === S.market));
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === S.tab));
    document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.mode));
    $('#quick').hidden = S.tab !== 'quick'; $('#tp15').hidden = S.tab !== 'tp15'; $('#v3').hidden = S.tab !== 'v3'; $('#hist').hidden = S.tab !== 'hist';
    $('#auto').checked = !!S.auto; $('#sound').checked = !!S.sound;
    if (S.tab === 'quick') renderQuick(); else if (S.tab === 'tp15') renderTP(); else if (S.tab === 'v3') renderV3();
    else renderHist();
    tick();
  }
  function busy(on) {
    $('#scanBtn').classList.toggle('busy', on);
    $('#scanSub').textContent = on ? 'reading Kraken…' : S.res ? 'tap to scan again' : 'tap for a reading';
    $('#scanBtn2').textContent = on ? '⟳ Scanning…' : '⟳ Scan now';
    $('#scanBtn3').textContent = on ? '⟳ Scanning…' : '⟳ Scan now';
    $('#scanBtn4').textContent = on ? '⟳ Refreshing…' : '⟳ Refresh';
  }
  function idle() {
    $('#qOut').innerHTML = `<p class="idle">Tap <b>SCAN</b> for a <b class="up">BUY</b>, <b class="dn">SELL</b> or <b>WAIT</b> reading on ${MK[S.market].word} with a confidence score.</p>`;
    $('#tOut').innerHTML = `<p class="idle">Tap <b>Scan now</b> to replay Trend Pulse 15 on the latest ${MK[S.market].word} candles.</p>`;
    $('#vOut').innerHTML = MK[S.market].v3 ? `<p class="idle">Tap <b>Scan now</b> for Trend Pulse 4H (v3.1) on ${MK[S.market].word}: 4-hour trend signals with the stop ladder that tested best on years of Kraken data.</p>` : v3Unavailable();
  }

  $('#scanBtn').addEventListener('click', scan);
  $('#scanBtn2').addEventListener('click', scan);
  $('#scanBtn3').addEventListener('click', scan);
  $('#scanBtn4').addEventListener('click', scan);
  $('#mkt').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.dataset.m === S.market) return;
    S.market = b.dataset.m; store.set('market', S.market);
    S.res = null; S.raw = null; S.v3 = null; S.c1d = null; S.live = NaN; S.scale = 1; S.scaleFixed = false; S.err = '';
    idle(); render(); startLive(); scan();
  });
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.tab = b.dataset.t; store.set('tab', S.tab); render();
  });
  $('#mode').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.mode = b.dataset.v; store.set('mode2', S.mode);
    if (S.raw) compute(); else render();
  });
  $('#auto').addEventListener('change', (e) => { S.auto = e.target.checked; store.set('auto', S.auto); });
  $('#sound').addEventListener('change', (e) => { S.sound = e.target.checked; store.set('sound', S.sound); if (S.sound) { unlockAudio(); setTimeout(() => chime(1), 60); } });

  // ───── Watcher link: real Kraken futures prices ─────
  function srcText() {
    const m = MK[S.market];
    if (S.feed === 'fut') return `Signals use Kraken’s real ${m.futName} futures candles (${m.fut}, the index price Kraken Prop uses), passed through your watcher.` + (m.futNote ? ' ' + m.futNote : '');
    return m.src + (S.watch && S.feed === 'spot' ? ' Your watcher couldn’t be reached, so this scan used spot candles.' : S.watch ? '' : ' Add your watcher link in Settings to use Kraken’s real futures prices.');
  }
  function cleanWatch(v) {
    v = String(v || '').trim();
    if (!v) return '';
    if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
    try { const u = new URL(v); return /\./.test(u.hostname) ? u.origin : null; } catch (e) { return null; }
  }
  function watchMsg(text, cls) { const el = $('#watchMsg'); el.textContent = text; el.className = 'wmsg ' + (cls || 'mu'); }
  $('#watch').value = S.watch;
  if (S.watch) watchMsg('Saved · tap to test again');
  $('#watchSave').addEventListener('click', async () => {
    const v = cleanWatch($('#watch').value);
    if (v === null) { watchMsg('That doesn’t look like a web address. It looks like https://name.your-account.workers.dev', 'dn'); return; }
    S.watch = v; store.set('watch', v); $('#watch').value = v;
    if (!v) { watchMsg('Off · using Kraken spot prices (PAXG for gold)'); S.feed = ''; scan(); return; }
    watchMsg('Testing…');
    try {
      const c = await futC('spot', 'PF_XAUUSD', '1h', 3600, 3, v);
      watchMsg(`✓ Connected · real Kraken futures prices (gold ${c[c.length - 1].c.toFixed(2)})`, 'up');
      scan();
    } catch (e) {
      watchMsg('✕ Couldn’t reach it. Paste the updated watcher code into Cloudflare (Edit code → Deploy), then check the link.', 'dn');
      scan();                                                         // keeps working on Kraken spot prices meanwhile
    }
  });

  // ───── Risk settings + manual size calculator ─────
  const num = (id) => { const x = parseFloat(String($(id).value).replace(',', '.')); return fin(x) ? x : NaN; };
  function riskUI() {
    if (S.lost.d !== utcDay()) S.lost = { d: utcDay(), usd: 0 };
    const room = Math.max(0, S.risk.limit - S.lost.usd);
    $('#riskSum').innerHTML = `Risk <b>${usd(S.risk.usd)}</b> a trade · <b>${usd(room)}</b> left today of your ${usd(S.risk.limit)} limit · room for <b>${S.risk.usd > 0 ? Math.floor(room / S.risk.usd) : 0}</b> full loss${S.risk.usd > 0 && Math.floor(room / S.risk.usd) === 1 ? '' : 'es'}`;
    const e = num('#mcEntry'), s = num('#mcStop'), t = num('#mcTarget');
    $('#mcOut').innerHTML = fin(e) && fin(s) && e !== s ? sizeHtml(e, s, t, e > s ? 'Buy' : 'Sell') : `<div class="mu" style="font-size:13px">Type an entry and a stop price for ${MK[S.market].word} to get a size.</div>`;
    $('#mcUnit').textContent = MK[S.market].unit;
  }
  $('#rUsd').value = S.risk.usd; $('#rLimit').value = S.risk.limit; $('#rAcct').value = S.risk.acct; $('#rLost').value = S.lost.usd || '';
  ['#rUsd', '#rLimit', '#rAcct'].forEach((id) => $(id).addEventListener('input', () => {
    const k = { '#rUsd': 'usd', '#rLimit': 'limit', '#rAcct': 'acct' }[id], x = num(id);
    if (fin(x) && x >= 0) { S.risk[k] = x; store.set('risk', S.risk); riskUI(); tick(); }
  }));
  $('#rLost').addEventListener('input', () => { const x = num('#rLost'); S.lost = { d: utcDay(), usd: fin(x) && x > 0 ? x : 0 }; store.set('lost', S.lost); riskUI(); tick(); });
  $('#rReset').addEventListener('click', () => { S.lost = { d: utcDay(), usd: 0 }; store.set('lost', S.lost); $('#rLost').value = ''; riskUI(); tick(); });
  ['#mcEntry', '#mcStop', '#mcTarget'].forEach((id) => $(id).addEventListener('input', riskUI));
  $('#mkt').addEventListener('click', () => setTimeout(riskUI, 0));
  riskUI();

  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  if (ios && !standalone) $('#install').classList.add('show');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  nStart();

  idle(); render(); startLive();
  if (S.fromNote) scan();                                   // opened by tapping a notification: show it straight away
  setInterval(tick, 1000);
})();
