/* Indicators, trading models and the backtester. Edit or add models here. */
const Ind = {
  sma(v, n) {
    const out = new Array(v.length).fill(null); let s = 0;
    for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; if (i >= n - 1) out[i] = s / n; }
    return out;
  },
  ema(v, n) {
    const out = new Array(v.length).fill(null); const k = 2 / (n + 1); let e = null;
    for (let i = 0; i < v.length; i++) {
      if (i === n - 1) { let s = 0; for (let j = 0; j < n; j++) s += v[j]; e = s / n; }
      else if (i >= n) e = v[i] * k + e * (1 - k);
      if (i >= n - 1) out[i] = e;
    }
    return out;
  },
  rsi(v, n = 14) {
    const out = new Array(v.length).fill(null); let g = 0, l = 0;
    for (let i = 1; i < v.length; i++) {
      const d = v[i] - v[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } }
      else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    }
    return out;
  },
};

/* Each model takes daily bars and params and returns, for every bar, whether it wants
   to hold the stock (true/false) plus the reason for each change. */
const Models = {
  dip: {
    name: 'Buy the dip',
    desc: 'Buys when the price is below its 200 day average and RSI is low (oversold). Sells when RSI recovers or the stop-loss is hit. Phase 1 found this worked better than trend following for most large caps over the last 10 years.',
    params: { rsiBuy: 35, rsiSell: 65, stopPct: 8 },
    labels: { rsiBuy: 'Buy when RSI below', rsiSell: 'Sell when RSI above', stopPct: 'Stop-loss %' },
    run(bars, p) {
      const c = bars.map(b => b.close), sma200 = Ind.sma(c, 200), rsi = Ind.rsi(c, 14);
      const want = [], why = []; let inPos = false, entry = 0;
      for (let i = 0; i < c.length; i++) {
        let r = null;
        if (!inPos && sma200[i] && rsi[i] !== null && c[i] < sma200[i] && rsi[i] < p.rsiBuy) { inPos = true; entry = c[i]; r = `Buy: below 200d avg, RSI ${rsi[i].toFixed(0)}`; }
        else if (inPos && rsi[i] !== null && rsi[i] > p.rsiSell) { inPos = false; r = `Sell: RSI ${rsi[i].toFixed(0)} recovered`; }
        else if (inPos && c[i] < entry * (1 - p.stopPct / 100)) { inPos = false; r = `Sell: stop-loss ${p.stopPct}%`; }
        want.push(inPos); why.push(r);
      }
      return { want, why };
    },
  },
  trend: {
    name: 'Trend (50/200 average)',
    desc: 'Holds the stock while its 50 day average is above its 200 day average (an uptrend) and sells when it drops below. Phase 1 found this suited ITC best.',
    params: { fast: 50, slow: 200 },
    labels: { fast: 'Fast average (days)', slow: 'Slow average (days)' },
    run(bars, p) {
      const c = bars.map(b => b.close), f = Ind.sma(c, p.fast), s = Ind.sma(c, p.slow);
      const want = [], why = []; let inPos = false;
      for (let i = 0; i < c.length; i++) {
        let r = null;
        if (f[i] && s[i]) {
          if (!inPos && f[i] > s[i]) { inPos = true; r = `Buy: ${p.fast}d avg above ${p.slow}d avg`; }
          else if (inPos && f[i] < s[i]) { inPos = false; r = `Sell: ${p.fast}d avg below ${p.slow}d avg`; }
        }
        want.push(inPos); why.push(r);
      }
      return { want, why };
    },
  },
};

