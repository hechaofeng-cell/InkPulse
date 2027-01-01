#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${WPS_AI_PORT:-38890}"
HOST="127.0.0.1"
ADDON_NAME="WpsAiRewriter"
ADDON_URL="http://${HOST}:${PORT}/"
INSTALL_URL="http://${HOST}:${PORT}"
PLIST_LABEL="com.wpsai.rewriter"
PLIST_PATH="${HOME}/Library/LaunchAgents/${PLIST_LABEL}.plist"
LOG_DIR="${HOME}/.wps-ai-rewriter"
BRIDGE_SRC="${PROJECT_DIR}/server/launchd-bridge.c"
BRIDGE_BIN="${PROJECT_DIR}/server/launchd-bridge"
POPUP_SRC="${PROJECT_DIR}/server/wpsai-popup.swift"
POPUP_BIN="${PROJECT_DIR}/server/wpsai-popup"
NO_SOCKET=0

for arg in "$@"; do
  case "$arg" in
    --no-socket|--no-daemon) NO_SOCKET=1 ;;
    -h|--help)
      echo "用法: bash scripts/install-mac.sh [--no-socket]"
      echo "  默认行为："
      echo "    1. 注册 WPS 文字 (wps) 与 WPS 演示 PPT (wpp) 加载项到 publish.xml"
      echo "    2. 编译原生 macOS 划词浮窗并安装系统快捷服务（供 WPS PDF 及任意 App 使用）"
      echo "    3. 配置 macOS 按需 Socket 触发器（不开机自启，打开 WPS 或划词时自动唤醒）"
      echo "  --no-socket  跳过按需触发器（需手动运行 npm start）"
      exit 0
      ;;
  esac
done

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "❌ 未检测到 Node.js，请先安装 Node.js >= 18 后重试。"
  exit 1
fi

chmod +x "${PROJECT_DIR}/scripts/quick-trigger.sh" 2>/dev/null || true

echo "=========================================="
echo "  WPS AI 改写与翻译助手 · macOS 本机注册"
echo "=========================================="
echo "• 项目目录: ${PROJECT_DIR}"
echo "• Node 路径: ${NODE_BIN} ($("$NODE_BIN" -v))"
echo "• 支持范围: WPS 文字 (wps) + WPS PPT (wpp) + macOS 全局划词浮窗 (WPS PDF 等)"
echo "• 触发模式: $([[ "$NO_SOCKET" -eq 0 ]] && echo '按需唤醒（不开机自启，打开 WPS/浮窗时启动，退出后自动停止）' || echo '手动启动 (npm start)')"
echo ""

# 1. 注册到 macOS WPS jsaddons/publish.xml（分别为 wps 与 wpp 写入独立条目，保留已有其他加载项）
WPS_REGISTER_OK=0
WPS_TCC_BLOCKED=0

register_publish_xml() {
  local jsaddons_dir="$1"
  local publish_xml="${jsaddons_dir}/publish.xml"

  if ! mkdir -p "$jsaddons_dir" 2>/dev/null; then
    WPS_TCC_BLOCKED=1
    echo "⚠️  macOS 隐私保护拦截了当前进程访问 WPS 容器目录: ${jsaddons_dir}"
    return 1
  fi

  local node_err=""
  if ! node_err="$("$NODE_BIN" - "$publish_xml" "$ADDON_NAME" "$INSTALL_URL" "$ADDON_URL" <<'NODE_EOF' 2>&1
const fs = require('fs');
const [publishPath, addonName, installUrl, addonUrl] = process.argv.slice(2);

const entries = [
  `    <jspluginonline enable="enable_dev" install="${installUrl}" url="${addonUrl}" name="${addonName}" type="wps" debug=""/>`,
  `    <jspluginonline enable="enable_dev" install="${installUrl}" url="${addonUrl}" name="${addonName}" type="wpp" debug=""/>`
].join('\n');

let content = '';
if (fs.existsSync(publishPath)) {
  content = fs.readFileSync(publishPath, 'utf8');
}

const existingRegex = new RegExp(`[ \\t]*<jspluginonline[^>]*\\bname="${addonName}"[^>]*/>\\r?\\n?`, 'g');
content = content.replace(existingRegex, '');

if (content.includes('</jsplugins>')) {
  content = content.replace('</jsplugins>', `${entries}\n</jsplugins>`);
} else {
  content = `<?xml version="1.0" encoding="utf-8"?>\n<jsplugins>\n${entries}\n</jsplugins>\n`;
}

fs.writeFileSync(publishPath, content, 'utf8');
NODE_EOF
)"; then
    WPS_TCC_BLOCKED=1
    echo "⚠️  无法写入 ${publish_xml}"
    echo "    原因: ${node_err}"
    return 1
  fi

  xattr -dr com.apple.quarantine "$jsaddons_dir" 2>/dev/null || true
  WPS_REGISTER_OK=1
  echo "✓ 已写入 WPS 加载项配置（文字 + PPT）: ${publish_xml}"
  return 0
}

WPS_CN_DIR="${HOME}/Library/Containers/com.kingsoft.wpsoffice.mac/Data/.kingsoft/wps/jsaddons"
WPS_GLOBAL_CONTAINER="${HOME}/Library/Containers/com.kingsoft.wpsoffice.mac.global"

register_publish_xml "$WPS_CN_DIR" || true

if [[ -d "$WPS_GLOBAL_CONTAINER" ]]; then
  register_publish_xml "${WPS_GLOBAL_CONTAINER}/Data/.kingsoft/wps/jsaddons" || true
fi

