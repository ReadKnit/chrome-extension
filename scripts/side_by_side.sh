#!/bin/bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
node "${root}/scripts/reader_assets.mjs"
if [ ! -f "${root}/extension/engine/generated/rknit_wasm_bg.wasm" ]; then
  echo "Missing engine. Run scripts/fetch_engine.sh --local PATH, --commit SHA or --public" >&2
  exit 1
fi
branch=$(git -C "${root}" rev-parse --abbrev-ref HEAD)
name="ReadKnit (${branch##*/})"
copy="${root}/dist/side-by-side"
rm -rf "${copy}"
mkdir -p "${root}/dist"
cp -R "${root}/extension" "${copy}"
find "${copy}" -name .DS_Store -delete
NAME="${name}" node -e '
  const fs = require("fs");
  const file = process.argv[1];
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  manifest.name = process.env.NAME;
  manifest.action.default_title = process.env.NAME;
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
' "${copy}/manifest.json"
echo "Copied as \"${name}\" into ${copy}: load it unpacked from there"
