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
