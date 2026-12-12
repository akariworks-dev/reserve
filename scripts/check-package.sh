#!/usr/bin/env bash
# Run after pnpm build. Resolve the packed module as a consumer would.
set -euo pipefail
work=$(mktemp -d "$PWD/node_modules/reserve-check.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
pnpm pack --pack-destination "$work" > "$work/pack.log"
package="$work/node_modules/payload-reserve"
mkdir -p "$package"
tar -xzf "$work"/*.tgz -C "$package" --strip-components=1
cd "$work"
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { payloadReserve } from 'payload-reserve'
import { createReserveApi } from 'payload-reserve/api'

const root = './node_modules/payload-reserve/'
const pkg = JSON.parse(readFileSync(root + 'package.json', 'utf8'))
assert.equal(typeof payloadReserve, 'function')
assert.equal(typeof createReserveApi().book, 'function')
assert.deepEqual(Object.keys(pkg.exports).sort(), ['.', './api'])
for (const entry of Object.values(pkg.exports)) {
  for (const path of Object.values(entry)) assert.ok(existsSync(root + path), path)
}
for (const path of readdirSync(root + 'dist', { recursive: true })) {
  assert.doesNotMatch(path, /^(components|exports)(\/|$)|\.(css|tsx|jsx)$/)
}
for (const path of ['client', 'rsc']) {
  await assert.rejects(import('payload-reserve/' + path), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
}
JS
