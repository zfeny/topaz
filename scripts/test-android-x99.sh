#!/usr/bin/env bash
# Run Topaz Android Maestro smoke tests remotely on cn-x99 KVM emulator.
# Usage:
#   scripts/test-android-x99.sh [apk-path-or-release-tag] [--keep-running]
# Examples:
#   scripts/test-android-x99.sh latest           # downloads latest zfeny/topaz-private release APK
#   scripts/test-android-x99.sh v0.3.1.8         # downloads specific release tag
#   scripts/test-android-x99.sh dist/app.apk     # uploads a local APK
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${1:-latest}"
KEEP_RUNNING=0
for arg in "$@"; do
  [[ "$arg" == "--keep-running" ]] && KEEP_RUNNING=1
done

OUT_DIR="${ROOT_DIR}/.tmp/android-test-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT_DIR"

LOCAL_APK=""
if [[ -f "$TARGET" ]]; then
  LOCAL_APK="$TARGET"
else
  echo "[test-android-x99] Downloading APK for release '${TARGET}' from zfeny/topaz-private..."
  if [[ "$TARGET" == "latest" ]]; then
    gh release download -R zfeny/topaz-private --pattern "*.apk" -D "$OUT_DIR"
  else
    gh release download "$TARGET" -R zfeny/topaz-private --pattern "*.apk" -D "$OUT_DIR"
  fi
  LOCAL_APK="$(find "$OUT_DIR" -maxdepth 1 -name '*.apk' | head -n 1)"
fi

if [[ -z "$LOCAL_APK" ]] || [[ ! -f "$LOCAL_APK" ]]; then
  echo "[test-android-x99] ERROR: APK not found for target '${TARGET}'" >&2
  exit 1
fi

REMOTE_RUN="/tmp/topaz-android-run-$(date +%Y%m%d-%H%M%S)"
echo "[test-android-x99] Uploading $(basename "$LOCAL_APK") and flows to cn-x99:${REMOTE_RUN}..."
ssh -o BatchMode=yes cn-x99 "mkdir -p '${REMOTE_RUN}/flows' '${REMOTE_RUN}/out'"
scp -q "$LOCAL_APK" "cn-x99:${REMOTE_RUN}/app.apk"
scp -q -r "${ROOT_DIR}/tests/mobile/." "cn-x99:${REMOTE_RUN}/flows/"

STOP_FLAG="--stop"
[[ "$KEEP_RUNNING" -eq 1 ]] && STOP_FLAG=""

STATUS=0
ssh -o BatchMode=yes cn-x99 "/srv/infra/cn-x99/android-lab/run-smoke.sh '${REMOTE_RUN}/app.apk' '${REMOTE_RUN}/flows/smoke.yaml' '${REMOTE_RUN}/out' ${STOP_FLAG}" || STATUS=$?

echo "[test-android-x99] Fetching screenshots & logs to ${OUT_DIR}..."
scp -q -r "cn-x99:${REMOTE_RUN}/out/." "${OUT_DIR}/" || true
ssh -o BatchMode=yes cn-x99 "rm -rf '${REMOTE_RUN}'" || true

echo "[test-android-x99] Artifacts saved in: ${OUT_DIR}"
ls -la "${OUT_DIR}"
exit "$STATUS"
