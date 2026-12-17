#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."

named=$(npm pkg get 'dependencies.rknit-wasm' | sed -n 's/.*rknit-wasm-\(.*\)\.tgz.*/\1/p')
version=${1:-v${named}}
version=${version#v}

mkdir -p vendor
archive="rknit-wasm-${version}.tgz"
download=$(mktemp vendor/.engine.XXXXXX)
trap 'rm -f "$download"' EXIT
curl --fail --silent --show-error --location \
  "https://github.com/ReadKnit/rknit/releases/download/v${version}/${archive}" --output "$download"
mv "$download" "vendor/$archive"
rm -rf node_modules/rknit-wasm
npm install --prefer-offline --no-audit --no-fund "file:vendor/$archive"
npm run --silent postinstall
echo "The extension runs rknit-wasm ${version}"
