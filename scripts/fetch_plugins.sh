#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
into=extension/plugins
beside=../js-plugins

install() {
  rm -rf "${into}"
  mkdir -p "${into}/library"
  cp "$1"/index.json "$1"/*.js "${into}/"
  cp "$1"/library/*.js "${into}/library/"
}

if [ "${1:-}" != "--latest" ] && [ -f "${beside}/index.json" ]; then
  install "${beside}"
  node scripts/build_info.mjs plugins --local "$beside"
elif [ "${1:-}" = "--latest" ] || [ ! -f "${into}/index.json" ]; then
  downloaded=$(mktemp -d)
  trap 'rm -rf "${downloaded}"' EXIT
  revision=$(git ls-remote --exit-code https://github.com/ReadKnit/js-plugins.git refs/heads/main | cut -f1)
  [[ "$revision" =~ ^[0-9a-f]{40}$ ]]
  curl --fail --silent --show-error --location "https://github.com/ReadKnit/js-plugins/archive/$revision.tar.gz" \
    | tar -xz -C "${downloaded}" --strip-components=1
  install "${downloaded}"
  node scripts/build_info.mjs plugins --commit "$revision"
fi

node scripts/reader_assets.mjs
