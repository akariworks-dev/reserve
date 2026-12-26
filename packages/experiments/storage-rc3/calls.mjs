// Count calls into sql drivers on a warmed, dedicated single-client workload.
// Count protocol-level PREPARE/EXECUTE as one execute call. Exclude fixture DDL.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createReserve } from '@akariworks/reserve'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog, clock, query, stage, visits } from '../../contract/fixtures.ts'
import { start, pg } from '../../contract/payload.ts'
import { configureSeries } from '../../contract/payload-series.js'
import { configureWaitlist } from '../../contract/payload-waitlist.js'
import { connect } from './db.mjs'
assert.equal(pg, 'postgres://postgres:local@127.0.0.1:25432/reserve_contract')
const payload = await start([
  ...configureSeries('indexed').collections,
  ...configureWaitlist('indexed').collections,
])
const db = await connect()
const seen = new WeakSet()
const counts = new Map()
function track(pool, name, methods) {
  const count = {}
  counts.set(name, count)
  pool.on('acquire', (client) => {
    if (seen.has(client)) return
    seen.add(client)
    for (const method of methods) {
      const original = client[method]
      client[method] = function (...args) {
        const text =
          typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? args[0]?.sql ?? 'unknown')
        const op = text.trim().split(/\s/)[0].toUpperCase()
        count[op] = (count[op] ?? 0) + 1
        return original.apply(this, args)
      }
    }
  })
}
try {
  track(db.pg, 'pg', ['query'])
  track(db.my, 'mysql', ['query', 'execute'])
  track(payload.db.pool, 'payload', ['query'])
  for (const [name, storage] of Object.entries({
    pg: db.stores.pg,
    mysql: db.stores.mysql,
    payload: (scope) => createPayloadStorage(payload, { scope, layout: 'indexed' }),
  })) {
    for (const job of ['day', 'independent', 'rich', 'replay']) {
      const scope = randomUUID()
      const reserve = createReserve({
        storage,
        clock,
        ...(job === 'rich'
          ? { outbox: ['mail', 'crm'], constraints: { maxActivePerOwner: 1000 } }
          : {}),
      })
      await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog(8))
      const api = reserve.forRequest({ scope, principal: 'p', timezone: 'UTC' })
      const run = (i) =>
        job === 'day'
          ? api.availability.search({ ...query, projection: 'summary' })
          : api.bookings.create({
              key: String(i),
              plan: visits([
                {
                  ...stage,
                  service: job === 'independent' ? 'other' : 'visit',
                  startTime: new Date(Date.UTC(2034, 0, i + 1, 10)).toISOString(),
                },
              ]),
            })
      await run(0)
      let total
      for (let i = 1; i <= 3; i++) {
        const count = counts.get(name)
        for (const op of Object.keys(count)) delete count[op]
        await run(job === 'replay' ? 0 : i)
        const calls = Object.values(count).reduce((a, b) => a + b, 0)
        assert(calls > 0)
        if (total) assert.equal(total, calls)
        total = calls
        if (i === 3) console.log(JSON.stringify({ name, job, calls, count }))
      }
    }
  }
} finally {
  await db.close()
  await payload.destroy()
}
