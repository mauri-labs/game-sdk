#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
TIMEOUT_SEC="${MAURI_IOS_TIMEOUT:-30}"

usage() {
  echo "usage: $0 /absolute/game.html OUT_DIR [UDID]" >&2
  exit 2
}

if [[ $# -lt 2 || $# -gt 3 ]]; then usage; fi

HTML="$1"
OUT="$2"
UDID="${3:-}"

if [[ "$HTML" != /* || ! -f "$HTML" ]]; then
  echo "error: HTML must be an absolute path to an existing file" >&2
  exit 2
fi
if [[ -z "$OUT" ]]; then usage; fi

if [[ -n "$UDID" ]] && ! xcrun simctl getenv "$UDID" HOME >/dev/null 2>&1; then
  echo "error: simulator $UDID is not booted (no auto boot/shutdown)" >&2
  exit 1
fi

mkdir "$OUT"

ID="$(uuidgen | tr '[:upper:]' '[:lower:]' | tr -d '-')"
BUNDLE_ID="labs.mauri.iosrun.${ID}"
APP="$OUT/MauriIOS.app"
BIN_NAME="MauriIOS"

mkdir -p "$APP"
cp "$HTML" "$APP/index.html"

cat >"$APP/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>${BIN_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleName</key>
  <string>${BIN_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>UILaunchScreen</key><dict/>
  <key>UIDeviceFamily</key><array><integer>1</integer></array>
  <key>MinimumOSVersion</key>
  <string>17.0</string>
  <key>UISupportedInterfaceOrientations</key>
  <array>
    <string>UIInterfaceOrientationPortrait</string>
    <string>UIInterfaceOrientationLandscapeLeft</string>
    <string>UIInterfaceOrientationLandscapeRight</string>
  </array>
</dict>
</plist>
EOF

SDK="$(xcrun --sdk iphonesimulator --show-sdk-path)"
xcrun --sdk iphonesimulator swiftc -parse-as-library -O \
  -sdk "$SDK" \
  -target arm64-apple-ios17.0-simulator \
  -framework UIKit \
  -framework WebKit \
  -o "$APP/$BIN_NAME" \
  "$ROOT/mobile-ios.swift"

codesign --force --sign - "$APP" >/dev/null

if [[ -z "$UDID" ]]; then echo "$APP"; exit 0; fi
xcrun simctl install "$UDID" "$APP"
xcrun simctl launch "$UDID" "$BUNDLE_ID" >/dev/null

deadline=$((SECONDS + TIMEOUT_SEC))
STATE_SRC=""
while (( SECONDS < deadline )); do
  DATA="$(xcrun simctl get_app_container "$UDID" "$BUNDLE_ID" data 2>/dev/null || true)"
  if [[ -n "$DATA" && -f "$DATA/Documents/state.json" ]]; then
    STATE_SRC="$DATA/Documents/state.json"
    break
  fi
  sleep 0.2
done

if [[ -z "$STATE_SRC" ]]; then
  echo "timeout waiting for Documents/state.json (${TIMEOUT_SEC}s)" >&2
  exit 1
fi

cp "$STATE_SRC" "$OUT/state.json"

if ! xcrun simctl io "$UDID" screenshot "$OUT/screen.png"; then
  echo "error: screenshot failed" >&2
  exit 1
fi

echo "$BUNDLE_ID"
echo "$OUT/state.json"
echo "$OUT/screen.png"
