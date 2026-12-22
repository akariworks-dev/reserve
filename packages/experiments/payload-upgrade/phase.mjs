import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { buildConfig, getPayload } from 'payload'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { createReserve } from '@akariworks/reserve'
import * as storageApi from '@akariworks/reserve/storage'
import { reservationPlugin, createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog, clock, stage, visits } from './fixtures.mjs'

const phase = Number(process.argv[2])
assert.ok(process.env.TRIAL_SECRET && [0, 1, 2, 3].includes(phase))
const candidate = process.argv[3] === 'new'
assert.equal(candidate, phase % 2 === 1)
assert.equal('checkReplay' in storageApi, candidate)
const pg = process.env.RESERVE_TEST_PG
const push = phase === 0
const config = await buildConfig({
  secret: process.env.TRIAL_SECRET,
  collections: [{ slug: 'users', auth: true, fields: [] }],
  typescript: { autoGenerate: false },
  db: pg ? postgresAdapter({ pool: { connectionString: pg }, push })
    : sqliteAdapter({ client: { url: 'file:../trial.db' }, transactionOptions: {}, push }),
  plugins: [reservationPlugin({ serialize: !pg, authorize: () => null })],
})
const payload = await getPayload({ config })
try {
  for (const layout of ['embedded', 'indexed']) {
    const scope = layout
    const file = '../' + layout + '.json'
    const reports = []
    const store = createPayloadStorage(payload, {
      scope, layout, serialize: !pg, onTransaction: event => reports.push(event),
    })
    const sent = []
    const reserve = createReserve({
      storage: () => store, clock, outbox: ['mail'],
      plugins: [{ name: 'notice', consumers: [{
        name: 'mail', deliver(event, { deliveryId }) { sent.push([event.id, event.revision, deliveryId]) },
      }] }],
    })
    const { bookings } = reserve.forRequest({ scope, principal: 'customer' })
    const book = { key: 'create', plan: visits([stage]) }
    const worker = candidate ? reserve.outbox : reserve
    const queue = () => worker.inspectOutbox({ scope, consumer: 'mail' })
    const poll = async delivered => assert.deepEqual(await worker.drainOutbox({ scope }),
      { delivered, skipped: 0, failures: [] })
    const state = push ? {} : JSON.parse(await readFile(file))
    if (push) {
      await store.seed(catalog())
      state.created = await bookings.create(book)
    }
    const { id } = state.created
    const at = Temporal.Instant.from(stage.startTime).epochMilliseconds
    const busy = exclude => store.busy(['staff0', 'pool'], at, at + 1, clock(), exclude)
    assert.equal((await busy()).length, 2)
    assert.deepEqual(await busy(state.next?.id ?? id), [])
    const confirm = { id, revision: 1, key: 'confirm' }
    const cancel = { id, revision: 2, key: 'cancel' }
    if (phase === 0) {
      state.confirmed = await bookings.confirm(confirm)
      assert.equal((await queue()).blocked, 1)
    } else {
      assert.deepEqual(await bookings.create(book), state.created)
      assert.deepEqual(await bookings.confirm(confirm), state.confirmed)
      await assert.rejects(bookings.create({ ...book, plan: visits([{ ...stage, resource: 'staff1' }]) }),
        { code: 'key_reused' })
    }
    if (phase === 1) {
      assert.equal((await bookings.get({ id })).status, 'confirmed')
      assert.equal((await queue()).pending, 2)
      await poll(1)
      state.cancelled = await bookings.cancel(cancel)
      assert.deepEqual(await busy(), [])
      state.next = await bookings.create({ ...book, key: 'replacement' })
      assert.notEqual(state.next.id, id)
      assert.equal((await queue()).blocked, 1)
    }
    if (phase >= 2) {
      assert.deepEqual(await bookings.cancel(cancel), state.cancelled)
      assert.deepEqual(await bookings.create({ ...book, key: 'replacement' }), state.next)
      assert.equal((await bookings.get({ id })).status, 'cancelled')
      assert.equal((await bookings.get({ id: state.next.id })).revision, 1)
    }
    if (phase === 2) {
      assert.equal((await queue()).pending, 3)
      await poll(2)
      await poll(1)
    }
    if (phase >= 2) {
      await poll(0)
      assert.equal((await queue()).pending, 0)
    }
    state.sent = [...(state.sent ?? []), ...sent]
    if (phase >= 2) {
      assert.equal(state.sent.length, 4)
      assert.deepEqual(state.sent.filter(([key]) => key === id).map(row => row[1]), [1, 2, 3])
      assert.deepEqual(state.sent.filter(([key]) => key === state.next.id).map(row => row[1]), [1])
      assert.equal(new Set(state.sent.map(row => row[2])).size, 4)
    }
    assert.equal(reports.some(event => event.status === 'commit_returned'), candidate)
    await writeFile(file, JSON.stringify(state))
    console.log(phase, process.argv[3], layout, 'delivered', sent.length)
  }
} finally {
  await payload.destroy()
}
// Payload 3's PostgreSQL reconnect listener can outlive destroy().
if (pg && process.argv[4].startsWith('3.')) process.exit(0)
