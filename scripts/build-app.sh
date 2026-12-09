#!/bin/bash
# Builds "Local Research Agents.app" from app/ (Swift source, icon script, Info.plist, start-server.sh). Needs only the
# Command Line Tools (swiftc, iconutil, codesign). Idempotent: the bundle is rebuilt from scratch.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
APP="$ROOT/Local Research Agents.app"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

echo "compiling app/main.swift"
swiftc -O -swift-version 5 -o "$APP/Contents/MacOS/local-research-agents" "$ROOT/app/main.swift"

echo "drawing the icon"
swiftc -O -swift-version 5 -o "$TMP/make-icon" "$ROOT/app/make-icon.swift"
"$TMP/make-icon" "$TMP/AppIcon.iconset" "$ROOT/app/icon-preview.png"
iconutil -c icns "$TMP/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

cp "$ROOT/app/Info.plist" "$APP/Contents/Info.plist"
cp "$ROOT/app/start-server.sh" "$APP/Contents/Resources/start-server.sh"
chmod +x "$APP/Contents/MacOS/local-research-agents" "$APP/Contents/Resources/start-server.sh"
plutil -lint "$APP/Contents/Info.plist" >/dev/null

codesign --force --deep -s - "$APP"
codesign -v "$APP"
echo "built: $APP"
