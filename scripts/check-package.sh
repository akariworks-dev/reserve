#!/usr/bin/env bash
# Run after pnpm build. Resolve the packed module as a consumer would.
set -euo pipefail
artifact=${1:-}
if [[ -n "$artifact" ]]; then artifact=$(realpath -m "$artifact"); fi
work=$(mktemp -d "$PWD/node_modules/reserve-check.XXXXXXXX")
client=$(mktemp -d)
trap 'rm -rf -- "$work" "$client"' EXIT
pnpm pack --pack-destination "$work" > "$work/pack.log"
# An external UI must install and run the SDK without Payload or any framework.
(
  cd "$client"
  echo '{"name":"adapter-consumer","private":true,"type":"module"}' > package.json
  npm install --offline --ignore-scripts --no-audit --no-fund --no-save "$work"/*.tgz
  test ! -e node_modules/payload
  node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { createOfferSource, createReserveApi } from '@wojtowicz-artur/reservation-engine/api'
const api = createReserveApi({ fetch: async () => Response.json({slots:[],reason:'policy_denied'}) })
const source = createOfferSource(api, slot => slot)
await source.load({ date: '2037-01-05', resource: 'studio', service: 'lesson' })
assert.equal(source.getSnapshot().reason, 'policy_denied')
JS
  cat >consumer.mts <<'TS'
import { createOfferSource, createReserveApi } from '@wojtowicz-artur/reservation-engine/api'
const source = createOfferSource(createReserveApi(), slot => ({ start: new Date(slot.start) }))
const state = source.getSnapshot()
if (state.status === 'ready') state.events[0]?.start.getTime()
TS
  "$work/../.bin/tsc" --noEmit --strict --target ES2022 --module NodeNext consumer.mts
)
package="$work/node_modules/@wojtowicz-artur/reservation-engine"
mkdir -p "$package"
tar -xzf "$work"/*.tgz -C "$package" --strip-components=1
cp dev/payload-types.ts "$work/payload-types.ts"
cd "$work"
echo '{"name":"reserve-consumer","private":true,"type":"module"}' >package.json
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { bookingWindow, payloadReserve, dispatchReservationEvents, inspectReservationQueue, createReserveTelemetry } from '@wojtowicz-artur/reservation-engine'
import { createOfferSource, RESERVE_API_VERSION, createReserveApi, planStay, planRental, planSeries } from '@wojtowicz-artur/reservation-engine/api'

const root = './node_modules/@wojtowicz-artur/reservation-engine/'
const pkg = JSON.parse(readFileSync(root + 'package.json', 'utf8'))
assert.equal(pkg.name, '@wojtowicz-artur/reservation-engine')
assert.equal(RESERVE_API_VERSION, 1)
for (const fn of [bookingWindow, createOfferSource, createReserveApi().capabilities, payloadReserve, inspectReservationQueue, createReserveTelemetry, planStay, planRental, planSeries, createReserveApi().holdFirstAvailable]) {
  assert.equal(typeof fn, 'function')
}
assert.equal(typeof dispatchReservationEvents, 'function')
assert.equal(typeof createReserveApi().update, 'function')
assert.ok(!pkg.dependencies?.effect && !pkg.peerDependencies?.effect)
assert.ok(!existsSync(root + 'examples/effect-worker'))
assert.equal(typeof createReserveApi().book, 'function')
for (const name of ['postgres.ts', 'sqlite.ts', 'mongodb.ts', 'README.md']) {
  assert.ok(existsSync(root + 'migrations/' + name), name)
}
assert.deepEqual(Object.keys(pkg.exports).sort(), ['.', './api'])
for (const entry of Object.values(pkg.exports)) {
  for (const path of Object.values(entry)) assert.ok(existsSync(root + path), path)
}
for (const path of readdirSync(root + 'dist', { recursive: true })) {
  assert.doesNotMatch(path, /^(components|exports)(\/|$)|\.(css|tsx|jsx)$/)
}
for (const path of ['client', 'rsc']) {
  await assert.rejects(import('@wojtowicz-artur/reservation-engine/' + path), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
}
JS
# The dev harness uses multiple collection configurations. This consumer
# binds one concrete schema to catch incompatible published declarations.
cat >consumer.mts <<'TS'
import type { Config } from './payload-types.js'
import { bookingWindow, payloadReserve, dispatchReservationEvents, inspectReservationQueue, createReserveTelemetry } from '@wojtowicz-artur/reservation-engine'
import { createOfferSource, RESERVE_API_VERSION, createReserveApi, planSeries, type BookingReceipt } from '@wojtowicz-artur/reservation-engine/api'

declare module 'payload' {
  interface GeneratedTypes extends Config {}
}

const source = createOfferSource(createReserveApi(), slot => ({ start: new Date(slot.start) }))
const state = source.getSnapshot()
if (state.status === 'ready') state.events[0]?.start.getTime()
createReserveApi().capabilities().then(c => {
  const version: typeof RESERVE_API_VERSION = c.apiVersion
})
payloadReserve({
  bookingPolicies: [bookingWindow({ minimumNoticeMinutes: 45 }), {
    code: 'group_size',
    allows: ({ allocations }) => allocations.every(line => line.guestCount <= 6),
  }],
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
inspectReservationQueue(payload).then(({oldestDueMs}) => oldestDueMs.toFixed())
createReserveApi().hold(planSeries({
  resource: 'studio', service: 'class', first: {date:'2030-10-24',time:'09:00'},
  timeZone: 'Europe/Warsaw', count: 4, everyDays: 7, durationMinutes: 45, guestCount: 2,
}))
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
if [[ -n "$artifact" ]]; then
  cp "$work"/*.tgz "$artifact"
fi
