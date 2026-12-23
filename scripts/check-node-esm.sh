#!/usr/bin/env sh
# Vercel's Node runtime runs each compiled file as ESM, without a bundler. This
# compiles the API entry the same way and imports it with plain Node, so a missing
# file extension or a browser-only import fails here, not after a deploy.
set -eu
rm -rf .esm-check
npx --no-install tsc -p tsconfig.node-esm.json
printf '{"type":"module"}\n' > .esm-check/package.json
ln -s ../node_modules .esm-check/node_modules
node --input-type=module -e '
const m = await import("./.esm-check/api/index.js");
for (const k of ["GET", "POST", "PUT", "DELETE"]) if (typeof m[k] !== "function") throw new Error(`no ${k} export`);
const r = await m.GET(new Request("http://x.test/api/config"));
if (r.status !== 503) throw new Error(`expected 503 without DATABASE_URL, got ${r.status}`);
console.log("node ESM import ok");
'
rm -rf .esm-check
