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

### Command and queue reads (2.0 source)

The adapter uses the Local API to read command receipts and waitlist rows.
On standard collections it requests only the fields it needs. Within the
locked waitlist journal it can reuse an entry's document ID and owner for
one update. It always reads current state from storage. Collections with
read hooks still receive complete documents. Bounded queue reads skip the
total count unless collection hooks need the original pagination metadata.

### Payload document history and editing locks

Payload 4.0.0-beta.15 enables document versions by default. A single indexed
booking can create history for a claim, several allocations, an event and a
command receipt. Check this cost when sizing a deployment or upgrading from
Payload 3.97.0. Reserve leaves the host's version and editing policies intact.

For a new installation, consider `versions: false` on the private
`commands`, `events`, `deliveries` and `allocations` collections if their
CMS revision history is unnecessary. Keep the existing policy for `claims`,
`series`, `waitlist` and the catalog. Only consider `lockDocuments: false` on
private operational collections that no editor can modify. This controls
Payload's editing locks. Reserve still locks the journal and resources in
the database and checks capacity before writing.

Keep Payload 4 authorship enabled when you need an operator audit trail.
In a transaction joined to a signed-in request, `createdBy` and `updatedBy`
can identify the CMS operator while the booking belongs to the customer.
Authorize that customer on the server. Document versions alone cannot
recover operator attribution lost by setting `authorship: false`. Profile
signed-in requests and background jobs separately.

Apply any overrides to the exact collections returned by your Reserve
plugins before Payload builds its config. Leave host collections alone.
On an existing database, review retention requirements, back up history
and inspect the generated migration for dropped history or relationships.

### Local capacity blocks (2.0 RC.5)

Use the optional server setting `readLocalOccupancy` for capacity consumed
by other records in **the same Payload database**. Configure it on every
storage instance, booking or series plugin, waitlist plugin, worker and
joined acceptance helper that shares these resources. A host wrapper around
one search endpoint cannot protect the other writers.

```ts
import { createPayloadStorage, type Options } from '@akariworks/reserve-payload'

const readLocalOccupancy: Options['readLocalOccupancy'] = async ({
  scope, resourceIds, from, to, now, req,
}) => {
  // The host query must include all matching rows, across all pages.
  const rows = await findLocalBlocks({ scope, resourceIds, from, to, now, req })
  return rows.map(block => ({
    resource: block.resourceId,
    blockedStart: block.startMs,
    blockedEnd: block.endMs,
    units: block.units,
    expiresAt: block.expiresAtMs ?? null,
  }))
}
```

Implement `findLocalBlocks` in the host. Filter by the trusted scope and
requested resource IDs, using `startMs < to && endMs > from`. Times are
epoch milliseconds, including any buffers. An unbound preview can have no
`req`. Pass the supplied request unchanged to every Local API read inside a
transaction. Never call remote services or write from this callback. Throw
if the data cannot be read. Returning an empty array means zero local usage.

Each row adds a positive integer number of units. To close a resource,
consume its entire capacity. Avoid double counting Reserve allocations or
calendar snapshots. Local rows also count for assignment load, historical
imports and capacity changes. A move or conversion excludes only the old
Reserve claim. Replay of a completed command returns its original receipt.

**Both writers must lock the same resources.** For example, to close a
single resource completely, start a host transaction and use its request
with the same scope, collection prefix and layout as all booking writers.

```ts
const store = createPayloadStorage(payload, { collectionPrefix, layout, readLocalOccupancy, scope, req })
await store.transaction(async tx => {
  await tx.lock([resourceId], [])
  const resource = (await tx.resources([resourceId])).get(resourceId)
  if (!resource) throw Error('Unknown resource')
  const conflicts = await tx.busy([resourceId], startMs, endMs, Date.now())
  if (conflicts.length) throw Error('Resource already in use')
  await saveBlock(req, { scope, resourceId, startMs, endMs, units: resource.quantity })
})
```

The host authorizes the operation, obtains the correct capacity under lock,
implements `saveBlock`, commits on success and rolls back on error. For
full closures, update the units when changing the resource capacity. For
edits, lock the union of old and new resources in one call, recheck the
block revision and exclude only the block being replaced. Apply the same
protocol to imports, administrative writes and background jobs. A writer
that skips these locks can insert a conflict after the last occupancy read.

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

### Create a series inside a host checkout (2.0 RC.7)

If you already use `reservationSeriesPlugin`, keep its collections. For a
server-only installation, include `seriesCollection(namespace)` alongside
`...reservationCollections(namespace)` once. The helper adds only the private
series journal. Generate a Payload migration if your installation lacks
that collection. Use the same prefix and layout on every writer.

```ts
import { seriesInTransaction, type SeriesPrincipal } from '@akariworks/reserve-payload/series'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
import type { PayloadRequest } from 'payload'

async function purchase(
  req: PayloadRequest, context: SeriesPrincipal,
  options: Omit<Parameters<typeof seriesInTransaction>[1], 'context'>,
  input: Parameters<SeriesApi['create']>[0],
  link: (req: PayloadRequest, seriesId: string, index: number, bookingId: string) => Promise<void>,
) {
  const series = seriesInTransaction(req, { ...options, context })
  const created = await series.create(input)
  for (const { index, receipt } of created.occurrences) {
    await link(req, created.seriesId, index, receipt.id)
  }
  return series.get({ seriesId: created.seriesId })
}
```

Authorize the owner and start a transaction before calling this function.
Pass the same rules, outbox targets and `readLocalOccupancy` as ordinary
checkout. Keep every Local API write on the same `req`. Await the work
sequentially and have the host roll back on any error, including a failure
on the final document. Discard the helper when the transaction ends.
It exposes only `create` and `get`. A missing or replaced session fails with
`transaction_lost`. On PostgreSQL use READ COMMITTED for writes.

The host's `link` function should verify an existing link or insert one under
unique scoped keys for the booking and the series occurrence. Never book
the member again in a document hook. A retry of `create` returns the original
receipt. Read the current member state with `get` before updating any document.
Keep historical links or tombstones when deleting documents.

## Waitlists

Install the matching version of `@akariworks/reserve-waitlist`. Register `waitlistPlugin` from `@akariworks/reserve-payload/waitlist` once alongside the booking or series plugin. Use the same layout and collection prefix. Migrate the private waitlist collection before enabling the five customer routes. See the [Payload waitlist example](https://akariworks.dev/reserve/waitlist/#payload-3-and-4) for authorization and worker setup.

### Matching under load on PostgreSQL

The waitlist journal lock covers a whole scope. If foreground bookings
wait for pool connections, try [one active match per scope across all
replicas](https://github.com/akariworks-dev/reserve/tree/main/packages/examples/waitlist#payload).
Queue work before acquiring a connection. Measure both booking latency
and time to the first offer, since limiting matches can delay offers.

Before adding a host index, check how many people share an identical
preference. Compare query plans for a long queue, a short queue and a
queue whose entries have just expired but still have `kind: waiting`.
An index matching priority order can still visit every expired entry to
check `dueAt`. Measure write cost and tail latency alongside selection time.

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
