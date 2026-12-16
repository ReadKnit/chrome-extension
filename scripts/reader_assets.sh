#!/bin/bash
# Keep preview dependencies local to the extension, including their licenses.
set -euo pipefail
cd "$(dirname "$0")/.."
out=extension/reader-assets
mkdir -p "$out"
cp node_modules/@highlightjs/cdn-assets/es/highlight.min.js "$out/"
cp node_modules/@highlightjs/cdn-assets/LICENSE "$out/highlight-LICENSE.txt"
cp node_modules/temml/dist/{temml.mjs,Temml-Local.css,Temml.woff2} "$out/"
cp node_modules/temml/LICENSE "$out/temml-LICENSE.txt"