/* Backtest one stock with all money in or out. A signal on day i is traded at day i+1's open. */
function backtest(bars, modelKey, params, costPct) {
  const m = Models[modelKey]; const { want, why } = m.run(bars, params);
  const cost = costPct / 100; let cash = 100000, qty = 0, entryVal = 0;
  const equity = [], trades = []; let wins = 0, closed = 0;
  for (let i = 0; i < bars.length; i++) {
    if (i > 0 && want[i - 1] !== (qty > 0)) {
      const px = bars[i].open;
      if (want[i - 1]) { qty = cash * (1 - cost) / px; entryVal = cash; cash = 0; trades.push({ time: bars[i].time, side: 'BUY', px, why: why[i - 1] }); }
      else { cash = qty * px * (1 - cost); qty = 0; closed++; if (cash > entryVal) wins++; trades.push({ time: bars[i].time, side: 'SELL', px, why: why[i - 1] }); }
    }
    equity.push({ time: bars[i].time, value: cash + qty * bars[i].close });
  }
  const first = bars[0], last = bars[bars.length - 1];
  const years = (last.time - first.time) / (365.25 * 86400);
  const end = equity[equity.length - 1].value;
  let peak = 0, mdd = 0; for (const e of equity) { peak = Math.max(peak, e.value); mdd = Math.min(mdd, e.value / peak - 1); }
  let bpeak = 0, bmdd = 0; for (const b of bars) { bpeak = Math.max(bpeak, b.close); bmdd = Math.min(bmdd, b.close / bpeak - 1); }
  const timeIn = want.filter(Boolean).length / want.length;
  return {
    equity, trades, years,
    ret: (end / 100000 - 1) * 100,
    cagr: (Math.pow(end / 100000, 1 / years) - 1) * 100,
    mdd: mdd * 100,
    holdRet: (last.close / first.close - 1) * 100,
    holdCagr: (Math.pow(last.close / first.close, 1 / years) - 1) * 100,
    holdMdd: bmdd * 100,
    nTrades: trades.length, winRate: closed ? wins / closed * 100 : 0, timeIn: timeIn * 100,
    holdNow: want[want.length - 1],
  };
}

/* ---------- Factor-score model ----------
   Each factor turns a stock's daily data into a score from 0 (bad) to 100 (good).
   The model mixes factors by the weights you choose and trades on the total score. */
const clamp = v => Math.max(0, Math.min(100, v));
const Factors = {
  trend200: { name: 'Above 200-day average', desc: 'Long-term uptrend. 50 when the price equals its 200-day average, 100 when it is 10% or more above it.',
    calc(b) { const c = b.map(x => x.close), s = Ind.sma(c, 200); return c.map((v, i) => s[i] == null ? null : clamp(50 + (v / s[i] - 1) * 500)); } },
  cross: { name: '50-day above 200-day', desc: '100 when the 50-day average is above the 200-day average (an uptrend), otherwise 0.',
    calc(b) { const c = b.map(x => x.close), f = Ind.sma(c, 50), s = Ind.sma(c, 200); return c.map((v, i) => s[i] == null ? null : (f[i] > s[i] ? 100 : 0)); } },
  momentum: { name: '20-day momentum', desc: 'Recent strength. 50 when flat over 20 days, 100 when up 10% or more.',
    calc(b) { const c = b.map(x => x.close); return c.map((v, i) => i < 20 ? null : clamp(50 + (v / c[i - 20] - 1) * 500)); } },
  oversold: { name: 'Oversold (low RSI)', desc: 'A sharp recent fall that may bounce. 100 when RSI is 30 or lower, 0 when RSI is 70 or higher.',
    calc(b) { return Ind.rsi(b.map(x => x.close), 14).map(r => r == null ? null : clamp((70 - r) / 40 * 100)); } },
  volume: { name: 'Volume surge', desc: 'Heavy trading. 0 at normal volume, 100 when volume is double its 20-day average.',
    calc(b) { const v = b.map(x => x.volume), a = Ind.sma(v, 20); return v.map((x, i) => i < 20 || !a[i - 1] ? null : clamp((x / a[i - 1] - 1) * 100)); } },
  high52: { name: 'Near 52-week high', desc: 'Breakout strength. 100 at the highest price of the past year, 0 when 20% or more below it.',
    calc(b) { const c = b.map(x => x.close); return c.map((v, i) => { if (i < 250) return null; let m = 0; for (let j = i - 249; j <= i; j++) m = Math.max(m, b[j].high); return clamp((v / m - 0.8) / 0.2 * 100); }); } },
  calm: { name: 'Low volatility', desc: 'Calm, steady stock. 100 when daily moves average 1% or less over 20 days, 0 at 3% or more.',
    calc(b) { const c = b.map(x => x.close); return c.map((v, i) => { if (i < 21) return null; let s = 0, s2 = 0; for (let j = i - 19; j <= i; j++) { const r = c[j] / c[j - 1] - 1; s += r; s2 += r * r; } const sd = Math.sqrt(Math.max(0, s2 / 20 - (s / 20) ** 2)) * 100; return clamp((3 - sd) / 2 * 100); }); } },
  market: { name: 'Market mood (Nifty)', desc: '100 when the Nifty 50 is above its 200-day average (a healthy market), otherwise 0.',
    calc(b, ctx) { if (!ctx || !ctx.mkt) return b.map(() => 50); return b.map(x => { const m = ctx.mkt[Math.floor(x.time / 86400)]; return m == null ? null : m; }); } },
};
/* Candle factors. Yahoo does not publish how many people bought or sold, so buying and selling volume is
   estimated from where the day closed between its low and high (close at the high = all buying). */
