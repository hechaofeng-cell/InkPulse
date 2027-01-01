#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ADDON_NAME="WpsAiRewriter"
PLIST_LABEL="com.wpsai.rewriter"
PLIST_PATH="${HOME}/Library/LaunchAgents/${PLIST_LABEL}.plist"
CONFIG_DIR="${HOME}/.wps-ai-rewriter"
PURGE_CONFIG=0

for arg in "$@"; do
  case "$arg" in
    --purge-config) PURGE_CONFIG=1 ;;
  esac
done

NODE_BIN="$(command -v node || true)"

APP="$HOME/Applications/InkPulse.app"
if [[ -d "$APP" && "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist" 2>/dev/null || true)" == com.inkpulse.assistant ]]; then
  mv "$APP" "$HOME/.Trash/InkPulse-$(date +%s).app"
fi

# 1. 停止并移除 LaunchAgent
if [[ -f "$PLIST_PATH" ]]; then
  UID_NUM="$(id -u)"
  launchctl bootout "gui/${UID_NUM}/${PLIST_LABEL}" 2>/dev/null || true
  launchctl unload -w "$PLIST_PATH" 2>/dev/null || true
  rm -f "$PLIST_PATH"
  echo "✓ 已停止并移除按需触发服务: ${PLIST_LABEL}"
fi

# 2. 移除 macOS 全局划词快捷服务
if [[ -n "$NODE_BIN" ]]; then
  "$NODE_BIN" "${PROJECT_DIR}/scripts/install-quick-actions.js" uninstall || true
fi

# 3. 仅从 publish.xml 中移除 WpsAiRewriter（wps 与 wpp 条目），不影响其他 WPS 加载项
remove_from_publish_xml() {
  local publish_xml="$1"
  if [[ ! -f "$publish_xml" ]]; then
    return
  fi

  if [[ -n "$NODE_BIN" ]]; then
    "$NODE_BIN" - "$publish_xml" "$ADDON_NAME" <<'NODE_EOF'
const fs = require('fs');
const [publishPath, addonName] = process.argv.slice(2);
let content = fs.readFileSync(publishPath, 'utf8');
const existingRegex = new RegExp(`[ \\t]*<jspluginonline[^>]*\\bname="${addonName}"[^>]*/>\\r?\\n?`, 'g');
content = content.replace(existingRegex, '');
fs.writeFileSync(publishPath, content, 'utf8');
NODE_EOF
    echo "✓ 已从 ${publish_xml} 移除 ${ADDON_NAME}"
  fi
}

remove_from_publish_xml "${HOME}/Library/Containers/com.kingsoft.wpsoffice.mac/Data/.kingsoft/wps/jsaddons/publish.xml"
remove_from_publish_xml "${HOME}/Library/Containers/com.kingsoft.wpsoffice.mac.global/Data/.kingsoft/wps/jsaddons/publish.xml"

if [[ "$PURGE_CONFIG" -eq 1 && -d "$CONFIG_DIR" ]]; then
  rm -rf "$CONFIG_DIR"
  echo "✓ 已清除本地配置文件目录: ${CONFIG_DIR}"
else
  echo "ℹ️  已保留配置文件 ${CONFIG_DIR}/config.json（如需一并删除请加 --purge-config）"
fi

echo "完成！请完全退出并重启 WPS 生效。"
