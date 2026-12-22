/* Stock Paper: watchlist, candle charts, paper trading and the auto paper trader.
   Everything here uses virtual money only. Nothing is ever sent to a broker. */
'use strict';

const IST = 19800; // seconds from UTC to India time, so chart times show in IST
const $ = id => document.getElementById(id);
const fmt = (n, d = 2) => n == null || isNaN(n) ? '-' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const rupee = (n, d = 0) => (n < 0 ? '-₹' : '₹') + fmt(Math.abs(n), d);
const pct = n => (n >= 0 ? '+' : '') + fmt(n, 2) + '%';
const cls = n => n >= 0 ? 'up' : 'down';

/* ---------- Saved state ---------- */
const DEFAULT_WATCH = [
  { sym: 'RELIANCE', name: 'Reliance Industries' }, { sym: 'HDFCBANK', name: 'HDFC Bank' },
  { sym: 'INFY', name: 'Infosys' }, { sym: 'ITC', name: 'ITC' },
  { sym: 'MARUTI', name: 'Maruti Suzuki' }, { sym: 'SUNPHARMA', name: 'Sun Pharma' },
  { sym: '^NSEI', name: 'NIFTY 50 index' },
];
const DEFAULT_SETTINGS = { costPct: 0.15, sizePct: 20, start: 100000 };

function load(key, def) { try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? def : v; } catch (e) { return def; } }
function save(key, v) { localStorage.setItem(key, JSON.stringify(v)); }

let watch = load('watch', DEFAULT_WATCH);
let settings = Object.assign({}, DEFAULT_SETTINGS, load('settings', {}));
let acct = load('acct', null) || newAccount();
const quotes = {}; // sym -> { price, prev, time }

function newAccount() { return { start: settings.start, cash: settings.start, pos: {}, trades: [], created: Date.now() }; }
function saveAcct() { save('acct', acct); }

/* ---------- Data from Yahoo Finance ---------- */
const pending = {}; let seq = 0;
window.__native = (id, ok, body) => { const p = pending[id]; delete pending[id]; if (p) ok ? p.res(body) : p.rej(new Error(body)); };
function httpGet(url) {
  if (window.Native) return new Promise((res, rej) => { const id = 'r' + (++seq); pending[id] = { res, rej }; window.Native.get(id, url); });
  // Web version (iPhone): go through the price helper. Local preview: through a local proxy.
  const list = /^(127\.0\.0\.1|localhost)$/.test(location.hostname) ? ['/proxy?url='] : (window.PRICE_PROXIES || []);
  // Ask every relay at once and take the first good answer (a slow or blocked relay no longer stalls the chart).
  const one = base => {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 12000);
    return fetch(base + encodeURIComponent(url), { signal: ctl.signal }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(x => { if (x.trim()[0] !== '{') throw new Error('bad reply'); return x; }).finally(() => clearTimeout(t));
  };
  return new Promise((res, rej) => {
    let left = list.length; if (!left) return rej(new Error('Prices unavailable right now'));
    list.forEach(b => one(b).then(res, () => { if (--left === 0) rej(new Error('Prices unavailable right now. Check your connection and tap Retry')); }));
  });
}
const ysym = s => s.startsWith('^') ? s : s + '.NS';
const disp = s => s === '^NSEI' ? 'NIFTY 50' : s.replace(/^\^/, '');

async function fetchChart(sym, interval, range) {
  const path = `/v8/finance/chart/${encodeURIComponent(ysym(sym))}?interval=${interval}&range=${range}&includePrePost=false&events=div%2Csplits`;
  let text;
  try { text = await httpGet('https://query1.finance.yahoo.com' + path); }
  catch (e) { text = await httpGet('https://query2.finance.yahoo.com' + path); } // second Yahoo server as a backup
  const j = JSON.parse(text);
  const r = j.chart && j.chart.result && j.chart.result[0];
  if (!r) throw new Error((j.chart && j.chart.error && j.chart.error.description) || 'No data for ' + sym);
  const ts = r.timestamp || [], q = (r.indicators.quote || [{}])[0];
  const adj = r.indicators.adjclose && r.indicators.adjclose[0] && r.indicators.adjclose[0].adjclose;
  const bars = []; let lastT = -1;
  for (let i = 0; i < ts.length; i++) {
    const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
    if (o == null || h == null || l == null || c == null) continue;
    const f = adj && adj[i] ? adj[i] / c : 1; // adjust old prices for splits, bonuses and dividends
    const t = ts[i] + IST; if (t <= lastT) continue; lastT = t;
    bars.push({ time: t, open: o * f, high: h * f, low: l * f, close: c * f, volume: q.volume[i] || 0 });
  }
  return { meta: r.meta || {}, bars };
}

