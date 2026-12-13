#!/bin/bash
# Downloads and installs the rknit-wasm npm package from a release of
# github.com/ReadKnit/rknit into vendor/ using the GitHub CLI, then runs
# `npm install` to copy the WebAssembly engine into extension/engine/generated/.
# Without a tag argument, installs the release listed in package.json; with a
# tag, switches to that release.
#
# While developing the engine locally, run `scripts/build_wasm.sh debug` (for a
# debug build) or `scripts/build_wasm.sh` (for a release package) from a sibling
# rknit checkout instead.
#
#   scripts/fetch_engine.sh                 # install the release in package.json
#   scripts/fetch_engine.sh v0.0.1          # switch to another release
set -euo pipefail

cd "$(dirname "$0")/.."

named=$(npm pkg get 'dependencies.rknit-wasm' | sed -n 's/.*rknit-wasm-\(.*\)\.tgz.*/\1/p')
version=${1:-v${named}}
version=${version#v}

mkdir -p vendor
gh release download "v${version}" --repo ReadKnit/rknit --dir vendor \
  --pattern "rknit-wasm-${version}.tgz" --clobber
rm -rf node_modules/rknit-wasm
npm install --prefer-offline --no-audit --no-fund "file:vendor/rknit-wasm-${version}.tgz"
npm run --silent postinstall
echo "The extension runs rknit-wasm ${version}"
