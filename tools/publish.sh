#!/usr/bin/env bash
# Build the app and prepare release/ for the in-app updater.
# Usage: tools/publish.sh "What changed"
# For a screens-only update: bump app/src/main/assets/web-version.txt, run this, push.
# For a native update: also bump versionCode/versionName in app/build.gradle.kts.
set -euo pipefail
cd "$(dirname "$0")/.."
NOTES="${1:-}"
./gradlew -q assembleDebug
W=$(tr -d '[:space:]' < app/src/main/assets/web-version.txt)
V=$(grep -oP 'versionCode = \K[0-9]+' app/build.gradle.kts)
N=$(grep -oP 'versionName = "\K[^"]+' app/build.gradle.kts)
rm -rf release && mkdir -p release/web
cp app/src/main/assets/* release/web/
cp app/build/outputs/apk/debug/app-debug.apk release/StockPaper.apk
FILES=$(cd release/web && ls | python3 -c 'import sys,json; print(json.dumps([l.strip() for l in sys.stdin if l.strip()]))')
python3 - "$W" "$V" "$N" "$NOTES" "$FILES" > release/manifest.json <<'PY'
import json, sys
w, v, n, notes, files = sys.argv[1:]
print(json.dumps({"webVersion": int(w), "minNativeVersion": 3, "files": json.loads(files),
                  "apkVersionCode": int(v), "apkVersionName": n, "apkFile": "StockPaper.apk",
                  "notes": notes}, indent=2))
PY
# Web version for iPhone (GitHub Pages serves docs/)
rm -rf docs && mkdir -p docs && cp app/src/main/assets/* docs/ && touch docs/.nojekyll
python3 tools/lock_site.py build
echo "release/ ready: screens v$W, app $N ($V)"
