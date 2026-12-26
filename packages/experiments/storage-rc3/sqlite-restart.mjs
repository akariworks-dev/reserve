import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { initTransaction } from 'payload'
import { localRequest } from '../../payload/request.js'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
import { storageChecks } from '../../contract/transaction-lifetime.ts'
import { verifyOutboxRecovery } from '../../contract/outbox-recovery.ts'
import { disk } from './sqlite-disk.mjs'

const [mode, id, phase] = process.argv.slice(2)
if (!mode) {
  for (const journal of ['delete', 'wal']) {
    const uuid = randomUUID()
    for (const action of ['interrupt', 'check']) {
      const result = spawnSync(process.execPath, [process.argv[1], journal, uuid, action], {
        stdio: 'inherit',
      })
      if (result.error) throw result.error
      assert.equal(result.status, action === 'interrupt' ? 77 : 0)
    }
  }
} else {
  const { payload, stores, close, info } = await disk(mode, id, phase === 'check')
  const scope = 'clinic'
  const identifier = 'run/' + id + '.json'
  const storage = stores[mode]
  const reserve = createReserve({ storage, clock, outbox: ['mail', 'crm'] })
  const context = { scope, principal: 'owner' }
  const api = reserve.forRequest(context)
  const input = { key: 'confirmed-write', plan: visits([stage]) }
  const pending = {
    key: 'open-write',
    plan: visits([{ ...stage, startTime: '2032-01-05T12:00Z' }]),
  }
  if (phase === 'interrupt') {
    await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
    const receipt = await api.bookings.create(input)
    const req = await localRequest(payload)
    assert(await initTransaction(req))
    const joined = reserve
      .inTransaction({
        storage: (s) =>
          createPayloadStorage(payload, { scope: s, req, layout: 'indexed', serialize: true }),
      })
      .forRequest(context)
    const provisional = await joined.bookings.create(pending)
    assert.equal((await joined.bookings.get({ id: provisional.id })).id, provisional.id)
    writeFileSync(identifier, JSON.stringify({ receipt, provisional }), { flag: 'wx' })
    // Exit only this dedicated worker, without commit/rollback or Payload teardown.
    process.exit(77)
  }
  try {
    const { receipt, provisional } = JSON.parse(readFileSync(identifier, 'utf8'))
    const db = payload.db.client
    assert.deepEqual(
      (await db.execute('PRAGMA integrity_check')).rows.map((r) => r.integrity_check),
      ['ok'],
    )
    assert.equal((await db.execute('PRAGMA foreign_key_check')).rows.length, 0)
    assert.deepEqual(await api.bookings.create(input), receipt)
    assert.equal(await storage(scope).claim(provisional.id), undefined)
    for (const [table, n] of Object.entries({
      claims: 1,
      allocations: 2,
      commands: 1,
      events: 1,
      deliveries: 2,
    })) {
      const rows = await db.execute({
        sql: 'SELECT count(*) n FROM reserve_' + table + ' WHERE scope=?',
        args: [scope],
      })
      assert.equal(rows.rows[0].n, n, table)
    }
    const sent = []
    const worker = createReserve({
      storage,
      clock,
      plugins: [
        {
          name: 'test',
          consumers: ['mail', 'crm'].map((name) => ({
            name,
            deliver(e) {
              sent.push([name, e.id])
            },
          })),
        },
      ],
    })
    assert.equal((await worker.outbox.drainOutbox({ scope })).delivered, 2)
    assert.equal((await worker.outbox.drainOutbox({ scope })).delivered, 0)
    assert.deepEqual(sent.sort(), [
      ['crm', receipt.id],
      ['mail', receipt.id],
    ])
    const next = await api.bookings.create(pending)
    assert.notEqual(next.id, provisional.id)
    for (const [, check] of storageChecks) await check(storage(randomUUID()))
    const fresh = randomUUID()
    await verifyOutboxRecovery(fresh, storage(fresh), storage(fresh))
    console.log(
      JSON.stringify({
        ...info,
        integrity: 'ok',
        foreignKeyErrors: 0,
        replay: true,
        rolledBack: true,
        delivered: sent.length,
        checks: storageChecks.length,
        outboxRecovery: true,
      }),
    )
  } finally {
    await close()
  }
}
