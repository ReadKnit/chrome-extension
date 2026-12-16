#!/bin/bash
# Creates a separate development copy of the extension in dist/side-by-side/
# named "ReadKnit (<branch>)". Loading it unpacked in chrome://extensions lets
# you test development changes alongside your regular ReadKnit installation
# with an isolated extension ID, library, and settings. Re-run after changes
# and reload the extension in chrome://extensions.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
bash "${root}/scripts/reader_assets.sh"
if [ ! -f "${root}/extension/engine/generated/rknit_wasm_bg.wasm" ]; then
  echo "The engine is not installed: run scripts/fetch_engine.sh" >&2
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
