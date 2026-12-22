import assert from 'node:assert/strict'
import test from 'node:test'
import { ReservationError } from '@akariworks/reserve-contracts'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
import { exerciseOperations } from '../../contract/operation-scenario.js'
import * as host from '@akariworks/reserve'
import { measureTransaction } from './integrations.ts'

const context = { scope: 'clinic', principal: 'customer', timezone: 'UTC' }

test('the narrow host entry keeps all 13 operations and the same errors', async () => {
  assert.deepEqual(Object.keys(host), ['ConfigurationError', 'ReservationError', 'createReserve'])
  assert.equal(host.ReservationError, ReservationError)
  const store = memoryStorage(catalog())
  const reserve = host.createReserve({ storage: () => store, clock })
  const api = reserve.forRequest(context)
  const seen = new Set()
  await exerciseOperations(async (name, input, action) => {
    seen.add(name)
    const [group, method] = name.split('.')
    const result = await api[group][method](input)
    if (action) assert.deepEqual(await api[group][method](input), result)
    return result
  })
  assert.equal(seen.size, 13)
  assert.equal('forAdmin' in api, false)
  assert.throws(() => reserve.forAdmin({ scope: 'clinic' }), { code: 'forbidden' })
  assert.throws(() => reserve.forRequest({ ...context, owner: 'other' }), { code: 'forbidden' })
  assert.equal('inspectOutbox' in reserve, false)
  assert.equal(typeof reserve.outbox.inspectOutbox, 'function')
  assert.throws(() => reserve.inTransaction({ storage: () => store }).forRequest(context), { code: 'joined_storage_required' })
})

const url = process.env.RESERVE_TEST_PG
async function database(t) {
  const target = new URL(url)
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.pathname, '/reserve_contract')
  assert.equal(target.search, '')
  const { Pool } = await import('pg')
  const { installPostgres, withPostgresTransaction, createPostgresStorage } = await import('@akariworks/reserve-postgres')
  const pool = new Pool({ connectionString: url })
  t.after(() => pool.end())
  await installPostgres(pool)
  return { pool, withPostgresTransaction, createPostgresStorage }
}

test('a first booking infers plugin, request and receipt types', { skip: !url }, async t => {
  const { pool, createPostgresStorage } = await database(t)
  const { firstBooking } = await import('./first-booking.ts')
  const scope = crypto.randomUUID()
  const reserve = host.createReserve({ storage: scope => createPostgresStorage(pool, { scope }), clock })
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const book = firstBooking(pool, clock)
  const receipt = await book(scope, 'customer', 'first', stage.startTime)
  assert.equal(receipt.expiresAt, clock() + 120000)
  assert.deepEqual(await book(scope, 'customer', 'first', stage.startTime), receipt)
})

test('joined writes roll back, retry and replay without dispatching from the transaction', { skip: !url }, async t => {
  const { pool, withPostgresTransaction, createPostgresStorage } = await database(t)
  const ctx = { ...context, scope: crypto.randomUUID() }
  const operations = []
  const samples = []
  const transact = work => measureTransaction(() => withPostgresTransaction(pool, work), sample => {
    samples.push(sample)
    throw Error('exporter unavailable')
  })
  const reserve = host.createReserve({
    observe: event => operations.push(event),
    storage: scope => createPostgresStorage(pool, { scope }), clock, settings: { pendingMs: 120000 },
  })
  await reserve.forAdmin({ scope: ctx.scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const input = { plan: visits([stage]), key: 'checkout' }
  let aborted
  await assert.rejects(transact(async tx => {
    const joined = reserve.inTransaction(tx)
    assert.deepEqual(Object.keys(joined), ['forRequest'])
    aborted = await joined.forRequest(ctx).bookings.create(input)
    throw Error('host rollback')
  }), /host rollback/)
  assert.equal(operations.at(-1).joined, true)
  assert.equal(operations.at(-1).outcome, 'success')
  assert.equal(samples[0].outcome, 'rejected')
  const independent = reserve.forRequest(ctx)
  await assert.rejects(independent.bookings.get({ id: aborted.id }), { code: 'not_found' })
  const booked = await transact(tx =>
    reserve.inTransaction(tx).forRequest(ctx).bookings.create(input))
  assert.deepEqual(samples.map(row => row.outcome), ['rejected', 'resolved'])
  assert.ok(samples.every(row => row.durationMs >= 0))
  assert.notEqual(booked.id, aborted.id)
  assert.equal(booked.expiresAt, clock() + 120000)
  assert.deepEqual(await independent.bookings.create(input), booked)
})

test('waitlist and host see the same booking before commit and on replay', { skip: !url }, async t => {
  const { pool, createPostgresStorage } = await database(t)
  const { installWaitlist, createWaitlist } = await import('@akariworks/reserve-waitlist')
  const { createCheckout } = await import('./consumer.ts')
  const scope = crypto.randomUUID()
  const ctx = { scope, principal: 'customer' }
  const settings = { clock, settings: { holdMs: 300000, pendingMs: 120000 } }
  const options = { ...settings, storage: scope => createPostgresStorage(pool, { scope }) }
  await installWaitlist(pool)
  const reserve = host.createReserve(options)
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const queue = createWaitlist({ pool, scope, reserve: settings })
  const plan = visits([stage])
  await queue.forOwner(ctx.principal).join({ plan, key: 'join' })
  const { entryId, revision } = await queue.match({ plan, key: 'match' })
  const offer = { entryId, revision, key: 'accept' }
  const checkout = createCheckout(pool, options)
  const result = await checkout(ctx, offer)
  assert.equal(result.expiresAt, clock() + 120000)
  assert.deepEqual(await reserve.forRequest(ctx).bookings.get({ id: result.id }), result)
  assert.deepEqual(await checkout(ctx, offer), result)
})
