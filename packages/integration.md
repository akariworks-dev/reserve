# Connecting a host application

Use this guide with the [standalone engine](./README.md).

[Setup](#install-the-reserve-packages) · [Checkout](#bind-checkout-and-policies) · [Planning](#find-a-complete-plan) · [Plugins](#register-plugins) · [Delivery](#poll-queued-deliveries) · [Monitoring](#observe-decisions-and-deliveries) · [Upgrade](#upgrade-to-reserve-20) · [Import](#import-historical-claims)

## Install the Reserve packages

Reserve 2.0 is under development. Use Node 26.13.1 or later and build all ten packages from the same checkout.
For the published release, see [Install from npm](#install-from-npm).

## Build from source

Run these commands from the repository root.

```sh
cd packages
npm ci
npm run pack:local
(cd dist && sha256sum --check SHA256SUMS)
```

On macOS, use `shasum -a 256 -c SHA256SUMS` inside `dist/` if `sha256sum` is unavailable.

Install the generated archives for the engine, contracts and your adapters together in the host.
Include the matching SDK archive in browser applications. The development builds still use
the previous version number, so verify the resolved paths in your lockfile.

### PostgreSQL peers on the 2.0 development branch

The PostgreSQL, recurrence and waitlist packages declare `pg` and
`@types/pg` as optional peers. For native PostgreSQL, install `pg@8`
and add `@types/pg@^8.20.0` to TypeScript development dependencies.
The series preview and custom workflow adapter imports need neither.

Import `previewSeries`, `previewAvailability` and the `PreviewContext` type
from `@akariworks/reserve-recurrence/preview`. The two functions moved
from the package root. To preview changes to a stored series, keep using
`previewCancellation` and `previewSeriesMove` from the native entry point.

### Native time handling on the 2.0 development branch

The engine, recurrence and waitlist use native Temporal on Node 26.13.1 or later.
This requirement applies to the development branch. The released 1.10.0
packages retain their existing runtime support. SDK and contracts still
exchange ISO strings. Journal timestamps retain three fractional digits.
No database conversion is needed.

A series rejects a visit in a missing local hour. Choose an explicit
exception for that date. A repeated hour accepts either fold. Schedule
boundaries keep the existing gap rules, including transitions at midnight.

## Install from npm

For the **stable 1.10.0 release** use the [published API guide](https://github.com/akariworks-dev/reserve/blob/reserve-v1.10.0/packages/integration.md).
The 2.0 examples below require the local build.

```sh
npm install @akariworks/reserve@1.10.0 @akariworks/reserve-postgres@1.10.0 pg@8
```

## Calendar preview

**Experimental.** Install the calendar archive alongside the engine and storage adapter.
Test busy imports and booking exports on a dedicated account before production use.

Use the [calendar adapter example](./calendar/README.md) to bind a resource,
refresh all pages outside the booking transaction and pass fresh snapshots to
each request. Configure `constraints.requiredCalendars` even during outages. An incomplete
refresh keeps the previous data until its original expiry. The default store
is scoped to a single process. Use the PostgreSQL store for multiple workers. The Google FreeBusy adapter reads one calendar with a host-provided OAuth token. The Microsoft Graph adapter reads one Outlook schedule with a delegated work or school account.

### Export confirmed steps

The optional [calendar outbox plugin](./calendar/README.md#export-confirmed-steps)
creates, updates and removes private copies in Google Calendar or Outlook.
The host supplies an OAuth token with write permissions and polls the outbox.
Copies appear as free so they do not return as external conflicts. External edits
never change a booking. Keep the same consumer name and binding across retries.

## Choose an entry point

On the 2.0 branch, the root of `@akariworks/reserve` exports
`createReserve`, `ReservationError` and `ConfigurationError`. Its eight
type exports are `Host`, `RequestContext`, `ReserveOptions`, `Settings`,
`BookingDefinition`, `CalendarSnapshot`, `ReserveObserver` and
`ReserveObservation`. Use `Host` for the result of `createReserve`.
For a request handler that only receives the bound booking API, use
`Engine` from `@akariworks/reserve-contracts`.

Update imports when upgrading the engine and adapters together.
The following table covers common migrations.

| Import path | Functions and classes | Types |
| --- | --- | --- |
| `@akariworks/reserve/adapter` | `createBookingFactory`, `createReserveFactory`, `createReservationEngine`, `assertRequestFields`, `ConfigurationError` | `EngineOptions` |
| `@akariworks/reserve/admin` | `validateCatalog`, `validateSchedules`, `capacityConflicts`, `importClaims` | `CatalogIssue`, `CapacityConflict`, `HistoricalClaim` |
| `@akariworks/reserve/extensions` | `bookingWindowPolicy`, `definePlugin`, `PermanentDeliveryError`, `ConfigurationError` | `ReservePlugin`, `RuleSet`, `Constraints`, `PolicySet`, `BookingPolicy`, `TransitionPolicy`, `EventConsumer` |
| `@akariworks/reserve/storage` | `effectiveStatus` | `Storage`, `Transaction`, `Claim`, `Catalog`, `Allocation`, `Service` |
| `@akariworks/reserve-contracts` | `operations`, `normalizePlan`, `instant` | `BookingPlan`, `BookingStep`, `Receipt`, `Engine` |
| `@akariworks/reserve/worker` | `createEventDispatcher`, `createReserveMetrics`, `createTransactionMetrics`, `isPermanentDeliveryError` | `ReserveOutbox`, `DrainOptions`, `OutboxHealth`, `OutboxReport`, `QueryWork` |

All slash subpaths ship in the engine package. Applications importing
wire contracts directly should declare `@akariworks/reserve-contracts`
as a dependency.

| Host task | Entry point |
| --- | --- |
| Call the HTTP API from a browser | `createReserveClient` from `@akariworks/reserve-sdk`. Import runtime validators and `ReservationError` from `@akariworks/reserve-contracts`. HTTP errors use the SDK's `ReserveApiError`. |
| Configure the server once | `createReserve({ storage, ...options })` from `@akariworks/reserve`. Pass a function that opens storage for an authorized scope. |
| Join a host transaction | Use the [1.6 factory](./README.md#native-postgresql) or [explicit transaction binding](./integration.md#bind-an-existing-transaction). |
| Use a single store with an explicit actor | `createReservationEngine({ storage, actor })` accepts a storage instance. Use the higher-level factories for offerings, plugins and the outbox. |
| Edit the catalog | Call `reserve.forAdmin` after checking the grant for this scope. Use `@akariworks/reserve/admin` for `CatalogCapacityError`. |
| Write a plugin or adapter | Use `@akariworks/reserve/extensions` for plugins and `@akariworks/reserve/storage` for adapter types. |

In the examples, `createReserve` takes a storage factory while standalone `importClaims`
and `verifyStorage` take a store for one scope. Derive the scope, principal
and grants from trusted server state. Keep transaction-bound instances inside
their callback. Await every operation there, including work started by a
helper. A retained transaction method can fail with `transaction_lost` (503)
after commit or rollback. Open a new transaction for later work. When
joining a Payload request, propagate errors to the host so it can roll back.

## Scoped PostgreSQL checkout on the 2.0 development branch

Use `withPostgresScope` to include host SQL in the same checkout as a
booking or waitlist acceptance. This helper returns an outcome for both
success and failure. Check its status before returning a receipt.

```ts
import { withPostgresScope } from '@akariworks/reserve-postgres'

export async function bookOrder() {
  const result = await withPostgresScope(pool, async tx => {
    const checkout = reserve.inTransaction(tx).forRequest(verifiedContext)
    const receipt = await checkout.bookings.create({ key, plan })
    await tx.query(
      'INSERT INTO orders (scope, booking_id) VALUES ($1, $2) ON CONFLICT (scope, booking_id) DO NOTHING',
      [verifiedContext.scope, receipt.id],
    )
    return receipt
  })

  for (const issue of result.cleanup) reportCleanupPhase(issue.phase)
  if (result.status === 'unknown') return reconcileOrder(verifiedContext, key)
  if (result.status !== 'committed') throw result.cause
  return result.value
}
```

The example assumes a host-owned orders table with a unique key on scope
and booking ID. Use a separate idempotency key for more complex host work.
Report cleanup failures through a non-throwing observer. Keep driver errors
and query data out of HTTP responses.

| Status | Meaning | Host action |
| --- | --- | --- |
| committed | The server confirmed COMMIT | Use the returned value even if releasing the client failed |
| not_started | Checkout or BEGIN failed before host work started | Investigate connection or setup failure |
| rolled_back | PostgreSQL confirmed rollback | Handle the cause. Retry the whole checkout only for a retryable failure |
| unknown | No definitive completion response | Reconcile durable records using the original keys before further action |

The first recorded failure is preserved even if the callback catches a
failed query. A failed rollback or release appears separately in `cleanup`.
No callback is automatically retried. The scope accepts SQL text and an
optional values array. It exposes no raw client, streaming API or release
method. Use trusted application statements only. Never submit transaction
control or multiple statements through the helper. It tracks statement
lifetime and does not parse SQL.

Await all queries and commands. At callback exit the scope closes admission.
Outstanding tracked SQL drains before rollback. Work which has not submitted
a statement cannot be detected until it attempts to use the closed scope.
A stalled query can delay cleanup. Configure database timeouts at the host.

The original helper below retains raw client access. A release exception
emits a generic `RESERVE_RELEASE_FAILED` warning and preserves the primary
result. Existing callers can migrate by replacing `tx.client.query` with
`tx.query` and handling the returned outcome. Both helpers share the same
checkout implementation and work with `waitlistOwnerInTransaction`.

## Experimental PostgreSQL locking in 2.0

The default `locking: 'resource'` serializes writes on each resource row.
For workloads that book the same resource on different days, try
`createPostgresStorage(pool, { scope, locking: 'resource-day' })`.

Only standalone `bookings.create` and `holds.create` with fixed resources
use the optimization. The adapter takes shared catalog locks and ordered
transaction advisory locks for each scope, resource and UTC day touched by
a buffered allocation, including required pools. An interval ending exactly
at midnight excludes the next day. Two disjoint visits on one UTC day can
still wait. Above 64 distinct keys the entire command uses resource locks.
For a single busy day, `locking: 'resource-time'` takes shared advisory
locks on the same UTC day keys, then exclusive advisory locks on all
five-minute UTC buckets touched by each buffered resource interval.
For example, 09:00–09:05 and 09:05–09:10 can proceed independently
without buffers. Two disjoint visits inside one bucket can still wait.
A 60-minute visit starting on a grid boundary uses 12 time keys plus
one shared day key per resource. Keep the bucket width and hash namespace
identical across deployments. Changing either during a rolling upgrade
could allow concurrent overlapping writes.

The adapter determines the lock set before issuing SQL. If day and time
keys together exceed 64, it uses exclusive day locks instead. If more
than 64 days are required across resources, it locks resource rows.
Resource writers conflict with the shared row locks. Day writers conflict
with the shared day locks. This allows all three modes to coexist.
Keep READ COMMITTED for the fresh occupancy read after a wait.

Automatic assignment, changes, generic storage transactions and host
transactions retain resource locks. This prevents a joined create followed
by a cancellation from needing to upgrade a shared resource lock. The
optional storage method `singleCreate` owns one independent checkout.
Adapters that join transactions should omit it. Spreading native storage
omits this method and preserves the default resource protocol.

Measure contention, WAL and MultiXact activity under your workload before
adopting this option. Short local runs are described in the
[lock trial](./experiments/lock-days/README.md).

## Bind an existing transaction

See the [PostgreSQL factory example](./README.md#native-postgresql) for the adapter API.
A host that already uses `createReserve` can reuse
its compiled configuration for a checkout.

```ts
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'

const reserve = createReserve({
  storage: scope => createPostgresStorage(pool, { scope }),
  settings: { slotStepMinutes: 15 },
})

const receipt = await withPostgresTransaction(pool, async tx => {
  const checkout = reserve.inTransaction(tx).forRequest(verifiedContext)
  const booked = await checkout.bookings.create({ key, plan })
  await persistOrder(tx.client, booked)
  return booked
})
```

The host supplies an active transaction with a `storage(scope)` method.
Reserve resolves the authorized scope on each call to `forRequest`.
A store must report `joined: true` or binding fails with
`joined_storage_required` (503). The adapter must pin the correct database
session and reject late access. The marker alone cannot verify either.
Keep both the binding and the returned API inside the callback, propagate
errors and await every operation. Use an idempotent order write for retries.
The native PostgreSQL helper rolls back with `transaction_lost` if a joined
storage transaction is still running when the host callback returns.
Reserve also rejects a storage callback that returns
with writer SQL or a bulk delivery append in flight. Its writer expires when
that callback ends, even if the host keeps the session open. Start a new
storage callback on the same host binding for the next command. These checks
cannot track detached host queries or work that has not entered storage yet.

A PostgreSQL host callback that returns while
Reserve SQL is pending also rolls back with `transaction_lost`. This includes
reads through joined storage. The adapter closes access to new queries and
waits for issued operations to settle before rollback. Await your own
`tx.client.query` calls separately. The adapter cannot track raw client use.

With Payload, use the writer only inside its storage callback, even when
the host request remains active. Await all writes and propagate errors to
the owner of the transaction. If the host opened the session, it must roll
back on failure. Keep collection hooks bounded and independent of commit
or rollback. Waiting for the enclosing transaction in a hook can deadlock
the checkout.

Keep `req.payload` and `req.transactionID` intact throughout Local API
calls. The adapter rechecks the original
session before each Local API mutation, including consecutive indexed
allocation writes. A session change can fail a command with
`transaction_lost`. If the host owns the transaction, roll back the
original session before retrying with the same command key.

### Payload transaction reporting on the 2.0 development branch

Pass `onTransaction` to `createPayloadStorage` or the booking, series or
waitlist plugin to observe individual storage transactions. The observer
gets a frozen event without a request, session ID, receipt or error details.
Observer exceptions and rejected promises do not change the result.
A request can have multiple storage transactions or none.

```ts
const storage = createPayloadStorage(payload, {
  scope,
  onTransaction(event) {
    if (event.status === 'unknown') {
      metrics.increment('reserve.payload.unknown', {
        phase: event.phase,
        rollback: event.rollback,
      })
    }
  },
})
```

| Owner | Status | What the adapter observed |
| --- | --- | --- |
| host | returned | Joined work returned. The host still controls commit |
| host | failed | Joined work or session validation failed. Propagate the error to the host |
| reserve | not_started | No owned work started |
| reserve | commit_returned | Payload's commit helper completed successfully |
| reserve | unknown | Work or commit failed. The adapter cannot attest the final database state |

For `unknown`, the phase identifies where execution failed. A rollback
marked `requested` means Payload's cleanup helper returned. Payload can
suppress errors from the database, so this does not confirm rollback.
A `failed` cleanup threw and the primary error still reaches the caller.
A `skipped` cleanup means the original session was absent or replaced.
This can happen after a successful database commit followed by a lost
response. Reconcile using the original idempotency key before retrying.

The PostgreSQL, Payload and in-memory adapters reject the transaction even
if the callback catches a writer error. This includes conflicts detected
after a successful SQL statement, such as a schedule update affecting no
rows. Handle these errors outside the transaction and retry in a fresh one.
The host remains responsible for rolling back its own transaction. Do not
use a diagnostic callback to trigger external side effects.

### Recovering a checkout

If the connection drops during `COMMIT`, PostgreSQL may have saved the
entire checkout even though the helper rejected. Retry the whole checkout
in a fresh transaction with the same scope, principal, command key and
input. Use the same order identifier for host writes. Reserve deduplicates
its own command only. Keep external effects in an outbox.

On the 2.0 branch, `reserve.inTransaction(tx)` exposes only `forRequest`.
Pass the detached `reserve.inTransaction` function to checkout helpers.
Its type is `ReturnType<typeof createReserve>['inTransaction']`. The
adapter only needs to return joined `BookingStorage`. The application
still verifies identity, scope and grants. Queued deliveries are saved
with the booking. Run workers on the independent host after commit.

For 1.x callers using `joined.forAdmin`, move ordinary catalog changes to
`reserve.forAdmin(verifiedAdmin)`. If provisioning and the first booking
must commit together, bind a separate trusted factory to the same full
storage inside the callback. Use the same catalog settings as the host.
Keep the factory and administrative grant outside the checkout helper.

```ts
import { createReserveFactory } from '@akariworks/reserve/adapter'
import { requirePostgresCommit, withPostgresScope } from '@akariworks/reserve-postgres'

const provision = createReserveFactory({ settings })
export async function provisionAndBook() {
  const outcome = await withPostgresScope(pool, async tx => {
    const admin = provision(scope => tx.storage(scope)).forAdmin(verifiedAdmin)
    await admin.catalog.apply(catalog)
    return reserve.inTransaction(tx).forRequest(verifiedContext).bookings.create(input)
  })
  return requirePostgresCommit(outcome)
}
```

## Register storage once

When the host already owns HTTP routes and authorization, register only
the collections in Payload. This avoids duplicate endpoints and lets an
older plugin continue to own its original collections during a rehearsal.

```ts
import { createPayloadStorage, reservationCollections } from '@akariworks/reserve-payload'

const namespace = { collectionPrefix: 'calendar-v2' }
const collections = reservationCollections(namespace) // append to config.collections
const storage = createPayloadStorage(payload, {
  ...namespace, scope: organizationId, layout: 'embedded',
})
```

Use the same prefix for configuration, provisioning, imports, queries and
commands. The default remains `reserve`. Prefixes must be lowercase
kebab-case, start with a letter and fit in 24 characters. Changing a prefix
points to different collections and requires a schema migration.
If using the supplied HTTP plugin, pass the prefix to `reservationPlugin`
instead of registering the collections again. Its URL stays at /reserve.

A scope is the boundary for occupancy, identity and idempotency. Share one
scope and one resource ID across all locations sharing the same worker.
Represent rooms as distinct resources. Check location membership, service
eligibility, assignment windows and permissions on the server.

## Synchronize the catalog

```ts
const changes = await storage.syncCatalog({
  resources: [{
    id: 'worker-17', quantity: 1, capacityMode: 'per-reservation',
    role: 'provider', scheduleMode: 'required', serviceAccess: 'selected',
    services: ['consultation'], schedules: initialSchedules,
  }],
  services: [{
    id: 'consultation', durationType: 'fixed', duration: 60,
    durationOverride: { min: 30, max: 90 }, requiredResources: [],
  }],
})
```

Each call is a patch of **complete rows**. Omitted IDs are untouched.
Deactivate an item by sending its complete row with `active: false`.
Keep retired rows for historical allocation references. Avoid projecting an
empty service list as an active worker with no assignments, since the engine
treats an empty list as unrestricted. References must exist or be included
in the patch. Results count created, updated and unchanged rows.

Existing schedules belong to their own revision stream. Synchronization
initializes them on insert and leaves existing schedules unchanged. Use
`setSchedules(id, validatedSchedules, expectedRevision)` for later edits.
For optimistic catalog writes, read `catalogRevision` from the row and
include it on update. Missing revisions on old seed rows count as zero.
Omit the revision only for an authoritative, serialized catalog source.
An outdated revision returns `stale_catalog` (409). A duplicate catalog
insert or an update targeting a missing row returns `catalog_changed` (409)
in the built-in adapters. Roll back the host transaction on either conflict.
Refresh state before retrying concurrent updates.
Use the host transaction for multi-step sync when needed.

### Resource rules

| Field | Behavior |
|---|---|
| `scheduleMode` | `required` needs the resource's own open hours. `optional` applies any active schedules and otherwise shares the team's hours. `capacity-only` ignores this resource's schedule, including exceptions. Each step still needs at least one scheduled resource. |
| `serviceAccess` | `selected` enforces the services list, even for mandatory pools. An empty list grants nothing. `none` disables the resource for every service. `all` allows any service. |
| `role` | An optional string assigned in the trusted catalog. Policies receive the catalog value. |

Omitting these settings preserves the earlier schedule and service rules.
In particular, an empty services list without `serviceAccess` is unrestricted,
and mandatory pools can still be added automatically. Use an explicit access
mode when projecting unassigned staff.

Reducing quantity or changing capacity mode rechecks future occupancy under
the resource locks. Existing units and buffered intervals are preserved.
The default rejects over-capacity changes with `CatalogCapacityError`
(`capacity_conflict`, 409). Its `conflicts` entries contain `resource`,
`quantity` and `peak`. An authoritative host that has reviewed the conflicts
can call `syncCatalog(patch, { onCapacityConflict: 'preserve' })` and inspect
the returned `conflicts`. The host remains responsible for resolving them.

## Check the catalog

Run this server-side with the same definitions and rules as the booking application.
Obtain the grant from the host's authorization decision for the selected scope.

```ts
if (!canEditCatalog) throw new Error('Forbidden')
const { catalog } = reserve.forAdmin({
  scope: organizationId, grants: { manageCatalog: canEditCatalog },
})
const issues = await catalog.check(patch)
for (const issue of issues) {
  if (issue.code === 'too_many_resources') {
    console.warn(issue.definition, issue.count, issue.limit)
  }
}
if (!issues.some(issue => issue.severity === 'error')) await catalog.apply(patch)
```

`check()` reads the services and resources referenced by the latest registered
version of each offering in this scope, including mandatory pools. `check(patch)`
overlays complete incoming rows and checks their references too. The check never
writes. It does not scan unrelated rows, older versions or live availability.
For free-form installations, pass the catalog rows you want to check.

Malformed rows throw the same validation errors as `validateCatalog`. Valid rows
can produce the following `CatalogIssue` entries.

| Severity | Code | Action |
| --- | --- | --- |
| Error | `unknown_service` or `unknown_resource` | Check `serviceId` or `resourceId` against the scoped catalog or add the missing row to the patch. |
| Error | `flexible_duration_conflict` | The active service's `minimum` exceeds the configured `maximum` in minutes. Adjust its duration or `settings.maxFlexibleDuration`. |
| Warning | `too_many_resources` | The unfiltered offering needs more than 132 distinct resources including pools. Pass narrower `steps` to `findPlans`. A smaller result limit alone cannot reduce the resource set. |

A check is advisory. `apply` still enforces references in the patch, revisions
and capacity under its normal transaction rules. The configured admin also
rejects incompatible active flexible services in incoming rows. Direct adapter
imports lack the application's duration settings. Check those rows separately.
Booking operations always read the live catalog.

## Bind checkout and policies

Use the same settings, constraints and policies across all checkout paths.

## Migrate configuration to 2.0

The following examples use the 2.0 workspace. Keep the 1.x syntax for a
released 1.x installation. Upgrade the host, plugins, Payload routes,
recurrence and waitlist writers together. Use the same nested fields for
the direct adapter and the compiled host.

| Previous input | 2.0 input | Who supplies it |
| --- | --- | --- |
| `rules.slotStepMinutes`, `maxFlexibleDuration`, `holdMs`, `pendingMs`, `pendingUntil`, `rescheduleStatus` | Move all six under `settings` | Host only |
| Owner limit and both notice periods in `rules` | `constraints.maxActivePerOwner`, `constraints.cancellationNoticeMinutes`, `constraints.rescheduleNoticeMinutes` | Host and plugins |
| Plugin calendar requirements | `constraints.requiredCalendars` | Host and plugins, plus version-specific requirements on definitions |
| `policies: [...]` | `policies.booking` | Host, plugins and trusted request context |
| `transitionPolicies: [...]` | `policies.transition` | Same sources, each entry needs a unique code and an `allows` function |
| Flat direct adapter and Payload rule fields | Group under `settings` and `constraints` as above | Host |

Replace the root type `Rules` with `Settings` for engine settings.
Import `RuleSet`, `Constraints`, `PolicySet` and the named `TransitionPolicy`
from `@akariworks/reserve/extensions`. A `RuleSet` contains optional
`constraints` and `policies`. A plugin adds a name and optional consumers.
Wrap each anonymous transition callback as `{ code: 'future_move', allows: fn }`.
The former `TransitionRule` object now has the name `TransitionPolicy`.
Use `TransitionPolicy['allows']` for the callback type.

The five helper exports below were removed. Stop writers, update the
configuration offline and restart all writers with the same effective
limits. These changes do not rewrite claims, events or command receipts.

| Removed helper | Replacement |
| --- | --- |
| `ownerQuota({ maxActive })` | `constraints.maxActivePerOwner` |
| `cancellationWindow({ hours })` | `constraints.cancellationNoticeMinutes` in whole minutes |
| `rescheduleWindow({ hours })` | `constraints.rescheduleNoticeMinutes` in whole minutes |
| `requireCalendar(binding)` | Add only `{ code, maxAgeMs }` to `constraints.requiredCalendars` |
| `bookingWindow(options)` | Add `bookingWindowPolicy(options)` to `policies.booking` |

When merging existing values, take the smallest owner limit, longest
notice per action and smallest maximum age per calendar code. Review
fractional hours manually. For example, use 90 minutes for 1.5 hours.
Moving a policy before another veto can change the first denial. To keep
its original position, replace that plugin in place with
`{ name: 'booking-window', policies: { booking: [bookingWindowPolicy(options)] } }`.

Payload booking and series routes share a startup snapshot. Recreate
the routes to change configuration. Keep `clock` and `newId` off Payload
route options. The queue's nested `reserve` and `createBookingFactory` take
`BookingOptions` from `@akariworks/reserve/adapter`. Keep `outbox` targets
on writers and set `delivery` only on the dispatching host.

Use a single
registration for each policy. The engine runs each family in host, plugin
and request order, stopping at its first veto. A request can add vetoes
but cannot supply settings or constraints. Pass plain request context fields
only. Configuration errors identify the failing field, for example
`plugins[0].policies.transition[0].actions[1]`.

Before upgrading JavaScript callers, check the object **after** spreading
options. Reserve rejects flat settings and constraints, including
`maxActivePerOwner`, even when they came from another object.

| Boundary | Where to configure the owner limit |
| --- | --- |
| Host, direct engine, Payload booking and series plugins | `constraints.maxActivePerOwner` |
| Native series or custom series journal | `constraints.maxActivePerOwner` on the series context |
| Native waitlist, Payload waitlist and custom queue journal | `reserve.constraints.maxActivePerOwner` |
| Request authorizer or per-owner waitlist context | Configure the limit on the writer before binding the request |

For native PostgreSQL, run the updated `installPostgres(pool)` with the
schema owner **before deploying the new reader**. Both owner reads require
`reserve_core.owner_activity_upper_bound_v1(jsonb)`. Check the runtime role's EXECUTE
privilege if the database restricts default function grants. Schedule a
maintenance window for an existing database because building
`claims_owner_activity_v1` can block writes. The installer leaves an existing
`claims_owner` index intact for older readers. Keep it through the rollback
window and review other queries before retiring it.

Treat the bound function and its index as a versioned pair. The installer
rejects a conflicting function body or an invalid index with the same name.
For a new calculation, provision a new pair before switching readers.
Replacing a function in place leaves previously indexed values unchanged.

The index calculates a time bound when a claim changes. This increases
write cost and helps most when owners have many past visits. The bound
includes cleanup time. Only the engine decides whether a visit still counts
against the quota.

Storage adapters may implement `Reader.ownerActivity` to avoid loading full
claims for quota checks. Return one entry per claim with all unbuffered line
ends, including simultaneous steps. Keep the same scope, owner and transaction
as `ownerClaims`. Reserve rechecks expiry after reading and excludes the
current visit during a move. A reader that adds tentative visits must include
them in both methods or omit `ownerActivity` and rely on `ownerClaims`.

Series contexts accept engine options for series and the adapter's pool,
storage or transaction. Keep unrelated application fields outside the
context. A waitlist accepts `scope`, `reserve`, `context` and `webhook`
after adapter-specific options have been removed. The Payload waitlist
compiles the booking configuration when the plugin is registered. Supply
per-owner policies through `context(owner)`. The Payload waitlist authorizer
supplies only identity and optional priority. Remove `policies`, `grants`,
`timezone`, `providers`, `offering` and `externalBusy` from its result.
The series authorizer accepts request policies, timezone, providers and
offering. Omit `grants` and `externalBusy` there. Unsupported fields listed
here yield `unknown_field` even when explicitly set to undefined.

Payload compiles booking and series configuration together at registration.
Register again to change static definitions, constraints or plugins. Each
request binds its own identity and transaction. A custom journal adapter
can use `createRequestFactories` from `@akariworks/reserve/adapter` once,
then call `series({ scope, actor, ... })` for each operation and pass the
result with its transaction to `executePreparedSeries` from
`@akariworks/reserve-recurrence/adapter`. Never reuse a prepared request
across operations. The existing `executeSeries` accepts a complete context
and compiles it per call.

Stop writers, back up data and compare effective limits, timeouts, calendars
and policy codes before cutover. Check replay with existing keys and confirm
that active holds retain their deadlines. This configuration change preserves
claim, receipt, journal and event formats. Keep the effective owner limit in
the separate historical import options.

For a single authorized actor and scope, the direct adapter takes a storage
instance. Use the same nested options as the host. Pass a booking policy
directly when the adapter owns no plugin registry.

```ts
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'

const engine = createReservationEngine({
  storage: storage(scope),
  actor: principal,
  settings: { pendingMs: 120_000 },
  constraints: { maxActivePerOwner: 3 },
  policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 60 })] },
})
```

## Bind a request

```ts
import { createReserve } from '@akariworks/reserve'

const reserve = createReserve({
  storage: scope => createPayloadStorage(payload, { ...namespace, scope, serialize: useSQLite }),
  settings: { pendingUntil: 'start', rescheduleStatus: 'pending', slotStepMinutes: 15 },
  constraints: { maxActivePerOwner: 3 },
  policies: {
    booking: [{ code: 'group_size', allows: ({ steps }) => steps.every(s => s.guestCount <= 6) }],
    transition: [{
      code: 'future_move',
      actions: ['reschedule'],
      allows: ({ claim, nowMs }) => claim.lines.every(line => line.startMs > nowMs),
    }],
  },
})
const engine = reserve.forRequest({
  scope: organizationId, principal: verifiedAccount, owner: verifiedOwner, timezone: locationTimeZone,
  grants: { actForOwner: canRepresentOwner, allowDurationOverride: mayChangeDuration },
  providers: [calendarSnapshot],
})
```

The host verifies membership, action permissions, delegation and all referenced IDs before calling the engine.
Use a fresh request context per authorization decision. An omitted owner defaults to the principal.
The receipt namespace includes scope, principal and key. A change of beneficiary with the same key
fails with `key_reused`. Pass the same verified request context from Payload's `authorize` callback.
Never spread the request body into it. A principal with permission to act for an owner still needs a
server-side check for the specific action. In particular, guard confirmation and staff-only workflows.

### Identity across booking, series and queue operations

Give each physical capacity pool a consistent `scope` across all writers.
Use stable, opaque identifiers. Reserve compares strings exactly and counts
up to 128 UTF-16 code units. Empty strings, NUL and lone surrogates are
invalid. Keep case and normalization consistent in the host. Reject invalid
input before encoding it as UTF-8. Replacing a lone surrogate with U+FFFD
can merge two distinct keys.

| Value | Meaning | What must stay stable |
| --- | --- | --- |
| `principal` | Verified executor of a booking or hold command | Reuse for retries of that command. Events retain the original executor. |
| `owner` | Beneficiary stored as `claim.actor` | Keep for reads, transitions, quota checks and release of capacity. |
| Booking ID and revision | One claim and its current version | Change the revision on a successful transition. Re-read before making a new decision. |
| Series actor | Owner of the series and every member | Native `actor` or the Payload series principal. A single-booking grant does not delegate a series. |
| Waitlist owner | Owner of the entry, hold and converted booking | A verified worker can execute the hold and a second verified principal can convert it. Both use the same beneficiary. |

Derive these values from one authorization decision. Keep actor, owner,
customer record, participant, resource and payer distinct when their
lifetimes differ. A change of operator or contact details cannot transfer
the claim. An active claim counts once under the owner's limit, regardless
of party size. An active hold and each active member of a series also count.

Omit grants for self-service. An explicit null grants value fails with
`forbidden`. Acting for a different owner requires `actForOwner: true`.
The host authorizes the target **before every call**, including retries.
Access to one claim does not confer access to every claim of the same
owner. For a handoff, persist a host operation ID, the authorized target,
the exact proposal and its outcome. Do not retry a single booking under a
new principal and expect the original journal entry. Reconcile with the
host record before creating another claim. Keep the initiator and the
current operator in the host audit log.

Booking policies see frozen steps and allocations, including computed ends, units, catalog roles,
buffers and mandatory pools. Count people by step. Count occupied units by allocation.
A synchronous veto applies to all offer projections, exact checks and plan writes.
Transition policies see a copy of the previous claim and proposed state under lock and also run
on advisory reschedule previews. Only an explicit true allows a transition. Keep both types pure.
Use the owner limit below for a cap on active visits. Additional cross-booking quotas require their own transactional locks.

Load calendar data before checkout. Each entry in `providers` is a scoped snapshot
with a unique code, source version, epoch-millisecond observation time and maximum age.

```ts
const calendarSnapshot = {
  code: 'rooms', version: sync.version, asOf: sync.observedAt, maxAgeMs: 60_000,
  intervals: sync.intervals.map(({ resource, blockedStart, blockedEnd }) => ({
    resource, blockedStart, blockedEnd,
  })),
}
```

Times are UTC epoch milliseconds. Each interval blocks the full capacity of its resource.
A stale or future snapshot fails the availability decision with `calendar_unavailable` (503).
Use requiredCalendars on an offering or enforce required sources in the host. The engine
cannot enforce exclusivity in a third-party calendar. Synchronize its data separately.
Do not perform provider calls under database locks.

For privileged catalog operations bind a separate administrative context after authorization.

```ts
const admin = reserve.forAdmin({ scope: organizationId, grants: { manageCatalog: true } })
await admin.catalog.apply(patch)
await admin.schedules.replace({ resourceId: 'worker-17', schedules, revision: 0 })
```

## Limit the time to confirm a booking

Set an optional confirmation timeout on the server. This example gives the
customer five minutes to accept a hold and the application two minutes
after conversion to confirm the booking.

```ts
const reserve = createReserve({
  storage,
  settings: { holdMs: 300_000, pendingMs: 120_000, pendingUntil: 'start' },
})
```

Use a positive safe integer in milliseconds. Use the same rules in all
writers for a scope, including workers, series and waitlist operations.
Use `settings.pendingMs` with `createReserve`, `createReservationEngine` and
the Payload plugin. Clients cannot supply it in a booking command.

- The window starts at creation or conversion, including waitlist acceptance.
  The booking can outlive the original hold. With `pendingUntil: 'start'`
  the earliest step caps the deadline. The default `'end'` adds no start cutoff.
- With `pendingMs`, moving an active pending booking keeps the earlier
  deadline. A confirmed booking moved back to pending or an explicitly
  authorized move after expiry starts a fresh window.
- With only `pendingUntil: 'start'`, the deadline follows the earliest
  visit in the new plan, even when it moves later. Setup and cleanup
  buffers do not change this time. Confirmation removes the deadline.
- At `now >= expiresAt`, the pending booking stops consuming capacity and
  owner quota. A late confirmation fails with `pending_expired`. Expiry is
  computed on read, without an extra event or a revision change. Poll the
  waitlist to offer the slot again. Replaying a command returns the original
  receipt. Use `bookings.get` for current status.
- Omitting the rule preserves the 1.5 behavior. Existing rows and historical
  imports are not backfilled. No schema migration is required. The timeout
  does not grant confirmation rights or override cancellation policies.

## How operations run

`@akariworks/reserve-contracts` defines the 13 operations, their allowed top-level fields,
POST paths and HTTP success codes. The engine and the fetch client build
their method groups from this registry using `mapOperations`. The Payload 4
adapter checks the request fields before calling `authorize`. Each call that
reaches the engine goes through its own validation and, if enabled, produces
one operation observation. The SDK sends one request per call.

All Payload routes require `Content-Type: application/json` (parameters
such as charset are allowed). Custom transports must forward this header.
Missing or unsupported types return 415 `unsupported_media_type`. An
unreadable JSON body now returns 400 `invalid_json` on booking routes too.
Valid JSON still goes through field validation. Booking and series return
403 `forbidden` when their authorizer denies the request. Waitlist resolves
identity before reading JSON and returns 401 `unauthorized` without it.
Unexpected handler failures return 500 `internal_error`. With a joined
transaction the handler throws instead so the host can roll back.

For an unsuccessful HTTP response the SDK throws `ReserveApiError`. Its
`status` is the HTTP status. Its `code` is the server's string `error` field
or `request_failed` if that field is missing, has a different type, or the
body is not JSON. Network and abort errors propagate from `fetch`. If an
abort interrupts the read of an HTTP error body, the SDK propagates the
signal's reason. Cancelling the request does not guarantee that the server
rolled back the command.

| Operation | Execution |
| --- | --- |
| `availability.search`, `findPlans`, `check` and `evaluate` | Read current data. An offer does not reserve capacity. |
| `bookings.get` and `bookings.previewReschedule` | Read the authorized claim. A preview uses the same decision as a move and writes nothing. |
| `bookings.create`, `confirm`, `cancel` and `reschedule` | Normalize the request, start or join a transaction, and check the receipt before loading the current claim. |
| `holds.create`, `convert` and `release` | Follow the same command path with the hold's own transition and expiry rules. |

After a lost response, retry with the same principal, scope, key and intent.
A matching receipt returns immediately, even after a later command changed
the booking. A different intent with the same key fails with `key_reused`.
Use `bookings.get` for the latest state.

For a new command the engine locks the resources and services, reads the
current claim again and checks the plan against the locked catalog. The initial
service lookup only determines which rows to lock. A successful command saves the claim, receipt,
event and configured delivery jobs in one transaction. When the transaction
belongs to the host, propagate failures and let the host commit or roll back.
Administration and delivery workers have separate server-only entry points.

## Plan, evaluate and commit

One step describes a team working on a single appointment. It has a unique ID, a service,
an absolute start and one or more resource IDs. The engine counts each required pool once
inside that step. Two independent steps consume the pool twice even at the same instant.
Resource order within a step is normalized. Step order remains part of the command.

```ts
const plan = {
  steps: [{
    id: 'consultation', serviceId: 'consultation', resourceIds: ['worker-17'],
    startTime: '2032-01-05T10:00+01:00',
  }],
}
const decision = await engine.availability.evaluate({ plan })
if (decision.available) {
  const held = await engine.holds.create({ plan, key: 'order-17-hold' })
  const visit = await engine.holds.convert({
    id: held.id, revision: held.revision, key: 'order-17-convert',
  })
  const move = { id: visit.id, revision: visit.revision, startTime: '2032-01-06T10:00+01:00' }
  const preview = await engine.bookings.previewReschedule(move)
  await engine.bookings.reschedule({ ...move, key: 'order-17-move' })
  const current = await engine.bookings.get({ id: visit.id })
}
```

Use a new key per logical operation and retain it across retries. A successful replay returns the
original receipt. Read the current state via `bookings.get`. A historical import without a saved
plan returns `plan: null`. A time-only move preserves elapsed offsets and explicit durations.
Supply a replacement `plan` instead of `startTime` when changing the team, duration or service.
The server rechecks grants and capacity at write time. A preview never locks capacity.

### Command journals in 2.0

A retry must present the original key and the same normalized request.
Each journal checks its own identity within a scope.

| Command | Key belongs to | How the request is compared |
| --- | --- | --- |
| Booking or hold | Principal | The stored string includes the beneficiary, action and normalized inputs |
| Series creation | Series actor (also the owner) | The adapter compares the normalized series request |
| Series change | Authorized series | The adapter compares the action and inputs including the requested revision |
| Waitlist | Owner or the shared worker namespace | The operation compares normalized objects including the action |

The engine exports `CommandJournal` and `checkReplay` from
`@akariworks/reserve/storage`. Existing transactions already implement
`lockCommand`, `command` and `record`. Keep them on the same session as the
claim, event and delivery writes. Serialize even the first use of a key.
Under READ COMMITTED, read the journal in a fresh statement after the
lock wait. Hold the lock through commit or rollback.

Call `checkReplay(row, matches)` after checking access and reading the row.
A missing row returns `undefined`. For an existing row the synchronous
comparison must return `true` to receive `{ receipt }`. A mismatch raises
`key_reused` (409). A matching series edit returns its receipt before the
current revision check, even if later edits advanced the series.

The waitlist records successful offers and expiry batches, including
an empty array. A match that returns `null` leaves the key free for a
later attempt. Always check the current entry before acting on an old offer.

In RC.7 a [trusted Waitlist context](./waitlist/README.md#who-performed-the-hold-or-conversion)
can identify the executor of the engine command. This leaves the worker
and owner journal namespaces unchanged. Replaying a successful accept
under the authorized owner produces no new conversion event. A
[Payload series checkout](./payload/README.md#create-a-series-inside-a-host-checkout-20-rc7)
uses the existing series journal in the host session. Neither change
rewrites historical receipts or infers missing executors.

From 2.0 RC.5, [a waitlist window can name complete resource sets](./waitlist/README.md#a-practitioner-and-one-of-several-rooms-20-rc5).
Deploy readers and workers that handle both `window.resourceIds` and
`window.resourceSets` before accepting the latter. Keep the feature disabled
while older workers can process the same queues. For each offered visit,
display and accept the selected plan. In Payload, apply the same
[local capacity reader](./payload/README.md#local-capacity-blocks-20-rc5)
to search, ordinary checkout, matching and acceptance.

Upgrade the 2.0 engine, recurrence and waitlist packages together. The
journal tables, lock identities and receipt formats are unchanged.
Run `verifyStorage` in a fresh scope to check concurrent retries, rollback
and replay after cancellation.

### Request-only adapters on the 2.0 branch

Use `createBookingFactory` when a route needs availability, holds and
bookings. Compile once, then bind the authenticated context and the
request's storage factory on each call.

```ts
import type { RequestContext } from '@akariworks/reserve'
import { createBookingFactory } from '@akariworks/reserve/adapter'
import type { BookingStorage } from '@akariworks/reserve/storage'

const bindBooking = createBookingFactory({ outbox: ['mail'] })

export function forCheckout(open: (scope: string) => BookingStorage, context: RequestContext) {
  return bindBooking(open, context)
}
```

The booking factory checks reserved configuration keys before opening
storage. Adapters that select fields from an authorization result can call
`assertRequestFields(context)` from `@akariworks/reserve/adapter` **before**
that projection. It rejects host and obsolete configuration fields while
allowing identity metadata. The host still verifies identity, grants and
scope. The helper does not validate the contents of policies.

The resulting engine exposes no admin or delivery methods. Provide a
separate worker for each configured destination. Use the same scope and
database for the worker and writer. Hosts can supply full storage here.
Adapters implementing only `BookingStorage` provide reads and a transaction
callback with a `BookingWriter`. Keep all methods on one session, including
the optional bulk queue append. A joined adapter must set `joined: true`
and propagate failures to its owner. Only the owner can report commit.

The TypeScript interfaces constrain the operations the engine uses.
They do not sandbox a host that passes a full transaction object.

### Session ownership in series and waitlist adapters

For series creation, series changes and keyed waitlist commands, bind
the journal and its booking store to the same live transaction. Supply
`store.joined === true`. An independent store fails before replay with
`joined_storage_required` (503). A custom adapter is responsible for
pinning both handles to one session. Setting the flag alone cannot
establish that identity.

The native adapters use `withPostgresScope` for their own checkouts.
Journal SQL, claim writes and buffered series inserts share a checkout.
The adapters call `requirePostgresCommit(outcome)` to return a committed
value or throw the original cause. Hosts that need to distinguish an
unknown commit should inspect the outcome directly. Never retry under
a fresh key solely because the connection was lost.

In Payload, a journal can run several booking commands in one transaction.
Each nested writer expires at the end of its command. Await every nested
operation. A caught command failure or unfinished command prevents a
successful return from the enclosing Reserve transaction. For a borrowed
Payload session, propagate that failure to the host so it rolls back.

## Find a complete plan

Use [single-service search](./README.md#standalone-example) for one appointment,
including a team working together. Use `findPlans` for several appointments
that must fit together. In this example the scan must start within 15 minutes
of the consultation ending. Hold both steps together.

```ts
const offers = await engine.availability.findPlans({
  range: { from: '2032-01-05', to: '2032-01-06' },
  steps: [
    { id: 'visit', serviceId: 'consultation', resources: { anyOf: ['anna', 'jan'] } },
    { id: 'test', serviceId: 'scan', resources: { allOf: ['technician'] },
      after: 'visit', minGapMinutes: 0, maxGapMinutes: 15 },
  ],
  constraints: { maxTotalDurationMinutes: 75 },
  projection: 'starts',
  limit: 5,
})
if (offers.length) {
  const held = await engine.holds.create({ plan: offers[0].plan, key: checkoutKey })
}
```

**Timing.** Each step follows the previous one unless `after` names another
earlier step or `parallelWith` requires the same start. Gap limits include
both endpoints and run from service end to service start. Buffers still block
resources. A parallel step cannot specify a gap. Total duration ends at the
latest service end, so parallel work counts only once.

Every start must fall in the requested local date range, excluding the end
date. Past starts and `notBefore` filter the original grid without shifting it.
With `pendingUntil: 'start'`, a start exactly at the snapshot clock is too late.
Daily summaries retain past dates with zero availability.

**Choosing results.** The default returns alternative plans at the same time.
Use `projection: 'starts'` for a time picker. It keeps the first feasible
complete plan per instant, following step order, start time and then `anyOf`
preference. A later assignment might finish sooner. Show UTC offsets when
two distinct instants share a local clock label.

**Checkout.** An offer can expire between reading and writing. Submit the exact
plan and refresh on conflict. Use [automatic assignment](#delegate-one-step-at-checkout)
only with the customer's consent. Enforce mandatory dependencies in a
[server offering](#define-an-offering-on-the-server). Client constraints
guide the search and cannot relax server rules.

**Limits.** Request up to 100 results (default 10) over at most 90 days.
A plan allows 16 steps and 16 explicit resource assignments. Each step allows
100 alternatives. The query can reference 132 distinct resources including
required pools. For `narrow_range`, [inspect query work](./integration.md#measure-query-work).

### Qualify teams before searching times

Use catalog `serviceAccess` for static assignments. Add a trusted selection
policy for qualifications that vary by request.

```ts
const technicians = new Set(['technician', 'backup'])
const api = reserve.forRequest({
  scope, principal,
  policies: {
    booking: [{
      code: 'scan_skills',
      allowsSelection: ({ serviceId, resourceIds }) =>
        serviceId !== 'scan' || resourceIds.some(id => technicians.has(id)),
      allows: ({ steps }) => steps.every(step => step.guestCount <= 6),
    }],
  },
})
```

Reject a selection only when it must fail at every time and in every completion.
`resourceIds` excludes automatically added pools. If a rule depends on the
step index, enforce step order on the server.

Keep time, allocation and cross-step checks in `allows`, which sees a complete
plan. Both callbacks must be pure and synchronous. Load trusted data before the
request and expect the engine to check policies again under lock at checkout.

## Define an offering on the server

Use a versioned `BookingDefinition` for mandatory product rules. The clinic demo and
[contract tests](./contract/definitions.test.js) exercise the entire lifecycle.

```ts
import { createReserve, type BookingDefinition } from '@akariworks/reserve'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'

const diagnostics: BookingDefinition = {
  id: 'diagnostics',
  version: 1,
  steps: [
    { key: 'exam', serviceId: 'consultation', resources: { anyOf: ['anna', 'jan'] } },
    {
      key: 'scan', serviceId: 'scan', resources: { allOf: ['technician'] },
      after: 'exam', maxGapMinutes: 15,
    },
  ],
  maxTotalDurationMinutes: 75,
  requiredCalendars: [{ code: 'rooms', maxAgeMs: 60_000 }],
}
const reserve = createReserve({
  storage, definitions: [diagnostics], constraints: { maxActivePerOwner: 3 },
  policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 60 })] },
})
const api = reserve.forRequest({
  scope, principal, offering: 'diagnostics', timezone: 'Europe/Warsaw',
  providers: [roomsSnapshot],
})
const [offer] = await api.availability.findPlans({ range, limit: 1 })
if (offer) await api.holds.create({ plan: offer.plan, key: checkoutKey })
```

For request-bound transactions, `createReserveFactory({ definitions, settings, constraints, plugins })`
returns a function accepting a storage factory. The factory compiles rules, policy
registrations, delivery handlers and versioned dependency graphs once. Requests
keep separate SQL sessions. `findPlans({ range })` reuses the selected graph.
When callers supply `steps`, the planner validates them against that version.
Current durations, pools, schedules and occupancy still come from storage.

With definitions installed, every request must bind an authorized `offering`. For Payload
pass `definitions` to `reservationPlugin` and choose the offering in `authorize`.
Derive it from trusted context and verified permissions. Keep the same offering for subsequent
operations. Never expose an unrestricted writer to the same customers. Without definitions,
the existing free-form mode still requires `steps` for `findPlans`.

The highest registered version of each ID applies to new sales. Keep prior versions immutable
and available for holds, moves and searches excluding an existing booking. Roll out the same
registry to all writers. An offer carries `plan.definition = { id, version }`. Sending an older
reference on a new purchase returns `definition_changed`. Omitting it selects the current version.
Commands bind the authorized offering and supplied reference to the idempotency key.
An identical replay after publishing a new version returns the saved receipt. Existing claims
resolve the version from their saved plan. A missing historical version blocks moves and
conversions with `definition_unavailable`. Keep the offering ID registered to permit cancellation
and release. Changes to live catalog data and current policies are still checked on plan writes.

Stages match by position, service and normalized resource selection. The engine records
the mapping of definition keys to client step IDs. The dependency defaults to the preceding
step. Use `after`, minimum or maximum gaps and `parallelWith` as in the planner. Times use
actual service ends, excluding resource buffers. Omit `steps` to generate candidates directly
from the definition or pass a complete set of additional search filters. All plan writes,
including direct creates, must satisfy the server definition. A mismatch returns
`definition_mismatch`. Single-service search and check can only match single-step products.

### Delegate one step at checkout

An offering can let a customer choose between a named person and any eligible person.
Set `assignment` on an `anyOf` step in a **new version** of the server definition.
Choose one strategy per eligible step. Keep `allOf` teams and required equipment fixed.

```ts
const reserve = createReserve({
  storage,
  definitions: [{
    id: 'consultation', version: 2,
    steps: [{
      key: 'doctor', serviceId: 'visit',
      resources: { anyOf: ['anna', 'jan', 'ola'] },
      assignment: 'least-loaded',
    }],
  }],
})
const api = reserve.forRequest({ scope, principal, offering: 'consultation', timezone: 'Europe/Warsaw' })
const [offer] = await api.availability.findPlans({ range, projection: 'starts' })
if (offer) {
  const receipt = await api.bookings.create({
    key: checkoutKey, plan: offer.plan,
    ...(customerAcceptsAnyDoctor ? { autoAssign: 'doctor' } : {}),
  })
  const booked = await api.bookings.get({ id: receipt.id })
  // Display booked.plan to show the actual assignee.
}
```

`autoAssign` is the server step key. It delegates exactly one step in `bookings.create`
or `holds.create`. Use the versioned plan returned by the server. A narrower search
filter does not constrain the assignment pool. The entire `anyOf` list in the offering
is eligible, subject to catalog and policy checks. Omit the field for a specific person.
Clients cannot choose the strategy. A missing definition reference, unconfigured step
or unknown key cannot authorize substitution.

| Strategy | Order of attempts |
| --- | --- |
| `round-robin` | Start at the number of active allocations across the listed resources modulo the list length, then wrap in definition order. |
| `least-loaded` | Try the smallest sum of occupied time multiplied by units first. Ties follow definition order. |
| `best-fit` | Minimize the total time in short gaps left on either side of the new appointment, then compare adjusted daily loads. |

All strategies use the step's start date in the request time zone. Bind the same business
time zone on all writers. Count internal allocations in the same scope that overlap the day,
including named assignments, other services, active holds and buffers. Clip durations to
that day. Cancellation, release, expiry and moves change the next calculation. External
calendar blocks constrain feasibility only. Unequal schedules and skipped candidates can
produce uneven totals. These scores describe current occupancy in one day. They do not measure
lifetime assignments or the percentage of each shift worked.

Use `assignment: 'best-fit'` when start times overlap and customers can accept any
eligible person. For example, putting the 09:00 and 09:30 half-hour appointments
with one person leaves another free for a subsequent 09:15 request. Use
`least-loaded` if balancing occupied time matters more than grouping work.

- For each person, measure free time to the nearest internal allocations and shift
  boundaries. Ignore elapsed time before checkout. Count each positive remainder
  shorter than one more visit of the same duration, including both buffers. A gap
  exactly long enough to repeat the appointment has zero penalty.
- For equal penalties, a visit touching an existing allocation receives a discount
  of one buffered visit on the person's daily load. Touching both neighbors gives
  the same discount. Prefer adjacency on an adjusted tie, then definition order.
- A full-day service, a buffered interval crossing the local day boundary, or any
  candidate with capacity above one switches the entire step to `least-loaded`.
  Shared equipment in required pools does not trigger this fallback.
- This is a local estimate for the delegated person. Other steps, equipment,
  grid alignment, calendars and policy checks still determine whether the complete
  plan can be booked. The strategy never moves previous bookings or guarantees
  a globally optimal schedule.

The transaction locks the candidates and all other required resources in stable order before
reading occupancy. Keep the pool small to limit contention. A plan can involve up to 132
distinct locked resources for automatic assignment. The engine checks each full alternative
at the original times. A veto or conflict advances to the next person. Policy exceptions
abort the write. If all fail, the first ranked rejection is returned.

Each checkout reads occupancy once, even if a policy rejects 99 of 100 people.
Synchronous policies can still run once per attempted plan while the locks are held.
Keep them local and fast. A search filter alone cannot reduce the lock set.
If teams are independent, give each team its own offering with a disjoint list of
people. Shared rooms or equipment can still serialize writes across teams.
Measure your pool with the [PostgreSQL assignment benchmark](./benchmarks.md#assignment-under-contention).

Repeat the **same request** on retry, including the original plan, `autoAssign` and key.
For an automatic hold, call `holds.convert({ id, revision, key })` with its receipt and a new
key. Omit the preview plan so conversion uses the held person. A conversion or reschedule
never runs assignment again. Receipts retain their existing shape.

### Time, external data and visit limits

For each required calendar supply `coverage: 'complete'` for a complete scoped copy or
`coverage: { from, to }` in epoch milliseconds, covering the whole requested interval with
buffers. Absence, partial coverage, future observations and stale data give
`calendar_unavailable` (503). Both the source and definition age limits apply. An empty
`intervals` array with valid coverage represents known availability. Release and cancellation
can run with no providers. Final time checks use the clock after reading occupancy and quota data.
If the clock moved backwards during these reads, the engine repeats them once because
the database may have filtered out a hold that is still active. A second backwards
step during the retry fails the operation with `invalid_clock`.

The hold's exclusive `expiresAt` uses the earliest of its TTL, first ineligible service start
and known policy cutoffs. With 60 minutes' notice for 09:00 the last eligible instant is
08:00:00.000 and the cutoff is 08:00:00.001. A custom synchronous policy can provide
`holdUntil(firstStartMs)` returning an exclusive epoch millisecond. Use the receipt deadline
in checkout. Live changes and arbitrary vetoes can still prevent conversion.

`constraints.maxActivePerOwner` counts one visit per held, pending or confirmed claim until expiry
or the last service end. Buffers only affect resource occupancy. Cancellation and release free
the quota. Conversion and moves replace the old contribution. The limit applies across all
offerings in a scope and follows the owner in a delegated request. A full quota gives no offers
and a direct write fails with `owner_limit` (409). The additional owner read and lock are opt-in.
Use [reserve.importClaims](./integration.md#import-historical-claims) to apply the same limit to historical writes.

## Register plugins

On the 2.0 branch, remove the separate `@akariworks/reserve-booking-window`
dependency and import `bookingWindowPolicy` from
`@akariworks/reserve/extensions`. Register it once in `policies.booking`.
Unknown window fields fail at startup, including misspelled keys from object spreads.
The window is disabled unless registered. It applies to every allocation
start, with inclusive minimum and maximum elapsed minutes. A hold expires
at the first ineligible millisecond or an earlier engine deadline.
Search and planning use the built-in minimum notice to skip earlier candidates.
An explicit later `notBefore` takes precedence. Wrapping the rule in a custom
callback keeps the policy check but disables this optimization.

```ts
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import { webhooks } from '@akariworks/reserve-webhooks'

const reserve = createReserve({
  storage,
  policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 60, maximumAdvanceMinutes: 90 * 1440 })] },
  plugins: [
    webhooks({ endpoint: webhookURL, secret: webhookSecret }),
  ],
})
// In the worker, after committing the transaction
if (reserve.outbox.dispatch) await reserve.outbox.dispatch({ scope, event: committedEvent, signal })
```

A `ReservePlugin` groups constraints, named booking and transition policies, and event consumers.
Configure trusted code at startup. Duplicate plugin names, consumer names and policy
codes are rejected. The Payload HTTP adapter also takes `plugins`. Workers should create
their own reserve instance with the same consumer configuration. `outbox.dispatch` is undefined
when no consumers are installed.

Configure a trusted HTTPS destination and a random secret of at least 16 characters.
The webhook body contains `scope`, `event` and `deliveryId`. Verify `X-Reserve-Signature`
against `sha256=` followed by the lowercase hex HMAC-SHA256 of the raw body, using the
shared secret and a constant-time comparison. Deduplicate the signed `deliveryId`.
It matches the `Idempotency-Key` header and stays stable across retries for a given
scope, event and consumer. Redirects, timeouts (default five seconds) and non-2xx
responses fail delivery. The host schedules retries. The dispatcher records acknowledgments.

### Combine business rules

```ts
import { createReserve } from '@akariworks/reserve'
const reserve = createReserve({
  storage,
  constraints: {
    maxActivePerOwner: 3,
    cancellationNoticeMinutes: 1440,
    rescheduleNoticeMinutes: 120,
    requiredCalendars: [{ code: 'crm', maxAgeMs: 60_000 }],
  },
  policies: {
    transition: [{
      code: 'same_staff',
      actions: ['reschedule'],
      allows: ({ claim, proposed }) =>
        proposed.lines.every(line => claim.lines.some(old => old.resource === line.resource)),
    }],
  },
})
```

Supply the CRM snapshot in `forRequest({ scope, principal, providers })`. Missing,
stale or insufficient coverage blocks availability and allocation. Cancellation
and hold release still work without the snapshot, subject to their own rules.

A plugin can declare `constraints` directly. Across plugins and host `constraints`, the
lowest `maxActivePerOwner` and the highest `cancellationNoticeMinutes` and
`rescheduleNoticeMinutes` win independently. For `requiredCalendars` the smallest
`maxAgeMs` wins per code. Offering requirements also apply. The engine reads
occupancy and locks the owner during writes. The host applies this same effective limit
when calling `reserve.importClaims`.

A named transition rule can select `confirm`, `cancel`, `release`, `convert` or
`reschedule`. Omit `actions` to cover all five. Use unique static codes across
booking and transition rules. Keep callbacks synchronous and free of side effects.
Return a boolean and use the supplied `nowMs` for time comparisons. A veto reports
`transition_denied`. The host observer can identify the rule by code.

Both policy families receive the decision time in epoch milliseconds and the
request's `timeZone`. Resolved booking steps, booking allocations and previous
and proposed transition lines include `startMs` and `endMs` alongside ISO
`startTime` and `endTime`. Include these required fields in hand-built test
contexts. A booking step always has a resolved end. The saved
`claim.plan.steps` preserve the original intent and can omit the end. Use
`claim.lines` for actual previous times.

Compare elapsed time directly in milliseconds. Use `blockedStart` and
`blockedEnd` for occupancy including buffers. For a local calendar rule,
convert only the instants you need using native Temporal. For example, a
policy can reject visits that start before 09:00 local time.

```ts
import type { BookingPolicy } from '@akariworks/reserve/extensions'

const morningLimit: BookingPolicy = {
  code: 'morning_limit',
  allows: ({ steps, timeZone }) => steps.every(({ startMs }) =>
    Temporal.Instant.fromEpochMilliseconds(startMs).toZonedDateTimeISO(timeZone).hour >= 9
  ),
}
```

## Write a plugin

Import the extension API from `@akariworks/reserve/extensions`. A plugin runs as trusted
host code. Keep the synchronous rules free of network calls, database access and
side effects. The engine can run them repeatedly while searching and under locks
during a write. Use an event consumer for work that needs I/O after commit.

```ts
import { definePlugin } from '@akariworks/reserve/extensions'

export const clinicRules = definePlugin({
  name: 'clinic-rules',
  constraints: { maxActivePerOwner: 3 },
  policies: {
    booking: [{
      code: 'group_size',
      allows: ({ steps }) => steps.every(step => step.guestCount <= 4),
    }],
    transition: [{
      code: 'same_staff',
      actions: ['reschedule'],
      allows: ({ claim, proposed }) =>
        proposed.lines.every(line => claim.lines.some(old => old.resource === line.resource)),
    }],
  },
})
```

Pass `plugins: [clinicRules]` to `createReserve` or `createReserveFactory`.
`definePlugin` validates a single declaration and returns it. The host validates the
merged configuration again, including plain objects. This catches duplicate names
and policy codes across plugins. Booking and transition policy codes must match
`^[a-z][a-z0-9_]{0,63}$`. Use `group_size` for a policy code. Hyphens are valid
in plugin names such as `clinic-rules`. Handle `ConfigurationError` at startup and use its
`path` and `code` to locate a mistake. Indices start at zero.

| Extension type | What the callback receives | Expected result |
| --- | --- | --- |
| `BookingPolicy` | `BookingContext` with frozen steps, allocations, `nowMs` and `timeZone` | `allows` returns a boolean. Optional `holdUntil(firstStartMs)` returns an exclusive cutoff in epoch milliseconds. |
| `TransitionPolicy` | `TransitionContext` with action, `nowMs`, `timeZone` and isolated copies of the previous and proposed states | `allows` returns a boolean. |
| `EventConsumer` | A committed `ReservationEvent` and `DeliveryContext` with scope, delivery ID and optional abort signal | `deliver` returns void or a promise. Throw `PermanentDeliveryError` to stop retries for a queued job. |

Treat every context as read-only. The engine owns transactions, locks and the
storage representation. Only register trusted code. Types do not sandbox a plugin.
See [combining rules](#combine-business-rules) for `Constraints` and action filters.

## Poll queued deliveries

On the 2.0 branch, move all five delivery calls from the host to
`reserve.outbox`. Pass just this object to a worker using the
`ReserveOutbox` type from `@akariworks/reserve/worker`. The constructor option
`outbox: ['crm']` still selects recipients for new events.

| Methods on `reserve.outbox` | Available when |
| --- | --- |
| `inspectOutbox`, `listDeadLetters`, `resumeDelivery` | Always, including hosts without consumer credentials |
| `drainOutbox`, `dispatch` | At least one consumer is installed |

All five require independent storage. A joined store fails with
`independent_storage_required` (503). Neither the joined checkout nor
the browser SDK exposes this object.

Enable scheduling explicitly on each writer with the names of the consumers that should
receive new events. The HTTP adapter accepts the same `outbox` option in
`reservationPlugin`. The process writing bookings does not need the consumers' code or
credentials.

```ts
// Server handling bookings
const writer = createReserve({ storage, outbox: ['crm'] })
const api = writer.forRequest({ scope, principal })
await api.bookings.create({ key: checkoutKey, plan })

// Worker using the same scope and database, outside the checkout
const worker = createReserve({
  storage,
  delivery: { leaseMs: 30_000, retryMs: 15_000 },
  plugins: [webhooks({ name: 'crm', endpoint: webhookURL, secret: webhookSecret })],
})

async function poll(scope: string, signal: AbortSignal) {
  if (!worker.outbox.drainOutbox) throw new Error('No consumers configured')
  const result = await worker.outbox.drainOutbox({ scope, limit: 25, signal })
  for (const { eventId, consumer, error } of result.failures) {
    logDeliveryFailure(eventId, consumer, error)
  }
  return result
}
```

Call `poll` periodically from a trusted process or scheduler. The engine starts no timer
and exposes no SDK or HTTP endpoint for this operation. Use independently committed
transactions. For SQLite run a single serialized writer in the same process as the worker.

On PostgreSQL, if many workers report high `skipped` counts, check whether
they all poll the same consumers. For independent destinations, register
disjoint sets of consumers on the workers and keep the writer's full target
list. Monitor each set and arrange failover so a stopped worker cannot
strand a destination. A single busy consumer still needs its own capacity
plan. Compare both layouts with the [worker benchmark](./benchmarks.md#concurrent-outbox-workers).

For a slow destination, consider assigning multiple workers to that consumer
while separate workers poll the remaining names. Check receiver limits first.
Track delivery latency and `inspectOutbox` per scope and consumer, including
`oldestDueMs` and `blocked`. Zero skips can coincide with a growing backlog.
If coverage is lost, the host must start a worker with the missing handler.
Lease expiry alone cannot restore coverage.

When stopping a group of workers, stop scheduling new polls, signal the
active polls and await every started poll before closing the database pool.
For a finite group, `Promise.allSettled` lets the host wait for in-flight
acknowledgments even if a peer rejects. Preserve the first failure if
cancellation causes further errors. Check each successful poll's `failures`
as well. Set deadlines on receiver I/O so shutdown can finish even when a
remote service is unavailable.

- The booking transaction writes the event and one delivery job per configured name.
  Without `outbox` only the event is written. Enabling or changing the list leaves all
  earlier events and jobs unchanged. Keep a handler available until its backlog clears.
- A poll reads at most `limit` due jobs (default 25, range 1–100) for the installed consumers
  in one scope. It attempts them sequentially outside database locks. Each poll sees only
  the first unfinished revision for a given booking and consumer. Further revisions become
  eligible on later polls. An unavailable CRM holds up only its own stream for that booking.
- `delivered` counts acknowledgments and `skipped` counts candidates claimed, deferred or
  completed by another worker. Inspect `failures` even if the call resolved. Each failed
  send follows the [retry and recovery policy](#recover-stopped-deliveries).
  A failed batch read or an aborted signal rejects the call. Canceling a poll preserves
  acknowledgments for completed sends. A poll returning no jobs can mean work is leased
  or waiting for a retry.
- A lease can be taken over after `leaseMs`. A stale worker cannot acknowledge a new
  lease. The receiver must still deduplicate `deliveryId` when a send succeeds just
  before a crash. Retain the event while any job is pending. The host manages retention.
- Manual `dispatch` and polling share the same delivery journal. A manual attempt for a
  queued successor fails with `prior_delivery_pending` until the predecessor succeeds.
  Use one dispatch strategy for each subscription. Manual dispatch targets all installed
  consumers, including those outside the writer's queue configuration.

## Delivery retention and native index maintenance

Keep events for all unfinished jobs, including blocked, leased, deferred and
dead-letter jobs that can be resumed. Keep delivery acknowledgments while
events can be dispatched again. Removing a marker can send the event again
even after the queue drains. Preserve command receipts separately for the
entire command retry window. An empty queue alone is insufficient to set a TTL.

Check each consumer in each scope, including names removed from the current
worker configuration. A consumer with zero due jobs can still have a stopped
head and blocked successors. Use `inspectOutbox` and `listDeadLetters`
to reconcile those streams. Account separately for manual dispatch and any
host replay tools. The [retention checks](./benchmarks.md#retained-data-after-drain)
include delivery keys when estimating the cost of adding consumers.

Fresh native PostgreSQL installations index only jobs with a non-null
`dueAt` in `deliveries_due`. Blocked and dead jobs stay in `deliveries_head`.
Promotion or resume restores the due entry. Existing indexes remain compatible.
Running `installPostgres(pool)` again preserves their definitions.

For an optional upgrade, inspect the existing definition first. Schedule a
maintenance window with writes paused and space for both indexes. For the
original job-only predicate, rehearse the following in a single SQL session
with the legacy name available.

```sql
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER INDEX reserve_core.deliveries_due RENAME TO deliveries_due_legacy;
CREATE INDEX deliveries_due ON reserve_core.deliveries (
  scope, ((body->'job'->>'dueAt')::bigint), key
) WHERE body ? 'job' AND (body->'job'->>'dueAt')::bigint IS NOT NULL;
SELECT pg_get_indexdef('reserve_core.deliveries_due'::regclass);
ROLLBACK;
```

Use `COMMIT` in place of `ROLLBACK` for the reviewed migration. Verify polling
and retire the legacy index during maintenance to avoid paying for both on writes.

### Combined command reads

For a standalone fixed-resource creation without an owner quota,
`CreationWriter.readCreation` may return the existing command or the
requested services. The engine calls it after acquiring the command lock.
Keep that lock in a separate statement so a waiting request sees the
winner's commit. The preliminary services only determine which rows to
lock. The engine validates the locked catalog again before checking capacity.
Replay requires only the command. A decorator that overrides `command`
or `services` should omit this capability or intercept it too.

### Combined command writes

For standalone bookings and holds with explicit resources, a
`CreationWriter` can implement `insertAndRecord` to insert the claim,
allocations, command receipt and event atomically. PostgreSQL enables
this by default. Capacity is read in a separate statement after locking
so READ COMMITTED sees the latest committed allocations. Delivery
scheduling still runs in the same transaction. Joined transactions,
automatic assignment and transitions keep their existing write path.

If a decorator intercepts any of these writes, omit the capability or
intercept it too. Set `combineWrites: false` on native storage when custom
triggers depend on separate statements. This option needs no migration.

A writer may implement `recordAndEnqueue` to persist the command receipt
and its event together under the same transaction. Use the event principal
for the journal key, even when the booking belongs to another owner.
Decorators that intercept either write should omit the combined method
or intercept it too. Both records must roll back if either write fails.

### Optional adapter support for multiple consumers

The engine calls `Transaction.appendDeliveries` when present, including for a
single target in 2.0. Custom adapters must accept a one-element queue list
or omit the method and keep the per-consumer implementation.
Acquire every supplied key in order in the same `outbox` namespace as
`lockKey`. Hold locks through transaction completion. Read the queue heads
after acquiring all locks so concurrent acknowledgments are visible.
Call `build` once per consumer with its earliest unfinished job or
`undefined`. Persist all returned rows in this transaction and propagate
any error. Wrappers that intercept individual writes should omit the
bulk method unless they also intercept the entire batch.

## Optional combined delivery read

When polling, the engine can use `Transaction.deliveryWithEvent(key, eventId)`
after the delivery lock. Return the scoped delivery state and event in one
fresh snapshot, with `undefined` for each missing row. Never combine this
read with the statement that waits for the advisory lock. A competing
worker may commit an acknowledgment during the wait.

The native PostgreSQL adapter supplies this method. Existing adapters use
`delivery` and `event` separately. Wrappers that intercept either read
should omit the optimization or provide the equivalent combined behavior.
Manual dispatch and acknowledgment still use the original methods.

## Recover stopped deliveries

Queued jobs default to eight failed sends per cycle. The first retry waits 750–1000 ms.
The upper bound doubles after each failure up to five minutes. Jitter subtracts a
random fraction of the delay to spread requests across workers. Set `jitter: 0` for
a deterministic schedule. Set `maxRetryMs` at least as high as `retryMs`. A zero
base delay enables immediate retries up to the attempt limit.

```ts
const worker = createReserve({
  storage, plugins,
  delivery: { leaseMs: 30_000, retryMs: 1_000, maxRetryMs: 300_000, jitter: 0.25, maxAttempts: 8 },
})
const stopped = await worker.outbox.listDeadLetters({ scope, consumer: 'crm', limit: 25 })
```

A consumer can throw `PermanentDeliveryError` from `@akariworks/reserve/extensions` to stop immediately.
The webhook plugin does this for HTTP 4xx except 408, 425 and 429. Network failures,
timeouts and 5xx responses remain retryable. The budget counts failures recorded under
the active lease. An interrupted send does not consume it. Once a handler has
failed, shutdown during the journal write preserves the failure classification.
If the acknowledgment or release itself fails during shutdown, the poll rejects
with the storage error. A successful send followed by a crash may be repeated.
Always deduplicate by delivery ID.

Stopped jobs remain in the journal and block subsequent revisions for the same
reservation and consumer. Both polling and manual dispatch respect this stop.
Keep the source event. The server can list the oldest stopped jobs (default 25,
maximum 100) without installing any handlers. Each entry contains the event ID,
consumer, failure count, timestamps, reason (`permanent` or `exhausted`) and a
single-use recovery token. Exception text is excluded.

After fixing the receiver, authorize the operator in the host and resume the selected
entry using its original token. Use an independently committed storage connection.

```ts
const { consumer, eventId, token } = selectedLetter
await worker.outbox.resumeDelivery({ scope, consumer, eventId, token })
```

A later poll sends the event with the same delivery ID and a fresh failure budget.
A concurrent or stale request returns `stale_dead_letter` (409). Refresh the list
before deciding whether another intervention is appropriate. Keep recovery tokens
out of logs. These operations are server-only.

## Consume committed events

For manual delivery a host worker polls committed events in revision order per booking and acknowledges
the row only after `reserve.outbox.dispatch({ scope, event, signal })` succeeds. Use independent
storage in the worker. Dispatch rejects a joined checkout. It loads the committed event
by ID from the selected scope and uses a separate durable record for each
`(scope, eventId, consumerName)`. A completed consumer is skipped on retry, even after
the worker restarts. A failure still lets other consumers run. Multiple failures produce
an `AggregateError`.

Manual dispatch of events without a queued job retains a fixed delay (default `retryMs: 0`) and a 30-second lease. The host manages the retry limit for those events.
Set a lease longer than the consumer timeout. A concurrent worker gets `delivery_in_progress`
during an active lease. After a failed attempt, `retry_later` blocks early retries. A stale
worker cannot overwrite a newer lease. No external calls run inside the delivery transaction.
In manual mode the host schedules retries, orders events, and manages retention.
Keep acknowledgments for at least as long as events can replay. Keep consumer names stable.
A crash after sending and before acknowledging can still cause duplicates. Receivers must
deduplicate `deliveryId`.

The low-level `createEventDispatcher(consumers)` remains stateless for hosts with their own
journal. Supply `{ storage, clock, delivery }` as a second argument to enable durable delivery.

## Observe decisions and deliveries

Pass `observe` to `createReserve`, `createReservationEngine` or `reservationPlugin` on
the server. The host can consume frozen observations directly or use its existing
OpenTelemetry Meter. Initialize the provider in each process. Create instruments once
and reuse the observer across requests.

```ts
import { metrics } from '@opentelemetry/api'
import { createReserve, type ReserveObserver } from '@akariworks/reserve'
import { createReserveMetrics } from '@akariworks/reserve/worker'

const record = createReserveMetrics(metrics.getMeter('reservations'))
const observe: ReserveObserver = event => {
  record(event)
  if (event.kind === 'operation' && event.policy) {
    logger.info({ operation: event.operation, reason: event.reason, policy: event.policy })
  }
}
const reserve = createReserve({ storage, outbox: ['crm'], observe })
```

- A request operation emits one observation after it settles. A successful command retry
  returning a stored receipt has outcome `replay`. Conflicts such as `slot_taken`,
  `owner_limit` and `stale_revision` have outcome `conflict`. A booking policy veto is
  `denied` with reason `policy_denied`. An exception in `allows` is `error` with
  reason `policy_failure`. Other outcomes include `success` and `invalid`.
- `availability.evaluate` and `availability.check` report the same conflict or denial
  as a write even when they resolve with `available: false`. A successful range search
  emits one `success`, including for an empty result. Individual candidates, setup,
  HTTP authorization and validation before the engine runs, and admin calls are outside
  this measurement.
- `joined: true` means the host still owns the transaction. A successful operation can
  be rolled back later. Use committed events for business totals. The observation
  omits the request, reservation, transaction, scope, principal and exception.
  Keep policy codes static and free of personal data.
- Durable `dispatch` and `drainOutbox` emit one observation per consumer attempt.
  Outcomes include `delivered`, `skipped`, `deferred`, `lease_lost` and `failed`.
  Polling an empty queue makes no attempts. Monitor batch errors and the scheduler
  separately. A `failed` result can include a storage failure during acknowledgment.
- Duration uses a monotonic timer. Keep callbacks fast, especially during joined
  transactions. The engine ignores observer exceptions and never waits on returned
  promises. Buffer exports in the host and handle exporter health there.

| Instrument | Type | Labels |
| --- | --- | --- |
| `reserve.operations` | Counter | operation, outcome, joined |
| `reserve.duration` | Histogram in ms | operation, outcome, joined |
| `reserve.transactions` | Counter | status |
| `reserve.conflicts` | Counter | operation, reason |
| `reserve.query.candidates` | Count histogram | operation, stop |
| `reserve.query.evaluations` | Count histogram | operation, stop |
| `reserve.query.interval_scans` | Count histogram | operation, stop |
| `reserve.planner.max_index_rows` | Count histogram | operation, stop |
| `reserve.planner.units` | Count histogram | operation, stop |
| `reserve.outbox.attempts` | Counter | outcome |
| `reserve.outbox.duration` | Histogram in ms | outcome |

The optional transaction counter belongs to the adapter that owns the transaction.

```ts
import { createTransactionMetrics } from '@akariworks/reserve/worker'
import { createPostgresStorage } from '@akariworks/reserve-postgres'

const onTransaction = createTransactionMetrics(metrics.getMeter('reservations'))
const store = createPostgresStorage(pool, { scope, onTransaction })
```

Pass the same callback in the native series context, the waitlist options or
Payload's `onTransaction` option. For a manually managed checkout, pass it as
the third argument to `withPostgresScope` or `withPostgresTransaction`.
PostgreSQL reports `committed`, `rolled_back`, `not_started` or `unknown`.
Payload reports `commit_returned`, `not_started` or `unknown` when it owns
the transaction. The counter ignores `returned` and `failed` from host-owned
callbacks. Count confirmed business changes from durable events, deduplicated
by event ID. A committed checkout may cover a replay, a read or many visits.

For booking contention, filter conflicts to `operation=bookings.create` and
`reason=slot_taken`. Compare with attempts for that operation excluding replays.
Keep availability checks separate so repeated calendar refreshes do not inflate
the write conflict rate.

## Measure query work

Inspect `event.query` on operation events from `search` and `findPlans`.
Validation can fail before counters exist. Clients do not receive these metrics.

`intervalScans` counts capacity levels inspected while skipping blocked starts
or combining intervals for a summary. Repeated visits count separately. It
excludes peak queries and SQL reads. `maxIndexRows` is the high-water mark
of a single reusable step index, measured in candidates. Neither counter
changes the planner budget. The observer may omit unused counters and the
metrics adapter reports them as zero.

| Observation | Action |
| --- | --- |
| Many `candidates` (generated slots) | Shorten the range or narrow the eligible teams. |
| Many `combinations` but few complete plan `evaluations` | Tighten dependencies or total duration where business rules allow. |
| `stop: 'budget'` | The planner exhausted its work budget. Compare `units` with `budget`. Reducing the result limit alone may still require exploring many rejected combinations. |
| `stop: 'output_limit'` | Search exceeded 50,000 slots. Request a summary or a smaller window. |

Both exhaustion cases return HTTP 413 with `narrow_range`. A successful
`limit` stop means the requested number of results was found. An empty
`complete` result means the search finished without a match.

## Inspect queue health

Poll from a trusted process with a verified scope, a consumer name and independent
storage. This read works even if no delivery handlers are running. It never leases
a job or dispatches an event. There is no browser endpoint.

```ts
const monitor = createReserve({ storage })
const health = await monitor.outbox.inspectOutbox({ scope, consumer: 'crm' })
if (health.due > 0 && health.oldestDueMs > deliveryBudgetMs) {
  logger.warn(health, 'CRM deliveries overdue')
}
```

Each call aggregates the outstanding queued jobs for one scope and consumer in one
database snapshot. Completed acknowledgments and manual deliveries without a queue
job are excluded.

| Field | Meaning |
| --- | --- |
| `pending` | All outstanding jobs, including blocked revisions |
| `blocked` | Revisions waiting for a predecessor |
| `due` | Eligible jobs, including expired leases and retries due now |
| `leased` | Jobs under an unexpired lease |
| `retrying` | Failed jobs in retry state, including those already due |
| `dead` | Stopped heads awaiting operator recovery, excluded from blocked and due |
| `oldestFailureMs` | Age of the earliest recorded failure among outstanding jobs in their current cycles, zero if none |
| `oldestDueMs` | Time since the earliest eligible deadline, zero if none are overdue |

The counts overlap. A failed job can be both retrying and due. A lease, retry or
promotion updates the deadline. Watch sustained retries and blocked revisions alongside
`oldestDueMs` to detect a repeatedly failing integration. Schedule these reads outside
the booking path. Aggregation cost grows with the pending queue.

## Upgrade to Reserve 2.0

1. [Rehearse the cutover and rollback](#rehearsing-a-move-from-1100) with a copy of the database.
2. [Migrate configuration](./integration.md#migrate-configuration-to-20) and replace the separate booking window package with `bookingWindowPolicy` from `@akariworks/reserve/extensions`.
3. Install matching archives in the application and workers. Check replay with existing command keys, pending deliveries and resource occupancy before reopening writes.

For earlier releases, see the [archived upgrade instructions](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-1100).

### Rehearsing a move from 1.10.0

Upgrade the runtime of every process loading the engine or recurrence
first, including workers. Exercise the existing application on Node
26.13.1 or later before switching Reserve packages together. Keep the
same scope, principal, command keys, consumer names and receiver
deduplication records across deployments. Keep the existing resource
locks during rollout. Day locks and scoped SQL can be adopted separately.

If a COMMIT response is lost, the worker may already have delivered the
event. Retry the original command with the same intent and key. Before
rolling back, stop new polls, let active polls settle and restore the
previous application and package set together. Preserve journal rows,
leases and acknowledgments. Check pending work for every consumer after
restart. Rehearse on a copy of the host data, including any custom journal.

The [native upgrade probe](./experiments/outbox/README.md#upgrade-and-rollback-across-a-process-exit)
covers a process exit between a delivery and its acknowledgment in both
directions. Custom waitlist journals must support interrupted releases
before enabling cancellation.

For Payload, keep the CMS version, collection prefix and storage layout
fixed while replacing Reserve. The [Payload upgrade rehearsal](./experiments/payload-upgrade/README.md)
checks persisted receipts, occupied resources and outstanding deliveries
across a switch back to 1.10.0 and a second upgrade. It uses separate
processes and disables schema push after initial setup.

## Import historical claims

The server-only importer accepts normalized allocation records. Extract
and map legacy rows in the host, retaining all original occupied resources,
including rooms, actual elapsed times, capacity units and original buffers.
Do not infer missing intervals from current prices, defaults or schedules.

```ts
import type { HistoricalClaim } from '@akariworks/reserve/admin'

const claims: HistoricalClaim[] = [{
  id: 'legacy-42', actor: 'owner-42', status: 'confirmed',
  lines: [{
    service: 'consultation', resource: 'worker-17', guestCount: 1, units: 1,
    startTime: '2032-01-05T09:00:00Z', endTime: '2032-01-05T09:45:00Z',
    blockedStart: Date.parse('2032-01-05T08:55:00Z'),
    blockedEnd: Date.parse('2032-01-05T09:55:00Z'),
  }],
}]
// Only after checking migration rights for this organization on the server.
const input = { scope: organizationId, grants: { importClaims: true } as const, claims }
const preview = await reserve.importClaims(input)
// After reconciliation, execute in a separate, controlled migration step.
const applied = await reserve.importClaims({ ...input, dryRun: false })
```

Both calls require the dedicated `importClaims` grant. Catalog access alone
does not authorize imports. The host supplies its clock, the strictest owner
limit and `settings.pendingUntil`. With `start`, pending claims expire at the
earliest service start, excluding buffers. With `end` (default), no explicit
expiry is stored. The importer never starts a new `pendingMs` timer or runs
booking policies against historical allocations.

Standalone migration tools can still call
`importClaims(storage, { claims, pendingUntil, maxActivePerOwner, clock, dryRun })`
from `@akariworks/reserve/admin`. These tools must supply the matching cutoff,
effective quota and clock themselves.

The default dry run checks up to 500 records per batch and reports planned,
inserted and unchanged counts. It takes no write locks. Applying reruns
checks under locks. Each batch is atomic. Reusing an identical revision-one
claim skips it. A changed record or a later revision rejects the batch.
Accepted statuses are pending,
confirmed and cancelled. Drain transient holds separately. Imports do not
generate notifications, command receipts or outbox events.

The importer checks references, intervals and remaining capacity against
stored and incoming allocations from now onward. Custom storage must return
only requested resources from `busy()`. Use positive integer units and
half-open millisecond intervals including buffers. An optional `expiresAt`
releases capacity at that exact millisecond. Invalid active occupancy
rejects the batch with `invalid_occupancy` (503).

The importer preserves historical
exceptions and does not replay current schedules, requirements or external
calendars. Reconcile those against source data separately. Dry runs of
separate batches cannot detect conflicts between batches until applied.
Rehearse the full sequence on a copy. A second identical pass should insert
zero records. Compare occupancy and day summaries, including DST changes
and shared rooms. Freeze old writers, reconcile deltas, switch both paths
together and retain a rollback copy. Never run two independent writers for
the same physical resources.

## Writer requirements

All writers for a scope must use the same command locking protocol. On
PostgreSQL use READ COMMITTED. The Payload PostgreSQL writer checks the
current isolation level and rejects incompatible transactions with
`unsupported_transaction_isolation` (503). In a shared checkout, acquire command locks
before owner and resource locks and keep a consistent order across host operations.
The lock is released at commit or rollback. SQLite still requires a single
serialized writer, including the host transaction. A receipt replay covers
one command. Keep a separate key for the host checkout and provider events.

Validate incoming hours with `validateSchedules` before updating the catalog.
Use zero-padded HH:mm intervals with a later end on the same day. Date-only
fields accept real calendar dates and absolute ISO timestamps. Each flexible
step must provide its own end.
