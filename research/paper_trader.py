"""Daily paper trader: runs the app's models on a virtual ₹1,00,000 account.

Run once per trading day after the NSE close (3:30 PM IST):
    python research/paper_trader.py

Rules (identical to app/src/main/assets/model.js):
- Signals are computed on the day's closing prices.
- Orders are filled at the NEXT trading day's opening price (no peeking).
- Each buy uses up to 20% of the account. Costs: 0.15% per side.
Writes paper/account.json, paper/equity.csv and paper/journal.md. Virtual money only.
"""
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "paper"
START_CASH = 100000.0
COST = 0.15 / 100
SIZE = 0.20
MODELS = {  # symbol -> (model, params). Same defaults as the app.
    "RELIANCE": ("dip", {"rsiBuy": 35, "rsiSell": 65, "stopPct": 8}),
    "HDFCBANK": ("dip", {"rsiBuy": 35, "rsiSell": 65, "stopPct": 8}),
    "INFY": ("dip", {"rsiBuy": 35, "rsiSell": 65, "stopPct": 8}),
    "MARUTI": ("dip", {"rsiBuy": 35, "rsiSell": 65, "stopPct": 8}),
    "SUNPHARMA": ("dip", {"rsiBuy": 35, "rsiSell": 65, "stopPct": 8}),
    "ITC": ("trend", {"fast": 50, "slow": 200}),
}
BENCH = "^NSEI"


# ---------- indicators (same formulas as model.js) ----------
def sma(v, n):
    return pd.Series(v).rolling(n).mean().to_numpy()


def rsi(v, n=14):
    out = np.full(len(v), np.nan)
    g = l = 0.0
    for i in range(1, len(v)):
        d = v[i] - v[i - 1]
        up, dn = max(d, 0), max(-d, 0)
        if i <= n:
            g += up
            l += dn
            if i == n:
                g /= n
                l /= n
                out[i] = 100 if l == 0 else 100 - 100 / (1 + g / l)
        else:
            g = (g * (n - 1) + up) / n
            l = (l * (n - 1) + dn) / n
            out[i] = 100 if l == 0 else 100 - 100 / (1 + g / l)
    return out


def run_model(close, model, p):
    """Return (want, why) per bar, exactly as the app does."""
    want, why = [], []
    in_pos, entry = False, 0.0
    if model == "dip":
        s200, r = sma(close, 200), rsi(close, 14)
        for i, c in enumerate(close):
            reason = None
            if not in_pos and not math.isnan(s200[i]) and not math.isnan(r[i]) and c < s200[i] and r[i] < p["rsiBuy"]:
                in_pos, entry, reason = True, c, f"Buy: below 200d avg ({s200[i]:.2f}), RSI {r[i]:.0f}"
            elif in_pos and not math.isnan(r[i]) and r[i] > p["rsiSell"]:
                in_pos, reason = False, f"Sell: RSI {r[i]:.0f} recovered"
            elif in_pos and c < entry * (1 - p["stopPct"] / 100):
                in_pos, reason = False, f"Sell: stop-loss {p['stopPct']}% (entry signal {entry:.2f})"
            want.append(in_pos)
            why.append(reason)
    else:
        f, s = sma(close, p["fast"]), sma(close, p["slow"])
        for i in range(len(close)):
            reason = None
            if not math.isnan(f[i]) and not math.isnan(s[i]):
                if not in_pos and f[i] > s[i]:
                    in_pos, reason = True, f"Buy: {p['fast']}d avg above {p['slow']}d avg"
                elif in_pos and f[i] < s[i]:
                    in_pos, reason = False, f"Sell: {p['fast']}d avg below {p['slow']}d avg"
            want.append(in_pos)
            why.append(reason)
    return want, why


def status_line(sym, close, model, p):
    """Plain-language view of where each stock stands versus its rule."""
    c = close[-1]
    if model == "dip":
        s200, r = sma(close, 200)[-1], rsi(close, 14)[-1]
        side = "below" if c < s200 else "above"
        return f"close {c:,.2f}, {side} 200d avg {s200:,.2f}, RSI {r:.0f} (buys under {p['rsiBuy']}, sells over {p['rsiSell']})"
    f, s = sma(close, p["fast"])[-1], sma(close, p["slow"])[-1]
    return f"close {c:,.2f}, 50d avg {f:,.2f} vs 200d avg {s:,.2f} ({'uptrend' if f > s else 'no uptrend'})"


def download(sym):
    t = sym if sym.startswith("^") else sym + ".NS"
    df = yf.download(t, period="2y", interval="1d", auto_adjust=True, progress=False)
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    raw = df[["Open", "High", "Low", "Close"]]
    clean = raw.dropna()
    if len(raw) and raw.index[-1] > clean.index[-1]:
        # Yahoo sometimes leaves the latest daily bar empty; rebuild it from 5-minute candles.
        intra = yf.download(t, period="1d", interval="5m", auto_adjust=True, progress=False)
        if isinstance(intra.columns, pd.MultiIndex):
            intra.columns = intra.columns.get_level_values(0)
        intra = intra.dropna()
        if len(intra) and intra.index[-1].date() == raw.index[-1].date():
            bar = pd.DataFrame({"Open": [intra["Open"].iloc[0]], "High": [intra["High"].max()],
                                "Low": [intra["Low"].min()], "Close": [intra["Close"].iloc[-1]]}, index=[raw.index[-1]])
            clean = pd.concat([clean, bar])
    return clean


