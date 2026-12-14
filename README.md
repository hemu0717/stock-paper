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
The app opens a GitHub issue labelled `app-request` (author must be `hemu0717`). Claude checks hourly 8 AM to 11 PM IST,
replies on the issue (shown in the app) and closes it when done.

Model changes reach phones through `remote/commands.json`, applied once per `id`:
```json
{"commands": [{"id": "issue-12", "title": "short note", "actions": [
  {"op": "updateModel", "match": {"name": "Balanced score"}, "set": {"params": {"buyAt": 55, "weights": {"market": 30}}, "auto": true}},
  {"op": "addModel", "def": {"name": "X", "type": "score", "syms": ["ITC"], "params": {...}, "auto": true}},
  {"op": "cloneModel", "from": {"name": "Buy the dip"}, "set": {"name": "Dip 5% stop", "params": {"stopPct": 5}}},
  {"op": "resetAccount", "match": {"name": "X"}},
  {"op": "note", "text": "shown to the user"}]}]}
```
New factors or features need code: change `app/src/main/assets/`, bump `web-version.txt`, run `tools/publish.sh`.
