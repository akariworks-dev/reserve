import { localRequest } from '../payload/request.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { waitForLock } from './postgres-lock.ts'
import { initTransaction, commitTransaction, killTransaction } from 'payload'
import { sql } from '@payloadcms/db-postgres/drizzle'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog, clock, stage, visits } from './fixtures.ts'

// A host collection, deliberately separate from Reserve allocations.
export const localBlocks = {
  slug: 'local-blocks',
  fields: [{ name: 'scope', type: 'text', required: true }, { name: 'interval', type: 'json', required: true }],
}

export async function readLocalBlocks(payload, { scope, req, resourceIds, from, to }) {
  const { docs } = await payload.find({ collection: localBlocks.slug, req, overrideAccess: true,
    where: { scope: { equals: scope } }, pagination: false, limit: 0 })
  return docs.map(doc => doc.interval).filter(row => resourceIds.includes(row.resource) &&
    row.blockedStart < to && row.blockedEnd > from)
}

async function blockRace(payload, layout, blockFirst) {
  const scope = randomUUID()
  const blockedEnd = Date.parse(stage.startTime)
  // Only the service buffer overlaps this block.
  const block = { resource: stage.resource, blockedStart: blockedEnd - 300000, blockedEnd, units: 1 }
  const readLocalOccupancy = input => readLocalBlocks(payload, input)
  const store = req => createPayloadStorage(payload, { scope, layout, req, readLocalOccupancy })
  const data = catalog(1)
  data.services[0].bufferTimeBefore = 10
  await store().seed(data)
  const reserve = req => createReservationEngine({ storage: store(req), actor: 'owner', clock })
    .holds.create({ key: 'hold', plan: visits([stage]) })
  const close = req => store(req).transaction(async tx => {
    const ids = [block.resource]
    await tx.lock(ids, [])
    if ((await tx.busy(ids, block.blockedStart, block.blockedEnd, clock())).length)
      throw Error('host conflict')
    await payload.create({ collection: localBlocks.slug, req, overrideAccess: true, data: { scope, interval: block } })
  })
  const a = await localRequest(payload)
  const b = await localRequest(payload)
  let pending
  try {
    const pid = async req => {
      assert.ok(await initTransaction(req))
      const db = payload.db.sessions[await req.transactionID].db
      await db.execute(sql`SET LOCAL lock_timeout='8s'`)
      return (await db.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid
    }
    const blocker = await pid(a)
    const waiter = await pid(b)
    await (blockFirst ? close : reserve)(a)
    pending = (blockFirst ? reserve : close)(b)
    pending.catch(() => {})
    await waitForLock(payload.db.pool, pending, { blocker, waiter, operation: 'local block versus hold' })
    await commitTransaction(a)
    await assert.rejects(pending, blockFirst ? { code: 'slot_taken' } : /host conflict/)
  } finally {
    if (a.transactionID != null) await killTransaction(a)
    await pending?.catch(() => {})
    if (b.transactionID != null) await killTransaction(b)
  }
  const count = async collection => (await payload.count({ collection, overrideAccess: true,
    where: { scope: { equals: scope } } })).totalDocs
  assert.equal(await count(localBlocks.slug), blockFirst ? 1 : 0)
  assert.equal(await count('reserve-claims'), blockFirst ? 0 : 1)
}

// Force an overlap before the first receipt read, including writes to disjoint resources.
export async function testCommandLock(t, payload, layout) {
  await t.test(layout + ' a hold waits for a local block and rechecks its buffer', () => blockRace(payload, layout, true))
  await t.test(layout + ' a local block waits for a hold and rechecks its buffer', () => blockRace(payload, layout, false))
  await t.test(layout + ' rejects a stale host snapshot before entering the writer', async () => {
    const req = await localRequest(payload)
    try {
      assert.ok(await initTransaction(req))
      const db = payload.db.sessions[await req.transactionID].db
      await db.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`)
      const store = createPayloadStorage(payload, { scope: randomUUID(), layout, req })
      await assert.rejects(store.transaction(async () => assert.fail('writer entered')), {
        code: 'unsupported_transaction_isolation', status: 503,
      })
      const { rows } = await db.execute(sql`SHOW transaction_isolation`)
      assert.equal(rows[0].transaction_isolation, 'repeatable read')
    } finally {
      await killTransaction(req)
    }
  })
  for (const action of ['confirm', 'convert', 'rollback', 'conflicting intent']) {
    await t.test(layout + ' concurrent ' + action, async () => {
      const scope = randomUUID()
      const store = req => createPayloadStorage(payload, { scope, layout, req })
      const api = req => createReservationEngine({ storage: store(req), actor: 'owner', clock })
      await store().syncCatalog(catalog())
      const create = action === 'conflicting intent'
      const convert = action === 'convert'
      const group = convert ? 'holds' : 'bookings'
      const method = create ? 'create' : convert ? 'convert' : 'confirm'
      const base = { key: 'initial', plan: visits([stage]) }
      const claim = create ? null : await api()[group].create(base)
      const input = {
        key: 'repeat',
        ...(claim && { id: claim.id, revision: claim.revision }),
        ...(convert || create ? { plan: visits([{ ...stage, service: create ? 'other' : 'visit' }]) } : {}),
      }
      const other = create ? { ...input, plan: visits([{ ...stage, service: 'other', resource: 'staff1' }]) } : input
      const a = await localRequest(payload)
      const b = await localRequest(payload)
      let pending
      try {
        assert.ok(await initTransaction(a))
        assert.ok(await initTransaction(b))
        const db = payload.db.sessions[await b.transactionID].db
        await db.execute(sql`SET LOCAL lock_timeout='5s'`)
        const { rows } = await db.execute(sql`SELECT pg_backend_pid() AS pid`)
        const holder = payload.db.sessions[await a.transactionID].db
        const { rows: [blocker] } = await holder.execute(sql`SELECT pg_backend_pid() AS pid`)
        const first = await api(a)[group][method](input)
        pending = api(b)[group][method](other)
        pending.catch(() => {})
        await waitForLock(payload.db.pool, pending, {
          waiter: rows[0].pid, blocker: blocker.pid, operation: action, advisory: true,
        })
        if (action === 'rollback') await killTransaction(a)
        else await commitTransaction(a)
        if (create) {
          await assert.rejects(pending, { code: 'key_reused' })
          await killTransaction(b)
        } else {
          assert.deepEqual(await pending, first)
          await commitTransaction(b)
          await assert.rejects(api()[group][method]({ ...input, key: 'different' }), { code: 'stale_revision' })
        }
        assert.equal((await store().claim(first.id)).revision, first.revision)
        for (const collection of ['reserve-events', 'reserve-commands', 'reserve-claims']) {
          const counts = await payload.count({ collection, overrideAccess: true, where: { scope: { equals: scope } } })
          assert.equal(counts.totalDocs, collection === 'reserve-claims' || create ? 1 : 2)
        }
      } finally {
        if (a.transactionID != null) await killTransaction(a)
        await pending?.catch(() => {})
        if (b.transactionID != null) await killTransaction(b)
      }
    })
  }
}
