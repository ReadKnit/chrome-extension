#!/bin/bash
# Installs the plugins that ship with the extension: ReadKnit's formats and
# the library they share (github.com/ReadKnit/js-plugins). They are
# installed into extension/plugins. The extension reads them from there
# until it installs newer ones from that repository itself
# (extension/plugin-repository.js). The plugins are copied from a js-plugins
# checkout next to this folder, as in the workspace. Without one, the
# current version is downloaded from the repository, unless plugins are
# already installed.
#
#   scripts/fetch_plugins.sh            # from beside this folder, else downloaded if none is installed
#   scripts/fetch_plugins.sh --latest   # downloaded again, as the repository has them now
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
