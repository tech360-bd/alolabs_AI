#!/usr/bin/env bash
# Pass 2: disposable copy of the working tree for mutation execution.
# Nothing in /home/user/alolabs_AI is written by this script.
set -u
SRC=/home/user/alolabs_AI
DST=/tmp/wp1-pass2/workspace
echo "=== pass2 copy started $(date -u +%FT%TZ) ==="
rm -rf /tmp/wp1-pass2
mkdir -p "$DST" || exit 97
cd "$SRC" || exit 98
tar --exclude=./.git --exclude=./node_modules --exclude=./artifacts --exclude=./.arena-tmp -cf - . | tar -C "$DST" -xf -
echo "TREE_COPY_EXIT=${PIPESTATUS[0]}/$?"
cp -a node_modules "$DST/node_modules"
echo "NM_COPY_EXIT=$?"
echo "--- sizes ---"
du -sh "$DST" "$DST/node_modules"
echo "--- node_modules top-level entries (expect 562) ---"
ls "$DST/node_modules" | wc -l
echo "--- sha256 of mutation targets in the copy ---"
cd "$DST" || exit 99
sha256sum src/lib/governance/emergency-state.ts src/lib/governance/emergency.ts src/lib/job-queue.ts src/lib/ai-router/router.ts src/lib/api-gateway.ts src/lib/platform/principal.ts src/lib/self-healing/index.ts
echo "SHA_EXIT=$?"
echo "=== pass2 copy finished $(date -u +%FT%TZ) ==="
