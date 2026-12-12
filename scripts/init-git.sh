#!/bin/bash
# One-time setup: runs the tests and, if they pass, creates the git repository
# with the first release commit and version tag.
# Usage: bash scripts/init-git.sh   (from any folder)
DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DIR" || exit 1

if [ -d .git ]; then
  echo "Already a git repository: $DIR"
  git log --oneline -3
  exit 0
fi

echo "Step 1/2: running tests..."
if ! bash test-local.sh; then
  echo ""
  echo "Tests failed: no repository created. Results: $DIR/test-results.txt"
  exit 1
fi

VERSION=$(node -p "require('./package.json').version")
echo ""
echo "Step 2/2: creating git repository for version $VERSION..."
git init -q -b main
if [ -z "$(git config user.name)" ]; then git config user.name "Aigine AB"; fi
if [ -z "$(git config user.email)" ]; then git config user.email "info@aigine.se"; fi
git add -A
git commit -q -m "Release $VERSION"
git tag -a "v$VERSION" -m "Release $VERSION"
echo "Done:"
git log --oneline -1
git tag
