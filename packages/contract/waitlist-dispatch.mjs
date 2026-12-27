// Four independent Node workers. Only fixture setup and verification use
// the parent pool. hrtime is shared by processes on this one host.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { Pool } from 'pg'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { matchDispatcher, slotKey } from '../examples/waitlist/dispatch.ts'
import { catalog, clock, stage } from './fixtures.ts'
import { localDatabase, send, warmPool } from './pg-benchmark.mjs'

const workers = 4, clients = 16, connections = 2
const reserve = { clock, settings: { holdMs: 300000 } }
const options = { connectionString: localDatabase(), idleTimeoutMillis: 0,
  statement_timeout: 15000, connectionTimeoutMillis: 15000 }
const time = () => Number(process.hrtime.bigint()) / 1e6
const start = minutes => new Date(Date.parse(stage.startTime) + minutes * 60000).toISOString()
const room = i => 'room-' + String(i % clients).padStart(2, '0')

function commands(hot) {
  return Array.from({ length: clients }, (_, i) => {
    const minutes = Math.max(0, i - hot + 1) * 30
    return { key: 'match-' + i, window: {
      serviceId: 'other', resourceSets: [[stage.resource, room(i)], [stage.resource, room(i + 1)]],
      from: start(minutes), to: start(minutes + 1),
    } }
  })
}

async function run(raw, { mode, scope, jobs, started }) {
  const checkout = [], transactions = [], attempts = []
  const pool = { async connect() {
    const before = time()
    const client = await raw.connect()
    checkout.push(time() - before)
    return client
  } }
  const worker = createWaitlist({ pool, scope, reserve, onTransaction: ({ status }) => transactions.push(status) })
  if (mode.startsWith('poll')) {
    const page = await worker.poll({ diagnostics: true })
    const elapsed = time() - started
    assert.deepEqual(page.errors, [])
    assert.deepEqual(page.expired, [])
    assert.equal(page.after, null)
    assert.equal(checkout.length, page.diagnostics.length + 2)
    return { checkout, transactions, elapsed, outcomes: page.diagnostics.map(d => d.outcome), offers: page.offers }
  }
  const arrived = time()
  const offers = []
  const measured = { async match(command) {
    const admitted = time()
    const offer = await worker.match(command)
    attempts.push({ key: command.key, queue: admitted - arrived, elapsed: time() - started, offer: !!offer })
    if (offer) offers.push(offer)
    return offer
  } }
  const dispatch = matchDispatcher(scope, measured, { concurrency: connections, maxOutstanding: clients })
  await Promise.all(jobs.map(command => mode === 'direct' ? measured.match(command)
    : dispatch(command, mode === 'bounded' ? undefined : stage.resource)))
  assert.equal(checkout.length, jobs.length)
  return { checkout, transactions, attempts, elapsed: time() - started, offers }
}

async function child() {
  let statements = 0
  const pool = new Pool({ ...options, max: connections })
  pool.on('connect', client => {
    const query = client.query
    client.query = function (...args) {
      statements++
      return query.apply(this, args)
    }
  })
  process.on('disconnect', () => pool.end())
  process.on('message', async task => {
    try {
      if (task.warm) {
        await warmPool(pool, connections, 'SELECT 1')
        process.send({ results: process.pid })
        return
      }
      statements = 0
      const results = await run(pool, task)
      assert.equal(pool.idleCount, connections)
      assert.equal(results.transactions.length, results.checkout.length)
      assert(results.transactions.every(status => status === 'committed' || status === 'rolled_back'))
      process.send({ results: { ...results, statements } })
    } catch (error) {
      process.send({ error: error.stack })
    }
  })
}

async function seed(db, scope, inputs) {
  const fixture = catalog(1)
  fixture.services.find(service => service.id === 'other').duration = 30
  for (let i = 0; i < clients; i++) fixture.resources.push({
    id: room(i), quantity: 1, capacityMode: 'per-reservation', scheduleMode: 'capacity-only', schedules: [],
  })
  await createAdmin(createPostgresStorage(db, { scope })).catalog.apply(fixture)
  const worker = createWaitlist({ scope, pool: db, reserve })
  return Promise.all(inputs.map(({ window }, i) => worker.forOwner('guest-' + i).join({ window, key: 'join' })))
}

