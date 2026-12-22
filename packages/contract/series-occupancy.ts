import assert from 'node:assert/strict'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { createAdmin } from '@akariworks/reserve/admin'
import type { Storage } from '@akariworks/reserve/storage'
import type { SeriesJournal } from '@akariworks/reserve-recurrence/adapter'
import { catalog, clock, stage, visits } from './fixtures.ts'

// Only the series journal needs multi-visit exclusion. Ordinary stores may
// implement just the single ID in Reader.busy.
export async function verifySeriesOccupancy(store: Storage,
  read: (work: (journal: Pick<SeriesJournal, 'busy'>) => Promise<void>) => Promise<void>) {
  const seed = catalog()
  seed.services[0].bufferTimeAfter = 10
  await createAdmin(store).catalog.apply(seed)
  const { bookings, holds } = createReservationEngine({ storage: store, actor: 'owner', clock })
  const visit = (hour: string) => ({
    key: hour, plan: visits([{ ...stage, startTime: '2032-01-05T' + hour + ':00:00Z' }]),
  })
  const a = await bookings.create(visit('09'))
  const b = await bookings.create(visit('11'))
  const hold = await holds.create(visit('13'))
  const expiry = hold.expiresAt
  assert.ok(expiry)
  const ids = ['pool', 'pool']
  const start = Date.parse(stage.startTime)
  const end = start + 6 * 3600000
  const buffer = start + 3600000
  assert.deepEqual(await store.busy([], start, end, clock()), [])
  assert.deepEqual(await store.busy(ids, start - 1, start, clock()), [])
  const first = await store.busy(ids, start, start + 1, clock())
  assert.deepEqual(first, [{
    resource: 'pool', blockedStart: start, blockedEnd: buffer + 600000, units: 1, expiresAt: a.expiresAt,
  }])
  assert.equal((await store.busy(ids, start, end, clock(), a.id)).length, 2)
  await read(async journal => {
    const pending = new Set([a.id, b.id])
    assert.equal((await journal.busy(ids, start, end, expiry - 1, pending)).length, 1)
    assert.deepEqual(await journal.busy(ids, start, end, expiry, pending), [])
    pending.delete(a.id)
    const rows = await journal.busy(ids, buffer, end, expiry, pending)
    assert.deepEqual(rows, first)
    assert.deepEqual(await journal.busy(ids, buffer + 600000, end, expiry, pending), [])
    pending.clear()
    assert.equal((await journal.busy(ids, start, end, expiry, pending)).length, 2)
  })
}
