#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
HTML=""
CHECK=0
for arg in "$@"; do
  case "$arg" in
    --check) CHECK=1 ;;
    -*)
      echo "usage: $0 /absolute/game.html [--check]" >&2
      exit 2
      ;;
    *)
      HTML="$arg"
      ;;
  esac
done

if [[ -z "$HTML" || "$HTML" != /* || ! -f "$HTML" ]]; then
  echo "usage: $0 /absolute/game.html [--check]" >&2
  exit 2
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/mauri-desktop.XXXXXX")"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

BIN="$TMP/mauri-desktop"
swiftc -O -framework WebKit -framework AppKit -o "$BIN" "$ROOT/desktop.swift"

if [[ "$CHECK" -eq 1 ]]; then
  "$BIN" "$HTML" --check
else
  "$BIN" "$HTML"
fi
