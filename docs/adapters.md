# External UI adapters

The plugin owns collections, rules and HTTP endpoints. The host owns the interface, authentication, date formatting, notifications and retries. Use the built-in Payload collection screens or bring a calendar, form or scheduling library.

## Upgrading from 4.x

1. Remove the `calendar` and `components` plugin options and imports from `payload-reserve/client` and `payload-reserve/rsc`. Remove component paths and UI-only types from your configuration.
2. Run `payload generate:importmap` in the host, restart it and check the default collection list and edit routes. The plugin registers no widgets, custom fields, calendar pages or detail drawers.
3. Import `payloadReserve` from `payload-reserve` on the server. In a UI adapter import `createReserveApi` from `payload-reserve/api`. This entry point needs Fetch and has no React, Next or Payload runtime imports.
4. Use a transactional database to convert holds. An expired, consumed or mismatched token now fails with HTTP 409. See [slot holds](./slot-holds.md).

The default slugs stay the same. Review the [optional schema changes](./reliability.md#rollout) before enabling revisions, the outbox or multi-stage holds. The plugin's sole peer dependency is `payload ^3.86.0`. Keep the dependencies your own Payload installation requires.

## Load offers for an external calendar

```ts
import { createReserveApi, type ResourceID } from 'payload-reserve/api'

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
| [Save an edit with the revision from the form](./reliability.md#editing-from-an-external-adapter) | `update` |
| Claim one or more service windows and their required pools, or release early | `hold`, `release` |
| Write or cancel a reservation | `book`, `cancel` |
| Retry-safe checkout (requires [booking commands](./booking-commands.md)) | `bookOnce` |
| Authorized staff availability and customer lookup | `resourceAvailability`, `customers` |
| Selected tenant timezone for a signed-in user | `effectiveTimezone` |

Each method accepts an optional final `AbortSignal`. Supply an absolute `baseURL` on the server. Pass a custom `fetch` to set credentials or authentication headers for a trusted origin. Never forward another user's cookies.

`ReserveApiError` exposes `status`, `body` and `retryable` for HTTP errors. Network failures and aborts propagate from Fetch. Writes are sent once. After a lost response, reconcile the booking before retrying. Keep hold and cancellation tokens out of URLs and logs.

See the [REST contract](./rest-api.md) and [HTTP checkout test](../dev/e2e.spec.ts).
