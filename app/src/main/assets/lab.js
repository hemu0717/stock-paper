/* Model Lab: many models, each with its own virtual account that trades automatically.
   Create, clone, tune, backtest, and see which parameters matter most. Virtual money only. */
'use strict';

/* ---------- Saved models ---------- */
const DIP_STOCKS = ['RELIANCE', 'HDFCBANK', 'INFY', 'MARUTI', 'SUNPHARMA'];
const ALL_STOCKS = ['RELIANCE', 'HDFCBANK', 'INFY', 'ITC', 'MARUTI', 'SUNPHARMA'];
const clone = o => JSON.parse(JSON.stringify(o));
const uid = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function newModelAccount() { return { start: settings.start, cash: settings.start, pos: {}, trades: [], created: Date.now(), niftyStart: lastPrice('^NSEI') || null }; }
function makeModel(type, name, syms, extra) {
  return Object.assign({ id: uid(), name, type, params: clone(Models[type].params), syms: syms.slice(), sizePct: 20, auto: true,
    parentId: null, created: Date.now(), acct: newModelAccount(), log: [] }, extra || {});
}
let lab = load('lab', null);
if (!lab) {
  lab = [
    makeModel('dip', 'Buy the dip', DIP_STOCKS),
    makeModel('trend', 'Trend 50/200', ['ITC']),
    makeModel('score', 'Balanced score', ALL_STOCKS),
  ];
  save('lab', lab);
}
// Added once to phones that already have saved models (screens v13)
if (!load('seedPredict', false)) {
  if (!lab.some(m => m.type === 'predict')) { lab.push(makeModel('predict', 'Candle prediction', ALL_STOCKS)); save('lab', lab); }
  save('seedPredict', true);
}
const saveLab = () => save('lab', lab);
const byId = id => lab.find(m => m.id === id);
const TYPE_NAMES = { dip: 'Buy the dip', trend: 'Trend', score: 'Factor score', predict: 'Candle prediction' };
const histRange = m => m.type === 'predict' ? '5y' : '2y'; // the prediction model needs more days to learn from

/* ---------- Data cache (daily bars) ---------- */
const dailyCache = {};
async function daily(sym, range) {
  const k = sym + '|' + range;
  if (!dailyCache[k]) dailyCache[k] = fetchChart(sym, '1d', range).then(r => r.bars).catch(e => { delete dailyCache[k]; throw e; });
  return dailyCache[k];
}
let ctx2y = null;
async function getCtx(range) {
  const b = await daily('^NSEI', range);
  const c = marketContext(b);
  if (range === '2y') ctx2y = c;
  return c;
}

/* ---------- Accounts ---------- */
function modelEquity(m) { let v = m.acct.cash; for (const [s, p] of Object.entries(m.acct.pos)) v += p.qty * (lastPrice(s) || p.avg); return v; }
function modelLog(m, msg) { m.log.unshift({ t: Date.now(), msg }); m.log = m.log.slice(0, 80); }

/* Run one model on its stocks and place paper trades in its own account */
async function runModel(m) {
  if (!Models[m.type]) return 0;
  let did = 0;
  const ctx = await getCtx(histRange(m)).catch(() => null);
  if (m.type === 'predict' && !ctx) { modelLog(m, 'Could not load Nifty prices, so no predictions this time'); saveLab(); return 0; }
  for (const sym of m.syms) {
    try {
      const b = await daily(sym, histRange(m));
      if (!lastPrice(sym)) await fetchQuote(sym);
      const { want, why } = Models[m.type].run(b, m.params, ctx);
      const wantNow = want[want.length - 1];
      let lastWhy = null; for (let i = why.length - 1; i >= 0; i--) if (why[i]) { lastWhy = why[i]; break; }
      const p = m.acct.pos[sym];
      if (wantNow && !p) {
        const px = lastPrice(sym), budget = Math.min(modelEquity(m) * m.sizePct / 100, m.acct.cash / (1 + settings.costPct / 100));
        const qty = Math.floor(budget / px);
        if (qty < 1) { modelLog(m, `${disp(sym)}: buy signal but not enough cash`); continue; }
        const r = execTrade(m.acct, sym, 'BUY', qty, lastWhy || 'model says hold', true); modelLog(m, r.msg); if (r.ok) did++;
      } else if (!wantNow && p) {
        const r = execTrade(m.acct, sym, 'SELL', p.qty, lastWhy || 'model says exit', true); modelLog(m, r.msg); if (r.ok) did++;
      }
    } catch (e) { modelLog(m, `${disp(sym)}: could not run (${e.message})`); }
  }
  if (!did) modelLog(m, `Checked ${m.syms.map(disp).join(', ') || 'no stocks'}: no change`);
  saveLab();
  return did;
}
let runningAll = false;
async function runAllModels(manual) {
  if (runningAll) return; runningAll = true;
  let did = 0;
  for (const m of lab.filter(x => x.auto)) did += await runModel(m);
  runningAll = false;
  if (manual) toast(did ? `Models placed ${did} paper trade${did > 1 ? 's' : ''}` : 'Models checked: no trades needed');
  if (tab === 'model') renderLab(); if (tab === 'port') renderPortfolio();
  renderWatch();
}

