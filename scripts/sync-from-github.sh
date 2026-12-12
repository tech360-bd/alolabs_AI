#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${1:-$HOME/alolabs-projects/alolabs_AI}"
BRANCH="${2:-main}"

cd "$REPO_DIR"
echo "[1/4] Fetching latest changes from origin..."
git fetch origin

echo "[2/4] Checking out $BRANCH and pulling latest commits..."
git checkout "$BRANCH"
git pull --ff-only origin "$BRANCH"

echo "[3/4] Regenerating Prisma MySQL client..."
npx prisma generate --schema=prisma/schema.mysql.prisma

echo "[4/4] Done. Restart your app process (e.g. pm2 reload) if needed."
