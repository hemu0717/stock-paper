# Stock model (paper trading only)

A phased project to study NSE stocks, build a trading model, and test it with simulated money.
**No real money and no broker orders.** Real trading is a later phase that needs an explicit go-ahead.

## Phases
1. **Study** how a few stocks behave (this code, `stockmodel.study`).
2. **Paper trade**: backtest with realistic costs, then forward-test on live prices with a virtual account.
3. **Improve anytime**: strategies are plug-ins, settings live in `config.yaml`, every change is re-tested.
4. **Real money**: only after the gates in the plan are passed, and only with the owner's yes.

## Run phase 1
```bash
pip install -r requirements.txt
PYTHONPATH=src python -m stockmodel.data    # download 10 years of daily prices into data/
PYTHONPATH=src python -m stockmodel.study   # print metrics and write reports/phase1_metrics.csv
```

Change the watchlist or history length in `config.yaml`.
Data comes from Yahoo Finance (prices adjusted for splits and dividends) and is cached in `data/`.
