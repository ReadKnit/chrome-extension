#!/bin/bash
# Copies the extension from this checkout, with the engine installed
# (scripts/fetch_engine.sh), into dist/side-by-side, and names it "ReadKnit
# (<branch>)". When it is loaded unpacked from there (chrome://extensions,
# Developer mode, Load unpacked), Chrome keeps it separate from the
# installed ReadKnit, with its own ID, library and settings. A version in
# development can therefore be tried next to the one in use. Run the script
# again after a change, then reload the extension on that page.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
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
