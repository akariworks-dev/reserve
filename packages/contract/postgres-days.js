import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { catalog, clock, visits } from './fixtures.ts'
import { waitForLock } from './postgres-lock.ts'

export async function verifyDayLocks(t, pool) {
  const day = 'resource-day'
  const time = 'resource-time'
  for (const [firstMode, secondMode, buffer, sameDay, duration = 30] of [
    [time, time, 45, true, 330],
    [time, time, 15, true],
    [time, time, 45, true],
    [time, time, 15],
    [time, time, 45],
    [time, day, 45],
    [day, time, 45],
    [time, 'resource', 45],
    ['resource', time, 45],
    [day, day, 15],
    [day, day, 45],
    [day, 'resource', 45],
    ['resource', day, 45],
  ]) {
    await t.test(`hold with ${firstMode}, booking with ${secondMode}, duration ${duration} min, cleanup ${buffer} min, ${sameDay ? 'same day' : 'midnight'}`, async () => {
      const scope = randomUUID()
      const reserve = locking => createReserve({
        storage: scope => createPostgresStorage(pool, { scope, locking }),
        clock,
      })
      const seed = catalog()
      for (const shift of seed.resources[0].schedules[0].recurringSlots) {
        shift.startTime = '00:00'
        shift.endTime = '23:59'
      }
      Object.assign(seed.services[1], { duration, bufferTimeAfter: buffer })
      const first = reserve(firstMode)
      await first.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(seed)
      const request = { scope, principal: 'customer' }
      const plan = startTime => visits([{ service: 'other', resource: 'staff0', startTime }])
      // Pause the real standalone checkout while the second session reads the catalog.
      const entered = Promise.withResolvers()
      const release = Promise.withResolvers()
      pool.once('acquire', client => {
        const original = client.query
        client.query = function (sql, ...args) {
          if (sql !== 'COMMIT') return original.call(this, sql, ...args)
          client.query = original
          entered.resolve(client.processID)
          return release.promise.then(() => original.call(client, sql, ...args))
        }
      })
      const hold = first.forRequest(request).holds.create({ key: 'hold', plan: plan(sameDay ? '2032-01-05T09:15:00Z' : '2032-01-05T23:15:00Z') })
      hold.catch(entered.reject)
      const blocker = await entered.promise
      const started = Promise.withResolvers()
      pool.once('acquire', client => started.resolve(client.processID))
      const booking = reserve(secondMode).forRequest(request).bookings.create({
        key: 'book', plan: plan(sameDay ? '2032-01-05T10:00:00Z' : '2032-01-06T00:00:00Z'),
      })
      booking.catch(started.reject)
      try {
        const waiter = await started.promise
        if (buffer === 15) {
          await Promise.race([booking, sleep(5000, null, { ref: false }).then(() => assert.fail('blocked on disjoint buffered intervals'))])
        } else {
          await waitForLock(pool, booking, {
            waiter, blocker, operation: 'buffer overlap', advisory: firstMode !== 'resource' && secondMode !== 'resource',
          })
        }
      } finally {
        release.resolve()
        await hold
      }
      if (buffer === 45) await assert.rejects(booking, { code: 'slot_taken' })
    })
  }
}
