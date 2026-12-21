import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { Pool } from 'pg'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'

// The caller has already checked that this is a disposable local database.
export async function verifyPostgresBoundary(t: TestContext, url: string) {
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 1000 })
  t.after(() => pool.end())

  const receipt = { id: 'one', revision: 1, status: 'pending', expiresAt: null } as const

  await t.test('an unfinished joined write cannot commit half a journal', async () => {
    const scope = randomUUID()
    const saved = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let unfinished: Promise<void> | undefined
    const host = withPostgresTransaction(pool, async ({ storage }) => {
      unfinished = storage(scope).transaction(async tx => {
        await tx.record('owner', 'create', { intent: 'create', receipt })
        saved.resolve()
        await resume.promise
        await tx.enqueue({ ...receipt, principal: 'owner', eventId: 'event', action: 'create', occurredAt: 1 })
      })
      // Model a host that accidentally returns before awaiting its command.
      await Promise.race([saved.promise, unfinished])
    })
    try {
      await assert.rejects(host, { code: 'transaction_lost', status: 503 })
    } finally {
      resume.resolve()
      assert.ok(unfinished)
      await assert.rejects(unfinished, { code: 'transaction_lost' })
    }
    await withPostgresTransaction(pool, ({ storage }) => storage(scope).transaction(async tx => {
      assert.equal(await tx.command('owner', 'create'), undefined)
      assert.equal(await tx.event('event'), undefined)
    }))
  })

  await t.test('returning during bulk delivery append rolls back the event', async () => {
    const store = createPostgresStorage(pool, { scope: randomUUID() })
    const event = { ...receipt, principal: 'owner', eventId: 'event', action: 'create', occurredAt: 1 } as const
    let append: Promise<void> | undefined
    const result = store.transaction(async tx => {
      await tx.enqueue(event)
      assert.ok(tx.appendDeliveries)
      const queues = ['mail', 'crm'].map(consumer => ({ consumer, lockKey: JSON.stringify([consumer, event.id]) }))
      append = tx.appendDeliveries(event.id, queues, () => assert.fail('writer already closed'))
      append.catch(() => {})
    })
    await assert.rejects(result, { code: 'transaction_lost', status: 503 })
    assert.ok(append)
    await assert.rejects(append, { code: 'transaction_lost' })
    assert.equal(await store.transaction(tx => tx.event(event.eventId)), undefined)
  })

  await t.test('catching an unfinished insert cannot let the host commit', async () => {
    const scope = randomUUID()
    const host = withPostgresTransaction(pool, async ({ storage }) => {
      let insert: Promise<void> | undefined
      await assert.rejects(storage(scope).transaction(async tx => {
        insert = tx.record('owner', 'late', { intent: 'create', receipt })
      }), { code: 'transaction_lost' })
      await insert
    })
    await assert.rejects(host, { code: 'transaction_lost', status: 503 })
    const store = createPostgresStorage(pool, { scope })
    assert.equal(await store.transaction(tx => tx.command('owner', 'late')), undefined)
  })

  await t.test('joined writers expire even while the host session remains open', async () => {
    await withPostgresTransaction(pool, async ({ storage }) => {
      const store = storage(randomUUID())
      const retained = await store.transaction(async tx => tx.record)
      await assert.rejects(retained('owner', 'late', { intent: 'create', receipt }), { code: 'transaction_lost', status: 503 })
      assert.equal(await store.transaction(tx => tx.command('owner', 'late')), undefined)
    })
  })

  await t.test('pool exhaustion never starts a callback and the same pool recovers', async () => {
    const held = await pool.connect()
    let starts = 0
    const run = () => withPostgresTransaction(pool, async () => ++starts)
    try {
      await assert.rejects(run(), /timeout/i)
      assert.equal(starts, 0)
    } finally {
      held.release()
    }
    assert.equal(await run(), 1)
  })
}
