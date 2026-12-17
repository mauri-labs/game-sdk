#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PKG="labs/mauri/localgame"

usage() {
  echo "usage: $0 /absolute/game.html OUT.apk" >&2
  exit 2
}

[[ $# -eq 2 ]] || usage
HTML="$1"
OUT="$2"

if [[ "$HTML" != /* || ! -f "$HTML" ]]; then
  echo "error: HTML must be an absolute path to an existing file" >&2
  exit 2
fi
if [[ -e "$OUT" || -L "$OUT" ]]; then
  echo "error: OUT must not exist" >&2
  exit 2
fi

if [[ -z "${JAVA_HOME:-}" || ! -x "${JAVA_HOME}/bin/javac" ]]; then
  echo "error: JAVA_HOME must point at a JDK with bin/javac" >&2
  exit 1
fi

SDK="${ANDROID_HOME:-${HOME}/Library/Android/sdk}"
BT="${SDK}/build-tools/34.0.0"
PLAT="${SDK}/platforms/android-34"
ANDROID_JAR="${PLAT}/android.jar"
AAPT2="${BT}/aapt2"
D8="${BT}/d8"
ZIPALIGN="${BT}/zipalign"
APKSIGNER="${BT}/apksigner"
KEYTOOL="${JAVA_HOME}/bin/keytool"

for tool in "$AAPT2" "$D8" "$ZIPALIGN" "$APKSIGNER" "$ANDROID_JAR" "$KEYTOOL"; do
  if [[ ! -e "$tool" ]]; then
    echo "error: missing $tool" >&2
    exit 1
  fi
done

TMP="$(mktemp -d "${TMPDIR:-/tmp}/mauri-android.XXXXXX")"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

mkdir -p "${TMP}/res/values" "${TMP}/assets" "${TMP}/src/${PKG}" "${TMP}/compiled" "${TMP}/classes" "${TMP}/dex"
cp "$HTML" "${TMP}/assets/index.html"
cp "${ROOT}/android/AndroidManifest.xml" "${TMP}/"
cp "${ROOT}/android/MainActivity.java" "${TMP}/src/${PKG}/"

cat >"${TMP}/res/values/strings.xml" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">LocalGame</string>
</resources>
EOF

"${JAVA_HOME}/bin/javac" --release 8 -classpath "$ANDROID_JAR" -d "${TMP}/classes" \
  "${TMP}/src/${PKG}/MainActivity.java"

"${D8}" --release --min-api 21 --lib "$ANDROID_JAR" --output "${TMP}/dex" \
  "${TMP}/classes/${PKG}/MainActivity"*.class

"${AAPT2}" compile -o "${TMP}/compiled" "${TMP}/res/values/strings.xml"

"${AAPT2}" link -o "${TMP}/base.apk" \
  --manifest "${TMP}/AndroidManifest.xml" \
  -I "$ANDROID_JAR" \
  -A "${TMP}/assets" \
  --min-sdk-version 21 \
  --target-sdk-version 34 \
  --version-code 1 \
  --version-name "1.0" \
  "${TMP}/compiled"/*.flat

( cd "${TMP}/dex" && zip -q -u "${TMP}/base.apk" classes.dex )

"${ZIPALIGN}" -f -p 4 "${TMP}/base.apk" "${TMP}/aligned.apk"

"${KEYTOOL}" -genkeypair -v \
  -keystore "${TMP}/debug.keystore" \
  -storepass android -keypass android \
  -alias androiddebugkey \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=Android Debug,O=Android,C=US" >/dev/null

"${APKSIGNER}" sign \
  --ks "${TMP}/debug.keystore" \
  --ks-pass pass:android \
  --key-pass pass:android \
  --ks-key-alias androiddebugkey \
  --v4-signing-enabled false --out "$TMP/signed.apk" \
  "${TMP}/aligned.apk"

"${APKSIGNER}" verify --verbose "$TMP/signed.apk" >/dev/null
(set -C; cat "$TMP/signed.apk" >"$OUT")
echo "$OUT"