/* ---------- Helpers used by other screens ---------- */
function modelsFor(sym) { return lab.filter(m => m.syms.includes(sym)); }
function sigDef(sym) {
  const id = $('sigModel').value; const m = byId(id);
  return m || modelsFor(sym)[0] || null;
}
function fillSigSelect(sym) {
  const sel = $('sigModel'), cur = sel.value;
  const list = modelsFor(sym).concat(lab.filter(m => !m.syms.includes(sym)));
  sel.innerHTML = list.map(m => `<option value="${m.id}">${esc(m.name)}${m.syms.includes(sym) ? '' : ' (not watching)'}</option>`).join('');
  if (cur && list.some(m => m.id === cur) && byId(cur).syms.includes(sym)) sel.value = cur;
}
$('sigModel').onchange = () => drawIndicators();
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function renderLeaderboard() {
  const rows = lab.map(m => {
    const eq = modelEquity(m), ret = (eq / m.acct.start - 1) * 100;
    const n = lastPrice('^NSEI'), nret = m.acct.niftyStart && n ? (n / m.acct.niftyStart - 1) * 100 : null;
    return `<tr data-m="${m.id}"><td>${esc(m.name)}<br><span class="small muted">${m.auto ? 'auto on' : 'auto off'} · ${Object.keys(m.acct.pos).length} held · ${m.acct.trades.length} trades</span></td>
      <td>${rupee(eq)}</td><td class="${cls(ret)}">${pct(ret)}</td><td class="${nret == null ? 'muted' : cls(nret)}">${nret == null ? '-' : pct(nret)}</td></tr>`;
  }).join('');
  $('pModels').innerHTML = `<table><tr><th>Model</th><th>Value</th><th>Return</th><th>Nifty</th></tr>${rows}</table>
    <p class="small muted">Each model trades its own virtual ₹${fmt(settings.start, 0)}. "Nifty" is how the Nifty 50 moved since that model started.</p>`;
}
$('pModels').onclick = e => { const r = e.target.closest('tr[data-m]'); if (r) { show('model'); openModel(r.dataset.m); } };

/* ---------- Lab: list ---------- */
let openId = null;
function renderLab() {
  if (openId && byId(openId)) return renderDetail();
  openId = null;
  $('labDetail').classList.add('hidden'); $('labList').classList.remove('hidden');
  $('labList').innerHTML = `
    <div class="row between"><h3>Your models</h3><button id="runAll" class="btn">Run all now</button></div>
    ${lab.map(m => {
      const eq = modelEquity(m), ret = (eq / m.acct.start - 1) * 100;
      return `<div class="card mcard" data-m="${m.id}"><div class="row between"><b>${esc(m.name)}</b><span class="${cls(ret)}">${pct(ret)}</span></div>
        <div class="small muted">${TYPE_NAMES[m.type]} · ${m.syms.map(disp).join(', ') || 'no stocks'} · ${m.auto ? '<span class="up">auto on</span>' : 'auto off'}${m.parentId && byId(m.parentId) ? ' · cloned from ' + esc(byId(m.parentId).name) : ''}</div></div>`;
    }).join('')}
    <div class="card"><b>New model</b><p class="small muted">Start from a template. You can change everything afterwards.</p>
      <div class="row gap"><button class="btn ghost2" data-new="dip">Buy the dip</button><button class="btn ghost2" data-new="trend">Trend</button><button class="btn ghost2" data-new="score">Factor score</button><button class="btn ghost2" data-new="predict">Candle prediction</button></div></div>`;
  $('runAll').onclick = () => runAllModels(true);
  $('labList').querySelectorAll('[data-m]').forEach(el => el.onclick = () => openModel(el.dataset.m));
  $('labList').querySelectorAll('[data-new]').forEach(el => el.onclick = () => {
    const t = el.dataset.new, m = makeModel(t, `My ${TYPE_NAMES[t].toLowerCase()} ${lab.length + 1}`, t === 'trend' ? ['ITC'] : ALL_STOCKS, { auto: false });
    lab.push(m); saveLab(); openModel(m.id); toast('Model created. Set it up, then turn auto on.');
  });
}

