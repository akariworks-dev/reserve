# External Busy (Calendar Sync & Other Sources)

`getExternalBusy` lets your app fold busy time that the reservation engine doesn't manage — an external calendar, a legacy booking system, ops tooling — into a resource's availability. The plugin never talks to any calendar API itself; it calls a resolver you provide once per candidate window and treats whatever it returns as busy time for that resource.

Use it to:

- Import busy time from two-way calendar sync (Google Calendar, Outlook, iCal feeds)
- Respect bookings made in another/legacy booking system during a migration
- Block maintenance/cleaning windows tracked in an ops system
- Reflect staff leave recorded in an HR system that isn't modeled as plugin time-off

A realistic setup keeps a local collection in sync (via webhooks or a cron job) and has the resolver run a single indexed query against it — the resolver itself never calls a remote API:

```ts
import type { ExternalBusyInterval, GetExternalBusy } from '@wojtowicz-artur/reservation-engine'

// A sync job (webhook handler or scheduled cron task) keeps this collection's
// rows current from whatever external source you're integrating — a
// Google/Outlook calendar sync, a legacy system export, an ops tool, etc.
// The resolver below never calls out itself; it only reads what the sync
// job already wrote, so it stays a single cheap, indexed query.
const getExternalBusy: GetExternalBusy = async ({ end, req, resourceId, start }) => {
  const result = await req.payload.find({
    collection: 'external-busy', // your locally-synced collection
    where: {
      and: [
        { resource: { equals: resourceId } },
        { start: { less_than: end.toISOString() } },
        { end: { greater_than: start.toISOString() } },
      ],
    },
    depth: 0,
    limit: 0,
    overrideAccess: true,
  })

  return result.docs.map(
    (doc): ExternalBusyInterval => ({
      start: doc.start,
      end: doc.end,
      label: doc.label,
    }),
  )
}

payloadReserve({
  getExternalBusy,
})
```

- **Enforcement:** any booking (hooks, endpoints, slot listings) overlapping an interval is unavailable. An interval blocks the WHOLE resource (all `quantity` units) — external calendars aren't unit-aware.
- The `resource-availability` response includes a separate `external[]` array for the host to render.
- By default, the plugin logs a resolver failure or timeout and proceeds without that source for the failed call. Malformed intervals are filtered. A cancelled request stops processing.
- Offer generation calls the resolver once per resource for the search window. Use a local synchronization table or request cache.

## Required calendars

```ts
payloadReserve({
  externalBusyPolicy: { failureMode: 'reject', timeoutMs: 750, maxAgeMs: 60_000 },
  getExternalBusy: async ({ resourceId, start, end, signal }) => {
    const snapshot = await calendarStore.read(resourceId, start, end, { signal })
    return { intervals: snapshot.intervals, syncedAt: snapshot.lastSuccessfulSync }
  },
})
```

The default timeout is a shared 5000 ms budget for calendar reads across resources and stages in a single offer or write attempt. Database time is excluded. In advisory mode the adapter skips remaining calendars after the budget runs out. Each transaction retry gets a new budget. The resolver can still return an array when `maxAgeMs` is absent. When it is present, supply an ISO timestamp for the actual last successful sync, including for an empty calendar. Missing, invalid, future or stale timestamps count as failures. A rejected read, malformed interval or expired timeout in `reject` mode returns HTTP 503 with `{ error: 'calendar_unavailable', retryable: true }` from the plugin routes. Use `ignore` for advisory sources only.

Reads may run while a booking transaction holds resource locks. Prefer a local synchronized snapshot. Honor the supplied signal and stop using the request and its transaction on abort. A timeout cannot stop an integration that ignores cancellation. A fresh snapshot cannot guarantee exclusive access to a remote calendar.

---

↑ [Back to README](../README.md)
