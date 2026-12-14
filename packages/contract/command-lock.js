import { localRequest } from '../payload/request.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { initTransaction, commitTransaction, killTransaction } from 'payload'
import { sql } from '@payloadcms/db-postgres/drizzle'
import { createReservationEngine } from '@akariworks/reserve'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog, clock, stage, visits } from './fixtures.js'

async function waitForLock(payload, pid) {
  for (let i = 0; i < 100; i++) {
    const { rowCount } = await payload.db.pool.query(
      "SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted", [pid])
    if (rowCount) return
    await sleep(10)
  }
  assert.fail('The second transaction did not wait for the command key')
}

// Force an overlap before the first receipt read, including writes to disjoint resources.
export async function testCommandLock(t, payload, layout) {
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
        const first = await api(a)[group][method](input)
        pending = api(b)[group][method](other)
        pending.catch(() => {})
        await waitForLock(payload, rows[0].pid)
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
