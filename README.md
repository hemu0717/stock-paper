# Stock Paper

An Android app to study NSE stocks and practise trading with **virtual money only**.
No broker connection, no real orders.

- `app/` Android app. Screens are HTML/JS in `app/src/main/assets/`; `MainActivity.java` is a thin native shell
  that fetches Yahoo Finance prices and installs updates.
- `release/` What the installed app downloads to update itself (`manifest.json`, `web/`, `StockPaper.apk`).
- `research/` Phase 1 Python study of how the watchlist stocks behave.
- `tools/publish.sh` Builds the app and refreshes `release/`.

## Publishing an update
- Screens, charts or model change only: bump `app/src/main/assets/web-version.txt`, run `tools/publish.sh "notes"`, commit, push.
  Phones pick it up next time the app opens.
- Native change: also bump `versionCode`/`versionName` in `app/build.gradle.kts`. Phones show an Update button.

Builds must be signed with the same key every time, or Android refuses the update. The key is kept outside this repo.

## Requests from the app (Ask Claude)
The app opens a GitHub issue labelled `app-request` (author must be `hemu0717`). The `Ask Claude now` workflow
(`.github/workflows/ask-claude-now.yml`) wakes Claude straight away when a request is opened or you reply on it, and marks it
`in-progress`, which the app shows as "In progress". It needs the repository secret `CLAUDE_ASK_TOKEN` (the API token of the
"Ask Claude app request (instant)" scheduled task). The hourly check stays as a fallback. Claude replies on the issue (shown in
the app) and closes it when done.

## Claude's paper account
The daily paper run (`research/paper_trader.py`) saves its virtual account to `paper/account.json`. The app's Portfolio tab
reads that file and shows it at the top as "Claude's paper account", read-only.

Model changes reach phones through `remote/commands.json`, applied once per `id`:
```json
{"commands": [{"id": "issue-12", "title": "short note", "actions": [
  {"op": "updateModel", "match": {"name": "Balanced score"}, "set": {"params": {"buyAt": 55, "weights": {"market": 30}}, "auto": true}},
  {"op": "addModel", "def": {"name": "X", "type": "score", "syms": ["ITC"], "params": {...}, "auto": true}},
  {"op": "cloneModel", "from": {"name": "Buy the dip"}, "set": {"name": "Dip 5% stop", "params": {"stopPct": 5}}},
  {"op": "resetAccount", "match": {"name": "X"}},
  {"op": "note", "text": "shown to the user"}]}]}
```
Model types: `dip`, `trend`, `score` (you set the factor weights) and `predict` (re-learns the factor percentages every day from past prices;
params `use` (factors switched off, e.g. `{"calm": false}`), `horizon`, `learnDays`, `buyAt`, `sellAt`, `stopPct`).

New factors or features need code: change `app/src/main/assets/`, bump `web-version.txt`, run `tools/publish.sh`.
