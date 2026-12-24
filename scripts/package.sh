#!/bin/bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
version=$(node -p "require('./extension/manifest.json').version")
name="readknit-${version}"
if [ "${1:-}" = --verify ]; then
  shift
  exec node scripts/build_info.mjs verify "dist/$name.zip" "$@"
fi
if [ "$#" -gt 1 ] || { [ "$#" = 1 ] && [ "$1" != --release ]; }; then
  echo "usage: scripts/package.sh [--verify] [--release]" >&2
  exit 2
fi
node "${root}/scripts/reader_assets.mjs"
cd "${root}/extension"
if [ ! -f engine/generated/rknit_wasm_bg.wasm ]; then
  echo "Missing engine. Run scripts/fetch_engine.sh --local PATH, --commit SHA or --public" >&2
  exit 1
fi
if [ ! -f plugins/index.json ]; then
  echo "The plugins are not installed: run scripts/fetch_plugins.sh" >&2
  exit 1
fi
if [ ! -s engine/generated/THIRD-PARTY-LICENSES.md ]; then
  echo "Missing engine license notices. Run scripts/fetch_engine.sh --local PATH, --commit SHA or --public" >&2
  exit 1
fi
mkdir -p "${root}/dist"
work=$(mktemp -d "$root/dist/.package.XXXXXX")
trap 'rm -rf "$work"' EXIT
zip="$work/$name.zip"
zip -qr "$zip" . -x '.DS_Store' '*/.DS_Store' 'engine/generated/*'
zip -q "$zip" engine/generated/rknit_wasm.js engine/generated/rknit_wasm_bg.wasm
zip -qj "$zip" "$root/LICENSE" engine/generated/THIRD-PARTY-LICENSES.md
cd "$root"
node scripts/build_info.mjs record "$zip" "$@"
mv "$zip" "$work/$name.build.json" dist/
echo "Packed dist/$name.zip"