async function verify(db, scope, entries, offers) {
  const expected = new Set(entries.map(entry => entry.window.from))
  assert.equal(offers.length, expected.size)
  const byEntry = new Map(offers.map(offer => [offer.entryId, offer]))
  const allocations = []
  for (const { entryId, window } of entries) {
    const offer = byEntry.get(entryId)
    if (!offer) continue
    assert(expected.delete(window.from))
    const [step] = offer.plan.steps
    assert.equal(step.startTime, window.from)
    assert(window.resourceSets.some(team => team.join('\0') === step.resourceIds.join('\0')))
    for (const resource of step.resourceIds) allocations.push([resource, Date.parse(window.from)])
  }
  assert.equal(expected.size, 0)
  const rows = async sql => (await db.query(sql, [scope])).rows
  const states = await rows(`SELECT state, hold, c.body FROM reserve_waitlist.entries e
    LEFT JOIN reserve_core.claims c ON c.scope=e.scope AND c.ref=e.hold->>'id' WHERE e.scope=$1`)
  assert.equal(states.length, clients)
  const original = new Map(entries.map(entry => [entry.entryId, entry]))
  for (const { state, hold, body } of states) {
    const offer = byEntry.get(state.entryId)
    assert.deepEqual(state, offer ?? original.get(state.entryId))
    if (!offer) assert.equal(hold, null)
    else {
      assert.equal(body.status, 'held')
      assert.deepEqual(body.plan, offer.plan)
      assert.equal(body.expiresAt, offer.expiresAt)
    }
  }
  const actual = await rows('SELECT resource, low, high, units FROM reserve_core.allocations WHERE scope=$1')
  assert(actual.every(a => Number(a.high) - Number(a.low) === 1800000 && Number(a.units) === 1))
  assert.deepEqual(actual.map(a => [a.resource, Number(a.low)]).sort(), allocations.sort())
  const [counts] = await rows(`SELECT
    (SELECT count(*)::int FROM reserve_core.claims WHERE scope=$1) AS claims,
    (SELECT count(*)::int FROM reserve_waitlist.outbox WHERE scope=$1 AND status='offered') AS events`)
  assert.deepEqual(counts, { claims: offers.length, events: offers.length })
}

async function burst(db, children, round, mode, hot) {
  const scope = randomUUID()
  const inputs = commands(hot)
  const entries = await seed(db, scope, inputs)
  const active = mode === 'poll-one' ? children.slice(0, 1) : children
  const batches = active.map(() => [])
  const started = time()
  if (!mode.startsWith('poll')) inputs.forEach((command, i) => {
    const target = mode === 'routed'
      ? createHash('sha256').update(slotKey(scope, command, stage.resource)).digest().readUInt32BE() % workers
      : i % workers
    batches[target].push(command)
  })
  const results = await Promise.all(active.map((process, i) =>
    send(process, { started, mode, scope, jobs: batches[i] })))
  const elapsed = time() - started
  await verify(db, scope, entries, results.flatMap(r => r.offers))
  if (round >= 0) console.log(JSON.stringify({ round, mode, hot, elapsed,
    results: results.map(({ offers, ...measurements }) => ({ ...measurements, offered: offers.length })) }))
}

async function main() {
  const rounds = Number(process.argv[2] ?? 12)
  assert(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 100 && process.argv.length <= 3)
  const db = new Pool({ ...options, max: 4 })
  const children = []
  try {
    await installPostgres(db)
    await installWaitlist(db)
    for (let i = 0; i < workers; i++) children.push(fork(new URL(import.meta.url), []))
    const pids = await Promise.all(children.map(process => send(process, { warm: true })))
    assert.equal(new Set(pids).size, workers)
    const modes = ['direct', 'bounded', 'local', 'routed', 'poll-one', 'poll-four']
    for (let round = -2; round < rounds; round++) {
      for (let i = 0; i < modes.length; i++) {
        const mode = modes[(i + round + modes.length) % modes.length]
        for (const hot of (round % 2 ? [1, 8, 16] : [16, 8, 1]))
          await burst(db, children, round, mode, hot)
      }
    }
  } finally {
    await Promise.all(children.map(async child => {
      if (!child.connected) return
      const done = once(child, 'exit')
      child.disconnect()
      await done
    }))
    await db.end()
  }
}

if (process.send) await child()
else await main()
