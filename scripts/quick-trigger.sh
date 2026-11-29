#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${WPS_AI_PORT:-38890}"
HOST="127.0.0.1"
API_BASE="http://${HOST}:${PORT}"
MODE="translate"
TEXT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="${2:-translate}"
      shift 2
      ;;
    --text)
      TEXT="${2:-}"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

# 1. Read piped stdin if provided by a text service or CLI caller
if [[ -z "$TEXT" && ! -t 0 ]]; then
  TEXT="$(cat || true)"
fi

# 2. Identify frontmost macOS application (e.g. WPS Office / Preview / Safari)
FRONT_APP="$(/usr/bin/osascript -e 'tell application "System Events" to get name of first application process whose frontmost is true' 2>/dev/null || echo 'macOS 全局划词')"
if [[ "$FRONT_APP" =~ wps|WPS ]]; then
  FRONT_APP="WPS (PDF/文档)"
fi

# 3. If no stdin text, try copying current selection via Cmd+C (requires Accessibility for zero-copy),
#    and gracefully fall back to current clipboard content if Accessibility isn't enabled yet.
if [[ -z "$TEXT" ]]; then
  /usr/bin/osascript -e 'tell application "System Events" to keystroke "c" using command down' 2>/dev/null || true
  /bin/sleep 0.14
  TEXT="$(/usr/bin/pbpaste 2>/dev/null || true)"
fi

# 4. Create quick session on local on-demand server (auto-wakes launchd socket listener if sleeping)
NODE_BIN="$(command -v node || echo '/opt/homebrew/bin/node')"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="/usr/local/bin/node"
fi

PAYLOAD="$("$NODE_BIN" -e '
  const [text, mode, sourceApp] = process.argv.slice(1);
  process.stdout.write(JSON.stringify({ text, mode, sourceApp }));
' "$TEXT" "$MODE" "$FRONT_APP")"

RESP="$(/usr/bin/curl -sf --max-time 8 -X POST "${API_BASE}/api/quick-session" \
  -H 'Content-Type: application/json' \
  -d "$PAYLOAD" || true)"

SESSION_URL="$("$NODE_BIN" -e '
  try {
    const data = JSON.parse(process.argv[1] || "{}");
    if (data.url) process.stdout.write(data.url);
  } catch (_) {}
' "$RESP")"

if [[ -z "$SESSION_URL" ]]; then
  SESSION_URL="${API_BASE}/dialog.html?quick=manual&mode=${MODE}"
fi

POPUP_TITLE="WPS AI 翻译浮窗"
if [[ "$MODE" != "translate" && "$MODE" != "zh2en" && "$MODE" != "en2zh" ]]; then
  POPUP_TITLE="WPS AI 改写浮窗"
fi

POPUP_BIN="${PROJECT_DIR}/server/wpsai-popup"

# Close previous popup instance cleanly so repeated shortcut presses replace in place
/usr/bin/pkill -x wpsai-popup 2>/dev/null || true

if [[ -x "$POPUP_BIN" ]]; then
  nohup "$POPUP_BIN" "$SESSION_URL" "$POPUP_TITLE" >/dev/null 2>&1 &
else
  /usr/bin/open "$SESSION_URL"
fi
