#!/bin/bash
# Packages extension/ (with the installed WebAssembly engine and built-in
# plugins) into dist/readknit-<version>.zip for the Chrome Web Store, using the
# version from manifest.json. Also bundles LICENSE and the engine's
# THIRD-PARTY-LICENSES.md.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
bash "${root}/scripts/reader_assets.sh"
cd "${root}/extension"
if [ ! -f engine/generated/rknit_wasm_bg.wasm ]; then
  echo "The engine is not installed: run scripts/fetch_engine.sh" >&2
  exit 1
fi
if [ ! -f plugins/index.json ]; then
  echo "The plugins are not installed: run scripts/fetch_plugins.sh" >&2
  exit 1
fi
version=$(node -p "require('./manifest.json').version")
mkdir -p "${root}/dist"
zip="${root}/dist/readknit-${version}.zip"
rm -f "${zip}"
zip -qr "${zip}" . -x '.DS_Store' -x '*/.DS_Store'
licenses="${root}/node_modules/rknit-wasm/THIRD-PARTY-LICENSES.md"
if [ ! -f "${licenses}" ]; then
  echo "The installed engine package is missing THIRD-PARTY-LICENSES.md; re-run scripts/fetch_engine.sh" >&2
  exit 1
fi
(cd "${root}" && zip -q "${zip}" LICENSE && zip -qj "${zip}" "${licenses}")
echo "Packed dist/readknit-${version}.zip"
