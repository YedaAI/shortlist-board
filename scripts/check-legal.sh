#!/usr/bin/env sh
# Deploy check (vercel.json buildCommand): the privacy note and the demo terms hold
# [OWNER: …] placeholders until the owner signs them off (EXECUTION_PLAN L5).
# The build fails while any placeholder remains, so a draft never goes live.
set -eu
dir="${1:-public}"
if grep -Hn '\[OWNER:' "$dir"/*.html; then
  echo "check-legal: fill every [OWNER: …] placeholder in $dir/*.html before you deploy (EXECUTION_PLAN L5)." >&2
  exit 1
fi
echo "check-legal: no owner placeholders in $dir/*.html"
