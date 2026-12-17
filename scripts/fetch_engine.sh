#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if [ "$#" = 2 ] && [ "$1" = --local ]; then
  source_dir=$(cd "$2" && pwd)
  echo "Building the local engine in $source_dir"
elif [ "$#" = 0 ]; then
  ref=$(cat engine.ref)
  if ! [[ "$ref" =~ ^[0-9a-f]{40}$ ]]; then
    echo "engine.ref must contain a full commit SHA" >&2
    exit 1
  fi
  source_dir="$work/rknit"
  git init -q "$source_dir"
  git -C "$source_dir" fetch --quiet --depth=1 --no-tags https://github.com/ReadKnit/rknit.git "$ref"
  commit=$(git -C "$source_dir" rev-parse --verify 'FETCH_HEAD^{commit}')
  if [ "$commit" != "$ref" ]; then
    echo "Fetched commit $commit does not match $ref" >&2
    exit 1
  fi
  git -C "$source_dir" checkout --quiet --detach "$commit"
  echo "Building ReadKnit engine $commit"
else
  echo "usage: scripts/fetch_engine.sh [--local PATH]" >&2
  exit 2
fi

bash "$source_dir/scripts/build_wasm.sh" browser
generated="$source_dir/bindings/wasm/generated"
npm install --prefer-offline --no-audit --no-fund
node --input-type=module - "$generated" <<'JS'
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const directory = process.argv[2];
const { Library, initSync } = await import(pathToFileURL(directory + '/rknit_wasm.js'));
const files = ['rknit_wasm.js', 'rknit_wasm_bg.wasm', 'THIRD-PARTY-LICENSES.md'];
const data = await Promise.all(files.map((file) => readFile(directory + '/' + file)));
initSync({ module: data[1] });
if (!Library.prototype.section || !Library.prototype.asset) {
  throw new Error('This engine lacks on-demand section and asset reads.');
}
const out = 'extension/engine/generated';
await mkdir(out, { recursive: true });
await Promise.all(files.map((file, i) => writeFile(out + '/' + file, data[i])));
JS
