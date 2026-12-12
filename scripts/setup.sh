#!/usr/bin/env bash
# Prepare the core in a disposable checkout, without vendor SDKs or user data.
set -euo pipefail
cd "$(dirname "$0")/.."

expected=$(tr -d '[:space:]' < .node-version)
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node')" != "$expected" ]]; then
  echo "Select Node.js $expected from .node-version, then rerun bash scripts/setup.sh." >&2
  exit 1
fi
npm_version=$(npm --version)
if [[ "$npm_version" != 11.* ]]; then
  echo "Expected npm 11; found $npm_version." >&2
  exit 1
fi

echo "Node.js $expected / npm $npm_version"
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE VIRTUAL TABLE probe USING fts5(body)");
  db.close();
'
npm ci --ignore-scripts --no-audit --no-fund
npm run build
