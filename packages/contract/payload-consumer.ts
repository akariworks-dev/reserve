import { ownerQuota, requireCalendar, importClaims, type ReserveObserver } from '@akariworks/reserve'
import { reservationPlugin, reservationCollections, createPayloadStorage } from '@akariworks/reserve-payload'

declare const observe: ReserveObserver
reservationPlugin({
  plugins: [
    ownerQuota({ maxActive: 3 }),
    requireCalendar({ code: 'crm', maxAgeMs: 1000 }),
    {
      name: 'clinic',
      transitionPolicies: [
        {
          code: 'move',
          actions: ['reschedule'],
          allows: ({ proposed }) => proposed.lines.length > 0,
        },
      ],
    },
  ],
  observe,
  collectionPrefix: 'calendar-v2',
  outbox: ['crm'],
  slotStepMinutes: 15,
  pendingUntil: 'start',
  pendingMs: 120000,
  rescheduleStatus: 'pending',
  authorize: () => ({
    scope: 'org',
    principal: 'customer',
    transitionPolicies: [
      ({ claim, action, nowMs }) =>
        action !== 'reschedule' || claim.lines.every((l) => Date.parse(l.startTime) > nowMs),
    ],
  }),
})
reservationCollections({ collectionPrefix: 'calendar-v2' })
async function migrate(store: ReturnType<typeof createPayloadStorage>) {
  await store.syncCatalog({ services: [], resources: [] })
  return importClaims(store, { claims: [], pendingUntil: 'start', dryRun: true })
}
void migrate

import { reservationSeriesPlugin } from '@akariworks/reserve-payload/series'
reservationSeriesPlugin({
  authorize: () => null,
  authorizeSeries: (req, operation) => req.user && operation !== 'cancel'
    ? { scope: 'org', principal: String(req.user.id) } : null,
})

import { waitlistPlugin } from '@akariworks/reserve-payload/waitlist'
waitlistPlugin({
  authorizeWaitlist: req => req.user ? { scope: 'org', principal: String(req.user.id), priority: 1 } : null,
})
