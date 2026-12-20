import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { Pool } from 'pg'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'

// The caller has already checked that this is a disposable local database.
export async function verifyPostgresBoundary(t: TestContext, url: string) {
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 1000 })
  t.after(() => pool.end())

  await t.test('an unfinished joined write cannot commit half a journal', async () => {
    const scope = randomUUID()
    const saved = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const receipt = { id: 'one', revision: 1, status: 'pending', expiresAt: null } as const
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
