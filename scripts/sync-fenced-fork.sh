#!/usr/bin/env bash
set -euo pipefail

# Sync feat/fenced-threads onto latest upstream/main (pingdotgg/t3code),
# run fencing regression tests, and rebuild.
#
# Usage:
#   ./scripts/sync-fenced-fork.sh          # rebase, test, and build desktop bundle
#   ./scripts/sync-fenced-fork.sh --dmg    # rebase, test, and build macOS arm64 DMG
#   ./scripts/sync-fenced-fork.sh --push   # also force-with-lease push feat/fenced-threads to origin

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BRANCH="feat/fenced-threads"
BUILD_DMG=0
PUSH_ORIGIN=0

for arg in "$@"; do
  case "$arg" in
    --dmg) BUILD_DMG=1 ;;
    --push) PUSH_ORIGIN=1 ;;
    -h|--help)
      sed -n '3,10p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

cd "$REPO_ROOT"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Working tree is dirty. Commit or stash changes before syncing." >&2
  exit 1
fi

echo "==> Fetching upstream (pingdotgg/t3code)..."
git fetch upstream main

echo "==> Checking out $BRANCH..."
git checkout "$BRANCH"

BEFORE_LOCK_SHA="$(git rev-parse HEAD:pnpm-lock.yaml 2>/dev/null || true)"

echo "==> Rebasing $BRANCH onto upstream/main..."
git rebase upstream/main

AFTER_LOCK_SHA="$(git rev-parse HEAD:pnpm-lock.yaml 2>/dev/null || true)"
if [[ "$BEFORE_LOCK_SHA" != "$AFTER_LOCK_SHA" ]]; then
  echo "==> pnpm-lock.yaml changed; running pnpm install..."
  pnpm install
fi

echo "==> Running fencing test suites..."
pnpm exec vp test run \
  apps/server/src/fencing/FencingService.test.ts \
  apps/web/src/state/fencing.test.ts

if [[ "$BUILD_DMG" -eq 1 ]]; then
  echo "==> Building standalone macOS arm64 DMG..."
  pnpm dist:desktop:dmg:arm64
else
  echo "==> Building desktop bundle..."
  pnpm build:desktop
fi

if [[ "$PUSH_ORIGIN" -eq 1 ]]; then
  echo "==> Pushing $BRANCH to origin..."
  git push --force-with-lease -u origin "$BRANCH"
fi

echo "==> Sync complete at $(git rev-parse --short HEAD)."
