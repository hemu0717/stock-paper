"""Download daily prices from Yahoo Finance and cache them as CSV files."""
from pathlib import Path

import pandas as pd
import yaml
import yfinance as yf

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"


def load_config(path=ROOT / "config.yaml"):
    with open(path) as f:
        return yaml.safe_load(f)


def yahoo_symbol(symbol: str, market: str = "NSE") -> str:
    if symbol.startswith("^"):
        return symbol
    return f"{symbol}.NS" if market == "NSE" else f"{symbol}.BO"


def download(symbol: str, years: int, market: str = "NSE", refresh: bool = False) -> pd.DataFrame:
    """Return a DataFrame of daily Open/High/Low/Close/Volume (split and dividend adjusted)."""
    DATA_DIR.mkdir(exist_ok=True)
    cache = DATA_DIR / f"{symbol.lstrip('^')}.csv"
    if cache.exists() and not refresh:
        return pd.read_csv(cache, index_col="Date", parse_dates=True)
    df = yf.download(yahoo_symbol(symbol, market), period=f"{years}y", interval="1d",
                     auto_adjust=True, progress=False)
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    df = df[["Open", "High", "Low", "Close", "Volume"]].dropna()
    df.index.name = "Date"
    df.to_csv(cache)
    return df


def load_all(refresh: bool = False) -> dict:
    cfg = load_config()
    out = {s: download(s, cfg["history_years"], cfg["market"], refresh) for s in cfg["watchlist"]}
    out["NIFTY50"] = download(cfg["benchmark"], cfg["history_years"], cfg["market"], refresh)
    return out


if __name__ == "__main__":
    for name, df in load_all(refresh=True).items():
        print(f"{name:10s} {len(df):5d} days  {df.index[0].date()} to {df.index[-1].date()}")
