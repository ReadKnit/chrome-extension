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
elif [ "${1:-}" = "--latest" ] || [ ! -f "${into}/index.json" ]; then
  downloaded=$(mktemp -d)
  trap 'rm -rf "${downloaded}"' EXIT
  curl --fail --silent --show-error --location https://github.com/ReadKnit/js-plugins/archive/refs/heads/main.tar.gz \
    | tar -xz -C "${downloaded}" --strip-components=1
  install "${downloaded}"
fi

node scripts/reader_assets.mjs