async function fetchQuote(sym) {
  const { meta, bars } = await fetchChart(sym, '5m', '1d');
  const price = meta.regularMarketPrice != null ? meta.regularMarketPrice : (bars.length ? bars[bars.length - 1].close : null);
  const prev = meta.chartPreviousClose != null ? meta.chartPreviousClose : meta.previousClose;
  quotes[sym] = { price, prev, time: meta.regularMarketTime };
  return quotes[sym];
}

/* ---------- Market hours (NSE, India time) ---------- */
function istNow() { const d = new Date(Date.now() + IST * 1000); return { day: d.getUTCDay(), mins: d.getUTCHours() * 60 + d.getUTCMinutes(), date: d.toISOString().slice(0, 10) }; }
function marketOpen() { const n = istNow(); return n.day >= 1 && n.day <= 5 && n.mins >= 555 && n.mins <= 930; } // 9:15 to 15:30, holidays not checked
function showMarket() { const o = marketOpen(); $('mkt').textContent = o ? '● Market open' : 'Market closed'; $('mkt').className = 'mkt' + (o ? ' open' : ''); }

/* ---------- Toast ---------- */
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), 2600); }

/* ---------- Navigation ---------- */
let tab = 'watch';
function show(t) {
  tab = t;
  document.querySelectorAll('.tab').forEach(e => e.classList.toggle('active', e.id === 'tab-' + t));
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  window.scrollTo(0, 0);
  if (t === 'port') renderPortfolio();
  if (t === 'model') renderLab();
  if (t === 'chat') renderChat();
  if (t === 'chart') { if (!chartSym) openChart(watch[0].sym); else resizeCharts(); }
}
window.onBack = () => { if (tab !== 'watch') { show('watch'); return true; } return false; };
document.querySelectorAll('#nav button').forEach(b => b.onclick = () => show(b.dataset.t));

/* ---------- Watchlist ---------- */
let editing = false;
function renderWatch() {
  $('watchList').innerHTML = watch.map(w => {
    const q = quotes[w.sym], n = typeof modelsFor === 'function' ? modelsFor(w.sym).filter(m => m.auto).length : 0;
    const ch = q && q.prev ? (q.price / q.prev - 1) * 100 : null;
    const badge = n ? `<span class="badge on">${n} model${n > 1 ? 's' : ''}</span>` : '';
    return `<div class="wl" data-s="${w.sym}"><div><div class="sym">${disp(w.sym)}${badge}</div><div class="nm">${w.name || ''}</div></div>
      <div class="row"><div class="px"><div>${q ? fmt(q.price) : '...'}</div><div class="small ${ch == null ? 'muted' : cls(ch)}">${ch == null ? '' : pct(ch)}</div></div>
      ${editing ? `<button class="x" data-del="${w.sym}">×</button>` : ''}</div></div>`;
  }).join('');
}
$('watchList').onclick = e => {
  const del = e.target.closest('[data-del]');
  if (del) { watch = watch.filter(w => w.sym !== del.dataset.del); save('watch', watch); renderWatch(); return; }
  const row = e.target.closest('.wl'); if (row && !editing) openChart(row.dataset.s);
};
$('editWatch').onclick = () => { editing = !editing; $('editWatch').textContent = editing ? 'Done' : 'Edit'; $('addForm').classList.toggle('hidden', !editing); renderWatch(); };
$('addForm').onsubmit = async e => {
  e.preventDefault();
  const s = $('addSym').value.trim().toUpperCase().replace(/\.NS$/, ''); if (!s) return;
  if (watch.some(w => w.sym === s)) { toast(s + ' is already on the list'); return; }
  try {
    const { meta } = await fetchChart(s, '1d', '5d');
    watch.push({ sym: s, name: meta.longName || meta.shortName || '' }); save('watch', watch);
    $('addSym').value = ''; await fetchQuote(s); renderWatch(); toast('Added ' + s);
  } catch (err) { toast('Could not find ' + s + ' on NSE'); }
};