function buySell(bar) { const r = bar.high - bar.low, s = r > 0 ? (bar.close - bar.low) / r : 0.5; return { buy: bar.volume * s, sell: bar.volume * (1 - s) }; }
Factors.candle = { name: 'Candle shape', desc: 'The latest daily candle. Above 50 when it closed higher than it opened with a big body, below 50 when it closed lower.',
  calc(b) { return b.map(x => { const r = x.high - x.low; return r > 0 ? clamp(50 + (x.close - x.open) / r * 50) : 50; }); } };
Factors.pressure = { name: 'Buying vs selling', desc: 'Estimated share of the last 5 days\' volume that was buying, judged by where each candle closed. 50 means balanced.',
  calc(b) { return b.map((x, i) => { if (i < 4) return null; let u = 0, t = 0; for (let j = i - 4; j <= i; j++) { u += buySell(b[j]).buy; t += b[j].volume; } return t ? clamp(u / t * 100) : 50; }); } };
/* Nifty context for the market factor: day -> 100 or 0 */
function marketContext(niftyBars) {
  const c = niftyBars.map(x => x.close), s = Ind.sma(c, 200), mkt = {};
  let last = null;
  niftyBars.forEach((x, i) => { if (s[i] != null) last = c[i] > s[i] ? 100 : 0; if (last != null) mkt[Math.floor(x.time / 86400)] = last; });
  return { mkt };
}

Models.score = {
  name: 'Factor score',
  params: { weights: { trend200: 25, momentum: 20, oversold: 15, market: 20, high52: 10, volume: 10 }, buyAt: 65, sellAt: 45, stopPct: 8, takePct: 0 },
  run(bars, p, ctx) {
    const keys = Object.keys(p.weights).filter(k => p.weights[k] > 0 && Factors[k]);
    const tot = keys.reduce((s, k) => s + p.weights[k], 0) || 1;
    const ser = {}; keys.forEach(k => ser[k] = Factors[k].calc(bars, ctx));
    const want = [], why = [], score = [], parts = [];
    let inPos = false, entry = 0;
    for (let i = 0; i < bars.length; i++) {
      let sc = keys.length ? 0 : null; const pt = {};
      for (const k of keys) { const v = ser[k][i]; if (v == null) { sc = null; break; } pt[k] = v * p.weights[k] / tot; sc += pt[k]; }
      score.push(sc); parts.push(pt);
      let r = null; const c = bars[i].close;
      if (sc != null) {
        if (!inPos && sc >= p.buyAt) { inPos = true; entry = c; r = `Buy: score ${sc.toFixed(0)} reached ${p.buyAt}`; }
        else if (inPos && sc <= p.sellAt) { inPos = false; r = `Sell: score ${sc.toFixed(0)} fell to ${p.sellAt}`; }
        else if (inPos && p.stopPct > 0 && c < entry * (1 - p.stopPct / 100)) { inPos = false; r = `Sell: stop-loss ${p.stopPct}%`; }
        else if (inPos && p.takePct > 0 && c > entry * (1 + p.takePct / 100)) { inPos = false; r = `Sell: take profit ${p.takePct}%`; }
      }
      want.push(inPos); why.push(r);
    }
    return { want, why, score, parts };
  },
};

