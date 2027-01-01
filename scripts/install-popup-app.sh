#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${WPS_AI_PORT:-38890}"
[[ "$PORT" =~ ^[1-9][0-9]{0,4}$ && "$PORT" -le 65535 ]] || exit 2
APP="$HOME/Applications/InkPulse.app"
if [[ -e "$APP" ]] && [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist" 2>/dev/null || true)" != com.inkpulse.assistant ]]; then
  echo "已有同名应用，未覆盖 $APP" >&2
  exit 1
fi
mkdir -p "$HOME/Applications"
TEMP="$(mktemp -d "$HOME/Applications/.inkpulse.XXXXXX")"
trap 'rm -rf "$TEMP"' EXIT
CONTENTS="$TEMP/InkPulse.app/Contents"
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Resources" "$TEMP/InkPulse.iconset"
cp "$ROOT/server/wpsai-popup" "$CONTENTS/MacOS/"
cp "$ROOT/addon/images/polish.png" "$TEMP/InkPulse.iconset/icon_32x32@2x.png"
iconutil -c icns "$TEMP/InkPulse.iconset" -o "$CONTENTS/Resources/InkPulse.icns"
cat > "$CONTENTS/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.inkpulse.assistant</string>
<key>CFBundleDisplayName</key><string>InkPulse</string>
<key>CFBundleName</key><string>InkPulse</string>
<key>CFBundleExecutable</key><string>wpsai-popup</string>
<key>CFBundleIconFile</key><string>InkPulse.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.3.0</string>
<key>CFBundleVersion</key><string>1.3.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSPrincipalClass</key><string>NSApplication</string>
<key>InkPulseURL</key><string>http://127.0.0.1:${PORT}/pulse.html?mode=assistant</string>
</dict></plist>
PLIST
plutil -lint "$CONTENTS/Info.plist"
codesign --force --sign - "$TEMP/InkPulse.app"
codesign --verify "$TEMP/InkPulse.app"
if [[ -e "$APP" ]]; then mv "$APP" "$TEMP/previous.app"; fi
if ! mv "$TEMP/InkPulse.app" "$APP"; then
  if [[ -e "$TEMP/previous.app" ]]; then mv "$TEMP/previous.app" "$APP"; fi
  exit 1
fi
echo "已安装全局浮窗 $APP"
