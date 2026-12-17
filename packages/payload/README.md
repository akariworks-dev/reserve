# @akariworks/reserve-payload

Experimental Payload CMS adapter and HTTP handlers for Reserve. This source supports Payload 3.86.0 and 4.0.0-beta.14 with matching SQL adapters. Previously published 1.2.0 and 1.3.0-rc.5 packages target Payload 4.

```ts
import { reservationPlugin, createPayloadStorage } from '@akariworks/reserve-payload'
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

## Recurring bookings

Install the matching version of `@akariworks/reserve-recurrence` alongside this adapter. Replace the existing plugin registration with a single call to `reservationSeriesPlugin`. The standard plugin continues to expose only the original 13 endpoints.

```ts
import { reservationSeriesPlugin } from '@akariworks/reserve-payload/series'

const reservations = reservationSeriesPlugin({
  layout: 'indexed',
  authorize: authorizeBooking,
  authorizeSeries: async (req, operation, input) => {
    const session = await checkSeriesAccess(req, operation, input)
    if (!session) return null
    return { scope: session.tenantId, principal: session.ownerId, timezone: 'Europe/Warsaw' }
  },
})
```

Supply both authorization functions in your application and add `reservations` to Payload's plugins. Derive tenant and owner from authenticated server state. Series operations require the owner and do not support acting on another user's behalf. Apply your CSRF and request size checks at the host boundary.

Generate and apply a Payload migration for the hidden `<collectionPrefix>-series` collection (default `reserve-series`) before accepting requests. Back it up with all other Reserve collections. Both indexed and embedded layouts use the same Payload transaction for receipts, bookings and outbox events. A host that passes an active transaction owns its isolation level and must roll it back if the handler throws. SQLite requires transactions enabled.

Use `createSeriesClient` from `@akariworks/reserve-sdk/series` for the eight POST routes under `/api/reserve/series/`. The native PostgreSQL `installSeries` setup is separate and unnecessary for Payload.

## Waitlists

Install the matching version of `@akariworks/reserve-waitlist`. Register `waitlistPlugin` from `@akariworks/reserve-payload/waitlist` once alongside the booking or series plugin. Use the same layout and collection prefix. Migrate the private waitlist collection before enabling the five customer routes. See the [Payload waitlist example](https://akariworks.dev/reserve/waitlist/#payload-3-and-4) for authorization and worker setup.

[Documentation](https://akariworks.dev/reserve/) · [Payload adapter](https://akariworks.dev/reserve/payload/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/payload) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
