#!/bin/sh
# Installs a packed noop-ui tarball into a copy of this app outside the monorepo, builds it and runs the checks.
# Usage: sh smoke/run.sh <path/to/noop-ui-x.y.z.tgz>
set -e
TARBALL=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
APP=${TMPDIR:-/tmp}/noop-ui-smoke
rm -rf "$APP"
mkdir -p "$APP"
cp -R "$(dirname "$0")"/. "$APP"
rm -f "$APP/run.sh"
cd "$APP"
npm install --no-audit --no-fund
npm install --no-audit --no-fund "$TARBALL"
npx tsc -p .
npx vite build
node check.mjs
