#!/bin/bash
# Installs the engine: the npm package rknit-wasm, from a release of
# github.com/ReadKnit/rknit. The package is downloaded into vendor/ with the
# GitHub CLI. `npm install` then copies the module into
# extension/engine/generated. Without a tag, the script installs the release
# that package.json names. With a tag, it switches to that release.
# (While working on the engine, run `scripts/build_wasm.sh` from a rknit
# checkout next to this folder instead. It builds the engine and installs it
# into this folder: the module as a debug build, and the package as a
# release build.)
#
#   scripts/fetch_engine.sh                 # the release package.json names
#   scripts/fetch_engine.sh v0.0.1          # another release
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
echo "The extension runs readknit ${version}"
