# @akariworks/reserve-waitlist

**Stable · 1.10.0.** Use the same version for every Reserve package.

```sh
npm install --save-exact @akariworks/reserve@1.10.0 @akariworks/reserve-postgres@1.10.0 @akariworks/reserve-waitlist@1.10.0 @akariworks/reserve-sdk@1.10.0 pg@8
```

## Reserve 2.0 configuration

Use matching local archives for the examples below. Set the hold duration under
`reserve.settings.holdMs`. The `pg` and `@types/pg` packages are optional peers.
Native PostgreSQL hosts install `pg@8` directly. TypeScript hosts also
install `@types/pg@^8.20.0` as a development dependency.

The [release archive](https://github.com/akariworks-dev/reserve/blob/main/docs/architecture/README.md#release-archive) links to the original 1.5 design for matching, expiry and series integration.

## Connect a host

Put booking settings, constraints, policies and plugins
under `reserve`. For example, use `reserve.constraints.maxActivePerOwner`
to apply the same owner quota as other writers. The queue rejects unknown
top-level options. The Payload waitlist plugin validates these options at
registration. Its authorizer returns identity and priority. Use
`context(owner, operation)` for trusted policy additions during matching or acceptance.

Custom adapters can use `createWaitlistFactory({ reserve, context })` from
`@akariworks/reserve-waitlist/adapter` once at startup. Call the returned
function with the authorized scope and the journal transaction callback.
The callback must provide joined booking storage. The existing
`bindWaitlist({ scope, reserve, context }, transaction)` binds a single scope.

Provision the native Reserve schema and catalog first. Run `installWaitlist(pool)` once during setup. Include `reserve_waitlist` in the same backup as `reserve_core` and any series data.

```js
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'

await installWaitlist(pool)
const worker = createWaitlist({
  pool, scope: 'clinic',
  reserve: { settings: { holdMs: 300000 } },
})
const customer = worker.forOwner(ownerId, priority)
const { entryId } = await customer.join({ plan, key: joinKey })
```

Derive the owner, scope and integer priority on the server. Pass the same Reserve configuration as regular checkout. For per-owner settings supply a synchronous `context` that returns the current timezone, policies, offering and provider snapshots. Load external data before entering the transaction. Only expose the owner methods through authenticated host routes.

### Who performed the hold or conversion?

By default the owner's identifier is the engine principal. Existing
one-argument callbacks keep working. To attribute holds to a matching
service, bind a verified service identity on the server. Return
`grants.actForOwner` only after authorizing the action for that owner.

```ts
import { createWaitlist, type WaitlistOptions } from '@akariworks/reserve-waitlist'

function matchingWorker(
  pool: import('pg').Pool, scope: string, reserve: WaitlistOptions['reserve'],
  serviceId: string, mayMatch: (owner: string) => boolean,
) {
  return createWaitlist({
    pool, scope, reserve,
    context(owner, operation) {
      if (operation !== 'match') return {}
      if (!mayMatch(owner)) throw new Error('Matching denied')
      return { principal: serviceId, grants: { actForOwner: true } }
    },
  })
}
```

Both `match` and `poll` report the operation as `match`. On an active offer,
`accept` converts the hold and `decline` or `leave` releases it. A trusted
checkout can provide the verified operator in the same way. Keep that
callback local to the authorized request. The entry and capacity still
belong to the owner. Never return `owner` or `scope` from the callback.

Authorize every request **before** calling `forOwner` or
`waitlistOwnerInTransaction`. A journal replay returns the original receipt
without calling the engine or the context callback. Joining, reading and
leaving a waiting entry also need no engine command. These operations
and replays need separate host audit records if you track the caller.
Waitlist webhooks keep their existing fields.

Use a concrete booking plan from the host, including consistent step IDs. The queue key covers the entire normalized plan. Higher priorities go first, then earlier join times, then entry IDs. Different plans competing for shared resources are separate queues. There is no priority guarantee across queues or against ordinary checkout.

## Flexible starts

For a single service, supply a start window instead of a fixed plan. Use ISO instants with explicit offsets. With `resourceIds`, the engine searches the host's local calendar and picks the earliest available start on one listed resource. The lower bound is inclusive and the upper bound exclusive. A visit can end after the window. Windows span at most 88 elapsed days and accept up to 100 distinct resource IDs. Use a fixed plan for multi-step visits.

```js
const window = {
  from: '2032-01-05T09:00:00+01:00',
  to: '2032-01-05T12:00:00+01:00',
  serviceId: 'visit',
  resourceIds: ['staff0', 'staff1'],
  guestCount: 1,
}
const waiting = await customer.join({ window, key: windowKey })
```

The service, time bounds, normalized resource choices, party size and optional `durationMinutes` determine queue membership. Overlapping windows have independent priority orders. A tentative search result must pass the engine's hold checks before the owner can receive an offer.

### A practitioner and one of several rooms (2.0 RC.5)

Use `resourceSets` when each alternative needs several resources together.
This customer wants the same practitioner in either room, in the morning or afternoon.

```js
const visit = {
  serviceId: 'massage',
  from: '2032-01-05T09:00:00+01:00',
  to: '2032-01-05T12:00:00+01:00',
  additionalRanges: [
    { from: '2032-01-05T15:00:00+01:00', to: '2032-01-05T17:00:00+01:00' },
  ],
  resourceSets: [['practitioner-7', 'room-a'], ['practitioner-7', 'room-b']],
}
const joined = await customer.join({ key: joinKey, window: visit })
```

Send exactly one of `resourceIds` and `resourceSets`. List 1–100 distinct
sets, each with 1–16 distinct IDs, covering at most 100 distinct resources
in total. Each listed set is a complete choice for every range. The engine
checks the service's required resources as well. Enforce mandatory pairings
in the server's booking policies on all checkout paths. A client can request
a subset or submit a different plan.

One search per visited range compares all allowed sets. The earliest start
wins. At equal starts the engine uses the first eligible set after sorting
IDs within sets and sorting sets lexicographically. Reordering either list
keeps the same queue and retry key. All-singleton sets normalize to the
equivalent `resourceIds` window. Read either field on waiting entries.

One entry can produce one offer. Its `plan.steps[0].resourceIds` identifies
the selected set. Acceptance rechecks that exact plan. If a concurrent
booking wins the race to create the hold, retry matching on a later pass.
If acceptance fails, check the current offer and deadline before retrying.
Upgrade all readers and workers before enabling `resourceSets`. Older
workers reject it. Existing entries need no migration.

### Several start ranges, one entry (2.0 RC.4)

Supply up to 15 additional ranges for the same service, resources, duration
and guest count. The first from/to pair also participates. For example, a
customer can accept a morning or an afternoon visit, with a gap at lunch.

```js
const alternatives = {
  ...window,
  additionalRanges: [
    { from: '2032-01-05T15:00:00+01:00', to: '2032-01-05T17:00:00+01:00' },
  ],
}
const entry = await customer.join({ key: alternativesKey, window: alternatives })
```

All ranges together, including gaps, must fit in 88 elapsed days. Matching
uses the earliest available start in the union. Normalization converts to
UTC, sorts by start and merges touching or overlapping ranges. A single
merged range retains the original queue and replay identity. Waiting ends
at the final upper bound. An offer has its own hold deadline. Closing that
offer closes the entry. Separate join keys can still create separate entries.

Upgrade every reader and worker before sending the new field. Older workers
reject it and can leave that queue unprocessed. No new table is required.
For a direct match pass the entire preference, including the additional ranges.
The worker searches each remaining disjoint range in order while holding the
queue head. If no start is available this can take up to 16 searches per entry.

From 2.0 RC.5, native PostgreSQL matching shares catalog
and owner reads within that attempt. Consecutive searches for the same
resources and buffered day range also reuse occupancy. A new day is read
only when reached. Calendars and policies still apply per search. Creating
the hold rechecks the plan using the original writer under lock. Payload
and custom journals retain their per-search reads, including host hooks.

## Offer and accept

After capacity changes, call `worker.match({ plan, key })` with the affected plan or run a periodic scan. The host schedules each pass. A pass attempts at most one offer per distinct plan or window. A later pass may fill additional places. Each offer commits separately.

```js
let after
do {
  const page = await worker.poll({ after, limit: 25 })
  for (const error of page.errors) console.warn(error.queue, error.code)
  after = page.after
} while (after)
```

In this source build, the native PostgreSQL poller defers a queue if another
transaction has locked its highest-priority eligible entry. It can still
process other queues on the page. A deferred queue produces no offer or
error. Start the next scheduled scan from the beginning after finishing
pagination. Direct `match` calls still wait for the queue head so concurrent
calls can fill multiple places. Payload retains its own serialization rules.

For a per-queue explanation use `worker.poll({ diagnostics: true })`.
This is a real scan that can expire entries and create offers. Each row in
`page.diagnostics` gives the queue key and one outcome. Default pages
omit this property. Treat queue keys as internal and avoid using them as
unbounded metric labels.

| Outcome | Meaning |
|---|---|
| offered | A hold and its offer were saved. |
| no_start | Search returned no eligible start in the allowed ranges. |
| slot_taken | The engine rejected the hold because capacity was taken. |
| deferred | No head could be acquired. A lock, expiry or a concurrent change can cause this. |
| error | The row includes the reservation error code, also present in page.errors. |

When the adapter supplies a join timestamp, headAgeMs reports elapsed
milliseconds since that entry joined, measured when attempting to read it.
This is not the time spent waiting for a database lock. Track repeated errors
and age by scope and queue on the host. A failing calendar source does not
grant permission to skip the first person. No owner, plan or entry identifier
is included in diagnostics.

The native poller pages through distinct queue keys using the existing
`waiting_order` index. It skips the remaining members of each queue and
rechecks the current head inside the offer transaction. This helps long
queues at the cost of extra index lookups for short queues. Native expiry
writes a batch of overdue entries and their events together. A failed
event insert rolls back the batch.

A poll has no caller-supplied key and creates no waitlist command receipts.
Each offer still writes its entry, hold and outbox event in one transaction.
Use `match` with a stable key when the caller needs to recover the exact
receipt. Custom journals must return the stored queue key from `page` and
serialize head selection in `next` or the surrounding transaction.

A missing calendar or policy rejection leaves the first waiting entry in place. Other plans can proceed. Review persistent errors because they can block that queue. A scan expires up to the page limit of overdue offers and waiting entries whose first visit has started. The engine stops counting expired holds even before cleanup.

```js
const entry = await customer.get(entryId)
if (entry.status === 'offered' && Date.now() < entry.expiresAt) {
  // Run only after the owner accepts the displayed offer.
  const result = await customer.accept({ entryId, revision: entry.revision, key: acceptKey })
  console.log(result.booking.id, result.booking.status)
}
```

Persist each command and its key before sending it. Replay that exact command after an uncertain result. A successful replay returns the original receipt even after later changes. An empty or occupied match returns null without recording a command. Use a fresh key for a new attempt. An offer may expire during the write or while the response is in transit. Check `expiresAt` before displaying it. The server checks the expiry at acceptance, including equality. A pending booking still follows the host's confirmation flow.

Use `decline` for an offer and `leave` for either a waiting entry or an active offer. Both take the same fields as `accept`. Decline, withdrawal and expiry close the entry. A new request joins at a new position.

## HTTP and SDK

Mount the Fetch handler on the server. Resolve the owner from a verified request and return null for anonymous requests. Supply the correct worker for the authorized tenant. Apply your application's CSRF protection when using cookies.

```js
import { createWaitlistHandler } from '@akariworks/reserve-waitlist'

export const handle = createWaitlistHandler({
  async resolveOwner(request, operation) {
    const actor = await authorize(request, operation)
    return actor ? workerFor(actor.scope).forOwner(actor.id, actor.priority) : null
  },
})
```

The SDK sends JSON POST requests to `/api/reserve/waitlist/` followed by `join`, `get`, `accept`, `decline` or `leave`. Only `join` returns 201. The other successful operations return 200. No worker routes are mounted.

Pass the entry ID returned by `join` to the same owner's client.

```ts
import { createWaitlistClient } from '@akariworks/reserve-sdk/waitlist'

const client = createWaitlistClient()
export function readEntry(entryId: string, signal?: AbortSignal) {
  return client.get({ entryId }, signal)
}
```

## Payload 3 and 4

Install the matching `@akariworks/reserve-payload` archive with the Payload database adapter. Add `waitlistPlugin` once alongside the existing booking or series plugin. Match the collection prefix, storage layout, policies and calendar configuration. Migrate the private waitlist collection and include it in backups.

```ts
import { createPayloadWaitlist, waitlistPlugin } from '@akariworks/reserve-payload/waitlist'

const options = { layout: 'indexed' as const, reserve: { settings: { holdMs: 300000 } } }
const plugin = waitlistPlugin({
  ...options,
  authorizeWaitlist: req => req.user ? { scope: 'clinic', principal: String(req.user.id) } : null,
})
const worker = createPayloadWaitlist(payload, { ...options, scope: 'clinic' })
```

On PostgreSQL the Payload adapter serializes waitlist changes per scope. The native adapter locks individual entries. A request joining a Payload transaction propagates errors so the host can roll back all changes. Run worker operations independently of that transaction.

## Webhooks

Configure one trusted HTTPS destination via `webhook: { endpoint, secret }` on the worker. Use a secret of at least 16 characters. Call `await worker.drain({ limit: 25 })` periodically. Each event contains a type such as `waitlist.offered`, an event ID, entry ID, revision, status and expiry. The signed JSON envelope contains `scope`, `event` and `deliveryId`. Verify `X-Reserve-Signature` as `sha256=` followed by the hexadecimal HMAC-SHA256 of the raw request body. Deduplicate by `Idempotency-Key`.

The worker leases an event for 90 seconds and sends it outside the database transaction. Delivery is ordered per entry. A superseded or expired offer is skipped. Recheck the latest entry before contacting an owner. Transient errors retry after 1, 2, 4, 8, 16, 32 and 64 seconds. An offer retry is due no later than its expiry so the next drain can skip the stale offer and process the expiry event. Permanent failures and the eighth failed attempt stop delivery for that event. Monitor the returned `stopped` and `lost` counts. A lost lease may result in redelivery.

### Stopping delivery in 2.0

Pass an AbortSignal to `worker.drain({ limit: 25, signal })`. Stop scheduling
new drains, abort the signal and await all active drains before closing
the database pool. A custom fetch implementation must honor the signal or
settle within its own deadline. The signal applies to webhook delivery only.

A successful response is acknowledged even during shutdown. If sending
fails while the host signal is aborted, the worker makes the same event
immediately available and restores the attempt. The drain rejects with the
abort reason after the transaction finishes. A failed database write
propagates its own error and may leave the lease active until expiry.
A webhook timeout without host cancellation uses the normal retry policy.

Custom journals must handle `finish(eventId, token, 'interrupted', due)`
before enabling cancellation. Check the current token, clear the lease,
undo the increment from `claim` and keep the event pending at `due` in one
transaction. Leave later revisions blocked. A stale token must change nothing.

## Verify

From `packages/`, run `npm run check` and then `node --test contract/waitlist.test.js contract/waitlist-postgres.test.js` with `RESERVE_TEST_PG` pointing to a disposable local PostgreSQL database named `reserve_contract` on `127.0.0.1`.

[Documentation](https://akariworks.dev/reserve/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/waitlist) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)

## Accept an offer in the host transaction

For a Payload request with an active transaction, import
`waitlistOwnerInTransaction` from `@akariworks/reserve-payload/waitlist`.
The application authorizes the owner and must roll back on errors.
See the Payload adapter README for the application document example.

### Native PostgreSQL

Use `waitlistOwnerInTransaction` when
the application needs to save a booking reference or schedule work atomically
with acceptance. For ordinary acceptance use `worker.forOwner(owner).accept`.

```ts
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { waitlistOwnerInTransaction } from '@akariworks/reserve-waitlist'

const result = await withPostgresTransaction(pool, async tx => {
  const customer = waitlistOwnerInTransaction(tx, { scope, owner, reserve, context })
  const accepted = await customer.accept({ entryId, revision, key })
  await saveBookingReference(tx.client, accepted.booking)
  return accepted
})
```

Derive the owner and scope from a trusted request. Pass the same rules and
per-owner context used by the queue. The bound object exposes only `get`
and `accept` and is valid inside the callback. Await each call before
returning, including retries. An acceptance replay still needs the host
connection to lock the command and read its receipt. A failed operation
aborts the transaction even if the callback catches the error. Make host writes
idempotent too, since an acceptance replay returns its original receipt.
Read current booking status before further work. Keep external calls outside
this transaction. For paid offers, restrict all alternate acceptance and
confirmation routes in the host application.
