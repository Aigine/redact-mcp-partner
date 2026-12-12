#!/bin/bash
# Runs the partner server's end-to-end test against a mock backend on this machine.
# Usage: bash test-local.sh   (from any folder)
# Results are shown live and saved to test-results.txt next to this script.
set -o pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is missing. Install Node.js 20 or later (https://nodejs.org) and run again."
  exit 1
fi

if [ ! -d node_modules/@modelcontextprotocol/sdk ] || [ ! -d node_modules/express ] || [ ! -d node_modules/zod ]; then
  echo "Installing dependencies (one time)..."
  npm install --no-audit --no-fund || exit 1
fi

echo "Running tests ($(node -v))..."
node test/run-tests.mjs 2>&1 | tee test-results.txt
STATUS=$?
echo ""
echo "Saved to $DIR/test-results.txt"
exit $STATUS
