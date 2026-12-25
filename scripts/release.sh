#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  echo "Usage: bash scripts/release.sh --prepare | --publish ZIP_SHA256"
}

fail() { echo "$*" >&2; exit 1; }

case "${1:-}" in
  --help) usage; exit ;;
  --prepare) [ "$#" = 1 ] || { usage >&2; exit 2; } ;;
  --publish) [[ $# = 2 && ${2:-} =~ ^[a-f0-9]{64}$ ]] || { usage >&2; exit 2; } ;;
  *) usage >&2; exit 2 ;;
esac

[ "$(git rev-parse --show-prefix)" = "" ] || fail "Run in a standalone extension checkout."
[ -z "$(git status --porcelain)" ] || fail "Start with a clean checkout."
version=$(node -p "require('./extension/manifest.json').version")
[[ $version =~ ^[0-9]+(\.[0-9]+){0,3}$ ]] || fail "Invalid manifest version."
tag="v$version"
zip="dist/readknit-$version.zip"
record="dist/readknit-$version.build.json"

if [ "$1" = --prepare ]; then
  bash scripts/fetch_engine.sh --public
  # Always refresh the public plugins, even when a development copy is present.
  bash scripts/fetch_plugins.sh --latest
  bash scripts/package.sh --release
  bash scripts/package.sh --verify --release
  echo "Test $zip. After approval, run bash scripts/release.sh --publish <approved ZIP SHA-256>"
  exit
fi

repo=ReadKnit/chrome-extension
field() { node -p "require('./$record').$1"; }
remote() { git ls-remote --exit-code "https://github.com/ReadKnit/$1.git" "$2" | cut -f1; }

bash scripts/package.sh --verify --release
[ "$(field zipSha256)" = "$2" ] || fail "The ZIP does not match the approved SHA-256."
commit=$(field extension.commit)
[ "$(remote chrome-extension refs/heads/main)" = "$commit" ] || fail "Extension commit must match public main."
[ "$(remote js-plugins refs/heads/main)" = "$(field plugins.commit)" ] || fail "Plugin revision differs from public main."
engine=$(field engine.tag)
[[ $engine =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Prepare with the public WASM release."
[ "$(remote rknit "refs/tags/$engine")" = "$(field engine.commit)" ] || fail "Engine tag mismatch."

# Refuse existing tags and drafts, including interrupted uploads.
tags=$(git ls-remote "https://github.com/$repo.git" "refs/tags/$tag")
[ -z "$tags" ] || fail "$tag already exists."
releases=$(gh api "repos/$repo/releases" --paginate --jq '.[].tag_name')
if grep -Fxq "$tag" <<< "$releases"; then fail "Inspect the existing $tag release on GitHub."; fi

gh release create "$tag" "$zip" "$record" --repo "$repo" --target "$commit" --draft \
  --title "ReadKnit $version" --notes "ZIP SHA-256: $2"
id=$(gh release view "$tag" --repo "$repo" --json databaseId --jq .databaseId)
[[ $id =~ ^[0-9]+$ ]] || fail "Could not identify the draft."
gh api "repos/$repo/releases/$id" | node -e '
  const fs = require("node:fs");
  const release = JSON.parse(fs.readFileSync(0));
  const [tag, commit, zip, digest, record] = process.argv.slice(1);
  const recordHash = require("node:crypto").createHash("sha256").update(fs.readFileSync(record)).digest("hex");
  const matches = (path, hash) => release.assets.some(a =>
    a.name === require("node:path").basename(path) && a.digest === "sha256:" + hash);
  if (!release.draft || release.tag_name !== tag || release.target_commitish !== commit ||
      release.assets.length !== 2 || !matches(zip, digest) || !matches(record, recordHash)) {
    throw new Error("Draft verification failed. Inspect the draft on GitHub.");
  }
' "$tag" "$commit" "$zip" "$2" "$record"
gh api --method PATCH "repos/$repo/releases/$id" -F draft=false --jq .html_url
[ "$(remote chrome-extension "refs/tags/$tag")" = "$commit" ] || fail "Published tag mismatch. Inspect GitHub."
