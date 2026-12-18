#!/bin/bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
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
version=$(node -p "require('./manifest.json').version")
mkdir -p "${root}/dist"
zip="${root}/dist/readknit-${version}.zip"
rm -f "${zip}"
zip -qr "${zip}" . -x '.DS_Store' -x '*/.DS_Store' 'engine/generated/THIRD-PARTY-LICENSES.md'
zip -qj "$zip" "$root/LICENSE" engine/generated/THIRD-PARTY-LICENSES.md
echo "Packed dist/readknit-${version}.zip"