def main():
    OUT.mkdir(exist_ok=True)
    acct_path = OUT / "account.json"
    acct = json.loads(acct_path.read_text()) if acct_path.exists() else {
        "start_cash": START_CASH, "cash": START_CASH, "positions": {}, "pending": [],
        "trades": [], "last_date": None, "start_date": None, "bench_start": None,
    }
    data = {s: download(s) for s in list(MODELS) + [BENCH]}
    today = max(df.index[-1] for df in data.values()).date().isoformat()
    if acct["last_date"] == today:
        print(f"No new trading day since {today}; nothing to do (holiday or already run).")
        return 0

    log = []
    # 1) Fill yesterday's orders at today's open
    still = []
    for o in acct["pending"]:
        df = data[o["sym"]]
        after = df[df.index.date > datetime.fromisoformat(o["date"]).date()]
        if after.empty:
            still.append(o)
            continue
        px = float(after["Open"].iloc[0])
        fill_date = after.index[0].date().isoformat()
        pos = acct["positions"].get(o["sym"])
        if o["side"] == "BUY" and not pos:
            equity = acct["cash"] + sum(p["qty"] * float(data[s]["Close"].iloc[-1]) for s, p in acct["positions"].items())
            budget = min(equity * SIZE, acct["cash"] / (1 + COST))
            qty = int(budget // px)
            if qty < 1:
                log.append(f"{o['sym']}: buy skipped, not enough cash")
                continue
            cost = qty * px * COST
            acct["cash"] -= qty * px + cost
            acct["positions"][o["sym"]] = {"qty": qty, "avg": px, "date": fill_date}
            acct["trades"].append({"date": fill_date, "sym": o["sym"], "side": "BUY", "qty": qty, "px": px, "cost": cost, "pnl": None, "reason": o["reason"]})
            log.append(f"BUY {qty} {o['sym']} at {px:,.2f} (open {fill_date}) · {o['reason']}")
        elif o["side"] == "SELL" and pos:
            qty = pos["qty"]
            cost = qty * px * COST
            pnl = (px - pos["avg"]) * qty - cost - pos["avg"] * qty * COST
            acct["cash"] += qty * px - cost
            del acct["positions"][o["sym"]]
            acct["trades"].append({"date": fill_date, "sym": o["sym"], "side": "SELL", "qty": qty, "px": px, "cost": cost, "pnl": pnl, "reason": o["reason"]})
            log.append(f"SELL {qty} {o['sym']} at {px:,.2f} (open {fill_date}) · P&L ₹{pnl:,.0f} · {o['reason']}")
    acct["pending"] = still

    # 2) Today's signals -> orders for tomorrow's open
    status = []
    for sym, (model, p) in MODELS.items():
        close = data[sym]["Close"].to_numpy(dtype=float)
        want, why = run_model(close, model, p)
        last_why = next((w for w in reversed(why) if w), None)
        held = sym in acct["positions"]
        queued = any(o["sym"] == sym for o in acct["pending"])
        action = "hold" if held else "wait"
        if want[-1] and not held and not queued:
            acct["pending"].append({"date": today, "sym": sym, "side": "BUY", "reason": last_why or "model says hold"})
            action = "BUY at next open"
        elif not want[-1] and held and not queued:
            acct["pending"].append({"date": today, "sym": sym, "side": "SELL", "reason": last_why or "model says exit"})
            action = "SELL at next open"
        status.append((sym, model, action, status_line(sym, close, model, p)))

    # 3) Mark to market
    closes = {s: float(data[s]["Close"].iloc[-1]) for s in data}
    invested = sum(p["qty"] * closes[s] for s, p in acct["positions"].items())
    equity = acct["cash"] + invested
    if acct["start_date"] is None:
        acct["start_date"], acct["bench_start"] = today, closes[BENCH]
    bench_val = START_CASH * closes[BENCH] / acct["bench_start"]
    acct["last_date"] = today
    acct_path.write_text(json.dumps(acct, indent=2))

    eq_path = OUT / "equity.csv"
    if not eq_path.exists():
        eq_path.write_text("date,equity,cash,invested,nifty_buy_hold\n")
    with eq_path.open("a") as f:
        f.write(f"{today},{equity:.2f},{acct['cash']:.2f},{invested:.2f},{bench_val:.2f}\n")

    # 4) Journal, newest day on top
    ret = (equity / START_CASH - 1) * 100
    bret = (bench_val / START_CASH - 1) * 100
    lines = [f"## {today}", "",
             f"Account ₹{equity:,.0f} ({ret:+.2f}%) · Nifty buy-and-hold ₹{bench_val:,.0f} ({bret:+.2f}%) · cash ₹{acct['cash']:,.0f}", ""]
    lines += ["**Filled today**", ""] + ([f"- {l}" for l in log] or ["- none"]) + [""]
    lines += ["**Model view after today's close**", "", "| Stock | Model | Action | Why |", "| --- | --- | --- | --- |"]
    lines += [f"| {s} | {'Buy the dip' if m == 'dip' else 'Trend'} | {a} | {w} |" for s, m, a, w in status]
    if acct["positions"]:
        lines += ["", "**Holdings**", "", "| Stock | Qty | Avg | Close | P&L |", "| --- | --- | --- | --- | --- |"]
        for s, p in acct["positions"].items():
            lines.append(f"| {s} | {p['qty']} | {p['avg']:,.2f} | {closes[s]:,.2f} | ₹{(closes[s] - p['avg']) * p['qty']:,.0f} |")
    entry = "\n".join(lines) + "\n\n"
    jp = OUT / "journal.md"
    old = jp.read_text().split("\n", 2)[2] if jp.exists() else ""
    jp.write_text("# Paper trading journal (virtual money)\n\n" + entry + old)
    print(entry)
    return 0


if __name__ == "__main__":
    sys.exit(main())
