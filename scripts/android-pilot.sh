#!/usr/bin/env bash
# Interactive Android emulator driver over SSH -> cn-x99 android-lab
# Designed for exploratory QA by AI agents (Astra / Velina) or humans.
set -euo pipefail

HOST="${ANDROID_LAB_HOST:-cn-x99}"
REMOTE_DIR="${ANDROID_LAB_REMOTE_DIR:-/srv/infra/cn-x99/android-lab}"
CONTAINER="${ANDROID_LAB_CONTAINER:-android-lab}"
APP_ID="${TOPAZ_APP_ID:-org.topazledger.app}"
MAIN_ACTIVITY="${TOPAZ_MAIN_ACTIVITY:-.MainActivity}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${PILOT_OUT_DIR:-$REPO_ROOT/.tmp/pilot}"
mkdir -p "$OUT_DIR"

# Reuse SSH connection for sub-second interactive commands
SSH_CTL="$OUT_DIR/.ssh-${HOST}.sock"
SSH_OPTS=(
  -o ControlMaster=auto
  -o "ControlPath=$SSH_CTL"
  -o ControlPersist=10m
  -o ServerAliveInterval=30
)

rsh() {
  ssh "${SSH_OPTS[@]}" "$HOST" "$@"
}

radb() {
  rsh "docker exec $CONTAINER adb $(printf '%q ' "$@")"
}

cmd_up() {
  local apk="${1:-}"
  echo "[pilot] Starting $CONTAINER on $HOST..."
  rsh "cd $REMOTE_DIR && docker compose up -d"

  echo "[pilot] Waiting for emulator boot..."
  for _ in $(seq 1 90); do
    local st
    st="$(rsh "docker inspect --format '{{.State.Health.Status}}' $CONTAINER 2>/dev/null || echo starting")"
    if [[ "$st" == "healthy" ]]; then
      break
    fi
    sleep 2
  done

  local final_st
  final_st="$(rsh "docker inspect --format '{{.State.Health.Status}}' $CONTAINER 2>/dev/null || echo unknown")"
  if [[ "$final_st" != "healthy" ]]; then
    echo "[pilot] ERROR: container health=$final_st" >&2
    rsh "docker logs --tail 40 $CONTAINER" >&2 || true
    exit 1
  fi

  radb shell settings put secure anr_show_background 0 || true
  radb shell input keyevent 82 || true

  if [[ -n "$apk" ]]; then
    [[ -f "$apk" ]] || { echo "[pilot] APK not found: $apk" >&2; exit 1; }
    echo "[pilot] Pushing & installing $(basename "$apk")..."
    scp "${SSH_OPTS[@]}" -q "$apk" "${HOST}:/tmp/pilot-app.apk"
    rsh "docker cp /tmp/pilot-app.apk ${CONTAINER}:/tmp/pilot-app.apk && rm -f /tmp/pilot-app.apk"
    radb install -r -g /tmp/pilot-app.apk
    radb logcat -c
    radb shell am start -n "${APP_ID}/${MAIN_ACTIVITY}"
  fi
  echo "[pilot] Ready. Output dir: $OUT_DIR"
}

cmd_down() {
  echo "[pilot] Stopping $CONTAINER on $HOST..."
  rsh "cd $REMOTE_DIR && docker compose down" || true
  ssh -O exit -o "ControlPath=$SSH_CTL" "$HOST" 2>/dev/null || true
  rm -f "$SSH_CTL"
}

dump_tree_file() {
  local xml_file="$1"
  radb shell uiautomator dump /sdcard/pilot-ui.xml >/dev/null
  rsh "docker exec $CONTAINER adb exec-out cat /sdcard/pilot-ui.xml" > "$xml_file"
}

print_tree() {
  local xml_file="$1"
  python3 - "$xml_file" <<'PY'
import re, sys, xml.etree.ElementTree as ET
path = sys.argv[1]
try:
    root = ET.parse(path).getroot()
except Exception as e:
    print(f"[tree parse error: {e}]")
    sys.exit(0)

bounds_re = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")
items = []
for node in root.iter("node"):
    text = (node.attrib.get("text") or "").strip()
    desc = (node.attrib.get("content-desc") or "").strip()
    cls = (node.attrib.get("class") or "").split(".")[-1]
    clickable = node.attrib.get("clickable") == "true"
    editable = cls in ("EditText", "AutoCompleteTextView")
    focused = node.attrib.get("focused") == "true"
    checked = node.attrib.get("checked") == "true"
    enabled = node.attrib.get("enabled") != "false"
    bounds = node.attrib.get("bounds") or ""
    m = bounds_re.match(bounds)
    if not m:
        continue
    x1, y1, x2, y2 = map(int, m.groups())
    if x2 <= x1 or y2 <= y1:
        continue
    if not (text or desc or clickable or editable):
        continue
    cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
    flags = []
    if clickable: flags.append("click")
    if editable: flags.append("edit")
    if focused: flags.append("focused")
    if checked: flags.append("checked")
    if not enabled: flags.append("disabled")
    label = text if text else (f"desc:{desc}" if desc else "")
    if text and desc and desc != text:
        label = f"{text} | desc:{desc}"
    label = label.replace("\n", " ")[:90]
    items.append((cx, cy, x1, y1, x2, y2, cls, ",".join(flags), label))

for i, (cx, cy, x1, y1, x2, y2, cls, fl, label) in enumerate(items, 1):
    print(f"{i:2d}. ({cx:4d},{cy:4d}) [{x1},{y1}-{x2},{y2}] {cls:<12} ({fl}) {label}")
PY
}

