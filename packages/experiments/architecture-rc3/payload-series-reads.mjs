// Run after npm run check against a disposable, isolated local reserve_contract DB.
import assert from 'node:assert/strict'
import { initTransaction, killTransaction } from 'payload'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { createSeriesClient } from '@akariworks/reserve-sdk/series'
import { start, pg } from '../../contract/payload.ts'
import { configureSeries } from '../../contract/payload-series.js'
import { configureWaitlist } from '../../contract/payload-waitlist.js'
import { payloadTransport } from '../../contract/payload-transport.ts'
import { catalog, stage, visits } from '../../contract/fixtures.ts'
import { localRequest } from '../../payload/request.js'

assert.ok(pg, 'Set RESERVE_TEST_PG to an isolated local reserve_contract database')
const collectionPrefix = 'calendar-v2'
const principal = 'customer'
const plugin = configureSeries('indexed')
const payload = await start([...plugin.collections, ...configureWaitlist('indexed').collections])
try {
  for (const layout of ['indexed', 'embedded']) {
    const scope = crypto.randomUUID()
    const options = { scope, layout, collectionPrefix }
    await createPayloadStorage(payload, options).seed(catalog())
    const sdk = createSeriesClient(payloadTransport(payload, configureSeries(layout).endpoints, { scope, principal }))
    const created = await sdk.create({
      key: 'bulk', plan: visits([stage]),
      rule: { first: '2032-01-05', time: '09:00', timeZone: 'UTC', frequency: 'daily', count: 100 },
    })
    const ids = created.occurrences.map(o => o.receipt.id)
    assert.equal(ids.length, 100)
    const req = await localRequest(payload)
    await initTransaction(req)
    try {
      const db = payload.db.sessions[await req.transactionID].db
      const key = 'calendar_v2_claims'
      const table = payload.db.tables[payload.db.tableNameMap.get(key) ?? key]
      const select = db.select.bind(db)
      let reads = 0
      db.select = (columns, ...args) => {
        if (columns?.body === table.body) reads++
        return select(columns, ...args)
      }
      const joined = createPayloadStorage(payload, { ...options, req })
      for (const readOnly of [false, true]) {
        reads = 0
        await joined.seriesTransaction(principal, readOnly, async journal => {
          await journal.load(created.seriesId, false)
          for (const id of ids) assert.equal((await journal.store.claim(id)).id, id)
        })
        console.log(JSON.stringify({ layout, readOnly, visits: ids.length, reads }))
        assert.equal(reads, readOnly ? 1 : ids.length)
      }
    } finally {
      await killTransaction(req)
    }
    const result = await sdk.get({ seriesId: created.seriesId })
    assert.deepEqual(result.occurrences.map(o => o.booking.id), ids)
  }
} finally {
  await payload.destroy()
}
