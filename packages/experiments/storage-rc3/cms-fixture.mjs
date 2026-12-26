import { start, pg } from '../../contract/payload.ts'
import { configureSeries } from '../../contract/payload-series.js'
import { configureWaitlist } from '../../contract/payload-waitlist.js'
import { createPayloadStorage, reservationCollections } from '@akariworks/reserve-payload'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createReserve } from '@akariworks/reserve'
import { catalog, clock } from '../../contract/fixtures.ts'
assert.equal(pg, 'postgres://postgres:local@127.0.0.1:25432/reserve_contract')
assert(!process.env.RESERVE_CMS_TRIAL, 'The benchmark must retain an unmodified RC3 control')
export const immutable = ['commands', 'events', 'allocations']
export async function setup() {
  const controls = ['plain', 'retain'].flatMap((collectionPrefix) =>
    reservationCollections({ collectionPrefix }).map((c) => {
      if (collectionPrefix === 'plain') return { ...c, versions: false }
      if (immutable.some((k) => c.slug === collectionPrefix + '-' + k))
        return { ...c, versions: { maxPerDoc: 0 } }
      return c
    }),
  )
  const p = await start([
    ...configureSeries('indexed').collections,
    ...configureWaitlist('indexed').collections,
    ...controls,
  ])
  const config = (k) => p.collections[k].config
  assert.equal(config('reserve-claims').versions.maxPerDoc, 100)
  assert(!config('plain-claims').versions)
  assert.equal(config('retain-claims').versions.maxPerDoc, 100)
  for (const k of immutable) assert.equal(config('retain-' + k).versions.maxPerDoc, 0)
  return p
}
export function prefix(mode) {
  return mode === 'noVersions'
    ? 'plain'
    : mode === 'retain' || mode === 'all'
      ? 'retain'
      : 'reserve'
}
export function storage(p, mode, scope, req) {
  const trial =
    mode === 'all' ? 'both' : ['both', 'batch', 'days'].includes(mode) ? mode : undefined
  const store = createPayloadStorage(p, {
    scope,
    req,
    layout: 'indexed',
    collectionPrefix: prefix(mode),
    trial,
  })
  assert.equal(
    !!store.singleCreate,
    !req && ['days', 'both'].includes(trial),
    'Run with --import ./cms-preload.mjs',
  )
  return store
}
export async function example(p, mode, job, seed = catalog(8)) {
  const scope = randomUUID()
  const rich = job === 'rich' || job === 'fanout'
  const outbox =
    job === 'fanout' ? Array.from({ length: 6 }, (_, i) => 'consumer' + i) : ['mail', 'crm']
  const reserve = createReserve({
    clock,
    storage: (s) => storage(p, mode, s),
    ...(rich ? { outbox, constraints: { maxActivePerOwner: 1000 } } : {}),
  })
  seed.resources.at(-1).quantity = 8
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(seed)
  return {
    scope,
    reserve,
    workers: Array.from({ length: 8 }, (_, i) =>
      reserve.forRequest({ scope, principal: 'p' + i, timezone: 'UTC' }),
    ),
  }
}
