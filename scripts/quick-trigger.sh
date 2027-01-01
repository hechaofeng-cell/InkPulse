#!/usr/bin/env bash
set -euo pipefail

# Automator Quick Actions run with a stripped C/MacRoman locale where `pbpaste` garbles UTF-8 Chinese into U+FFFD.
export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="en_US.UTF-8"

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${WPS_AI_PORT:-38890}"
HOST="127.0.0.1"
API_BASE="http://${HOST}:${PORT}"
POPUP_APP="${HOME}/Applications/InkPulse.app"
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

# Read macOS pasteboard strictly as UTF-8 via AppKit/Foundation (immune to Automator's MacRoman __CF_USER_TEXT_ENCODING).
read_pasteboard_utf8() {
  /usr/bin/osascript -l JavaScript -e '
    ObjC.import("AppKit");
    ObjC.import("Foundation");
    const pb = $.NSPasteboard.generalPasteboard;
    const str = pb.stringForType($.NSPasteboardTypeString);
    if (str && !str.isNil()) {
      const data = str.dataUsingEncoding($.NSUTF8StringEncoding);
      if (data && !data.isNil()) {
        $.NSFileHandle.fileHandleWithStandardOutput.writeData(data);
      }
    }
  ' 2>/dev/null || true
}

wait_for_pasteboard_change() {
  local before="$1"
  local attempts="${2:-7}"
  local current=""
  for ((i = 0; i < attempts; i++)); do
    /bin/sleep 0.05
    current="$(get_pasteboard_change_count)"
    if [[ -n "$before" && -n "$current" && "$current" != "$before" ]]; then
      return 0
    fi
  done
  return 1
}

open_inkpulse_popup() {
  # Launch through macOS so the Dock uses the app name and icon. Start in
  # background until Swift captures the original app's editable selection.
  if [[ -x "$POPUP_APP/Contents/MacOS/wpsai-popup" ]] &&
     /usr/bin/open -n -g "$POPUP_APP" --args --session-query "${SESSION_URL#*\?}"; then
    return
  fi
  /usr/bin/open "$SESSION_URL"
}

# Ignore legacy command-line windows. Keep their unsaved results intact.
if [[ "$MODE" == "assistant" && -x "${PROJECT_DIR}/server/wpsai-popup" ]] &&
   POPUP_PID="$(/usr/bin/pgrep -n -u "$UID" -f '/InkPulse[.]app/Contents/MacOS/wpsai-popup( |$)')" &&
   [[ "$(/bin/ps -p "$POPUP_PID" -o comm=)" == "$POPUP_APP/Contents/MacOS/wpsai-popup" ]]; then
  "${PROJECT_DIR}/server/wpsai-popup" --toggle "$POPUP_PID"
  exit 0
fi

if [[ "$MODE" == "vision" ]]; then
  SESSION_URL="${API_BASE}/pulse.html?mode=vision&capture=1"
  /usr/bin/curl -sf --max-time 6 "${API_BASE}/api/health" >/dev/null 2>&1 || true
  open_inkpulse_popup
  exit 0
fi

# 1. Read piped stdin if provided by a text service or CLI caller
if [[ -z "$TEXT" && ! -t 0 ]]; then
  TEXT="$(cat || true)"
fi

# 2. Identify frontmost macOS application (e.g. WPS Office / Preview / Safari)
FRONT_APP="$(/usr/bin/osascript -e 'tell application "System Events" to get name of first application process whose frontmost is true' 2>/dev/null || echo 'macOS 全局划词')"
if [[ "$FRONT_APP" =~ wps|WPS ]]; then
  FRONT_APP="WPS (PDF/文档)"
fi

