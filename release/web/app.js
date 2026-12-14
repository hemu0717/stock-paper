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
const DEFAULT_MODELS = { ITC: { type: 'trend', auto: false } }; // others default to dip, auto off

function load(key, def) { try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? def : v; } catch (e) { return def; } }
function save(key, v) { localStorage.setItem(key, JSON.stringify(v)); }

let watch = load('watch', DEFAULT_WATCH);
let settings = Object.assign({}, DEFAULT_SETTINGS, load('settings', {}));
let models = load('models', DEFAULT_MODELS);
let acct = load('acct', null) || newAccount();
let autoLog = load('autoLog', []);
const quotes = {}; // sym -> { price, prev, time }

function newAccount() { return { start: settings.start, cash: settings.start, pos: {}, trades: [], created: Date.now() }; }
function saveAcct() { save('acct', acct); }
function modelFor(sym) { return Object.assign({ type: 'dip', auto: false, params: null }, models[sym] || {}); }
function paramsFor(sym) { const m = modelFor(sym); const def = Models[m.type] ? Models[m.type].params : {}; return Object.assign({}, def, m.params || {}); }

/* ---------- Data from Yahoo Finance ---------- */
const pending = {}; let seq = 0;
window.__native = (id, ok, body) => { const p = pending[id]; delete pending[id]; if (p) ok ? p.res(body) : p.rej(new Error(body)); };
function httpGet(url) {
  if (window.Native) return new Promise((res, rej) => { const id = 'r' + (++seq); pending[id] = { res, rej }; window.Native.get(id, url); });
  // Desktop preview only: go through a local proxy
  return fetch('/proxy?url=' + encodeURIComponent(url)).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
}
const ysym = s => s.startsWith('^') ? s : s + '.NS';
const disp = s => s === '^NSEI' ? 'NIFTY 50' : s.replace(/^\^/, '');

