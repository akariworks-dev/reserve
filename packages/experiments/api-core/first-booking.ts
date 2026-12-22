import type { Pool } from 'pg'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { createReserve } from '@akariworks/reserve'

// A host can configure a plugin and book a visit without importing any Reserve types.
export function firstBooking(pool: Pool, clock = Date.now) {
  const reserve = createReserve({
    clock,
    storage: scope => createPostgresStorage(pool, { scope }),
    settings: { holdMs: 300_000, pendingMs: 120_000 },
    plugins: [{
      name: 'individual',
      policies: { booking: [{ code: 'one_guest', allows: ({ steps }) => steps.every(step => step.guestCount === 1) }] },
    }],
  })
  return (scope: string, principal: string, key: string, startTime: string) =>
    reserve.forRequest({ scope, principal }).bookings.create({
      key,
      plan: { steps: [{ id: 'visit-0', resourceIds: ['staff0'], serviceId: 'visit', startTime }] },
    })
}
