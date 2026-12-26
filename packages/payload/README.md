# @akariworks/reserve-payload

Experimental Payload CMS adapter and HTTP handlers for Reserve. Use Payload 3.97.0 or 4.0.0-beta.15. Install `@payloadcms/db-postgres` or `@payloadcms/db-sqlite` at the exact same version as `payload`.

```ts
import { reservationPlugin, createPayloadStorage } from '@akariworks/reserve-payload'
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

All POST routes require `Content-Type: application/json`. Forward the SDK
headers when wrapping requests. Unsupported types return 415 and unreadable
JSON returns 400 `invalid_json`. A joined transaction propagates failures
to the host for rollback. See the [integration guide](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#how-operations-run).

## Availability reads

Prefer `indexed` for calendars that query a few resources across many bookings.
With `embedded`, a lookup can load every overlapping claim in the scope even
when none of the requested resources are busy.

Standard PostgreSQL and SQLite collections use Drizzle for catalog, claim,
owner quota and occupancy reads. Collections with hooks, field read hooks or
extra fields keep using the Payload Local API. Both paths use the host's
transaction when joined. Reserve tracks the original session and its database
connection. Replacing either under the same transaction ID causes
`transaction_lost`. The host remains responsible for rolling back its transaction.

When a booking locks a customized service or resource, Reserve reads the
document through the Local API under that lock. Preview and booking therefore
apply the same read hooks. If the claims collection has a `beforeRead` or
`afterRead` hook, or its `body` field has an `afterRead` hook, a quota check
may need to load all claims in the scope whose stored end is in the future.
Reserve filters by actor after the hooks run. Measure this cost on large
calendars before enabling these hooks.

Quota checks also include older claims with a missing `ownerRef`. Reserve
checks their stored actor before counting them. No backfill is required for
correctness. On large legacy datasets, measure quota reads before rollout.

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

Booking and series share the configuration compiled at registration. Omit `grants` and `externalBusy` from series authorization results. Supply both authorization functions in your application and add `reservations` to Payload's plugins. Derive tenant and owner from authenticated server state. Series operations require the owner and do not support acting on another user's behalf. Apply your CSRF and request size checks at the host boundary.

Generate and apply a Payload migration for the hidden `<collectionPrefix>-series` collection (default `reserve-series`) before accepting requests. Back it up with all other Reserve collections. Both indexed and embedded layouts use the same Payload transaction for receipts, bookings and outbox events. A host that passes an active transaction owns its isolation level and must roll it back if the handler throws. SQLite requires transactions enabled.

For a read-only series view with 2 to 100 visits, Reserve loads the booking
documents from a standard claims collection in one query. Loading the series
record is a separate query. The engine still checks each visit in series order.
Edits and customized claims collections retain individual reads.

Use `createSeriesClient` from `@akariworks/reserve-sdk/series` for the eight POST routes under `/api/reserve/series/`. The native PostgreSQL `installSeries` setup is separate and unnecessary for Payload.

## Waitlists

Install the matching version of `@akariworks/reserve-waitlist`. Register `waitlistPlugin` from `@akariworks/reserve-payload/waitlist` once alongside the booking or series plugin. Use the same layout and collection prefix. Migrate the private waitlist collection before enabling the five customer routes. See the [Payload waitlist example](https://akariworks.dev/reserve/waitlist/#payload-3-and-4) for authorization and worker setup.

### Accept an offer in an existing Payload transaction (2.0 source)

Use the server-only helper when acceptance must commit together with an
application document. Authorize the owner and scope on the server first.
Use the same collection prefix, layout, Reserve configuration and owner
context as the worker. The helper does not call the route authorizer.

```ts
import { waitlistOwnerInTransaction } from '@akariworks/reserve-payload/waitlist'

// Inside an active transaction owned by the application.
const customer = waitlistOwnerInTransaction(req, {
  scope, owner, collectionPrefix, layout, reserve, context,
})
const accepted = await customer.accept({ entryId, revision, key })
await saveVisitOnce(req, scope, accepted.entryId, accepted.booking.id)
```

The host implements `saveVisitOnce`. Pass the same request to every Local
API operation and enforce uniqueness per scope and booking ID. Do not
create a second booking. A replay returns the original acceptance receipt,
which can show a pending booking even after a later confirmation.

The returned object exposes only `get(entryId)` and `accept(command)`.
Missing or replaced sessions fail with `transaction_lost`. Await every
operation. The host must roll back on any error, including validation
failures. Only the host commits. After an uncertain commit, retry with the
same command key and a new binding in a fresh transaction. Send messages
only after commit. If the application requires its own document, deny
alternate acceptance routes in `authorizeWaitlist` so clients cannot
bypass this workflow.

See `packages/examples/checkout/payload-waitlist.ts` in the source tree
for a private application collection and replay-safe link. The adapter
does not register that collection or require a schema migration for this helper.

[Documentation](https://akariworks.dev/reserve/) · [Payload adapter](https://akariworks.dev/reserve/payload/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/payload) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