async function fetchChart(sym, interval, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ysym(sym))}?interval=${interval}&range=${range}&includePrePost=false&events=div%2Csplits`;
  const j = JSON.parse(await httpGet(url));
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
  if (t === 'model') renderModel();
  if (t === 'chart') { if (!chartSym) openChart(watch[0].sym); else resizeCharts(); }
}
window.onBack = () => { if (tab !== 'watch') { show('watch'); return true; } return false; };
document.querySelectorAll('#nav button').forEach(b => b.onclick = () => show(b.dataset.t));

/* ---------- Watchlist ---------- */
let editing = false;
function renderWatch() {
  $('watchList').innerHTML = watch.map(w => {
    const q = quotes[w.sym], m = modelFor(w.sym);
    const ch = q && q.prev ? (q.price / q.prev - 1) * 100 : null;
    const badge = m.type === 'off' || w.sym.startsWith('^') ? '' : `<span class="badge ${m.auto ? 'on' : ''}">${m.type === 'dip' ? 'Dip' : 'Trend'}${m.auto ? ' auto' : ''}</span>`;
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
  '1D': ['5m', '5d', 0, '5 minutes'], '1W': ['15m', '1mo', 7, '15 minutes'], '1M': ['60m', '6mo', 30, '1 hour'],
  '6M': ['1d', '2y', 182, '1 day'], '1Y': ['1d', '2y', 365, '1 day'], '5Y': ['1wk', '10y', 1826, '1 week'],
};
const isDaily = () => PERIODS[interval][0] === '1d';
const isIntraday = () => /m$/.test(PERIODS[interval][0]);
let chartSym = null, interval = '1D', bars = [];
const on = { ema20: false, sma50: true, sma200: true, vol: true, rsi: true, sig: true };

function resizeCharts() { /* charts resize themselves (autoSize) */ }
document.querySelectorAll('#intervals button').forEach(b => b.onclick = () => {
  interval = b.dataset.i; document.querySelectorAll('#intervals button').forEach(x => x.classList.toggle('on', x === b)); loadChart(true);
});
document.querySelectorAll('#indic button').forEach(b => b.onclick = () => { on[b.dataset.k] = !on[b.dataset.k]; b.classList.toggle('on', on[b.dataset.k]); drawIndicators(); });

function openChart(sym) {
  chartSym = sym; const w = watch.find(x => x.sym === sym);
  $('cSym').textContent = disp(sym); $('cName').textContent = w ? w.name : '';
  show('chart'); loadChart(true); renderHolding();
}

async function loadChart(fit) {
  const [iv, rg] = PERIODS[interval]; const sym = chartSym;
  $('chartMsg').textContent = 'Loading...';
  try {
    const res = await fetchChart(sym, iv, rg);
    if (sym !== chartSym) return;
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
  } catch (e) { $('chartMsg').textContent = 'Could not load chart: ' + e.message; }
}

function drawIndicators() {
  const c = bars.map(b => b.close);
  const put = (series, vals, visible) => series.setData(visible ? bars.map((b, i) => vals[i] == null ? { time: b.time } : { time: b.time, value: vals[i] }) : []);
  put(lines.ema20, Ind.ema(c, 20), on.ema20);
  put(lines.sma50, Ind.sma(c, 50), on.sma50);
  put(lines.sma200, Ind.sma(c, 200), on.sma200);
  volume.applyOptions({ visible: on.vol });
  $('chartRsi').style.display = on.rsi ? '' : 'none';
  put(rsiLine, Ind.rsi(c, 14), true);
  // Model signals only make sense on daily candles
  const m = modelFor(chartSym);
  if (on.sig && isDaily() && m.type !== 'off' && bars.length > 210) {
    const { why } = Models[m.type].run(bars, paramsFor(chartSym));
    const marks = [];
    why.forEach((r, i) => { if (r) { const buy = r.startsWith('Buy'); marks.push({ time: bars[i].time, position: buy ? 'belowBar' : 'aboveBar', color: buy ? '#22c55e' : '#f87171', shape: buy ? 'arrowUp' : 'arrowDown', text: buy ? 'B' : 'S' }); } });
    candles.setMarkers(marks);
  } else candles.setMarkers([]);
  const L = [];
  if (on.ema20) L.push('<span style="color:#f472b6">EMA20</span>');
  if (on.sma50) L.push('<span style="color:#fbbf24">SMA50</span>');
  if (on.sma200) L.push('<span style="color:#38bdf8">SMA200</span>');
  if (on.rsi) L.push('<span style="color:#a78bfa">RSI14</span>');
  if (on.sig && isDaily() && m.type !== 'off') L.push(`<span>Signals: ${Models[m.type].name}</span>`);
  $('legend').innerHTML = L.join(' · ');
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

function trade(sym, side, qty, reason, auto) {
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
  saveAcct();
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
$('pHold').onclick = e => { const r = e.target.closest('tr[data-s]'); if (r) openChart(r.dataset.s); };
let resetArm = 0;
$('resetBtn').onclick = () => {
  if (Date.now() - resetArm > 4000) { resetArm = Date.now(); $('resetBtn').textContent = 'Tap again to reset to ' + rupee(settings.start); return; }
  acct = newAccount(); saveAcct(); resetArm = 0; $('resetBtn').textContent = 'Reset virtual account'; renderPortfolio(); toast('Virtual account reset');
};
setInterval(() => { if (resetArm && Date.now() - resetArm > 4000) { resetArm = 0; $('resetBtn').textContent = 'Reset virtual account'; } }, 1000);

/* ---------- Model screen: backtest and auto paper trader ---------- */
let btChart = null, btLines = null;
function renderModel() {
  const sel = $('mSym'), cur = sel.value;
  sel.innerHTML = watch.filter(w => !w.sym.startsWith('^')).map(w => `<option value="${w.sym}">${disp(w.sym)}</option>`).join('');
  if (cur && watch.some(w => w.sym === cur)) sel.value = cur;
  const m = modelFor(sel.value);
  $('mType').value = m.type; $('autoChk').checked = m.auto; $('autoChk').disabled = m.type === 'off';
  const M = Models[m.type];
  $('mDesc').textContent = M ? M.desc : 'No model: this stock is only traded by hand.';
  const p = paramsFor(sel.value);
  $('mParams').innerHTML = M ? Object.keys(M.params).map(k => `<label>${M.labels[k]}<input type="number" data-p="${k}" value="${p[k]}" step="any"></label>`).join('') : '';
  $('sCost').value = settings.costPct; $('sSize').value = settings.sizePct; $('sStart').value = settings.start;
  renderAutoLog();
}
function setModel(sym, patch) { models[sym] = Object.assign(modelFor(sym), patch); save('models', models); renderWatch(); }
$('mSym').onchange = () => { $('btOut').innerHTML = ''; $('btChart').classList.add('hidden'); renderModel(); };
$('mType').onchange = () => { setModel($('mSym').value, { type: $('mType').value, params: null, auto: $('mType').value === 'off' ? false : modelFor($('mSym').value).auto }); renderModel(); };
$('mParams').onchange = e => {
  const k = e.target.dataset.p; if (!k) return; const sym = $('mSym').value;
  const p = paramsFor(sym); p[k] = parseFloat(e.target.value); setModel(sym, { params: p });
};
$('autoChk').onchange = () => { setModel($('mSym').value, { auto: $('autoChk').checked }); toast($('autoChk').checked ? 'Auto paper trading on for ' + disp($('mSym').value) : 'Auto paper trading off'); };
['sCost', 'sSize', 'sStart'].forEach(id => $(id).onchange = () => {
  settings = { costPct: parseFloat($('sCost').value) || 0, sizePct: Math.min(100, Math.max(1, parseFloat($('sSize').value) || 20)), start: Math.max(1000, parseFloat($('sStart').value) || 100000) };
  save('settings', settings);
});

$('btBtn').onclick = async () => {
  const sym = $('mSym').value, m = modelFor(sym);
  if (m.type === 'off') { toast('Pick a model first'); return; }
  $('btOut').innerHTML = '<p class="small muted">Downloading 10 years of daily prices...</p>';
  try {
    const { bars: b } = await fetchChart(sym, '1d', '10y');
    const r = backtest(b, m.type, paramsFor(sym), settings.costPct);
    const row = (k, a, h) => `<tr><td>${k}</td><td>${a}</td><td>${h}</td></tr>`;
    $('btOut').innerHTML = `<div class="card"><b>${disp(sym)} · ${Models[m.type].name}</b> <span class="small muted">${fmt(r.years, 1)} years, ₹1 lakh virtual, costs ${settings.costPct}% per side</span>
      <table><tr><th></th><th>Model</th><th>Buy &amp; hold</th></tr>
      ${row('Total return', `<span class="${cls(r.ret)}">${pct(r.ret)}</span>`, `<span class="${cls(r.holdRet)}">${pct(r.holdRet)}</span>`)}
      ${row('Per year', pct(r.cagr), pct(r.holdCagr))}
      ${row('Worst fall', pct(r.mdd), pct(r.holdMdd))}
      ${row('Trades', r.nTrades, 1)}
      ${row('Winning trades', fmt(r.winRate, 0) + '%', '-')}
      ${row('Time invested', fmt(r.timeIn, 0) + '%', '100%')}</table>
      <p class="small">${r.cagr > r.holdCagr ? 'The model beat buy-and-hold on this stock.' : 'The model did worse than simply holding the stock.'} Today the model says: <b>${r.holdNow ? 'hold' : 'stay out'}</b>.</p>
      <p class="small muted">Green line: model. Grey line: buy and hold. Last trades: ${r.trades.slice(-3).map(t => `${t.side} ${new Date((t.time - IST) * 1000).toLocaleDateString('en-IN')}`).join(', ') || 'none'}</p></div>`;
    $('btChart').classList.remove('hidden');
    if (!btChart) {
      btChart = LW.createChart($('btChart'), Object.assign({}, theme, { timeScale: { borderColor: '#334155', timeVisible: false, minBarSpacing: 0.01 }, localization: { priceFormatter: v => rupee(v) } }));
      btLines = { model: btChart.addLineSeries({ color: '#22c55e', lineWidth: 2, priceLineVisible: false }), hold: btChart.addLineSeries({ color: '#94a3b8', lineWidth: 1.5, priceLineVisible: false }) };
    }
    btLines.model.setData(r.equity);
    btLines.hold.setData(b.map(x => ({ time: x.time, value: 100000 * x.close / b[0].close })));
    btChart.timeScale().fitContent();
  } catch (e) { $('btOut').innerHTML = `<p class="small down">Backtest failed: ${e.message}</p>`; }
};

function logAuto(msg) { autoLog.unshift({ t: Date.now(), msg }); autoLog = autoLog.slice(0, 60); save('autoLog', autoLog); renderAutoLog(); }
function renderAutoLog() {
  $('autoLog').innerHTML = autoLog.length ? autoLog.slice(0, 20).map(l => `<div class="trade"><span class="muted">${new Date(l.t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span> ${l.msg}</div>`).join('') : '<span class="muted">No runs yet.</span>';
}

let autoBusy = false;
async function runAuto(manual) {
  if (autoBusy) return; autoBusy = true;
  const list = watch.filter(w => !w.sym.startsWith('^') && modelFor(w.sym).auto && modelFor(w.sym).type !== 'off');
  if (!list.length) { if (manual) toast('Turn on auto paper trade for at least one stock'); autoBusy = false; return; }
  let did = 0;
  for (const w of list) {
    try {
      const m = modelFor(w.sym);
      const { bars: b } = await fetchChart(w.sym, '1d', '2y');
      await fetchQuote(w.sym);
      const { want, why } = Models[m.type].run(b, paramsFor(w.sym));
      const wantNow = want[want.length - 1];
      let lastWhy = null; for (let i = why.length - 1; i >= 0; i--) if (why[i]) { lastWhy = why[i]; break; }
      const p = acct.pos[w.sym];
      if (p && !p.auto) { continue; } // you hold it by hand: the auto trader leaves it alone
      if (wantNow && !p) {
        const px = lastPrice(w.sym), budget = Math.min(equity() * settings.sizePct / 100, acct.cash / (1 + settings.costPct / 100));
        const qty = Math.floor(budget / px);
        if (qty < 1) { logAuto(`${disp(w.sym)}: model says buy, but not enough virtual cash`); continue; }
        const r = trade(w.sym, 'BUY', qty, `${Models[m.type].name}: ${lastWhy || 'hold signal'}`, true); logAuto(r.msg); did++;
      } else if (!wantNow && p && p.auto) {
        const r = trade(w.sym, 'SELL', p.qty, `${Models[m.type].name}: ${lastWhy || 'exit signal'}`, true); logAuto(r.msg); did++;
      }
    } catch (e) { logAuto(`${disp(w.sym)}: could not run (${e.message})`); }
  }
  if (!did) logAuto(`Checked ${list.map(w => disp(w.sym)).join(', ')}: no change`);
  autoBusy = false; renderWatch();
  if (manual) toast(did ? `Auto trader placed ${did} paper trade${did > 1 ? 's' : ''}` : 'Auto trader: no change needed');
}
$('runAuto').onclick = () => runAuto(true);

/* ---------- App updates ---------- */
function appInfo() { try { return window.Native && window.Native.appInfo ? JSON.parse(window.Native.appInfo()) : null; } catch (e) { return null; } }
function showAppVersion() {
  const a = appInfo();
  $('appVer').textContent = a ? `App ${a.versionName} · screens version ${a.webVersion}${a.updatesOn ? ' · checks for updates each time it opens' : ''}` : 'Preview mode';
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
showMarket(); renderWatch();
refreshQuotes().then(() => runAuto(false));
let ticks = 0;
setInterval(() => {
  ticks++;
  if (marketOpen() ? ticks % 3 === 0 : ticks % 60 === 0) refreshQuotes(); // every 15 s when open, 5 min when closed
  if (ticks % 3 === 0) liveChartTick();
  showMarket(); if (tab === 'chart') showLive();
}, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshQuotes(); });
