#!/usr/bin/env bash
# GitHub downloads an action without its git submodules: fetches MooD (`mood/`) at the commit that
# this version of Eugenia uses. Does nothing in a clone made with its submodules.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f mood/package.json ]; then exit 0; fi

# The folder of a downloaded action: …/_actions/<owner>/<repository>/<branch, tag or commit>
place="${GITHUB_ACTION_PATH:-$PWD}"
case "$place" in
  */_actions/*/*/*) ;;
  *)
    echo "MooD is missing: run \`git submodule update --init\`." >&2
    exit 1
    ;;
esac
place="${place##*/_actions/}"
owner="${place%%/*}"
place="${place#*/}"
name="${place%%/*}"
ref="${place#*/}"

server="${GITHUB_SERVER_URL:-https://github.com}"
url="$(git config --file .gitmodules submodule.mood.url)"
history="$(mktemp -d)"
trap 'rm -rf "$history"' EXIT
git init --quiet "$history"
git -C "$history" fetch --quiet --depth 1 --filter=blob:none "$server/$owner/$name" "$ref"
commit="$(git -C "$history" rev-parse FETCH_HEAD:mood)"

mkdir -p mood
git init --quiet mood
git -C mood fetch --quiet --depth 1 "$url" "$commit"
git -C mood checkout --quiet FETCH_HEAD
rm -rf mood/.git
echo "MooD: $commit"
