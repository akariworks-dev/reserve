import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { catalog, clock, stage, visits } from '../../contract/fixtures.js'

const connectionString = process.env.RESERVE_TEST_PG
const url = new URL(connectionString)
assert(['postgres:', 'postgresql:'].includes(url.protocol))
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.pathname, '/reserve_contract')
assert.equal(url.search, '')
const pools = Array.from({ length: 4 }, () => new Pool({ connectionString, max: 1 }))
const db = pools[0]
const names = Array.from({ length: 8 }, (_, i) => 'target-' + i)
const layouts = {
  shared: pools.map(() => names),
  split: pools.map((_, i) => names.filter((_, n) => n % 4 === i)),
  hybrid: [[names[0]], [names[0]], names.slice(1, 5), names.slice(5)],
}

async function fixture(count) {
  const scope = randomUUID()
  let now = clock()
  const options = i => ({
    storage: scope => createPostgresStorage(pools[i], { scope }),
    clock: () => now,
  })
  const writer = createReserve({ ...options(0), outbox: names })
  await writer.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const { bookings } = writer.forRequest({ scope, principal: 'customer' })
  for (let i = 0; i < count; i++) {
    const { id } = await bookings.create({ key: 'create-' + i, plan: visits([stage]) })
    await bookings.cancel({ id, revision: 1, key: 'cancel-' + i })
  }
  function worker(i, group, deliver, leaseMs = 30000) {
    const consumers = group.map(name => ({
      name, deliver: (event, ctx) => deliver(name, event, ctx.deliveryId),
    }))
    return createReserve({ ...options(i), delivery: { leaseMs }, plugins: [{ name: 'probe', consumers }] })
  }
  return { scope, worker, advance: ms => { now += ms } }
}

async function measure(layout) {
  const count = 16
  const { scope, worker } = await fixture(count)
  const revisions = new Map()
  const fast = []
  let skipped = 0
  const workers = layouts[layout].map((group, i) => worker(i, group, async (name, event) => {
    if (name === names[0]) await delay(25)
    else fast.push(performance.now() - start)
    const key = name + '/' + event.id
    assert.equal(event.revision, (revisions.get(key) ?? 0) + 1)
    revisions.set(key, event.revision)
  }))
  const start = performance.now()
  const results = await Promise.allSettled(workers.map(async client => {
    let total = 0
    for (;;) {
      const result = await client.outbox.drainOutbox({ scope, limit: 16 })
      assert.deepEqual(result.failures, [])
      skipped += result.skipped
      total += result.delivered
      if (!result.delivered && !result.skipped) return total
    }
  }))
  const elapsedMs = Math.round(performance.now() - start)
  const distribution = results.map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
  assert.equal(distribution.reduce((a, b) => a + b), count * names.length * 2)
  assert.equal(revisions.size, count * names.length)
  assert([...revisions.values()].every(n => n === 2))
  assert.equal(fast.length, count * (names.length - 1) * 2)
  if (layout === 'split') assert.equal(skipped, 0)
  const fastP95Ms = Math.round(fast[Math.ceil(fast.length * 0.95) - 1])
  console.log(JSON.stringify({ layout, elapsedMs, fastP95Ms, skipped, distribution }))
}

async function recovery() {
  const { scope, worker, advance } = await fixture(1)
  const [missing, ...others] = names
  const attempts = []
  const accepted = new Set()
  const revisions = []
  function receive(name, event, key) {
    if (name !== missing) return
    attempts.push(key)
    if (accepted.has(key)) return
    accepted.add(key)
    revisions.push(event.revision)
  }
  const peers = worker(0, others, receive)
  const replacement = worker(1, [missing], receive, 100)
  const inspect = () => peers.outbox.inspectOutbox({ scope, consumer: missing })
  async function poll(client, delivered) {
    assert.deepEqual(await client.outbox.drainOutbox({ scope }), { delivered, skipped: 0, failures: [] })
  }
  await poll(peers, 7)
  await poll(peers, 7)
  await poll(peers, 0)
  advance(500)
  const stranded = await inspect()
  assert.equal(stranded.pending, 2)
  assert.equal(stranded.blocked, 1)
  assert.equal(stranded.due, 1)
  assert.equal(stranded.oldestDueMs, 500)
  const { rows: [retained] } = await db.query(`
    SELECT count(*) FILTER (WHERE body->>'status'='delivered')::int AS acks,
      count(DISTINCT body->'job'->>'eventId')::int AS pinned,
      sum(pg_column_size(key)+pg_column_size(body)) FILTER (WHERE body->>'status'='delivered')::int AS ack_bytes
    FROM reserve_core.deliveries WHERE scope=$1`, [scope])
  assert.equal(retained.acks, 14)
  assert.equal(retained.pinned, 2)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const stale = worker(2, [missing], (...args) => {
    receive(...args)
    started.resolve()
    return release.promise
  }, 100).outbox.drainOutbox({ scope })
  try {
    await Promise.race([started.promise, stale.then(() => assert.fail('missing lease'))])
    advance(99)
    await poll(replacement, 0)
    const waiting = await inspect()
    assert.equal(waiting.leased, 1)
    assert.equal(waiting.blocked, 1)
    advance(1)
    await poll(replacement, 1)
    await poll(replacement, 1)
  } finally {
    release.resolve()
    const result = await stale
    assert.deepEqual(result.failures.map(f => f.error.code), ['delivery_lease_lost'])
  }
  assert.equal((await inspect()).pending, 0)
  const { rows } = await db.query('SELECT body FROM reserve_core.events WHERE scope=$1', [scope])
  assert.equal(rows.length, 2)
  for (const { body } of rows) await replacement.outbox.dispatch({ scope, event: body })
  assert.equal(attempts.length, 3)
  assert.equal(attempts[0], attempts[1])
  assert.deepEqual(revisions, [1, 2])
  console.log(JSON.stringify({ stranded, retained, attempts: attempts.length, revisions }))
}

try {
  await installPostgres(db)
  await Promise.all(pools.map(p => p.query('SELECT 1')))
  console.log(process.version, (await db.query('SHOW server_version')).rows[0].server_version)
  await recovery()
  const order = Object.keys(layouts)
  for (let i = 0; i < order.length; i++) {
    for (const layout of order) await measure(layout)
    order.push(order.shift())
  }
} finally {
  await Promise.all(pools.map(p => p.end()))
}
