import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import type { Catalog, Claim, OwnerActivity, Storage } from '@akariworks/reserve/storage'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { catalog, clock, historical } from './fixtures.ts'
import { availabilityLoad } from './availability-load.ts'
import { pg, start } from './payload.ts'

assert(pg, 'Set RESERVE_TEST_PG to a fresh disposable local reserve_contract database')
const target = new URL(pg)
assert(['postgres:', 'postgresql:'].includes(target.protocol))
assert.equal(target.search, '')
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')

const { values: { baseline, load } } = parseArgs({
  options: { baseline: { type: 'string' }, load: { type: 'boolean' } },
})
const previous = baseline ? await import(pathToFileURL(resolve(baseline)).href) : undefined
if (previous) assert.equal(typeof previous.createPayloadStorage, 'function')

const payload = await start()
const pool = new Pool({ connectionString: pg })
const payloadPool = (payload.db as typeof payload.db & { pool: Pool }).pool
const scope = randomUUID()
const native = createPostgresStorage(pool, { scope })
const indexed = createPayloadStorage(payload, { scope, layout: 'indexed' })
const seed = catalog(100)
seed.services = Array.from({ length: 16 }, (_, i) => ({ ...seed.services[0], id: i ? 'visit' + i : 'visit' }))

function identity(...keys: string[]) {
  return createHash('sha256').update(JSON.stringify(keys)).digest('hex')
}

// Isolate read costs. These synthetic rows are not bookings for checkout.
async function fixtures() {
  await installPostgres(pool)
  for (const storage of [native, indexed]) {
    const reserve = createReserve({ clock, storage: () => storage })
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(structuredClone(seed))
  }
  const claims = Array.from({ length: 2000 }, (_, i) => {
    const id = 'claim' + i
    const actor = i === 0 ? 'one' : i <= 100 ? 'many' : 'other' + i
    return { ref: id, identity: identity(scope, id), owner: identity(actor),
      body: { ...historical(id), actor, status: 'confirmed', expiresAt: null, revision: 1 } satisfies Claim }
  })
  const { blockedStart, blockedEnd } = claims[0].body.lines[0]
  await pool.query(`INSERT INTO reserve_claims(scope,ref,identity,owner_ref,body,low,high,created_at,updated_at)
    SELECT $1,ref,identity,owner,body,$2,$3,now(),now()
    FROM jsonb_to_recordset($4) AS r(ref text,identity text,owner text,body jsonb)`,
    [scope, blockedStart, blockedEnd, JSON.stringify(claims)])
  await pool.query(`INSERT INTO reserve_core.claims(scope,ref,revision,body)
    SELECT scope,ref,1,body FROM reserve_claims WHERE scope=$1`, [scope])
  await pool.query(`INSERT INTO reserve_core.allocations(scope,claim,resource,low,high,units)
    SELECT scope,ref,line->>'resource',low,high,1 FROM reserve_claims,
    LATERAL jsonb_array_elements(body->'lines') line WHERE scope=$1`, [scope])
  await pool.query(`ANALYZE reserve_claims, reserve_resources, reserve_services,
    reserve_core.catalog, reserve_core.claims, reserve_core.allocations`)
}

type Read = () => Promise<unknown>
async function compare(name: string, reads: Record<string, Read>, expected: unknown) {
  const jobs = Object.entries(reads).map(([adapter, run]) => ({ adapter, run, times: new Array<number>() }))
  for (let round = -5; round < 40; round++) {
    for (const job of jobs.reverse()) {
      const start = performance.now()
      const value = await job.run()
      if (round >= 0) job.times.push(performance.now() - start)
      assert.deepEqual(value, expected)
    }
  }
  for (const { adapter, times } of jobs) {
    times.sort((a, b) => a - b)
    const q = (p: number) => +times[Math.ceil(p * times.length) - 1].toFixed(3)
    console.log(JSON.stringify({ name, adapter, p50: q(.5), p95: q(.95) }))
  }
}

