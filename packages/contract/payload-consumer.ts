import { importClaims } from '@akariworks/reserve/admin'
import { type ReserveObserver } from '@akariworks/reserve'
import { reservationPlugin, reservationCollections, createPayloadStorage } from '@akariworks/reserve-payload'

declare const observe: ReserveObserver
reservationPlugin({
  async readLocalOccupancy({ scope, req, resourceIds, from, to, now }) {
    if (scope === 'clinic' && resourceIds.includes('room') && now < to) {
      void req?.transactionID
      return [{ resource: 'room', blockedStart: from, blockedEnd: to, units: 1 }]
    }
    return []
  },
  constraints: { maxActivePerOwner: 3, requiredCalendars: [{ code: 'crm', maxAgeMs: 1000 }] },
  plugins: [
    {
      name: 'clinic',
      policies: {
        transition: [
          {
            code: 'move',
            actions: ['reschedule'],
            allows: ({ proposed }) => proposed.lines.length > 0,
          },
        ],
      },
    },
  ],
  observe,
  onTransaction(event) {
    if (event.status === 'unknown') {
      const phase: 'work' | 'commit' = event.phase
      void phase
    }
    // @ts-expect-error Transaction diagnostics never expose the original exception.
    void event.cause
  },
  collectionPrefix: 'calendar-v2',
  outbox: ['crm'],
  settings: {
    slotStepMinutes: 15,
    pendingUntil: 'start',
    pendingMs: 120000,
    rescheduleStatus: 'pending',
  },
  authorize: () => ({
    scope: 'org',
    principal: 'customer',
    policies: {
      transition: [
        { code: 'future_move', allows: ({ claim, action, nowMs }) =>
          action !== 'reschedule' || claim.lines.every((l) => l.startMs > nowMs) },
      ],
    },
  }),
})
reservationCollections({ collectionPrefix: 'calendar-v2' })
async function migrate(store: ReturnType<typeof createPayloadStorage>) {
  await store.syncCatalog({ services: [], resources: [] })
  return importClaims(store, { claims: [], pendingUntil: 'start', dryRun: true })
}
void migrate

import { reservationSeriesPlugin, seriesCollection, seriesInTransaction } from '@akariworks/reserve-payload/series'
reservationSeriesPlugin({
  authorize: () => null,
  authorizeSeries: (req, operation) => req.user && operation !== 'cancel'
    ? { scope: 'org', principal: String(req.user.id) } : null,
})

import { waitlistOwnerInTransaction, waitlistPlugin } from '@akariworks/reserve-payload/waitlist'
waitlistPlugin({
  authorizeWaitlist: req => req.user ? { scope: 'org', principal: String(req.user.id), priority: 1 } : null,
})

// @ts-expect-error Payload uses the same nested settings as the host
reservationPlugin({ authorize: () => null, holdMs: 300000 })

declare const hostRequest: import('payload').PayloadRequest
const collections = [...reservationCollections(), seriesCollection()]
void collections
const series = seriesInTransaction(hostRequest, { context: { scope: 'org', principal: 'customer' }, layout: 'indexed' })
void series.get({ seriesId: 'course' })
// @ts-expect-error No raw journal is exposed.
void series.transaction
// @ts-expect-error The joined checkout cannot edit unrelated occurrences.
void series.cancel
// @ts-expect-error The owner must be authorized before binding.
seriesInTransaction(hostRequest, { context: { scope: 'org' } })
// @ts-expect-error Series creation does not accept a single-booking delegation grant.
seriesInTransaction(hostRequest, { context: { scope: 'org', principal: 'staff', grants: { actForOwner: true } } })
const customer = waitlistOwnerInTransaction(hostRequest, { scope: 'org', owner: 'customer', layout: 'indexed' })
void customer.get('entry')
void customer.accept({ entryId: 'entry', revision: 2, key: 'accept' })
// @ts-expect-error A joined owner cannot schedule new offers.
void customer.match
// @ts-expect-error An explicit, trusted owner is required.
waitlistOwnerInTransaction(hostRequest, { scope: 'org' })
