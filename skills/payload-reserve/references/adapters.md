# External UI adapters

The plugin owns collections, rules and HTTP endpoints. The host owns the interface, authentication, date formatting, notifications and retries. Use the built-in Payload collection screens or bring a calendar, form or scheduling library.

## Upgrading from 4.x

1. Remove the `calendar` and `components` plugin options and imports from `payload-reserve/client` and `payload-reserve/rsc`. Remove component paths and UI-only types from your configuration.
2. Run `payload generate:importmap` in the host, restart it and check the default collection list and edit routes. The plugin registers no widgets, custom fields, calendar pages or detail drawers.
3. Import `payloadReserve` from `@wojtowicz-artur/reservation-engine` on the server. In a UI adapter import `createReserveApi` from `@wojtowicz-artur/reservation-engine/api`. This entry point needs Fetch and has no React, Next or Payload runtime imports.
4. Use a transactional database for booking, hold and schedule writes. An expired, consumed or mismatched token now fails with HTTP 409. See [slot holds](https://github.com/wojtowicz-artur/reservation-engine/blob/main/docs/slot-holds.md).

The default slugs stay the same. Review the [optional schema changes](https://github.com/wojtowicz-artur/reservation-engine/blob/main/docs/reliability.md#rollout) before enabling revisions, the outbox or multi-stage holds. The plugin's sole peer dependency is `payload ^3.86.0`. Keep the dependencies your own Payload installation requires.

## Discover server features

The SDK requires Fetch and AbortController. A frontend that imports only the `/api` entry point can install the package without Payload. The server requires Payload 3.86 or a compatible later 3.x release.

```ts
import { createReserveApi } from '@wojtowicz-artur/reservation-engine/api'

const options = { baseURL: '/api' }
const capabilities = await createReserveApi(options).capabilities()
const api = createReserveApi({ ...options, reservationsSlug: capabilities.reservationsSlug })
const canOfferHolds = Boolean(capabilities.holds)
```

The request checks version 1 of the adapter contract and rejects incomplete or incompatible responses with `ReserveProtocolError`. Feature flags describe the deployment. Authorization is checked on each call. If a legacy host returns HTTP 404, use its known configuration or upgrade it. The plain client never makes a discovery request by itself.

## Connect a third-party calendar

```ts
import { createOfferSource, createReserveApi } from '@wojtowicz-artur/reservation-engine/api'

const source = createOfferSource(createReserveApi(), (slot, query) => ({
  id: JSON.stringify([query.resource, query.service, slot.start]),
  start: new Date(slot.start),
  end: new Date(slot.end),
  resourceId: query.resource,
}))

// The host supplies the calendar, the UI and the selected service.
const unsubscribe = source.subscribe(() => {
  const snapshot = source.getSnapshot()
  if (snapshot.status === 'ready') calendar.replaceEvents(snapshot.events)
  if (snapshot.status === 'error') reportError(snapshot.error)
})
await source.load({ date: '2037-01-05', service: 'lesson', resource: 'studio' })

// On teardown
unsubscribe()
source.clear()
```

A new `load` aborts the previous request and ignores stale responses even if the transport ignores cancellation. The snapshot moves through `idle`, `loading`, `ready` or `error`. A ready snapshot can include an empty `reason`. Reading offers never creates a hold or retries a write. Use one source per independently navigated view and per authenticated session.

In React, pass `source.subscribe` and `source.getSnapshot` to `useSyncExternalStore`. In Vue, copy snapshots to a `shallowRef` inside the subscription and unsubscribe in `onUnmounted`. The source also accepts any implementation of `OfferReader`, so tests and custom transports can implement only `availability`.

## Load offers for an external calendar

```ts
import { createReserveApi, type ResourceID } from '@wojtowicz-artur/reservation-engine/api'

const api = createReserveApi({ baseURL: '/api' })

export async function eventsForDay(
  resource: ResourceID,
  service: ResourceID,
  date: string,
  signal: AbortSignal,
) {
  const { slots } = await api.slots({ resource, service, date }, signal)
  return slots.map(({ start, end }) => ({
    id: JSON.stringify([resource, service, start]),
    start: new Date(start),
    end: new Date(end),
  }))
}
```

Pass a business day such as `2035-01-08`. Render the returned instants in the appropriate business timezone. Cancel outdated reads when changing the day, tenant or resource. Keep staff-only data separate from public offers.

| Adapter operation | Method |
| --- | --- |
| Public offers, with optional additional resources and guest count | `availability` or `slots` |
| [Save an edit with the revision from the form](https://github.com/wojtowicz-artur/reservation-engine/blob/main/docs/reliability.md#editing-from-an-external-adapter) | `update` |
| Claim one or more service windows and their required pools, or release early | `hold`, `release` |
| Write or cancel a reservation | `book`, `cancel` |
| Retry-safe checkout (requires [booking commands](https://github.com/wojtowicz-artur/reservation-engine/blob/main/docs/booking-commands.md)) | `bookOnce` |
| Authorized staff availability and customer lookup | `resourceAvailability`, `customers` |
| Selected tenant timezone for a signed-in user | `effectiveTimezone` |

Each method accepts an optional final `AbortSignal`. Supply an absolute `baseURL` on the server. Pass a custom `fetch` to set credentials or authentication headers for a trusted origin. Never forward another user's cookies.

`ReserveApiError` exposes `status`, `body`, `retryable`, optional machine-readable `code` and the `policy` code for [booking rule](https://github.com/wojtowicz-artur/reservation-engine/blob/main/docs/policies.md) denials. Network failures and aborts propagate from Fetch. Writes are sent once. After a lost response, reconcile the booking before retrying. Keep hold and cancellation tokens out of URLs and logs.

See the [REST contract](./rest-api.md) and [HTTP checkout test](https://github.com/wojtowicz-artur/reservation-engine/blob/main/dev/e2e.spec.ts).

## Stay, rental and group series

The builders in `@wojtowicz-artur/reservation-engine/api` return ordinary request data. The server still enforces the service, schedule, capacity and duration rules on every write. Use local dates and `HH:mm` clocks for calendar events and a `Date` for elapsed time.

```ts
import { createReserveApi, planRental, planSeries, planStay } from '@wojtowicz-artur/reservation-engine/api'

const api = createReserveApi()
const stay = planStay({
  resource: 'room-1', service: 'overnight', timeZone: 'Europe/Warsaw',
  arrival: { date: '2030-10-26', time: '15:00' },
  departure: { date: '2030-10-28', time: '11:00' },
})
const rental = planRental({
  resource: 'bike-1', service: 'rental',
  start: new Date('2030-10-26T12:00:00Z'), durationMinutes: 90,
})
const classes = planSeries({
  resource: 'studio', service: 'yoga', guestCount: 3, timeZone: 'Europe/Warsaw',
  first: { date: '2030-10-24', time: '09:00' },
  count: 4, everyDays: 7, durationMinutes: 45,
})
const held = await api.hold(classes)
await api.book({ ...classes, holdToken: held.token }) // signed-in customer
```

- Use flexible services for stays and rentals. Set `maxFlexibleDuration` in minutes to cover the longest elapsed stay, including clock changes. The default is 1440. An active same-day schedule will reject an overnight interval. Use a resource without that constraint if the whole stay should be bookable.
- For a group, configure the resource with `capacityMode: 'per-guest'`. A series keeps the same local start time and rejects nonexistent local times. Each occurrence is an explicit allocation. Set `slotHolds.enabled` and `slotHolds.multiStage`, respect `maxPublicItems` (default 10) and match any fixed service duration. The builder caps the list at 366. A series is one booking with one cancellation lifecycle.
- For ordered assignment, pass candidate resource IDs and the same single-service request without `resource`. The client deduplicates IDs, tries the next only on a definite availability conflict and returns `null` if no candidate is available. It propagates timeouts, retryable conflicts and unknown responses. Reconcile a lost response before making a new claim.

```ts
const claim = await api.holdFirstAvailable(['bike-1', 'bike-2'], {
  service: rental.service, startTime: rental.startTime, endTime: rental.endTime,
})
if (claim) await api.book({ ...claim.plan, holdToken: claim.token })
```