# 3. If no stdin/--text was provided, capture current selection safely:
#    - First try clicking the frontmost app's Edit -> Copy/拷贝/复制 menu item (immune to held Control+Option shortcut keys!).
#    - If pasteboard changeCount didn't change, wait briefly for shortcut keys to release and fall back to Cmd+C.
#    - If changeCount STILL did not change (Accessibility denied or nothing selected), NEVER auto-send old clipboard text.
if [[ -z "$TEXT" ]]; then
  BEFORE_COUNT="$(get_pasteboard_change_count)"
  COPY_ERR=""
  COPIED=0

  # Step 3a: Menu-bar Copy (works even while user is still releasing Ctrl+Opt shortcut keys)
  MENU_OUT="$(/usr/bin/osascript -e '
    tell application "System Events"
      set frontProc to first application process whose frontmost is true
      set mb to menu bar 1 of frontProc
      repeat with editMenuName in {"编辑", "Edit"}
        if exists menu bar item editMenuName of mb then
          set m to menu 1 of menu bar item editMenuName of mb
          repeat with copyName in {"复制", "拷贝", "Copy"}
            if exists menu item copyName of m then
              if enabled of menu item copyName of m is true then
                click menu item copyName of m
                return "CLICKED"
              end if
            end if
          end repeat
        end if
      end repeat
    end tell
    return "NOT_FOUND"
  ' 2>&1 || true)"

  if [[ "$MENU_OUT" == *"CLICKED"* ]]; then
    if wait_for_pasteboard_change "$BEFORE_COUNT" 6; then
      COPIED=1
    fi
  elif [[ "$MENU_OUT" =~ assistive|not\ allowed|不允许|1002|-10004|-25211 ]]; then
    COPY_ERR="$MENU_OUT"
  fi

  # Step 3b: Fallback to Cmd+C after brief delay for shortcut modifier release
  if [[ "$COPIED" -eq 0 && -z "$COPY_ERR" ]]; then
    /bin/sleep 0.15
    KEY_OUT="$(/usr/bin/osascript -e 'tell application "System Events" to keystroke "c" using command down' 2>&1 || true)"
    if [[ "$KEY_OUT" =~ assistive|not\ allowed|不允许|1002|-10004|-25211 ]]; then
      COPY_ERR="$KEY_OUT"
    elif wait_for_pasteboard_change "$BEFORE_COUNT" 7; then
      COPIED=1
    fi
  fi

  TEXT="$(read_pasteboard_utf8)"

  if [[ "$COPIED" -eq 1 && -n "${TEXT//[$' \t\r\n']/}" ]]; then
    CAPTURE_STATUS="captured"
    NEEDS_CONFIRM=0
  elif [[ -n "$COPY_ERR" ]]; then
    CAPTURE_STATUS="accessibility_denied"
    NEEDS_CONFIRM=1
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

PAYLOAD="$(printf '%s' "$TEXT" | "$NODE_BIN" -e '
  const text = require("fs").readFileSync(0, "utf8");
  const [mode, sourceApp, captureStatus, needsConfirmRaw] = process.argv.slice(1);
  process.stdout.write(JSON.stringify({
    text,
    mode,
    sourceApp,
    captureStatus,
    needsConfirm: needsConfirmRaw === "1"
  }));
' "$MODE" "$FRONT_APP" "$CAPTURE_STATUS" "$NEEDS_CONFIRM")"

RESP="$(printf '%s' "$PAYLOAD" | /usr/bin/curl -sf --max-time 8 -X POST "${API_BASE}/api/quick-session" \
  -H 'Content-Type: application/json' \
  -H "X-InkPulse-Token: ${SESSION_TOKEN}" \
  --data-binary @- || true)"

SESSION_URL="$("$NODE_BIN" -e '
  try {
    const data = JSON.parse(process.argv[1] || "{}");
    if (data.url) process.stdout.write(data.url);
  } catch (_) {}
' "$RESP")"

if [[ -z "$SESSION_URL" ]]; then
  SESSION_URL="${API_BASE}/pulse.html?quick=manual&mode=${MODE}&auto=0"
elif [[ "$NEEDS_CONFIRM" -eq 1 && "$SESSION_URL" != *"auto=0"* ]]; then
  SESSION_URL="${SESSION_URL}&auto=0"
fi

open_inkpulse_popup
