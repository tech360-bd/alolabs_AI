#!/usr/bin/env bash
# Generate the deliverable patches with a throwaway index and a throwaway object
# store, so neither the real index nor .git/objects in the repository is written.
#
#   wp-3-cross-spawn-dependency-fix.patch   base: origin/main (99bfaf5...)
#   wp-1-security-remediation.patch         base: PR #108 head (f2ea8e3...)
#
# Usage: bash /tmp/wp1-make-patches.sh
set -u
REPO=/home/user/alolabs_AI
IDX=/tmp/wp1-idx
OUT=$REPO/artifacts/patches
cd "$REPO" || exit 99
rm -rf "$IDX"
mkdir -p "$IDX/objects" "$OUT"
export GIT_OBJECT_DIRECTORY="$IDX/objects"
export GIT_ALTERNATE_OBJECT_DIRECTORIES="$REPO/.git/objects"

WP1_PATHS_FILE=/tmp/wp1-pass2/wp1-paths.txt
if [ ! -s "$WP1_PATHS_FILE" ]; then
  echo "WP1_PATHS_FILE missing: $WP1_PATHS_FILE" >&2
  exit 98
fi
mapfile -t WP1_PATHS < "$WP1_PATHS_FILE"

echo "=== WP-3 (base origin/main $(git rev-parse origin/main)) ==="
export GIT_INDEX_FILE="$IDX/wp3.index"
git read-tree origin/main || exit 97
git add -- package.json bun.lock || exit 96
git diff --cached --binary origin/main -- package.json bun.lock > "$OUT/wp-3-cross-spawn-dependency-fix.patch"
echo "WP3_DIFF_EXIT=$?"
git diff --cached --stat origin/main -- package.json bun.lock

echo "=== WP-1 (base f2ea8e3 $(git rev-parse f2ea8e3)) ==="
export GIT_INDEX_FILE="$IDX/wp1.index"
git read-tree f2ea8e3 || exit 95
git add -A -- "${WP1_PATHS[@]}" || exit 94
git diff --cached --binary f2ea8e3 -- "${WP1_PATHS[@]}" > "$OUT/wp-1-security-remediation.patch"
echo "WP1_DIFF_EXIT=$?"
git diff --cached --stat f2ea8e3 -- "${WP1_PATHS[@]}" | tail -3

echo "=== hashes ==="
sha256sum "$OUT/wp-3-cross-spawn-dependency-fix.patch" "$OUT/wp-1-security-remediation.patch"
wc -l "$OUT/wp-3-cross-spawn-dependency-fix.patch" "$OUT/wp-1-security-remediation.patch"
echo "=== done $(date -u +%FT%TZ) ==="
