#!/bin/bash
# Packages the extension for the Chrome Web Store. It zips extension/, with
# the engine installed (scripts/fetch_engine.sh) and the plugins that ship
# with it (scripts/fetch_plugins.sh), as dist/readknit-<version>.zip. The
# version is the manifest's. The zip includes the license, the notices, and
# the licenses of the engine's dependencies, as the engine's package
# provides them.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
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
  echo "The engine installed carries no THIRD-PARTY-LICENSES.md: install one that does (scripts/fetch_engine.sh)" >&2
  exit 1
fi
(cd "${root}" && zip -q "${zip}" LICENSE NOTICE.md && zip -qj "${zip}" "${licenses}")
echo "Packed dist/readknit-${version}.zip"