// SQL control for the default schema only. No hooks, custom collections or writes.
async function projectedCatalog<K extends keyof Catalog>(kind: K, ids: string[]) {
  const { rows } = await payloadPool.query<{ ref: string; layout: string; body: Catalog[K][number] }>(
    `SELECT ref, layout, body FROM reserve_${kind} WHERE scope=$1 AND ref=ANY($2)`, [scope, ids])
  return new Map(rows.map(row => {
    assert.equal(row.layout, 'indexed')
    return [row.ref, row.body]
  }))
}

const projected: Storage = {
  ...indexed,
  services: ids => projectedCatalog('services', ids),
  resources: ids => projectedCatalog('resources', ids),
  async ownerClaims(actor, now) {
    const { rows } = await payloadPool.query<{ body: Claim }>(`SELECT body FROM reserve_claims
      WHERE scope=$1 AND high>$2 AND (owner_ref=$3 OR owner_ref IS NULL) AND body->>'actor'=$4`,
      [scope, now, identity(actor), actor])
    return rows.map(row => row.body)
  },
  async claim(id) {
    const { rows } = await payloadPool.query<{ body: Claim }>(
      'SELECT body FROM reserve_claims WHERE scope=$1 AND identity=$2', [scope, identity(scope, id)])
    return rows[0]?.body
  },
}

const control: Storage = previous
  ? previous.createPayloadStorage(payload, { scope, layout: 'indexed' })
  : projected
const label = previous ? 'baseline' : 'projected'

async function catalogRead(kind: 'resources' | 'services', count: number) {
  const ids = seed[kind].slice(0, count).map(r => r.id)
  const expected = await native[kind](ids)
  assert.equal(expected.size, count)
  await compare(kind + '/' + count, {
    native: () => native[kind](ids),
    payload: () => indexed[kind](ids),
    [label]: () => control[kind](ids),
  }, expected)
}

async function ownerRead(actor: string, count: number, legacy = false) {
  const ordered = <T extends OwnerActivity>(rows: T[]) => rows.sort((a, b) => a.id.localeCompare(b.id))
  const expected = ordered(await native.ownerClaims(actor, clock()))
  assert.equal(expected.length, count)
  await compare('owner/' + actor + (legacy ? '/legacy' : ''), {
    native: () => native.ownerClaims(actor, clock()).then(ordered),
    payload: () => indexed.ownerClaims(actor, clock()).then(ordered),
    [label]: () => control.ownerClaims(actor, clock()).then(ordered),
  }, expected)
  const nativeActivity = native.ownerActivity?.bind(native)
  const payloadActivity = indexed.ownerActivity?.bind(indexed)
  assert(nativeActivity && payloadActivity)
  await compare('quota/' + actor + (legacy ? '/legacy' : ''), {
    native: () => nativeActivity(actor, clock()).then(ordered),
    payload: () => payloadActivity(actor, clock()).then(ordered),
  }, expected.map(({ id, status, expiresAt, lines }) => ({
    id, status, expiresAt, lines: lines.map(({ endTime }) => ({ endTime })),
  })))
}

try {
  await fixtures()
  for (const n of [1, 16]) await catalogRead('services', n)
  for (const n of [3, 100]) await catalogRead('resources', n)
  const id = 'claim0'
  await compare('claim', {
    native: () => native.claim(id),
    payload: () => indexed.claim(id),
    [label]: () => control.claim(id),
  }, await native.claim(id))
  await ownerRead('one', 1)
  await ownerRead('many', 100)
  if (load) {
    await availabilityLoad(scope, [
      { name: 'native', storage: native, pool },
      { name: 'payload', storage: indexed, pool: payloadPool },
      { name: label, storage: control, pool: payloadPool },
    ])
  }
  await pool.query('UPDATE reserve_claims SET owner_ref=NULL WHERE scope=$1', [scope])
  await pool.query('ANALYZE reserve_claims')
  await ownerRead('one', 1, true)
} finally {
  await pool.end()
  await payload.destroy()
}
