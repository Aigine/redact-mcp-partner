#!/bin/bash
# Runs the partner server's end-to-end test against a mock backend on this machine.
# Usage: bash test-local.sh   (from any folder)
# The test runs on a copy in a temporary folder with freshly installed dependencies,
# so a synced folder (OneDrive, iCloud, Dropbox) cannot slow down or block it.
# Results are shown live and saved to test-results.txt next to this script.
set -o pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Node.js is missing. Install Node.js 20 or later (https://nodejs.org) and run again."
  exit 1
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/redact-partner-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

echo "Copying the source to $WORK ..."
COPYFILE_DISABLE=1 tar -C "$DIR" -cf - \
  --exclude=./node_modules --exclude=./.git --exclude=./.env --exclude=./tenants.json \
  --exclude=./usage-data --exclude=./test-results.txt . | tar -C "$WORK" -xf - || { echo "Copy failed."; exit 1; }

echo "Installing dependencies in the temporary folder ..."
if [ -f "$WORK/package-lock.json" ]; then NPM_CMD="ci"; else NPM_CMD="install"; fi
(cd "$WORK" && npm "$NPM_CMD" --no-audit --no-fund --loglevel=error) || { echo "npm $NPM_CMD failed."; exit 1; }

echo "Running tests ($(node -v))..."
(cd "$WORK" && node test/run-tests.mjs 2>&1 | tee "$WORK/test-results.txt")
STATUS=$?

if cp "$WORK/test-results.txt" "$DIR/test-results.txt" 2>/dev/null; then
  echo ""
  echo "Saved to $DIR/test-results.txt"
else
  echo ""
  echo "Could not write $DIR/test-results.txt (synced folder busy)."
fi
exit $STATUS