/* ---------- Self-tuning prediction model ----------
   Every day it looks back over the last `learnDays` finished days, measures how each factor was linked to the price
   being higher `horizon` days later (ridge regression), and uses those links to predict today. Only results already
   known on that day are used, so the past hit rate is an honest one. */
function solveLinear(A, y) {
  const n = y.length, M = A.map((r, i) => r.concat(y[i])), x = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    let p = i; for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    [M[i], M[p]] = [M[p], M[i]];
    for (let j = i + 1; j < n; j++) { const f = M[j][i] / M[i][i]; for (let k = i; k <= n; k++) M[j][k] -= f * M[i][k]; }
  }
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; }
  return x;
}
function predictSeries(bars, p, ctx) {
  const keys = Object.keys(Factors).filter(k => p.use[k] !== false), K = keys.length, N = bars.length;
  const h = Math.max(1, Math.round(p.horizon)), W = Math.max(100, Math.round(p.learnDays));
  const chance = new Array(N).fill(null), info = new Array(N).fill(null), up = new Array(N).fill(null);
  for (let i = 0; i + h < N; i++) up[i] = bars[i + h].close > bars[i].close ? 1 : 0;
  if (!K) return { keys, h, chance, info, up };
  const ser = keys.map(k => Factors[k].calc(bars, ctx));
  const X = bars.map((_, i) => { const r = ser.map(s => s[i]); return r.some(v => v == null) ? null : r.map(v => (v - 50) / 50); });
  let n = 0, sy = 0; const sx = new Array(K).fill(0), sxy = new Array(K).fill(0), sxx = keys.map(() => new Array(K).fill(0));
  const add = (j, g) => { const x = j >= 0 ? X[j] : null; if (!x) return; n += g; sy += g * up[j];
    for (let a = 0; a < K; a++) { sx[a] += g * x[a]; sxy[a] += g * x[a] * up[j]; for (let c = 0; c < K; c++) sxx[a][c] += g * x[a] * x[c]; } };
  for (let i = 0; i < N; i++) {
    add(i - h, 1); add(i - h - W, -1);
    if (!X[i] || n < W * 0.8) continue;
    const m = sx.map(v => v / n), my = sy / n;
    const A = sxx.map((r, a) => r.map((v, c) => v - n * m[a] * m[c] + (a === c ? n * 0.1 : 0)));
    const w = solveLinear(A, sxy.map((v, a) => v - n * m[a] * my));
    const size = w.map((v, a) => Math.abs(v) * Math.sqrt(Math.max(0, sxx[a][a] / n - m[a] * m[a]))), tot = size.reduce((s, v) => s + v, 0) || 1;
    const push = w.map((v, a) => v * (X[i][a] - m[a]) * 100);
    chance[i] = Math.max(1, Math.min(99, my * 100 + push.reduce((s, v) => s + v, 0)));
    info[i] = keys.map((k, a) => ({ k, share: size[a] / tot * 100, push: push[a] }));
  }
  return { keys, h, chance, info, up };
}
/* How often past predictions were right, against simply saying "up" every time */
function predictRecord(r) {
  let n = 0, hit = 0, ups = 0; const last = [];
  r.chance.forEach((c, i) => { if (c == null || r.up[i] == null) return; const ok = (c >= 50 ? 1 : 0) === r.up[i]; n++; hit += ok ? 1 : 0; ups += r.up[i]; last.push({ i, chance: c, ok, up: r.up[i] }); });
  return { n, hit: n ? hit / n * 100 : 0, alwaysUp: n ? ups / n * 100 : 0, last: last.slice(-10).reverse() };
}
Models.predict = {
  name: 'Candle prediction',
  params: { use: {}, horizon: 5, learnDays: 500, buyAt: 56, sellAt: 48, stopPct: 8 },
  run(bars, p, ctx) {
    const r = predictSeries(bars, p, ctx), want = [], why = []; let inPos = false, entry = 0;
    for (let i = 0; i < bars.length; i++) {
      let w = null; const c = r.chance[i], px = bars[i].close;
      if (c != null) {
        if (!inPos && c >= p.buyAt) { inPos = true; entry = px; w = `Buy: ${c.toFixed(0)}% chance of rising in ${r.h} days`; }
        else if (inPos && c <= p.sellAt) { inPos = false; w = `Sell: chance of rising fell to ${c.toFixed(0)}%`; }
        else if (inPos && p.stopPct > 0 && px < entry * (1 - p.stopPct / 100)) { inPos = false; w = `Sell: stop-loss ${p.stopPct}%`; }
      }
      want.push(inPos); why.push(w);
    }
    return { want, why, pred: r };
  },
};