function openModel(id) { openId = id; analysisOut = ''; btOut = ''; renderDetail(); window.scrollTo(0, 0); refreshToday(); }

/* ---------- Lab: detail ---------- */
let analysisOut = '', btOut = '', todayOut = '<p class="small muted">Loading today\'s view...</p>', delArm = 0, resetArmM = 0;
function num(id, label, v, step) { return `<label>${label}<input type="number" data-p="${id}" value="${v}" step="${step || 'any'}"></label>`; }

function paramsHtml(m) {
  const p = m.params;
  if (m.type === 'dip') return `<div class="params">${num('rsiBuy', 'Buy when RSI below', p.rsiBuy)}${num('rsiSell', 'Sell when RSI above', p.rsiSell)}${num('stopPct', 'Stop-loss %', p.stopPct)}${num('_size', 'Money per buy %', m.sizePct, 1)}</div>`;
  if (m.type === 'trend') return `<div class="params">${num('fast', 'Fast average (days)', p.fast, 1)}${num('slow', 'Slow average (days)', p.slow, 1)}${num('_size', 'Money per buy %', m.sizePct, 1)}</div>`;
  if (m.type === 'predict') return `<p class="small muted">Tap a parameter to leave it out or bring it back. The percentages are worked out again every day; see them under Today.</p>
    <div class="chips wrap">${Object.entries(Factors).map(([k, f]) => `<button data-use="${k}" class="${p.use[k] !== false ? 'on' : ''}">${f.name}</button>`).join('')}</div>
    <div class="params">${num('horizon', 'Predict how many days ahead', p.horizon, 1)}${num('learnDays', 'Learn from last (days)', p.learnDays, 50)}${num('buyAt', 'Buy when chance at least %', p.buyAt)}${num('sellAt', 'Sell when chance at most %', p.sellAt)}
      ${num('stopPct', 'Stop-loss % (0 = off)', p.stopPct)}${num('_size', 'Money per buy %', m.sizePct, 1)}</div>`;
  const tot = Object.values(p.weights).reduce((s, v) => s + (v > 0 ? v : 0), 0) || 1;
  return `<p class="small muted">Drag to set how much each factor counts. The % on the right is its share of the score.</p>
    ${Object.entries(Factors).map(([k, f]) => {
      const w = p.weights[k] || 0;
      return `<div class="factor"><div class="row between"><span>${f.name}</span><b>${Math.round(w / tot * 100)}%</b></div>
        <input type="range" min="0" max="100" step="5" value="${w}" data-w="${k}"><div class="small muted">${f.desc}</div></div>`;
    }).join('')}
    <div class="params">${num('buyAt', 'Buy when score at least', p.buyAt)}${num('sellAt', 'Sell when score at most', p.sellAt)}
      ${num('stopPct', 'Stop-loss % (0 = off)', p.stopPct)}${num('takePct', 'Take profit % (0 = off)', p.takePct)}${num('_size', 'Money per buy %', m.sizePct, 1)}</div>`;
}

