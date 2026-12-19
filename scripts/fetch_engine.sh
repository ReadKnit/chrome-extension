#!/bin/bash
set -euo pipefail

usage() {
  echo "usage: scripts/fetch_engine.sh --local PATH | --commit SHA | --public"
}

if [ "$#" = 1 ] && [ "$1" = --help ]; then
  usage
  exit 0
fi
root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
if [ "$#" = 1 ] && [ "$1" = --public ]; then
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  node "$root/scripts/public_engine.mjs" "$work"
  generated="$work"
elif [ "$#" != 2 ] || [ -z "$2" ]; then
  usage >&2
  exit 2
elif [ "$1" = --local ]; then
  source_dir=$(CDPATH= cd -- "$2" && pwd)
  echo "Building the local engine in $source_dir"
elif [ "$1" = --commit ]; then
  ref=$2
  if ! [[ "$ref" =~ ^[0-9a-f]{40}$ ]]; then
    echo "--commit requires a full 40-character lowercase commit SHA from ReadKnit/rknit" >&2
    exit 2
  fi
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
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
  usage >&2
  exit 2
fi

cd "$root"
if [ "$1" != --public ]; then
  if [ ! -f "$source_dir/scripts/build_wasm.sh" ]; then
    echo "The selected engine is missing scripts/build_wasm.sh" >&2
    exit 1
  fi
  bash "$source_dir/scripts/build_wasm.sh" browser
  generated="$source_dir/bindings/wasm/generated"
fi

node --input-type=module - "$generated" <<'JS'
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const directory = process.argv[2];
const { Library, initSync, discoverPages } = await import(pathToFileURL(directory + '/rknit_wasm.js'));
const files = ['rknit_wasm.js', 'rknit_wasm_bg.wasm', 'THIRD-PARTY-LICENSES.md'];
const data = await Promise.all(files.map((file) => readFile(directory + '/' + file)));
initSync({ module: data[1] });
if (typeof discoverPages !== 'function' || typeof Library.prototype.section !== 'function' || typeof Library.prototype.asset !== 'function') {
  console.error('Incompatible engine: discoverPages(), Library.section() and Library.asset() are required. Choose a compatible --commit SHA or --local PATH.');
  process.exit(1);
}
execFileSync('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund'], { stdio: 'inherit' });
const out = 'extension/engine/generated';
await mkdir(out, { recursive: true });
await Promise.all(files.map((file, i) => writeFile(out + '/' + file, data[i])));
JS
