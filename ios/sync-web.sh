#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WEB_OUT="$ROOT_DIR/ios/WebAssets"

rm -rf "$WEB_OUT"
mkdir -p "$WEB_OUT"

cp "$ROOT_DIR/index.html" "$WEB_OUT/index.html"
cp "$ROOT_DIR"/*.PNG "$WEB_OUT/" 2>/dev/null || true
cp "$ROOT_DIR"/*.png "$WEB_OUT/" 2>/dev/null || true
if [ -d "$ROOT_DIR/js" ]; then
  mkdir -p "$WEB_OUT/js"
  cp -R "$ROOT_DIR/js/"* "$WEB_OUT/js/"
fi

echo "Synced web assets to $WEB_OUT:"
ls -la "$WEB_OUT"