async function refreshQuotes() {
  showMarket();
  await Promise.all(watch.map(w => fetchQuote(w.sym).catch(() => null)));
  for (const s of Object.keys(acct.pos)) if (!quotes[s]) await fetchQuote(s).catch(() => null);
  const d = new Date(); $('lastUpd').textContent = 'Updated ' + d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  renderWatch();
  if (tab === 'port') renderPortfolio();
  if (chartSym) updateChartHeader();
}

/* ---------- Charts ---------- */
const LW = window.LightweightCharts;
const theme = {
  layout: { background: { type: 'solid', color: '#0f172a' }, textColor: '#94a3b8', fontSize: 11 },
  grid: { vertLines: { color: '#1e293b' }, horzLines: { color: '#1e293b' } },
  rightPriceScale: { borderColor: '#334155', minimumWidth: 72 }, timeScale: { borderColor: '#334155', timeVisible: true, secondsVisible: false },
  crosshair: { mode: 0 }, autoSize: true,
};
const main = LW.createChart($('chartMain'), theme);
const candles = main.addCandlestickSeries({ upColor: '#22c55e', downColor: '#ef4444', borderVisible: false, wickUpColor: '#22c55e', wickDownColor: '#ef4444' });
const volume = main.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
main.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
candles.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.2 } });
const line = (color) => main.addLineSeries({ color, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
const lines = { ema20: line('#f472b6'), sma50: line('#fbbf24'), sma200: line('#38bdf8') };
const rsiChart = LW.createChart($('chartRsi'), Object.assign({}, theme, { timeScale: { visible: false } }));
const rsiLine = rsiChart.addLineSeries({ color: '#a78bfa', lineWidth: 1.5, priceLineVisible: false });
rsiLine.createPriceLine({ price: 70, color: '#475569', lineStyle: 2, axisLabelVisible: false });
rsiLine.createPriceLine({ price: 30, color: '#475569', lineStyle: 2, axisLabelVisible: false });
let syncing = false;
main.timeScale().subscribeVisibleLogicalRangeChange(r => { if (!syncing && r) { syncing = true; rsiChart.timeScale().setVisibleLogicalRange(r); syncing = false; } });
rsiChart.timeScale().subscribeVisibleLogicalRangeChange(r => { if (!syncing && r) { syncing = true; main.timeScale().setVisibleLogicalRange(r); syncing = false; } });

/* Period buttons: [Yahoo candle size, how much history to fetch (extra for the averages), days to show, label] */
const PERIODS = {
  '1D': ['5m', '5d', 0, '5 minutes'], '1W': ['15m', '1mo', 7, '15 minutes'], '1M': ['60m', '3mo', 30, '1 hour'],
  '6M': ['1d', '2y', 182, '1 day'], '1Y': ['1d', '2y', 365, '1 day'], '5Y': ['1wk', '10y', 1826, '1 week'],
};
const isDaily = () => PERIODS[interval][0] === '1d';
const isIntraday = () => /m$/.test(PERIODS[interval][0]);
let chartSym = null, interval = '1D', bars = [], loadSeq = 0;
const on = { ema20: false, sma50: true, sma200: true, vol: true, rsi: true, sig: true };

function resizeCharts() { /* charts resize themselves (autoSize) */ }
document.querySelectorAll('#intervals button').forEach(b => b.onclick = () => {
  interval = b.dataset.i; document.querySelectorAll('#intervals button').forEach(x => x.classList.toggle('on', x === b)); loadChart(true);
});
document.querySelectorAll('#indic button').forEach(b => b.onclick = () => { on[b.dataset.k] = !on[b.dataset.k]; b.classList.toggle('on', on[b.dataset.k]); drawIndicators(); });

function openChart(sym) {
  chartSym = sym; const w = watch.find(x => x.sym === sym);
  $('cSym').textContent = disp(sym); $('cName').textContent = w ? w.name : '';
  fillSigSelect(sym); show('chart'); loadChart(true); renderHolding(); renderPrediction(sym);
}

async function loadChart(fit) {
  const [iv, rg] = PERIODS[interval]; const sym = chartSym, my = ++loadSeq;
  $('chartMsg').innerHTML = '<span class="muted">Loading...</span>';
  try {
    const res = await fetchChart(sym, iv, rg);
    if (sym !== chartSym || my !== loadSeq) return;
    bars = res.bars; const daily = !isIntraday();
    main.applyOptions({ timeScale: { timeVisible: !daily } });
    $('candleInfo').textContent = 'Each candle = ' + PERIODS[interval][3];
    candles.setData(bars);
    volume.setData(bars.map(b => ({ time: b.time, value: b.volume, color: b.close >= b.open ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)' })));
    drawIndicators();
    if (fit) fitPeriod();
    showOhlc(bars[bars.length - 1]);
    if (res.meta.regularMarketPrice != null) quotes[sym] = Object.assign(quotes[sym] || {}, { price: res.meta.regularMarketPrice, time: res.meta.regularMarketTime });
    if (!quotes[sym].prev) await fetchQuote(sym).catch(() => null);
    updateChartHeader();
    $('chartMsg').textContent = daily ? '' : 'Times in IST.';
    showLive();
  } catch (e) { if (my !== loadSeq) return; $('chartMsg').innerHTML = 'Could not load chart: ' + esc(e.message) + ' <button class="link" id="retryChart">Retry</button>'; $('retryChart').onclick = () => loadChart(true); }
}

function drawIndicators() {
  const c = bars.map(b => b.close);
  const put = (series, vals, visible) => series.setData(visible ? bars.map((b, i) => vals[i] == null ? { time: b.time } : { time: b.time, value: vals[i] }) : []);
  put(lines.ema20, Ind.ema(c, 20), on.ema20);
  const avg = !isIntraday(); // 50 and 200 candle averages only mean something on daily or weekly candles
  put(lines.sma50, Ind.sma(c, 50), on.sma50 && avg);
  put(lines.sma200, Ind.sma(c, 200), on.sma200 && avg);
  document.querySelectorAll('#indic [data-k="sma50"],#indic [data-k="sma200"]').forEach(b => b.classList.toggle('off', !avg));
  volume.applyOptions({ visible: on.vol });
  $('chartRsi').style.display = on.rsi ? '' : 'none';
  put(rsiLine, Ind.rsi(c, 14), true);
  // Model signals only make sense on daily candles
  const m = typeof sigDef === 'function' ? sigDef(chartSym) : null;
  if (on.sig && isDaily() && m && m.type === 'predict') drawPredictSignals(m);
  else if (on.sig && isDaily() && m && bars.length > 210) {
    const { why } = Models[m.type].run(bars, m.params, typeof ctx2y !== 'undefined' ? ctx2y : null);
    const marks = [];
    why.forEach((r, i) => { if (r) { const buy = r.startsWith('Buy'); marks.push({ time: bars[i].time, position: buy ? 'belowBar' : 'aboveBar', color: buy ? '#22c55e' : '#f87171', shape: buy ? 'arrowUp' : 'arrowDown', text: buy ? 'B' : 'S' }); } });
    candles.setMarkers(marks);
  } else candles.setMarkers([]);
  const L = [];
  if (on.ema20) L.push('<span style="color:#f472b6">EMA20</span>');
  if (on.sma50 && avg) L.push('<span style="color:#fbbf24">SMA50</span>');
  if (on.sma200 && avg) L.push('<span style="color:#38bdf8">SMA200</span>');
  if (on.rsi) L.push('<span style="color:#a78bfa">RSI14</span>');
  if (on.sig && isDaily() && m) L.push(`<span>Signals: ${esc(m.name)}</span>`);
  $('legend').innerHTML = L.join(' · ');
}

/* The prediction model learns from 5 years, more than the chart loads, so its arrows are worked out separately */
async function drawPredictSignals(m) {
  const sym = chartSym;
  try {
    const [ctx, b] = await Promise.all([getCtx('5y'), daily(sym, '5y')]);
    if (sym !== chartSym || !on.sig || !isDaily() || sigDef(sym) !== m || !bars.length) return;
    const { why } = Models.predict.run(b, m.params, ctx), day = t => Math.floor(t / 86400), shown = {};
    bars.forEach(x => { shown[day(x.time)] = x.time; });
    candles.setMarkers(b.map((x, i) => ({ r: why[i], t: shown[day(x.time)] })).filter(x => x.r && x.t).map(({ r, t }) => {
      const buy = r.startsWith('Buy');
      return { time: t, position: buy ? 'belowBar' : 'aboveBar', color: buy ? '#22c55e' : '#f87171', shape: buy ? 'arrowUp' : 'arrowDown', text: buy ? 'B' : 'S' };
    }));
  } catch (e) { if (sym === chartSym) candles.setMarkers([]); }
}

function fitPeriod() {
  if (!bars.length) return;
  const last = bars[bars.length - 1].time, days = PERIODS[interval][2];
  let from;
  if (days === 0) { const day = Math.floor(last / 86400); from = bars.find(b => Math.floor(b.time / 86400) === day).time; } // the latest session
  else from = last - days * 86400;
  let i = bars.findIndex(b => b.time >= from); if (i < 0) i = 0;
  main.timeScale().setVisibleLogicalRange({ from: i - 0.5, to: bars.length + 1 });
}
function zoom(f) {
  const r = main.timeScale().getVisibleLogicalRange(); if (!r) return;
  const width = (r.to - r.from) * f, to = r.to;
  main.timeScale().setVisibleLogicalRange({ from: Math.min(to - 8, to - width), to });
}
$('zIn').onclick = () => zoom(0.6);
$('zOut').onclick = () => zoom(1.6);
$('zFit').onclick = fitPeriod;

function showLive() {
  const el = $('liveBadge');
  if (marketOpen()) { el.innerHTML = '<span class="live">LIVE</span> <span class="muted">· chart updates every 15 seconds</span>'; }
  else el.innerHTML = '<span class="muted">Market closed · showing the last session · live updates from 9:15 AM IST</span>';
}

/* Tap or touch a candle: show its open, high, low, close */
function showOhlc(b) {
  if (!b) { $('ohlc').innerHTML = ''; return; }
  const d = new Date((b.time) * 1000), ds = isIntraday()
    ? d.toLocaleString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
  const ch = (b.close / b.open - 1) * 100;
  $('ohlc').innerHTML = `<span class="muted">${ds}</span> O ${fmt(b.open)} H ${fmt(b.high)} L ${fmt(b.low)} C <span class="${cls(ch)}">${fmt(b.close)} (${pct(ch)})</span>`;
}
main.subscribeCrosshairMove(p => {
  const b = p && p.time != null ? bars.find(x => x.time === p.time) : null;
  showOhlc(b || bars[bars.length - 1]);
});

function updateChartHeader() {
  const q = quotes[chartSym]; if (!q) return;
  $('cPrice').textContent = fmt(q.price);
  if (q.prev) { const ch = (q.price / q.prev - 1) * 100; $('cChg').textContent = `${fmt(q.price - q.prev)} (${pct(ch)})`; $('cChg').className = 'small ' + cls(ch); }
  renderHolding();
}

/* Live chart refresh: pull the latest candles and update only the newest ones */
async function liveChartTick() {
  if (tab !== 'chart' || !chartSym || !marketOpen() || !bars.length) return;
  const iv = PERIODS[interval][0];
  try {
    const res = await fetchChart(chartSym, iv, isIntraday() ? '1d' : '5d');
    const lastT = bars[bars.length - 1].time;
    for (const b of res.bars) {
      if (b.time < lastT) continue;
      if (b.time === lastT) bars[bars.length - 1] = b; else bars.push(b);
      candles.update(b);
      volume.update({ time: b.time, value: b.volume, color: b.close >= b.open ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)' });
    }
    drawIndicators();
    if (res.meta.regularMarketPrice != null) { quotes[chartSym] = Object.assign(quotes[chartSym] || {}, { price: res.meta.regularMarketPrice }); updateChartHeader(); }
  } catch (e) { /* keep last data */ }
}

/* ---------- Paper trading ---------- */
function lastPrice(sym) { const q = quotes[sym]; return q && q.price ? q.price : null; }
function equity() { let v = acct.cash; for (const [s, p] of Object.entries(acct.pos)) v += p.qty * (lastPrice(s) || p.avg); return v; }

function trade(sym, side, qty, reason, auto) { const r = execTrade(acct, sym, side, qty, reason, auto); if (r.ok) saveAcct(); return r; }
function execTrade(acct, sym, side, qty, reason, auto) {
  const px = lastPrice(sym);
  if (!px) return { ok: false, msg: 'No price yet for ' + disp(sym) };
  if (sym.startsWith('^')) return { ok: false, msg: 'An index cannot be bought directly. Use an ETF such as NIFTYBEES.' };
  qty = Math.floor(qty); if (!(qty > 0)) return { ok: false, msg: 'Enter a quantity of 1 or more' };
  const value = qty * px, cost = value * settings.costPct / 100;
  const p = acct.pos[sym] || { qty: 0, avg: 0 };
  let pnl = null;
  if (side === 'BUY') {
    if (value + cost > acct.cash) return { ok: false, msg: `Not enough virtual cash (${rupee(acct.cash)})` };
    acct.cash -= value + cost; p.avg = (p.avg * p.qty + value) / (p.qty + qty); p.qty += qty; p.auto = p.qty === qty ? !!auto : (p.auto && !!auto); acct.pos[sym] = p;
  } else {
    if (qty > p.qty) return { ok: false, msg: `You hold only ${p.qty} shares` };
    acct.cash += value - cost; pnl = (px - p.avg) * qty - cost; p.qty -= qty;
    if (p.qty === 0) delete acct.pos[sym]; else acct.pos[sym] = p;
  }
  acct.trades.unshift({ t: Date.now(), sym, side, qty, px, cost, pnl, reason: reason || 'Manual', auto: !!auto, open: marketOpen() });
  return { ok: true, msg: `${side === 'BUY' ? 'Bought' : 'Sold'} ${qty} ${disp(sym)} at ${fmt(px)}${marketOpen() ? '' : ' (market closed, filled at last price)'}` };
}

function renderHolding() {
  if (!chartSym) return;
  const p = acct.pos[chartSym], px = lastPrice(chartSym);
  $('hold').innerHTML = p ? `You hold ${p.qty} @ ${fmt(p.avg)} · <span class="${cls(px - p.avg)}">${rupee((px - p.avg) * p.qty)}</span>` : 'No position';
  const q = parseInt($('qty').value, 10) || 0;
  $('orderInfo').textContent = px ? `Order value ${rupee(q * px)} + costs ${rupee(q * px * settings.costPct / 100, 2)} · Cash ${rupee(acct.cash)}` : '';
}
$('qty').oninput = renderHolding;
$('buyBtn').onclick = () => { const r = trade(chartSym, 'BUY', parseInt($('qty').value, 10), 'Manual'); toast(r.msg); renderHolding(); };
$('sellBtn').onclick = () => { const r = trade(chartSym, 'SELL', parseInt($('qty').value, 10), 'Manual'); toast(r.msg); renderHolding(); };

function renderPortfolio() {
  if (typeof renderLeaderboard === 'function') renderLeaderboard();
  renderClaudeAcct(); loadClaudeAcct();
  const eq = equity(), pnl = eq - acct.start;
  $('pEquity').textContent = rupee(eq);
  $('pPnl').innerHTML = `<span class="${cls(pnl)}">${rupee(pnl)} (${pct(pnl / acct.start * 100)})</span> <span class="small muted">since start with ${rupee(acct.start)}</span>`;
  $('pCash').textContent = 'Cash ' + rupee(acct.cash);
  $('pInv').textContent = 'Invested ' + rupee(eq - acct.cash);
  const pos = Object.entries(acct.pos);
  $('pHold').innerHTML = pos.length ? '<table><tr><th>Stock</th><th>Qty</th><th>Avg</th><th>Price</th><th>P&amp;L</th></tr>' + pos.map(([s, p]) => {
    const px = lastPrice(s) || p.avg, g = (px - p.avg) * p.qty;
    return `<tr data-s="${s}"><td>${disp(s)}</td><td>${p.qty}</td><td>${fmt(p.avg)}</td><td>${fmt(px)}</td><td class="${cls(g)}">${rupee(g)}<br><span class="small">${pct((px / p.avg - 1) * 100)}</span></td></tr>`;
  }).join('') + '</table>' : '<p class="small muted">No holdings yet. Open a chart and tap Buy, or turn on the auto paper trader in Model.</p>';
  $('pTrades').innerHTML = acct.trades.length ? acct.trades.slice(0, 100).map(t => {
    const d = new Date(t.t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    return `<div class="trade"><div class="row between"><b class="${t.side === 'BUY' ? 'up' : 'down'}">${t.side} ${t.qty} ${disp(t.sym)} @ ${fmt(t.px)}</b><span class="small muted">${d}</span></div>
      <div class="small muted">${t.auto ? 'Auto · ' : ''}${t.reason}${t.pnl != null ? ` · P&amp;L <span class="${cls(t.pnl)}">${rupee(t.pnl)}</span>` : ''} · costs ${rupee(t.cost, 2)}</div></div>`;
  }).join('') : '<p class="small muted">No trades yet.</p>';
}
/* ---------- Claude's paper account ----------
   The daily paper run (virtual money, research/paper_trader.py) saves its account to paper/account.json in the repo.
   Shown here read-only, valued at live prices when the app has them. */
const PAPER_URL = 'https://raw.githubusercontent.com/hemu0717/stock-paper/main/paper/account.json';
let claudeAcct = load('claudeAcct', null), claudeAt = 0;
async function loadClaudeAcct() {
  if (Date.now() - claudeAt < 120000 && claudeAcct) return;
  try {
    const r = await fetch(PAPER_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    claudeAcct = await r.json(); claudeAt = Date.now(); save('claudeAcct', claudeAcct);
    await Promise.all(Object.keys(claudeAcct.positions || {}).filter(s => !lastPrice(s)).map(s => fetchQuote(s).catch(() => null)));
  } catch (e) { if (!claudeAcct) { $('pClaude').innerHTML = '<p class="small muted">Could not load Claude\'s paper account. Check your internet.</p>'; return; } }
  renderClaudeAcct();
}
function renderClaudeAcct() {
  const a = claudeAcct; if (!a) return;
  const pos = Object.entries(a.positions || {});
  const eq = pos.reduce((v, [s, p]) => v + p.qty * (lastPrice(s) || p.avg), a.cash), pnl = eq - a.start_cash;
  const n = lastPrice('^NSEI'), nret = a.bench_start && n ? (n / a.bench_start - 1) * 100 : null;
  const holds = pos.length ? '<table><tr><th>Stock</th><th>Qty</th><th>Avg</th><th>Price</th><th>P&amp;L</th></tr>' + pos.map(([s, p]) => {
    const px = lastPrice(s) || p.avg, g = (px - p.avg) * p.qty;
    return `<tr data-s="${esc(s)}"><td>${esc(disp(s))}<br><span class="small muted">since ${esc(p.date || '')}</span></td><td>${p.qty}</td><td>${fmt(p.avg)}</td><td>${fmt(px)}</td><td class="${cls(g)}">${rupee(g)}<br><span class="small">${pct((px / p.avg - 1) * 100)}</span></td></tr>`;
  }).join('') + '</table>' : '<p class="small muted">Claude holds no stocks right now.</p>';
  const queued = (a.pending || []).map(o => `<div class="small">Queued for next open: <b>${esc(o.side || '')} ${o.qty || ''} ${esc(disp(o.sym || ''))}</b>${o.reason ? ' · ' + esc(o.reason) : ''}</div>`).join('');
  const trades = (a.trades || []).slice(-10).reverse().map(t => `<div class="trade"><div class="row between"><b class="${t.side === 'BUY' ? 'up' : 'down'}">${esc(t.side)} ${t.qty} ${esc(disp(t.sym))} @ ${fmt(t.px)}</b><span class="small muted">${esc(t.date || '')}</span></div>
      <div class="small muted">${esc(t.reason || '')}${t.pnl != null ? ` · P&amp;L <span class="${cls(t.pnl)}">${rupee(t.pnl)}</span>` : ''} · costs ${rupee(t.cost || 0, 2)}</div></div>`).join('');
  $('pClaude').innerHTML = `<div class="card">
      <div class="small muted">Account value (virtual) · traded by Claude's daily run</div>
      <div class="big">${rupee(eq)}</div>
      <div><span class="${cls(pnl)}">${rupee(pnl)} (${pct(pnl / a.start_cash * 100)})</span> <span class="small muted">since ${esc(a.start_date || 'start')} with ${rupee(a.start_cash)}${nret == null ? '' : ` · Nifty ${pct(nret)}`}</span></div>
      <div class="row between small muted"><span>Cash ${rupee(a.cash)}</span><span>Invested ${rupee(eq - a.cash)}</span></div>
      ${queued}
      <div class="small muted">Updated after the market closes${a.last_date ? ', last on ' + esc(a.last_date) : ''}. You can't trade this account; it is Claude's.</div>
    </div>${holds}${trades ? '<div class="small muted" style="margin-top:8px">Claude\'s recent trades</div>' + trades : ''}`;
}
$('pClaude').onclick = e => { const r = e.target.closest('tr[data-s]'); if (r) openChart(r.dataset.s); };

$('pHold').onclick = e => { const r = e.target.closest('tr[data-s]'); if (r) openChart(r.dataset.s); };
let resetArm = 0;
$('resetBtn').onclick = () => {
  if (Date.now() - resetArm > 4000) { resetArm = Date.now(); $('resetBtn').textContent = 'Tap again to reset to ' + rupee(settings.start); return; }
  acct = newAccount(); saveAcct(); resetArm = 0; $('resetBtn').textContent = 'Reset virtual account'; renderPortfolio(); toast('Virtual account reset');
};
setInterval(() => { if (resetArm && Date.now() - resetArm > 4000) { resetArm = 0; $('resetBtn').textContent = 'Reset virtual account'; } }, 1000);

/* ---------- App updates ---------- */
function appInfo() { try { return window.Native && window.Native.appInfo ? JSON.parse(window.Native.appInfo()) : null; } catch (e) { return null; } }
function showAppVersion() {
  const a = appInfo();
  $('appVer').textContent = a ? `App ${a.versionName} · screens version ${a.webVersion}${a.updatesOn ? ' · checks for updates each time it opens' : ''}` : 'Web version: updates by itself whenever you reopen it.';
  if (!a) { $('updCheck').textContent = 'Log out'; $('updCheck').onclick = () => { localStorage.removeItem('sp_key'); location.reload(); }; }
}
function banner(html) { $('updBanner').innerHTML = html; $('updBanner').classList.remove('hidden'); }
window.onUpdates = st => {
  if (st.apkAvailable) {
    banner(`<span>App update ${st.apkVersionName} is ready${st.notes ? ': ' + st.notes : ''}</span><button id="updInstall">Update</button>`);
    $('updInstall').onclick = () => window.Native.installUpdate();
  } else if (st.webUpdated) {
    banner(`<span>New version downloaded${st.notes ? ': ' + st.notes : ''}</span><button id="updReload">Restart</button>`);
    $('updReload').onclick = () => window.Native.reload();
  } else if (st.manual) { $('updStatus').textContent = 'You have the latest version.'; }
  showAppVersion();
};
window.onUpdateStatus = msg => { $('updStatus').textContent = msg; toast(msg); };
$('updCheck').onclick = () => { if (window.Native && window.Native.checkUpdates) { $('updStatus').textContent = 'Checking...'; window.Native.checkUpdates(); } else $('updStatus').textContent = 'Updates work in the installed app only.'; };
showAppVersion();

/* ---------- Start ---------- */
window.addEventListener('load', () => {
  showMarket(); renderWatch();
  refreshQuotes().then(() => {
    lab.forEach(m => { if (!m.acct.niftyStart && lastPrice('^NSEI')) m.acct.niftyStart = lastPrice('^NSEI'); });
    saveLab(); getCtx('2y').catch(() => null); checkCommands(false).then(() => runAllModels(false));
  });
});
let ticks = 0;
setInterval(() => {
  ticks++;
  if (marketOpen() ? ticks % 3 === 0 : ticks % 60 === 0) refreshQuotes(); // every 15 s when open, 5 min when closed
  if (ticks % 3 === 0) liveChartTick();
  showMarket(); if (tab === 'chart') showLive();
}, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshQuotes(); });
