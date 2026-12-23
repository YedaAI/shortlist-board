#!/usr/bin/env sh
# The gate: types, boundaries, lint, then tests with coverage (98% on src/ and api/).
set -eu
npx --no-install tsc --noEmit
npx --no-install depcruise src api evals --config .dependency-cruiser.cjs
npx --no-install eslint .
npx --no-install vitest run --coverage
sh scripts/check-node-esm.sh