function renderDetail() {
  const m = byId(openId); if (!m) { openId = null; return renderLab(); }
  $('labList').classList.add('hidden'); $('labDetail').classList.remove('hidden');
  const eq = modelEquity(m), ret = (eq / m.acct.start - 1) * 100;
  const stocks = watch.filter(w => !w.sym.startsWith('^')).map(w => w.sym);
  m.syms.forEach(s => { if (!stocks.includes(s)) stocks.push(s); });
  const parent = m.parentId && byId(m.parentId);
  $('labDetail').innerHTML = `
    <div class="row between"><button id="mBack" class="link">‹ All models</button><label class="switch small"><input type="checkbox" id="mAuto" ${m.auto ? 'checked' : ''}> Auto trade</label></div>
    <input id="mName" class="title-input" value="${esc(m.name)}">
    <div class="small muted">${TYPE_NAMES[m.type]}${parent ? ' · cloned from ' + esc(parent.name) : ''}</div>

    <div class="card"><b>How it works</b><p class="small">${esc(explainModel(m))}</p></div>

    <div class="card"><b>Stocks it trades</b><div class="chips wrap">${stocks.map(s => `<button data-s="${s}" class="${m.syms.includes(s) ? 'on' : ''}">${disp(s)}</button>`).join('')}</div></div>

    <div class="card"><b>Parameters</b>${paramsHtml(m)}</div>

    <div class="card"><div class="row between"><b>Today</b><button id="mRun" class="btn">Run now</button></div><div id="mToday">${todayOut}</div></div>

    <div class="card"><div class="row between"><b>Test on 10 years</b><button id="mBt" class="btn">Backtest</button></div><div id="mBtOut">${btOut}</div></div>

    <div class="card"><div class="row between"><b>What matters most</b><button id="mImp" class="btn">Analyse</button></div>
      <p class="small muted">Tests the model again with each part removed or changed, and shows how much the 10-year result depends on it.</p><div id="mImpOut">${analysisOut}</div></div>

    <div class="card"><b>Account</b>
      <div class="big">${rupee(eq)}</div><div class="${cls(ret)}">${rupee(eq - m.acct.start)} (${pct(ret)})</div>
      <div class="small muted">Cash ${rupee(m.acct.cash)} · started ${new Date(m.acct.created).toLocaleDateString('en-IN')}</div>
      ${holdingsHtml(m.acct)}
      <h3>Trades</h3>${tradesHtml(m.acct.trades.slice(0, 30), 'No trades yet. Trades happen when you open the app or tap Run now and a signal appears.')}
      <h3>Log</h3><div class="small">${m.log.slice(0, 12).map(l => `<div class="trade"><span class="muted">${new Date(l.t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span> ${esc(l.msg)}</div>`).join('') || '<span class="muted">Nothing yet.</span>'}</div>
    </div>

    <div class="row gap"><button id="mClone" class="btn">Clone and change</button><button id="mReset" class="btn ghost2">Reset account</button><button id="mDel" class="btn ghost">Delete</button></div>`;

  $('mBack').onclick = () => { openId = null; renderLab(); };
  $('mAuto').onchange = async () => { m.auto = $('mAuto').checked; saveLab(); toast(m.auto ? 'Auto trading on' : 'Auto trading off'); if (m.auto) { await runModel(m); renderDetail(); } };
  $('mName').onchange = () => { m.name = $('mName').value.trim() || m.name; saveLab(); };
  $('labDetail').querySelectorAll('.chips [data-s]').forEach(b => b.onclick = () => {
    const s = b.dataset.s; m.syms = m.syms.includes(s) ? m.syms.filter(x => x !== s) : m.syms.concat(s); saveLab(); changed(m);
  });
  $('labDetail').querySelectorAll('[data-use]').forEach(b => b.onclick = () => {
    const k = b.dataset.use, off = m.params.use[k] === false;
    if (!off && Object.keys(Factors).filter(x => m.params.use[x] !== false).length < 2) { toast('Keep at least one parameter'); return; }
    if (off) delete m.params.use[k]; else m.params.use[k] = false;
    saveLab(); changed(m);
  });
  $('labDetail').querySelectorAll('[data-p]').forEach(inp => inp.onchange = () => {
    let v = parseFloat(inp.value); if (isNaN(v)) return;
    if (inp.dataset.p === 'horizon') v = Math.min(60, Math.max(1, Math.round(v)));
    if (inp.dataset.p === 'learnDays') v = Math.min(750, Math.max(100, Math.round(v)));
    if (inp.dataset.p === '_size') m.sizePct = Math.min(100, Math.max(1, v)); else m.params[inp.dataset.p] = v;
    saveLab(); changed(m);
  });
  $('labDetail').querySelectorAll('[data-w]').forEach(inp => {
    inp.oninput = () => { m.params.weights[inp.dataset.w] = parseFloat(inp.value); const tot = Object.values(m.params.weights).reduce((s, v) => s + (v > 0 ? v : 0), 0) || 1;
      $('labDetail').querySelectorAll('[data-w]').forEach(x => { x.closest('.factor').querySelector('b').textContent = Math.round((m.params.weights[x.dataset.w] || 0) / tot * 100) + '%'; }); };
    inp.onchange = () => { saveLab(); changed(m); };
  });
  $('mRun').onclick = async () => { $('mRun').textContent = 'Running...'; const n = await runModel(m); toast(n ? `${n} paper trade${n > 1 ? 's' : ''} placed` : 'No trades needed today'); renderDetail(); };
  $('mBt').onclick = () => runBacktest(m);
  $('mImp').onclick = () => runImpact(m);
  $('mClone').onclick = () => {
    const c = Object.assign(clone(m), { id: uid(), name: m.name + ' (copy)', parentId: m.id, created: Date.now(), acct: newModelAccount(), log: [], auto: false });
    lab.push(c); saveLab(); openModel(c.id); toast('Copy made. Change its parameters, backtest, then turn auto on.');
  };
  $('mReset').onclick = () => {
    if (Date.now() - resetArmM > 4000) { resetArmM = Date.now(); $('mReset').textContent = 'Tap again'; return; }
    m.acct = newModelAccount(); modelLog(m, 'Account reset'); saveLab(); resetArmM = 0; renderDetail();
  };
  $('mDel').onclick = () => {
    if (Date.now() - delArm > 4000) { delArm = Date.now(); $('mDel').textContent = 'Tap again to delete'; return; }
    lab = lab.filter(x => x.id !== m.id); saveLab(); openId = null; delArm = 0; renderLab(); toast('Model deleted');
  };
}
function changed(m) { modelLog(m, 'Parameters changed'); analysisOut = ''; btOut = ''; renderDetail(); refreshToday(); }

function holdingsHtml(a) {
  const pos = Object.entries(a.pos);
  if (!pos.length) return '<p class="small muted">No holdings.</p>';
  return '<table><tr><th>Stock</th><th>Qty</th><th>Avg</th><th>Price</th><th>P&amp;L</th></tr>' + pos.map(([s, p]) => {
    const px = lastPrice(s) || p.avg, g = (px - p.avg) * p.qty;
    return `<tr><td>${disp(s)}</td><td>${p.qty}</td><td>${fmt(p.avg)}</td><td>${fmt(px)}</td><td class="${cls(g)}">${rupee(g)}</td></tr>`;
  }).join('') + '</table>';
}
function tradesHtml(list, empty) {
  if (!list.length) return `<p class="small muted">${empty}</p>`;
  return list.map(t => {
    const d = new Date(t.t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    return `<div class="trade"><div class="row between"><b class="${t.side === 'BUY' ? 'up' : 'down'}">${t.side} ${t.qty} ${disp(t.sym)} @ ${fmt(t.px)}</b><span class="small muted">${d}</span></div>
      <div class="small muted">${esc(t.reason)}${t.pnl != null ? ` · P&amp;L <span class="${cls(t.pnl)}">${rupee(t.pnl)}</span>` : ''}</div></div>`;
  }).join('');
}

/* Today's view: where each stock stands against the model's rules */
const FCOL = { trend200: '#38bdf8', cross: '#0ea5e9', momentum: '#22c55e', oversold: '#a78bfa', volume: '#f59e0b', high52: '#f472b6', calc: '#94a3b8', calm: '#94a3b8', market: '#eab308', candle: '#fb7185', pressure: '#2dd4bf' };
async function refreshToday() {
  const m = byId(openId); if (!m) return;
  const id = m.id;
  try {
    const ctx = await getCtx(histRange(m));
    const rows = [];
    for (const sym of m.syms) {
      const b = await daily(sym, histRange(m));
      const r = Models[m.type].run(b, m.params, ctx);
      const i = b.length - 1, held = !!m.acct.pos[sym], want = r.want[i];
      const act = want && !held ? '<b class="up">Buy signal</b>' : !want && held ? '<b class="down">Sell signal</b>' : held ? 'Holding' : 'Waiting';
      let detail = '';
      const c = b.map(x => x.close);
      if (m.type === 'dip') { const s = Ind.sma(c, 200)[i], rs = Ind.rsi(c, 14)[i]; detail = `Price ${fmt(c[i])} is ${c[i] < s ? 'below' : 'above'} its 200-day avg ${fmt(s)} · RSI ${fmt(rs, 0)} (buys under ${m.params.rsiBuy})`; }
      else if (m.type === 'trend') { const f = Ind.sma(c, m.params.fast)[i], s = Ind.sma(c, m.params.slow)[i]; detail = `${m.params.fast}-day avg ${fmt(f)} vs ${m.params.slow}-day avg ${fmt(s)}`; }
      else if (m.type === 'predict') detail = predictHtml(b, r.pred, false);
      else {
        const sc = r.score[i], parts = r.parts[i];
        detail = sc == null ? 'Not enough history' : `Score <b>${fmt(sc, 0)}</b> (buys at ${m.params.buyAt}, sells at ${m.params.sellAt})
          <div class="sbar">${Object.entries(parts).map(([k, v]) => `<span style="width:${v}%;background:${FCOL[k]}" title="${Factors[k].name}"></span>`).join('')}<i style="left:${m.params.buyAt}%"></i></div>
          <div class="small muted">${Object.entries(parts).map(([k, v]) => `<span style="color:${FCOL[k]}">■</span> ${Factors[k].name} ${fmt(v, 0)}`).join(' · ')}</div>`;
      }
      rows.push(`<div class="trade"><div class="row between"><b>${disp(sym)}</b><span>${act}</span></div><div class="small">${detail}</div></div>`);
    }
    todayOut = rows.join('') || '<p class="small muted">Pick at least one stock.</p>';
  } catch (e) { todayOut = `<p class="small down">Could not load: ${esc(e.message)}</p>`; }
  if (openId === id && $('mToday')) $('mToday').innerHTML = todayOut;
}

/* Prediction for the newest candle: chance, each parameter's percentage, and how past predictions did */
function predictHtml(b, r, full) {
  const i = b.length - 1, c = r.chance[i];
  if (c == null) return '<p class="small muted">Not enough price history to predict this stock yet.</p>';
  const rec = predictRecord(r), date = t => new Date(t * 1000).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short' });
  const parts = r.info[i].slice().sort((x, y) => y.share - x.share);
  const list = parts.map(x => `<div class="impact"><span>${Factors[x.k].name}</span><div class="ibar"><span style="width:${x.share}%;background:${FCOL[x.k]}"></span></div><b>${Math.round(x.share)}%</b></div>
      <div class="small muted">${Math.abs(x.push) < 0.05 ? 'neutral today' : x.push > 0 ? `<span class="up">pushes the chance up ${fmt(x.push, 1)}</span>` : `<span class="down">pushes the chance down ${fmt(-x.push, 1)}</span>`}</div>`).join('');
  const better = rec.hit > rec.alwaysUp;
  const record = `Right ${fmt(rec.hit, 0)}% of the time over ${rec.n} past predictions. Always saying "up" was right ${fmt(rec.alwaysUp, 0)}%${better ? '.' : ', so this has not beaten a simple guess on this stock.'}`;
  if (!full) return `Chance of being higher in ${r.h} trading days: <b>${fmt(c, 0)}%</b><details><summary class="small">Parameter percentages</summary>${list}</details><div class="small muted">${record}</div>`;
  const bs = buySell(b[i]), t = bs.buy + bs.sell;
  return `<div class="big ${c >= 50 ? 'up' : 'down'}">${fmt(c, 0)}% chance of rising</div>
    <div class="small muted">Over the next ${r.h} trading days, from the ${date(b[i].time)} daily candle. Near 50% means no clear view.</div>
    <p class="small"><b>Track record</b><br>${record}</p>
    <p class="small"><b>Buying and selling that day (estimate)</b></p>
    ${t ? `<div class="sbar"><span style="width:${bs.buy / t * 100}%;background:var(--up)"></span><span style="width:${bs.sell / t * 100}%;background:var(--down)"></span></div>
    <div class="row between small"><span class="up">Buying ${fmt(bs.buy, 0)} shares (${Math.round(bs.buy / t * 100)}%)</span><span class="down">Selling ${fmt(bs.sell, 0)}</span></div>
    <div class="small muted">Estimated from where the candle closed between its low and high. The free price feed gives only total volume, not real buyer and seller counts.</div>` : '<div class="small muted">No volume for this day yet.</div>'}
    <p class="small"><b>What the prediction depends on</b></p>${list}
    <details><summary class="small">Last 10 finished predictions</summary><table><tr><th>Day</th><th>Chance</th><th>Result</th><th></th></tr>${rec.last.map(x => `<tr><td>${date(b[x.i].time)}</td><td>${fmt(x.chance, 0)}%</td><td class="${x.up ? 'up' : 'down'}">${x.up ? 'rose' : 'fell'}</td><td>${x.ok ? 'right' : 'wrong'}</td></tr>`).join('')}</table></details>`;
}
let predSeq = 0;
async function renderPrediction(sym) {
  const el = $('predOut'), my = ++predSeq;
  if (sym.startsWith('^')) { el.innerHTML = '<p class="small muted">Open a stock to see its prediction.</p>'; return; }
  el.innerHTML = '<p class="small muted">Working out the prediction...</p>';
  const m = modelsFor(sym).find(x => x.type === 'predict') || lab.find(x => x.type === 'predict');
  let html;
  try {
    const [ctx, b] = await Promise.all([getCtx('5y'), daily(sym, '5y')]);
    html = b.length ? predictHtml(b, predictSeries(b, m ? m.params : Models.predict.params, ctx), true) : '<p class="small muted">No daily prices for this stock.</p>';
  } catch (e) { html = `<p class="small down">Could not predict: ${esc(e.message)}</p>`; }
  if (my === predSeq) el.innerHTML = html;
}

/* Backtest every stock of the model over 10 years */
async function testDef(def) {
  const ctx = await getCtx('10y'); const out = [];
  for (const sym of def.syms) { const b = await daily(sym, '10y'); if (b.length > 260) out.push(Object.assign({ sym }, backtestDef(b, def, ctx, settings.costPct))); }
  const avg = k => out.reduce((s, r) => s + r[k], 0) / (out.length || 1);
  return { rows: out, cagr: avg('cagr'), hold: avg('holdCagr'), mdd: avg('mdd'), trades: out.reduce((s, r) => s + r.trades, 0) };
}
async function runBacktest(m) {
  if (!m.syms.length) { toast('Pick at least one stock'); return; }
  $('mBtOut').innerHTML = '<p class="small muted">Downloading 10 years of prices...</p>';
  try {
    const r = await testDef(m);
    let parentLine = '';
    const parent = m.parentId && byId(m.parentId);
    if (parent) { const pr = await testDef(Object.assign(clone(parent), { syms: m.syms })); parentLine = `<p class="small">Original "${esc(parent.name)}" on the same stocks: <b>${pct(pr.cagr)}</b> a year. Your changes: <b class="${cls(r.cagr - pr.cagr)}">${r.cagr - pr.cagr >= 0 ? '+' : ''}${fmt(r.cagr - pr.cagr)} points</b>.</p>`; }
    btOut = `<table><tr><th>Stock</th><th>Model / yr</th><th>Hold / yr</th><th>Worst fall</th><th>Trades</th></tr>
      ${r.rows.map(x => `<tr><td>${disp(x.sym)}</td><td class="${cls(x.cagr - x.holdCagr)}">${pct(x.cagr)}</td><td>${pct(x.holdCagr)}</td><td>${pct(x.mdd)}</td><td>${x.trades}</td></tr>`).join('')}
      <tr><td><b>Average</b></td><td><b class="${cls(r.cagr - r.hold)}">${pct(r.cagr)}</b></td><td><b>${pct(r.hold)}</b></td><td>${pct(r.mdd)}</td><td>${r.trades}</td></tr></table>
      <p class="small">${r.cagr > r.hold ? 'On average the model beat simply holding these stocks.' : 'On average simply holding these stocks did better.'} Green means the model beat holding that stock. Costs of ${settings.costPct}% per trade side are included.</p>${parentLine}`;
  } catch (e) { btOut = `<p class="small down">Backtest failed: ${esc(e.message)}</p>`; }
  if ($('mBtOut')) $('mBtOut').innerHTML = btOut;
}

/* What matters most: re-test with each part removed or nudged */
function variants(m) {
  const p = m.params, v = [];
  const set = (label, group, patch) => { const d = clone(m); Object.assign(d.params, patch); v.push({ label, group, def: d }); };
  if (m.type === 'dip') {
    set(`Buy RSI ${p.rsiBuy - 5} instead of ${p.rsiBuy}`, 'Buy RSI level', { rsiBuy: p.rsiBuy - 5 });
    set(`Buy RSI ${p.rsiBuy + 5} instead of ${p.rsiBuy}`, 'Buy RSI level', { rsiBuy: p.rsiBuy + 5 });
    set(`Sell RSI ${p.rsiSell - 5} instead of ${p.rsiSell}`, 'Sell RSI level', { rsiSell: p.rsiSell - 5 });
    set(`Sell RSI ${p.rsiSell + 5} instead of ${p.rsiSell}`, 'Sell RSI level', { rsiSell: p.rsiSell + 5 });
    set('No stop-loss', 'Stop-loss', { stopPct: 1000 });
    set(`Stop-loss ${p.stopPct * 2}%`, 'Stop-loss', { stopPct: p.stopPct * 2 });
  } else if (m.type === 'trend') {
    set(`Fast average ${Math.max(5, p.fast - 20)} days`, 'Fast average', { fast: Math.max(5, p.fast - 20) });
    set(`Fast average ${p.fast + 20} days`, 'Fast average', { fast: p.fast + 20 });
    set(`Slow average ${Math.max(p.fast + 10, p.slow - 50)} days`, 'Slow average', { slow: Math.max(p.fast + 10, p.slow - 50) });
    set(`Slow average ${p.slow + 50} days`, 'Slow average', { slow: p.slow + 50 });
  } else if (m.type === 'predict') {
    Object.keys(Factors).filter(k => p.use[k] !== false).forEach(k => set(`Without ${Factors[k].name}`, Factors[k].name, { use: Object.assign({}, p.use, { [k]: false }) }));
    set(`Buy at ${p.buyAt - 3}%`, 'Buy level', { buyAt: p.buyAt - 3 }); set(`Buy at ${p.buyAt + 3}%`, 'Buy level', { buyAt: p.buyAt + 3 });
    set(`Predict ${p.horizon * 2} days ahead`, 'Days ahead', { horizon: p.horizon * 2 });
    if (p.stopPct > 0) set('No stop-loss', 'Stop-loss', { stopPct: 0 });
  } else {
    Object.keys(p.weights).filter(k => p.weights[k] > 0).forEach(k => { const w = clone(p.weights); w[k] = 0; set(`Without ${Factors[k].name}`, Factors[k].name, { weights: w }); });
    set(`Buy at ${p.buyAt - 10}`, 'Buy level', { buyAt: p.buyAt - 10 }); set(`Buy at ${p.buyAt + 10}`, 'Buy level', { buyAt: p.buyAt + 10 });
    set(`Sell at ${p.sellAt - 10}`, 'Sell level', { sellAt: p.sellAt - 10 }); set(`Sell at ${p.sellAt + 10}`, 'Sell level', { sellAt: p.sellAt + 10 });
    if (p.stopPct > 0) set('No stop-loss', 'Stop-loss', { stopPct: 0 });
  }
  return v;
}
async function runImpact(m) {
  if (!m.syms.length) { toast('Pick at least one stock'); return; }
  $('mImpOut').innerHTML = '<p class="small muted">Testing variations, this takes a few seconds...</p>';
  try {
    const base = await testDef(m);
    const vs = variants(m); const res = [];
    for (const x of vs) { res.push(Object.assign({}, x, { cagr: (await testDef(x.def)).cagr })); await new Promise(r => setTimeout(r, 0)); }
    const groups = {};
    res.forEach(r => { const d = r.cagr - base.cagr; groups[r.group] = Math.max(groups[r.group] || 0, Math.abs(d)); });
    const tot = Object.values(groups).reduce((s, v) => s + v, 0) || 1;
    const g = Object.entries(groups).sort((a, b) => b[1] - a[1]);
    analysisOut = `<p class="small">Current model: <b>${pct(base.cagr)}</b> a year on average (holding: ${pct(base.hold)}).</p>
      <p class="small"><b>How much the result depends on each part</b></p>
      ${g.map(([k, v]) => `<div class="impact"><span>${esc(k)}</span><div class="ibar"><span style="width:${v / tot * 100}%"></span></div><b>${Math.round(v / tot * 100)}%</b></div>`).join('')}
      <p class="small"><b>Each change, tested</b></p>
      <table>${res.sort((a, b) => b.cagr - a.cagr).map(r => { const d = r.cagr - base.cagr; return `<tr><td>${esc(r.label)}</td><td>${pct(r.cagr)}</td><td class="${cls(d)}">${d >= 0 ? '+' : ''}${fmt(d)} pts</td></tr>`; }).join('')}</table>
      <p class="small muted">Green rows did better than your current settings over the last 10 years. That is a hint, not proof: a setting tuned to fit the past often works worse in future. Clone the model to try a change safely.</p>`;
  } catch (e) { analysisOut = `<p class="small down">Analysis failed: ${esc(e.message)}</p>`; }
  if ($('mImpOut')) $('mImpOut').innerHTML = analysisOut;
}

/* ---------- Settings ---------- */
function showSettings() { $('sCost').value = settings.costPct; $('sStart').value = settings.start; }
['sCost', 'sStart'].forEach(id => $(id).onchange = () => {
  settings = Object.assign(settings, { costPct: Math.max(0, parseFloat($('sCost').value) || 0), start: Math.max(1000, parseFloat($('sStart').value) || 100000) });
  save('settings', settings);
});
showSettings();
