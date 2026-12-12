#!/usr/bin/env bash
# Run after pnpm build. Resolve the packed module as a consumer would.
set -euo pipefail
work=$(mktemp -d "$PWD/node_modules/reserve-check.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
pnpm pack --pack-destination "$work" > "$work/pack.log"
package="$work/node_modules/payload-reserve"
mkdir -p "$package"
tar -xzf "$work"/*.tgz -C "$package" --strip-components=1
cp dev/payload-types.ts "$work/payload-types.ts"
cd "$work"
echo '{"name":"reserve-consumer","private":true,"type":"module"}' >package.json
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { payloadReserve, dispatchReservationEvents } from 'payload-reserve'
import { createReserveApi } from 'payload-reserve/api'

const root = './node_modules/payload-reserve/'
const pkg = JSON.parse(readFileSync(root + 'package.json', 'utf8'))
assert.equal(typeof payloadReserve, 'function')
assert.equal(typeof dispatchReservationEvents, 'function')
assert.equal(typeof createReserveApi().update, 'function')
assert.ok(!pkg.dependencies?.effect && !pkg.peerDependencies?.effect)
assert.ok(!existsSync(root + 'examples/effect-worker'))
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
# The dev harness uses multiple collection configurations. This consumer
# binds one concrete schema to catch incompatible published declarations.
cat >consumer.mts <<'TS'
import type { Config } from './payload-types.js'
import { payloadReserve, dispatchReservationEvents } from 'payload-reserve'
import { createReserveApi, type BookingReceipt } from 'payload-reserve/api'

declare module 'payload' {
  interface GeneratedTypes extends Config {}
}

payloadReserve({
  outbox: {},
  reservationVersioning: 'required',
  slotHolds: {enabled:true, multiStage:true},
  externalBusyPolicy:{failureMode:'reject', maxAgeMs:30000},
  getExternalBusy: async () => ({intervals:[], syncedAt:new Date().toISOString()}),
  bookingCommands: {
    authorize: ({req}) => req.user ? {scope: 'store'} : null,
  },
})

declare const payload: import('payload').Payload
dispatchReservationEvents(payload, {
  deliver: async (event, { signal }) => {
    const id: string = event.eventId
    signal.throwIfAborted()
  },
})
const receipt: Promise<BookingReceipt> = createReserveApi().bookOnce('checkout-test', {
  resource: 'room',
  service: 'service',
  startTime: '2035-02-05T10:00:00Z',
})
TS
../.bin/tsc --noEmit --strict --skipLibCheck --target ES2022 --module NodeNext consumer.mts