cmd_snap() {
  local name="${1:-$(date +%H%M%S)}"
  local png="$OUT_DIR/${name}.png"
  local xml="$OUT_DIR/${name}.xml"
  rsh "docker exec $CONTAINER adb exec-out screencap -p" > "$png"
  dump_tree_file "$xml"
  echo "SCREENSHOT: $png"
  echo "UI_ELEMENTS:"
  print_tree "$xml"
}

cmd_tap() {
  local x="${1:?tap requires x y}"
  local y="${2:?tap requires x y}"
  radb shell input tap "$x" "$y"
}

cmd_tap_text() {
  local query="${1:?tap-text requires substring}"
  local index="${2:-1}"
  local xml="$OUT_DIR/.tap-query.xml"
  dump_tree_file "$xml"
  local coords
  coords="$(python3 - "$xml" "$query" "$index" <<'PY'
import re, sys, xml.etree.ElementTree as ET
xml_path, query, idx = sys.argv[1], sys.argv[2].lower(), int(sys.argv[3])
root = ET.parse(xml_path).getroot()
bounds_re = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")
matches = []
for node in root.iter("node"):
    text = (node.attrib.get("text") or "").strip()
    desc = (node.attrib.get("content-desc") or "").strip()
    hay = f"{text} {desc}".lower()
    if query in hay:
        m = bounds_re.match(node.attrib.get("bounds") or "")
        if m:
            x1, y1, x2, y2 = map(int, m.groups())
            if x2 > x1 and y2 > y1:
                matches.append(((x1 + x2) // 2, (y1 + y2) // 2, text or desc))
if not matches or idx > len(matches):
    sys.exit(1)
cx, cy, lbl = matches[idx - 1]
print(f"{cx} {cy} {lbl}")
PY
  )" || { echo "[pilot] No UI element matching '$query' (occurrence #$index)" >&2; exit 1; }
  local cx cy lbl
  read -r cx cy lbl <<< "$coords"
  echo "[pilot] Tapping ($cx, $cy) -> $lbl"
  radb shell input tap "$cx" "$cy"
}

cmd_type() {
  local text="${1:?type requires text}"
  # Escape spaces for adb input text
  local escaped="${text// /%s}"
  radb shell input text "$escaped"
}

cmd_key() {
  local k="${1:?key requires name or keycode}"
  local code
  case "${k,,}" in
    back) code="KEYCODE_BACK" ;;
    home) code="KEYCODE_HOME" ;;
    enter) code="KEYCODE_ENTER" ;;
    del|backspace) code="KEYCODE_DEL" ;;
    tab) code="KEYCODE_TAB" ;;
    esc|escape) code="KEYCODE_ESCAPE" ;;
    *) code="$k" ;;
  esac
  radb shell input keyevent "$code"
}

cmd_swipe() {
  case "${1:-}" in
    up)    radb shell input swipe 540 1750 540 650 300 ;;
    down)  radb shell input swipe 540 650 540 1750 300 ;;
    left)  radb shell input swipe 920 1200 160 1200 280 ;;
    right) radb shell input swipe 160 1200 920 1200 280 ;;
    *)
      local x1="${1:?swipe up|down|left|right or x1 y1 x2 y2 [ms]}"
      local y1="${2:?}" x2="${3:?}" y2="${4:?}" ms="${5:-300}"
      radb shell input swipe "$x1" "$y1" "$x2" "$y2" "$ms"
      ;;
  esac
}

cmd_relaunch() {
  local mode="${1:-}"
  radb shell am force-stop "$APP_ID"
  if [[ "$mode" == "--clear" ]]; then
    radb shell pm clear "$APP_ID"
  fi
  radb shell am start -n "${APP_ID}/${MAIN_ACTIVITY}"
}

cmd_logs() {
  local n="${1:-80}"
  radb logcat -d | grep -E "FATAL EXCEPTION|AndroidRuntime|ANR in|topazledger|Capacitor|chromium.*CONSOLE|WebView.*ERROR|Uncaught" | tail -n "$n" || true
}

usage() {
  cat <<EOF
Usage: $(basename "$0") <command> [args...]
  up [apk-path]             Start cn-x99 android-lab emulator (and optionally install+launch APK)
  down                      Stop cn-x99 android-lab emulator and close SSH control socket
  snap [name]               Save PNG screenshot to \$PILOT_OUT_DIR/<name>.png and print UI element list
  tap <x> <y>               Tap screen coordinates
  tap-text <query> [idx]    Tap center of UI element matching text/content-desc substring
  type <text>               Input text into focused field
  key <back|home|enter|del> Send Android keyevent
  swipe <up|down|left|right|x1 y1 x2 y2 [ms]>
  relaunch [--clear]        Force-stop and relaunch Topaz (optionally wiping app state)
  logs [lines]              Print filtered Topaz/WebView/crash logcat lines
  adb <args...>             Run arbitrary adb command inside container
EOF
}

cmd="${1:-help}"
shift || true
case "$cmd" in
  up) cmd_up "$@" ;;
  down) cmd_down "$@" ;;
  snap) cmd_snap "$@" ;;
  tap) cmd_tap "$@" ;;
  tap-text) cmd_tap_text "$@" ;;
  type) cmd_type "$@" ;;
  key) cmd_key "$@" ;;
  swipe) cmd_swipe "$@" ;;
  relaunch) cmd_relaunch "$@" ;;
  logs) cmd_logs "$@" ;;
  adb) radb "$@" ;;
  *) usage; exit 1 ;;
esac
