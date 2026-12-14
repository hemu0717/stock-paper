"""Phase 1: measure how each stock behaves. Writes reports/phase1_study.md and a CSV of metrics."""
import numpy as np
import pandas as pd

from .data import ROOT, load_all, load_config

TRADING_DAYS = 250


def max_drawdown(close: pd.Series):
    peak = close.cummax()
    dd = close / peak - 1
    trough = dd.idxmin()
    start = close[:trough].idxmax()
    after = close[trough:]
    rec = after[after >= close[start]]
    recovered = rec.index[0] if len(rec) else None
    return dd.min(), start, trough, recovered


def variance_ratio(r: pd.Series, k: int) -> float:
    """>1 means moves tend to continue (trend), <1 means they tend to reverse."""
    rk = r.rolling(k).sum().dropna()
    return rk.var() / (k * r.var())


def analyse(df: pd.DataFrame, bench: pd.DataFrame) -> dict:
    c, o, v = df["Close"], df["Open"], df["Volume"]
    r = c.pct_change().dropna()
    lr = np.log(c).diff().dropna()
    years = (c.index[-1] - c.index[0]).days / 365.25
    out = {}

    # Return and risk
    out["CAGR %"] = ((c.iloc[-1] / c.iloc[0]) ** (1 / years) - 1) * 100
    out["Volatility % (yr)"] = r.std() * np.sqrt(TRADING_DAYS) * 100
    out["Typical day move %"] = r.abs().median() * 100
    dd, s, t, rec = max_drawdown(c)
    out["Max drawdown %"] = dd * 100
    out["Drawdown dates"] = f"{s.date()} to {t.date()}, " + (f"recovered {rec.date()}" if rec is not None else "not yet recovered")

    # Market link
    br = bench["Close"].pct_change().reindex(r.index).dropna()
    rr = r.reindex(br.index)
    out["Beta vs Nifty"] = np.cov(rr, br)[0, 1] / br.var()
    out["Correlation vs Nifty"] = rr.corr(br)

    # Trend vs reversion
    out["Day-to-day autocorr"] = lr.autocorr(1)
    out["Variance ratio 5d"] = variance_ratio(lr, 5)
    out["Variance ratio 60d"] = variance_ratio(lr, 60)

    # Momentum: past 12 months (skip last month) vs next month, non-overlapping months
    m = c.resample("ME").last()
    past = m.shift(1) / m.shift(12) - 1
    nxt = m.shift(-1) / m - 1
    mom = pd.DataFrame({"past": past, "next": nxt}).dropna()
    out["Next month % after up year"] = mom[mom.past > 0]["next"].mean() * 100
    out["Next month % after down year"] = mom[mom.past <= 0]["next"].mean() * 100

    # Above / below 200-day average
    sma200 = c.rolling(200).mean()
    fwd20 = c.shift(-20) / c - 1
    out["Next 20d % above 200d avg"] = fwd20[c > sma200].mean() * 100
    out["Next 20d % below 200d avg"] = fwd20[c <= sma200].mean() * 100

    # Mean reversion after big drops
    sigma = r.rolling(20).std().shift(1)
    fwd5 = (c.shift(-5) / c - 1).reindex(r.index)
    big_drop = r < -2 * sigma
    big_jump = r > 2 * sigma
    out["Big drop days"] = int(big_drop.sum())
    out["Next 5d % after big drop"] = fwd5[big_drop].mean() * 100
    out["Next 5d % after big jump"] = fwd5[big_jump].mean() * 100
    out["Next 5d % any day"] = fwd5.mean() * 100

    # Volume spikes
    vol_spike = (v > 2 * v.rolling(20).mean().shift(1)).reindex(r.index)
    out["Next 5d % after volume spike, up day"] = fwd5[vol_spike & (r > 0)].mean() * 100
    out["Next 5d % after volume spike, down day"] = fwd5[vol_spike & (r < 0)].mean() * 100

    # Overnight gaps vs daytime moves
    gap = np.log(o / c.shift(1)).dropna()
    intraday = np.log(c / o).reindex(gap.index)
    out["Share of variance overnight %"] = gap.var() / (gap.var() + intraday.var()) * 100
    out["Avg overnight gap size %"] = gap.abs().mean() * 100

    # Weekday effect
    wk = r[r.index.dayofweek < 5]  # skip rare special Saturday sessions
    wd = wk.groupby(wk.index.dayofweek).mean() * 100
    names = ["Mon", "Tue", "Wed", "Thu", "Fri"]
    out["Best weekday"] = f"{names[wd.idxmax()]} ({wd.max():+.2f}%)"
    out["Worst weekday"] = f"{names[wd.idxmin()]} ({wd.min():+.2f}%)"

    out["Verdict"] = verdict(out)
    return out


def verdict(m: dict) -> str:
    trend = 0
    trend += m["Variance ratio 60d"] > 1.1
    trend += m["Next month % after up year"] > m["Next month % after down year"] + 0.5
    trend += m["Next 20d % above 200d avg"] > m["Next 20d % below 200d avg"] + 0.5
    rev = 0
    rev += m["Variance ratio 5d"] < 0.95
    rev += m["Next 5d % after big drop"] > m["Next 5d % any day"] + 0.3
    rev += m["Day-to-day autocorr"] < -0.03
    if trend >= 2 and rev < 2:
        return "Trend-friendly"
    if rev >= 2 and trend < 2:
        return "Reversion-friendly"
    if trend >= 2 and rev >= 2:
        return "Mixed: trends over months, bounces over days"
    return "No clear edge"


def main():
    cfg = load_config()
    data = load_all()
    bench = data["NIFTY50"]
    rows = {s: analyse(data[s], bench) for s in cfg["watchlist"]}
    rows["NIFTY50"] = analyse(bench, bench)
    table = pd.DataFrame(rows)
    (ROOT / "reports").mkdir(exist_ok=True)
    table.to_csv(ROOT / "reports" / "phase1_metrics.csv")
    with pd.option_context("display.max_rows", 100, "display.width", 250, "display.float_format", "{:.2f}".format):
        print(table.to_string())


if __name__ == "__main__":
    main()
