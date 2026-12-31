#!/usr/bin/env bash
set -euo pipefail

APK_PATH="${1:?Usage: ci-android-smoke.sh <apk-path>}"
FLOW_PATH="${2:-tests/mobile/smoke.yaml}"
OUT_DIR="${3:-dist/smoke-artifacts}"

mkdir -p "$OUT_DIR/screenshots"

adb shell settings put secure anr_show_background 0 || true
adb install -r -g "$APK_PATH"
adb logcat -c

STATUS=0
maestro test "$FLOW_PATH" \
  --format junit \
  --output "$OUT_DIR/junit.xml" \
  --debug-output "$OUT_DIR/debug" || STATUS=$?

adb exec-out screencap -p > "$OUT_DIR/final.png" || true
adb logcat -d > "$OUT_DIR/logcat.txt" || true
find "$OUT_DIR/debug" -path "*/takeScreenshot/*.png" -exec cp {} "$OUT_DIR/screenshots/" \; 2>/dev/null || true

if grep -E "FATAL EXCEPTION|AndroidRuntime.*org\.topazledger\.app" "$OUT_DIR/logcat.txt" > "$OUT_DIR/crashes.txt"; then
  echo "::error::Fatal Android crash detected in logcat"
  cat "$OUT_DIR/crashes.txt"
  STATUS=1
else
  rm -f "$OUT_DIR/crashes.txt"
fi

ls -lh "$OUT_DIR" "$OUT_DIR/screenshots" || true
exit "$STATUS"