# 2. 编译 macOS 原生 WKWebView 划词浮窗 & 安装系统 Services Quick Actions（供 WPS PDF / 任意 App 使用）
if [[ ! -x "$POPUP_BIN" || "$POPUP_SRC" -nt "$POPUP_BIN" ]]; then
  if command -v swiftc >/dev/null 2>&1; then
    swiftc -O -framework Cocoa -framework WebKit -o "$POPUP_BIN" "$POPUP_SRC"
    echo "✓ 已编译 macOS 原生划词浮窗: ${POPUP_BIN}"
  else
    echo "⚠️  未检测到 swiftc，划词浮窗将自动回退到系统默认浏览器打开"
  fi
fi

if [[ -x "$POPUP_BIN" ]]; then
  /bin/bash "${PROJECT_DIR}/scripts/install-popup-app.sh"
fi

"$NODE_BIN" "${PROJECT_DIR}/scripts/install-quick-actions.js" install

# 3. 配置 macOS launchd Socket 按需激活（RunAtLoad=false，KeepAlive=false —— 不开机自启！）
if [[ "$NO_SOCKET" -eq 0 ]]; then
  if [[ ! -x "$BRIDGE_BIN" || "$BRIDGE_SRC" -nt "$BRIDGE_BIN" ]]; then
    if command -v clang >/dev/null 2>&1; then
      clang -O2 -Wall -Wextra -o "$BRIDGE_BIN" "$BRIDGE_SRC"
      echo "✓ 已编译按需唤醒桥接程序: ${BRIDGE_BIN}"
    else
      echo "❌ 未检测到 clang，无法编译按需唤醒桥接程序。请安装 Xcode Command Line Tools 或使用 --no-socket。"
      exit 1
    fi
  fi

  mkdir -p "${HOME}/Library/LaunchAgents" "$LOG_DIR"

  cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${BRIDGE_BIN}</string>
    <string>${NODE_BIN}</string>
    <string>${PROJECT_DIR}/server/index.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${PROJECT_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>WPS_AI_PORT</key>
    <string>${PORT}</string>
    <key>WPS_AI_HOST</key>
    <string>${HOST}</string>
  </dict>
  <key>RunAtLoad</key>
  <false/>
  <key>KeepAlive</key>
  <false/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>Sockets</key>
  <dict>
    <key>Listeners</key>
    <dict>
      <key>SockType</key>
      <string>stream</string>
      <key>SockFamily</key>
      <string>IPv4</string>
      <key>SockNodeName</key>
      <string>${HOST}</string>
      <key>SockServiceName</key>
      <string>${PORT}</string>
    </dict>
  </dict>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/server.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/server.err.log</string>
</dict>
</plist>
EOF

  UID_NUM="$(id -u)"
  launchctl bootout "gui/${UID_NUM}/${PLIST_LABEL}" 2>/dev/null || true
  launchctl unload -w "$PLIST_PATH" 2>/dev/null || true

  if launchctl bootstrap "gui/${UID_NUM}" "$PLIST_PATH" 2>/dev/null; then
    echo "✓ 已注册按需 Socket 唤醒触发器: ${PLIST_LABEL}（开机不自启，仅访问 ${HOST}:${PORT} 时按需启动）"
  else
    launchctl load -w "$PLIST_PATH"
    echo "✓ 已加载按需 Socket 唤醒触发器: ${PLIST_LABEL}"
  fi

  # 重启旧实例确保运行最新代码，然后做一次健康检查
  pkill -f "${PROJECT_DIR}/server/index.js" 2>/dev/null || true
  sleep 0.3

  READY=0
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl -sf "http://${HOST}:${PORT}/api/health" >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 0.25
  done

  if [[ "$READY" -eq 1 ]]; then
    echo "✓ 按需唤醒自检通过: http://${HOST}:${PORT}/api/health"
  else
    echo "⚠️  按需唤醒自检未通过，请查看日志: ${LOG_DIR}/server.err.log"
  fi
else
  echo "ℹ️  已跳过按需唤醒触发器，使用前请手动运行: npm start"
fi

echo ""
echo "=========================================="
if [[ "$WPS_TCC_BLOCKED" -eq 1 && "$WPS_REGISTER_OK" -eq 0 ]]; then
  echo "⚠️  按需触发器与 macOS PDF 划词服务已完成，但 WPS 容器目录受系统隐私保护未能自动写入。"
  echo "   请在访达按 ⌘+Shift+G 前往："
  echo "   ~/Library/Containers/com.kingsoft.wpsoffice.mac/Data/.kingsoft/wps/jsaddons"
  echo "   并将本项目根目录最新生成的 publish.xml（含文字 wps + 演示 wpp）复制覆盖进去，再 ⌘+Q 重启 WPS。"
  echo "=========================================="
  exit 2
fi

echo "注册完成！接下来请按这 3 步使用："
echo "1. 【完全退出】WPS（⌘+Q 或 Dock 右键退出）后重新打开，文字和 PPT 中均会出现「InkPulse」工具栏。"
echo "2. 给 WPS PDF 划词浮窗绑定顺手的全局快捷键："
echo "   打开 系统设置 → 键盘 → 键盘快捷键 → 服务 → 通用："
echo "   • 为「InkPulse 随身助手」绑定快捷键（如 ⌥空格）"
echo "   • 为「WPS AI 划词朗读」绑定快捷键（如 ⌃⌥S）"
echo "   • 为「WPS AI 截图识别」绑定快捷键（如 ⌃⌥O）"
echo "   • 为「WPS AI 划词翻译」绑定快捷键（如 ⌃⌥T）"
echo "   • 为「WPS AI 划词润色」绑定快捷键（如 ⌃⌥R）"
echo "3. 如需查看/更换模型，随时访问：http://${HOST}:${PORT}/settings.html"
echo "=========================================="