/* Plain-language description of a model */
function explainModel(m) {
  const p = m.params, stocks = m.syms.map(s => s.replace(/^\^/, '')).join(', ') || 'no stocks yet';
  const size = `Each buy uses up to ${m.sizePct}% of the model's money.`;
  if (m.type === 'dip') return `Watches ${stocks}. Buys a stock when its price is below its 200-day average and its RSI drops under ${p.rsiBuy} (it fell fast and looks cheap). Sells when RSI climbs above ${p.rsiSell} (the bounce happened), or if the price falls ${p.stopPct}% below the buy signal (stop-loss). ${size}`;
  if (m.type === 'trend') return `Watches ${stocks}. Buys when the ${p.fast}-day average rises above the ${p.slow}-day average (an uptrend begins). Sells when it drops back below. ${size}`;
  if (m.type === 'predict') return `Watches ${stocks}. Every day it re-learns, separately for each stock, which parameters were linked to the price being higher ${p.horizon} trading days later, using the last ${p.learnDays} days. That gives each parameter its percentage. It then estimates the chance of a rise. Buys at ${p.buyAt}% or more, sells at ${p.sellAt}% or less${p.stopPct > 0 ? `, or if the price drops ${p.stopPct}% below the buy signal (stop-loss)` : ''}. ${size}`;
  const keys = Object.keys(p.weights).filter(k => p.weights[k] > 0);
  const tot = keys.reduce((s, k) => s + p.weights[k], 0) || 1;
  const mix = keys.map(k => `${Factors[k].name} ${Math.round(p.weights[k] / tot * 100)}%`).join(', ');
  return `Watches ${stocks}. Every day it gives each stock a score from 0 to 100 by mixing: ${mix}. Buys when the score reaches ${p.buyAt} or more. Sells when the score falls to ${p.sellAt} or less${p.stopPct > 0 ? `, or the price drops ${p.stopPct}% below the buy (stop-loss)` : ''}${p.takePct > 0 ? `, or rises ${p.takePct}% above it (take profit)` : ''}. ${size}`;
}

/* Generic backtest: one stock, all money in or out, trades at next day's open. */
function backtestDef(bars, def, ctx, costPct) {
  const { want, why } = Models[def.type].run(bars, def.params, ctx);
  const cost = costPct / 100; let cash = 100000, qty = 0, entryVal = 0, wins = 0, closed = 0, trades = 0;
  const equity = [];
  for (let i = 0; i < bars.length; i++) {
    if (i > 0 && want[i - 1] !== (qty > 0)) {
      const px = bars[i].open; trades++;
      if (want[i - 1]) { qty = cash * (1 - cost) / px; entryVal = cash; cash = 0; }
      else { cash = qty * px * (1 - cost); qty = 0; closed++; if (cash > entryVal) wins++; }
    }
    equity.push({ time: bars[i].time, value: cash + qty * bars[i].close });
  }
  const years = (bars[bars.length - 1].time - bars[0].time) / (365.25 * 86400);
  const end = equity[equity.length - 1].value;
  let peak = 0, mdd = 0; for (const e of equity) { peak = Math.max(peak, e.value); mdd = Math.min(mdd, e.value / peak - 1); }
  return { equity, years, cagr: (Math.pow(end / 100000, 1 / years) - 1) * 100, mdd: mdd * 100, trades, winRate: closed ? wins / closed * 100 : 0,
    holdCagr: (Math.pow(bars[bars.length - 1].close / bars[0].close, 1 / years) - 1) * 100, timeIn: want.filter(Boolean).length / want.length * 100 };
}
