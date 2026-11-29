#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${WPS_AI_PORT:-38890}"
HOST="127.0.0.1"
API_BASE="http://${HOST}:${PORT}"
TOKEN_FILE="${HOME}/.wps-ai-rewriter/.session-token"
MODE="translate"
TEXT=""
CAPTURE_STATUS="captured"
NEEDS_CONFIRM=0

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

get_pasteboard_change_count() {
  /usr/bin/osascript -l JavaScript -e 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount' 2>/dev/null || echo ""
}

# 1. Read piped stdin if provided by a text service or CLI caller
if [[ -z "$TEXT" && ! -t 0 ]]; then
  TEXT="$(cat || true)"
fi

# 2. Identify frontmost macOS application (e.g. WPS Office / Preview / Safari)
FRONT_APP="$(/usr/bin/osascript -e 'tell application "System Events" to get name of first application process whose frontmost is true' 2>/dev/null || echo 'macOS 全局划词')"
if [[ "$FRONT_APP" =~ wps|WPS ]]; then
  FRONT_APP="WPS (PDF/文档)"
fi

# 3. If no stdin/--text was provided, verify whether simulated Cmd+C actually updated the macOS pasteboard.
#    If changeCount did NOT change (empty selection or Accessibility permission not granted),
#    do NOT auto-send stale clipboard content to the LLM — pass needsConfirm=true so the user previews first.
if [[ -z "$TEXT" ]]; then
  BEFORE_COUNT="$(get_pasteboard_change_count)"
  /usr/bin/osascript -e 'tell application "System Events" to keystroke "c" using command down' 2>/dev/null || true
  /bin/sleep 0.16
  AFTER_COUNT="$(get_pasteboard_change_count)"
  TEXT="$(/usr/bin/pbpaste 2>/dev/null || true)"

  if [[ -n "$BEFORE_COUNT" && -n "$AFTER_COUNT" && "$BEFORE_COUNT" != "$AFTER_COUNT" ]]; then
    CAPTURE_STATUS="captured"
    NEEDS_CONFIRM=0
  else
    CAPTURE_STATUS="clipboard_unchanged"
    NEEDS_CONFIRM=1
  fi
fi

# 4. Wake local on-demand server (launchd socket listener) so the 0600 session token file is guaranteed fresh
/usr/bin/curl -sf --max-time 6 "${API_BASE}/api/health" >/dev/null 2>&1 || true

SESSION_TOKEN=""
if [[ -r "$TOKEN_FILE" ]]; then
  SESSION_TOKEN="$(/bin/cat "$TOKEN_FILE" 2>/dev/null | /usr/bin/tr -d '\r\n' || true)"
fi

NODE_BIN="$(command -v node || echo '/opt/homebrew/bin/node')"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="/usr/local/bin/node"
fi

PAYLOAD="$("$NODE_BIN" -e '
  const [text, mode, sourceApp, captureStatus, needsConfirmRaw] = process.argv.slice(1);
  process.stdout.write(JSON.stringify({
    text,
    mode,
    sourceApp,
    captureStatus,
    needsConfirm: needsConfirmRaw === "1"
  }));
' "$TEXT" "$MODE" "$FRONT_APP" "$CAPTURE_STATUS" "$NEEDS_CONFIRM")"

RESP="$(/usr/bin/curl -sf --max-time 8 -X POST "${API_BASE}/api/quick-session" \
  -H 'Content-Type: application/json' \
  -H "X-InkPulse-Token: ${SESSION_TOKEN}" \
  -d "$PAYLOAD" || true)"

SESSION_URL="$("$NODE_BIN" -e '
  try {
    const data = JSON.parse(process.argv[1] || "{}");
    if (data.url) process.stdout.write(data.url);
  } catch (_) {}
' "$RESP")"

if [[ -z "$SESSION_URL" ]]; then
  SESSION_URL="${API_BASE}/dialog.html?quick=manual&mode=${MODE}&auto=0"
fi

POPUP_TITLE="InkPulse 翻译浮窗"
if [[ "$MODE" != "translate" && "$MODE" != "zh2en" && "$MODE" != "en2zh" ]]; then
  POPUP_TITLE="InkPulse 改写浮窗"
fi

POPUP_BIN="${PROJECT_DIR}/server/wpsai-popup"

# Close previous popup instance cleanly so repeated shortcut presses replace in place
/usr/bin/pkill -x wpsai-popup 2>/dev/null || true

if [[ -x "$POPUP_BIN" ]]; then
  nohup "$POPUP_BIN" "$SESSION_URL" "$POPUP_TITLE" >/dev/null 2>&1 &
else
  /usr/bin/open "$SESSION_URL"
fi
