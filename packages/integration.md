# Connecting a host application

Use this guide with the [standalone engine](./README.md).

[Setup](#install-the-reserve-packages) · [Checkout](#bind-checkout-and-policies) · [Planning](#find-a-complete-plan) · [Plugins](#register-plugins) · [Delivery](#poll-queued-deliveries) · [Monitoring](#observe-decisions-and-deliveries) · [Upgrade](#moving-to-1100) · [Import](#import-historical-claims)

## Install the Reserve packages

Configuration examples target the 2.0 workspace. The npm install commands and
historical upgrade notes describe released versions. See the [2.0 migration guide](./integration.md#migrate-configuration-to-20)
before using the examples with an existing application.

The stable engine and its ten companion packages share version `1.10.0`.
The engine was previously called `@reserve/engine`. Update imports to
`@akariworks/reserve`, including subpaths such as `@akariworks/reserve/storage`.
Use the [package list](./README.md#package-boundaries) to update the adapters and plugins.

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

The engine and recurrence use native Temporal on Node 26.13.1 or later.
This requirement applies to the development branch. The released 1.10.0
packages retain their existing runtime support. SDK and contracts still
exchange ISO strings. Journal timestamps retain three fractional digits.
No database conversion is needed.

A series rejects a visit in a missing local hour. Choose an explicit
exception for that date. A repeated hour accepts either fold. Schedule
boundaries keep the existing gap rules, including transitions at midnight.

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

### Install from npm

All eleven packages are available on [npm](https://www.npmjs.com/package/@akariworks/reserve).
Use the scoped name `@akariworks/reserve`. The unscoped package `reserve` belongs to another project.
Keep the Reserve packages on the same version and commit your lockfile.
Use `latest` for the stable channel. The `next` tag can point to an older release candidate.

For a PostgreSQL server, install the engine, adapter and database driver together.

```sh
npm install @akariworks/reserve@1.10.0 @akariworks/reserve-postgres@1.10.0 pg@8
```

For a browser application, install just the SDK. It pulls in the matching contracts.

```sh
npm install @akariworks/reserve-sdk@1.10.0
```

The [native PostgreSQL setup](./README.md#native-postgresql) runs independently
of Payload. The experimental `@akariworks/reserve-payload` adapter supports Payload 3 and 4 beta.
Use one of the [supported versions](./payload/README.md) with a matching database adapter.

### Build from source

For the 1.10.0 source, use the [reserve-v1.10.0 tag](https://github.com/akariworks-dev/reserve/tree/reserve-v1.10.0).
In the repository’s `packages/` directory, run `npm ci` and `npm run pack:local`.
Verify the checksums in `dist/` with `sha256sum --check SHA256SUMS`.
Copy the matching archives into the application's `vendor/` directory.

```sh
npm install pg@8 ./vendor/akariworks-reserve-contracts-1.10.0.tgz ./vendor/akariworks-reserve-1.10.0.tgz ./vendor/akariworks-reserve-postgres-1.10.0.tgz
```

## Calendar preview

**Experimental.** Test busy imports and booking exports on a dedicated account before production use. Local tests simulate provider responses.

```sh
npm install pg@8 @akariworks/reserve@1.10.0 @akariworks/reserve-calendar@1.10.0 @akariworks/reserve-postgres@1.10.0
```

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
| `@akariworks/reserve/worker` | `createEventDispatcher`, `createReserveMetrics` | `ReserveOutbox`, `DrainOptions`, `OutboxHealth`, `OutboxReport`, `QueryWork` |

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
Existing resource writers conflict with the shared locks, so the two modes
can coexist. Keep READ COMMITTED for the fresh occupancy read after a wait.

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
Starting with 1.8.1, the native PostgreSQL helper rolls back with `transaction_lost` if a joined
storage transaction is still running when the host callback returns.
Reserve 1.9.1 also rejects a storage callback that returns
with writer SQL or a bulk delivery append in flight. Its writer expires when
that callback ends, even if the host keeps the session open. Start a new
storage callback on the same host binding for the next command. These checks
cannot track detached host queries or work that has not entered storage yet.

Starting with 1.9.2, a PostgreSQL host callback that returns while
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
calls. In 1.9.2 the adapter rechecks the original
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

A caught failure from a guarded writer still fails the storage callback.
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
| Series creation | Principal | The adapter compares the normalized series request |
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

The server engine and the SDK expose the same operation. The host supplies eligible resource
choices per step. Specify `anyOf` for one preferred match or `allOf` for a team.
The catalog contributes additional required pools, such as a scanner or a room.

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

- The first step anchors the plan. Later steps follow the previous step by default.
  `after` names any earlier step. Gaps are measured between service end and start, inclusive
  at both limits. Buffers still occupy their resources. Use `parallelWith` for an equal start.
  A parallel step cannot specify a gap. Each step has at most one predecessor.
- The total duration runs from the first start to the latest service end. All starts fall
  within the local, end-exclusive date range. `notBefore` sets an absolute lower bound.
  Flexible services advertise their minimum duration. `excludeReservationId` requires access
  to a movable booking.
- Results follow step order, by start time then input preference in `anyOf`. The planner
  stops after `limit` results (default 10, maximum 100). By default, `projection: 'plans'`
  includes alternative assignments at the same time. Use `projection: 'starts'` to count
  distinct start instants instead. The planner keeps the first feasible complete plan at
  each instant, even if a later combination would finish sooner. A veto leaves other
  combinations at that instant eligible. Repeated local times during a daylight saving
  change remain distinct. Show the UTC offset when local labels coincide.
- Each result names the actual resources. By default a hold or booking must use that exact
  plan. Only send `autoAssign` if the customer accepts any eligible person at that step
  of the server offering. Otherwise refresh the offers when the plan becomes unavailable.
- Limits are 90 days, 16 steps, 16 selected resources across the plan, 100 alternatives per
  step and 132 distinct resources including required pools. A bounded search that exceeds
  its work budget returns `narrow_range` (HTTP 413). Reduce the range or choices and retry.
- Dependencies supplied by clients guide search only. Put mandatory constraints in a
  server definition as shown in the clinic demo.

### Qualify teams before searching times

Use catalog `serviceAccess` for static service assignments. The planner checks activity,
service access and capacity for the whole group, including mandatory pools, before
generating slots. For additional host rules, pass a trusted policy to the engine, plugin
or request. For example, the following rule limits scans to qualified technicians.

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

`allowsSelection` receives the zero-based step index, service ID and explicit resource
IDs. Automatically added pools are excluded from that list. Return false only if **every**
time and completion for that selection must fail. Keep time, allocation and cross-step
rules in the required `allows` callback. Use a server definition to enforce step order
when a rule depends on the index. Both callbacks must be pure and synchronous. Load
trusted data before calling the engine. Clients cannot supply callbacks over HTTP.

The engine checks capacity on partial plans and evaluates `allows` only on complete
plans. It repeats selection and full-plan checks under lock when creating, moving,
holding or converting a plan. The work limit still applies to remaining combinations.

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
host replay tools. The [retained column measurements](./benchmarks.md#retained-data-after-drain)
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

### Optional adapter support for multiple consumers

For two or more targets the engine uses `Transaction.appendDeliveries`
when present. Existing adapters can keep the per-consumer implementation.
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
the active lease. Aborted sends and worker crashes do not consume it. A successful
send followed by a crash may be repeated. Always deduplicate by delivery ID.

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
| `reserve.operations` | Counter | operation, outcome |
| `reserve.duration` | Histogram in ms | operation, outcome |
| `reserve.conflicts` | Counter | operation, reason |
| `reserve.query.candidates` | Count histogram | operation, stop |
| `reserve.query.evaluations` | Count histogram | operation, stop |
| `reserve.planner.units` | Count histogram | operation, stop |
| `reserve.outbox.attempts` | Counter | outcome |
| `reserve.outbox.duration` | Histogram in ms | outcome |

For booking contention, filter conflicts to `operation=bookings.create` and
`reason=slot_taken`. Compare with attempts for that operation excluding replays.
Keep availability checks separate so repeated calendar refreshes do not inflate
the write conflict rate.

## Measure query work

Once `availability.search` or `availability.findPlans` starts, its operation
observation includes a frozen `query` summary. Validation can reject a request
before these counters exist. The response and stored receipts omit the summary.

```ts
const observe: ReserveObserver = event => {
  if (event.kind !== 'operation' || !event.query) return
  const work = event.query
  if (work.kind === 'planner' && work.stop === 'budget') {
    logger.warn({ units: work.units, combinations: work.combinations,
      prunedBranches: work.prunedBranches, evaluations: work.evaluations })
  }
}
```

- `candidates` counts generated slots, including those discarded before evaluation.
  `evaluations` counts availability checks in search and complete plan checks in planning.
- For `planner`, `combinations` counts attempted extensions of a partial plan.
  `prunedBranches` counts intervening choice levels skipped after an empty time window.
  `units` counts work charged against `budget` (100,000). Each group per day and
  each generated slot cost one unit per required or selected resource after deduplication.
  Each attempted extension costs one unit plus one per allocation when expanded.
- `complete` indicates normal completion, including an empty result. `limit` means
  the first slot or requested plan count was found. `budget` and `output_limit`
  distinguish planner exhaustion and the 50,000-slot cap. Both return HTTP 413
  with `narrow_range`. Other failures report `error`.
- For high candidate counts, reduce the range or resource choices. For high
  combination counts, constrain dependencies or the maximum total duration where
  the business rules allow it. Compare counts alongside operation duration.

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

## Moving to 1.10.0

Upgrade all eleven packages together. No schema, public export or HTTP
route changes are required when upgrading from 1.9.2.

- PostgreSQL discards connections when rollback cannot be confirmed.
  Even an empty lock request rejects an expired writer with `transaction_lost`.
- Payload reports duplicate catalog identities as `catalog_changed` (409).
  Update handlers that previously caught Payload validation errors for
  these duplicates. The original error is available through `cause`.
- Revoking or replacing a calendar binding cancels pending in-memory
  retry timers. Keep provider timeouts for requests already in progress.

To roll back, drain active requests and workers, restore the 1.9.2
packages and lockfile together, and restart the host. Keep code that
handles both catalog error forms during a rolling deployment.

## Moving to 1.9.2

Upgrade all eleven packages together. No schema migration is required.
Public exports and all 26 HTTP operations are unchanged.

- Await every operation inside a PostgreSQL host callback, including
  reads. If Reserve SQL is still pending when the callback returns, the
  adapter waits for it to settle and rolls back with `transaction_lost`.
  The host remains responsible for raw client queries.
- Keep the original Payload session throughout the request. Hooks that
  replace or clear it can now prevent the next Local API write. Roll back
  host-owned transactions on failure before retrying with the same key.

To roll back, drain active requests and workers and restore all 1.9.1
packages together. Keep the existing database. The older adapters lack
these safeguards.

## Moving to 1.9.1

Upgrade all eleven packages together. The 1.9.0 database schema, public
exports and 26 HTTP operations are unchanged. No data migration is required.

- Await each storage operation before its callback returns. PostgreSQL
  and Payload reject unfinished work with `transaction_lost`. Never reuse
  a writer after its callback ends. If your application owns the transaction,
  propagate the failure and roll back. See [transaction binding](./integration.md#bind-an-existing-transaction).
- Keep a Payload request on its original transaction. A replacement session
  cannot authorize a callback that was waiting for the original ID.
- Check custom `newId` generators. Both claim and event IDs must be nonempty
  strings of at most 128 UTF-16 code units without a NUL character.
  After correcting an invalid ID, retry with the same command key.
- Webhooks record the HTTP outcome without waiting for response body
  cancellation. Continue deduplicating by idempotency key because a process
  can still fail after the receiver accepts a request.

For rollback, stop new writes and workers, let active operations finish
and restore matching 1.9.0 packages together. Keep the existing database.
Older code lacks these transaction and delivery safeguards.

## Moving to 1.9.0

Reserve 1.9.0 keeps the 1.8.1 schema and all 26 HTTP operations.
Upgrade the Reserve packages together, including workers. No index rebuild
or data backfill is required.

- Custom adapters should return only requested resources from `busy()` with
  positive integer units, valid half-open millisecond intervals and an optional
  integer or null expiry. Invalid active rows fail with `invalid_occupancy` (503).
  Read visit details from the claim. Memory and embedded Payload now return
  only the five occupancy fields.
- The generic storage reader still accepts one excluded ID. TypeScript mocks
  of the native `withPostgresTransaction` context must also support a
  `Set<string>` of excluded IDs for series moves.
- Keep the original Payload session through JSON parsing, authorization and
  checkout. A session switch can raise `transaction_lost`. The host remains
  responsible for rolling back a transaction it opened.

## Moving to 1.8.1

Upgrade all Reserve packages together. No schema or HTTP changes are required.
Await every joined command inside the [host transaction](./integration.md#bind-an-existing-transaction).
The native PostgreSQL helper now rolls back if a joined storage callback is
still running on return. The memory adapter rejects duplicate command keys
and event IDs. Store mutable application state separately from command receipts.
For upgrades from earlier versions, also follow the [1.8.0 instructions](#moving-to-180).

## Moving to 1.8.0

Upgrade the Reserve packages you use together, including workers. Existing
1.7 databases need no schema migration. All 26 HTTP operations are unchanged.

- The experimental [Payload adapter](../docs/payload.md) requires exactly
  Payload 3.97.0 or 4.0.0-beta.15. Install the SQL adapter at the same
  version as the CMS. Check these peers before changing your lockfile.
- Native PostgreSQL polling reads the job and event together after the
  delivery lock. Custom adapters can keep separate reads. See the
  [optional storage method](./integration.md#optional-combined-delivery-read).
- The SDK preserves cancellation during an HTTP error body read. Handle
  aborts separately from HTTP errors. Retry writes with the original key
  and intent if their outcome is unknown.
- The waitlist checks the stored hold before conversion or release. Check
  inconsistent records before retrying instead of creating another hold.

## Moving to 1.7.0

Upgrade the Reserve packages you use together, including workers. The
26 HTTP operations and stored receipt formats remain compatible with
1.6.0. Existing databases require no migration.

- Use [explicit transaction binding](./integration.md#bind-an-existing-transaction) when
  checkout and host writes share a transaction. Keep workers outside it.
  Existing `createReserveFactory` callers can keep their current bindings.
- PostgreSQL installations can keep the existing due index. Review
  [index maintenance](./integration.md#delivery-retention-and-native-index-maintenance)
  before replacing it on a busy installation. Retain acknowledgments,
  unfinished jobs and their events across upgrades and rollback.
- Custom adapters can continue using individual delivery writes. The
  optional `appendDeliveries` method batches multiple consumers.
- When upgrading from 1.5.x, follow the [confirmation deadline rollout](#moving-to-160)
  before enabling `pendingMs`.

## Moving to 1.6.0

Upgrade the Reserve packages you use together, including the dependencies of
background workers. Existing 1.5 routes and database schemas stay unchanged.
Check the following in a staging environment before enabling either addition.

1. Deploy the new code with `pendingMs` omitted. Once every writer runs the
   matching version, enable the [confirmation window](./integration.md#limit-the-time-to-confirm-a-booking)
   consistently across the scope. New deadlines are stored as `expiresAt`.
   Inspect older pending bookings separately, since enabling the rule leaves
   their existing deadlines unchanged. Moving a pending booking that had no
   deadline starts a window at the time of the move. If an active deadline
   already exists, changing the rule to a longer duration cannot extend it
   during a move.
2. For native PostgreSQL, use [transactional offer acceptance](./waitlist/README.md#accept-an-offer-in-the-host-transaction)
   when host data must commit with a booking. Keep the existing acceptance
   path for ordinary requests. The helper requires a live transaction from
   the matching PostgreSQL adapter. It adds no Payload or HTTP endpoint.
3. Before rolling back, pause writers and remove the new rule and helper
   from the host configuration and code. Version 1.5 reads the stored
   deadline and rejects late confirmation, but cannot apply the new rule to
   fresh bookings or preserve its time limit on reschedule. Drain or isolate
   affected pending bookings before allowing moves on older workers.

The [checkout experiment](./experiments/payments/README.md) runs separately.
Neither addition installs a payment adapter or authorizes a client to confirm
a paid booking.

## Moving to 1.5.0

Upgrade the Reserve packages together. Existing booking and series clients can keep their routes. [Waitlists](./waitlist/README.md) are optional. For native PostgreSQL, run `installWaitlist(pool)` after the engine migration and include `reserve_waitlist` in backups. For Payload, add `waitlistPlugin` and migrate the private collection before starting workers.

Run `poll` periodically to expire entries and match available capacity. Run `drain` separately when using signed webhooks. Persist command keys and deduplicate deliveries by event ID. A waiting entry alone does not reserve capacity.

## Moving to 1.4.0

Upgrade the Reserve packages together. Existing single-visit routes and SDK calls are unchanged.
To enable [recurring bookings](../docs/recurrence.md), install `@akariworks/reserve-recurrence`.
On native PostgreSQL, run `installSeries(pool)` before mounting the series handler and include
`reserve_series` in the same backup as `reserve_core`. On Payload, register
`reservationSeriesPlugin` in place of the standard plugin and migrate the series collection.
Provide a separate series authorizer and use the SDK entry point `@akariworks/reserve-sdk/series`.

## Moving to 1.3.0

Upgrade installed Reserve packages together and refresh your lockfile. Calendar integration is opt-in. Configure snapshot refresh before requiring fresh coverage at checkout. Enable the outbox worker separately for exports. Reserve remains the source of truth for bookings.

The experimental Payload adapter supports Payload 3 and 4 beta. Follow the [migration guide](https://akariworks.dev/reserve/legacy/) if you use the archived plugin.

## Moving to 1.2.0

The stable release preserves the public API, HTTP operation set, receipt format
and native PostgreSQL schema from RC4. Replace the RC4 archives with the
matching 1.2.0 set and refresh the host lockfile. No database migration or
offering version change is needed just to upgrade from RC4. Keep sending the
same key and original request when retrying a previous command.

RC4 keeps the RC3 API, receipt format and storage schema. Update readers and writers
together so that searches and daily assignment totals agree in time zones that
skip midnight. Native PostgreSQL now locks the same resources and services in
one statement, then reads occupancy in a separate statement. Keep the existing
transaction boundaries. No new configuration is needed.

RC3 adds `best-fit` to server definitions. Install RC3 or later on all writers before enabling
the strategy in a new offering version. Keep old versions available for existing
bookings. The RC2 HTTP fields, receipt shape and storage schema are unchanged.

RC2 adds optional [assignment at checkout](./integration.md#define-an-offering-on-the-server)
to RC1's [multi-step planning](./integration.md#find-a-complete-plan). Deploy the upgraded
engine and versioned definitions on all writers before sending `autoAssign` from the SDK.
Upgrade pre-RC1 servers before sending `projection` to `findPlans`. Older servers reject
unknown fields. Existing requests keep the default plan ordering. The clinic now asks
for distinct starts. Existing policies keep their full-plan behavior unless you add
`allowsSelection`. No database or receipt migration is required.

For installations using `@reserve/*`, follow the [package rename and installation
instructions](./integration.md#install-the-reserve-packages) and update all installed Reserve packages together.

## Moving to 1.1.0

Upgrade the private archives together. The 1.0 public API, HTTP operations,
receipts and native schema are unchanged. The PostgreSQL adapter now saves
the claim and replaces its allocations in a single SQL statement. Keep the
same transaction boundaries, locks and retry keys in custom integrations.

The [clinic demo](./README.md#clinic-with-postgresql) now moves both steps
of a visit together. Existing 1.0 booking offers and session cookies remain
usable. A stale cancellation form returns 409 after a move. Reload the visit
to see the current time. Run the [database check](./README.md#monitor-the-clinic)
before serving traffic. The optional monitoring port is separate from the
booking API.

## Moving to 1.0.0

The stable API covers `@akariworks/reserve-contracts`, `@akariworks/reserve-sdk`, `@akariworks/reserve`
(including `/admin`, `/storage` and `/extensions`) and `@akariworks/reserve-postgres`.
Use the [public entry points](./integration.md#choose-an-entry-point). Internal modules under
`dist` may move. Keep all eight packages on the same release. The Payload 4 adapter
continues to use beta CMS APIs and remains experimental.

From RC2, replace the installed archives together and regenerate the host
lockfile. No native schema migration or receipt conversion is required.
Keep the same scope, principal and idempotency keys for retries.
The 13 HTTP operations, plan format, extension contracts and storage
interfaces are unchanged. Upgrade the server before clients start sending
new fields. Existing handlers reject unknown request fields.

For a staged rollout, keep the old archives and lockfile, rehearse a
[PostgreSQL restore](./README.md#rehearse-a-postgresql-restore) and
[run the upgrade checks](./README.md#check-a-postgresql-upgrade) against
the original installation. Verify the host's authorization and delivery
deduplication with production-like traffic in an isolated environment.
The [RC1 notes](#moving-to-100-rc1) cover older adapters and `Transaction.lock`.

## Moving to 1.0.0-rc.2

Upgrade the matching private archives together. The public operations,
receipt format and native engine schema are unchanged from RC1. The
[PostgreSQL clinic](./README.md#clinic-with-postgresql) uses its own
`clinic` schema for sessions, orders and a durable inbox. Only the example
needs this schema. Keep it separate from application data.

When the host joins multiple commands, write its order in the same
transaction. Treat the response as final only after commit. Retain the
original keys when a response is lost, and compare revisions before
updating an existing order. Back up engine and host data in one consistent
snapshot. Restore into an isolated database with workers stopped and
check the queue before resuming delivery. Preserve the receiver's
deduplication records across restores.

## Moving to 1.0.0-rc.1

Upgrade all installed `@akariworks/reserve*` packages together. From 0.19.0 the database
schema, receipt format and 13 HTTP operations are unchanged. Keep your existing
scope, principal and idempotency keys during cutover. The SDK now uses the
string `request_failed` for malformed error bodies and preserves the HTTP status.

The candidate covers the engine, contracts, SDK and native PostgreSQL adapter.
Use the package entry points and the engine subpaths `/admin`, `/storage` and
`/extensions`. Imports from internal files under `dist` are unsupported.
Before deploying a new client, upgrade the server first. Existing servers
reject unknown input fields. Retain the previous archives for rollback.

Custom adapters may keep implementing `Transaction.lock` with `Promise<void>`.
A wrapper promising `Promise<void>` should use `await tx.lock(resources, services)`
and discard the optional catalog. A wrapper forwarding the result must allow
`Promise<void | LockedCatalog>`. Recheck every adapter with `verifyStorage`
in an isolated scope.

The Payload 4 adapter remains experimental and depends on beta session APIs.
Rehearse upgrades in a separate CMS installation. Test the host's migrations
and restore procedure alongside the [native rehearsal](./README.md#rehearse-a-postgresql-restore).

## Moving to 0.19.0

Upgrade the private packages together. The schema, receipts and plugin contracts are unchanged.

The native PostgreSQL adapter listens for connection errors while a transaction owns a client. It invalidates joined storage on disconnect, preserves the original exception if rollback fails and discards clients after a failed transaction start, rollback or commit. Keep a pool error listener in your application for idle connections.

- After PostgreSQL aborts a deadlock victim (`40P01`), retry the entire host transaction on a fresh checkout with bounded backoff. Acquire locks in a consistent order across commands.
- If the connection drops during `COMMIT`, the result may already be durable. Reissue the reservation command with the same scope, principal, idempotency key and input to recover its receipt. Reconcile any separate host writes before retrying them. The adapter never reruns your callback automatically.
- A worker can deliver an event and stop before saving its acknowledgment. Deduplicate by `deliveryId` at the receiver. Once the lease expires, the same revision can be delivered again before the next one becomes eligible.

## Moving to 0.18.0

Upgrade the eight private packages together. Keep the existing schema, receipts
and outbox. The HTTP API, SDK and plugin callbacks are unchanged.

The native PostgreSQL adapter and Payload 4 adapters now return catalog data
from the statements that lock the rows. PostgreSQL still takes resource locks
before shared service locks. Payload on SQLite updates the lock marker for
each group in one statement with `RETURNING`. Keep SQLite writers serialized.
Payload uses the request's Drizzle session for this step. Store the complete
catalog body in the internal collections and keep transformations out of
collection read hooks.

Custom adapters can keep returning `Promise<void>` from `Transaction.lock`.
The engine then reads services and resources under lock as in 0.17.0.
To opt in, return a `LockedCatalog` from `@akariworks/reserve/storage` with
`resources` and `services` maps keyed by ID. Include every requested row from
the current scope, read while acquiring or holding its lock. Hold the locks
until commit or rollback. Never reuse rows captured before a lock wait or
share the maps across commands. Wrappers that explicitly return `Promise<void>`
can await the lock and discard its result.

The engine still checks the claim revision, rebuilds the plan and verifies
the allocation fingerprint before reading occupancy. A concurrent service
edit that changes the intervals aborts the command with `catalog_changed`.
A receipt replay skips the catalog entirely.

## Moving to 0.17.0

Upgrade the eight private packages together. Keep the database schema, receipts
and queued deliveries. The SDK and HTTP operations are unchanged.

1. Existing plain plugin objects, anonymous transition callbacks and root exports
   remain available. Use [the extension API](./integration.md#write-a-plugin) for new plugins.
   TypeScript now checks nested transition data as read-only. Copy arrays before
   sorting them in place.
2. Remove extra keys from declarations, including individual policies, calendar
   requirements and consumers. For example, `holdUntill` fails at registration with
   `unknown_field` and path `plugins[0].policies[0].holdUntill`.
3. Return synchronous values from `allows` and `holdUntil`. A thrown exception,
   promise or invalid deadline from `holdUntil` rolls back the hold with
   `invalid_hold_cutoff` (503). The observer reports `policy_failure` and the policy code.
4. Import `PermanentDeliveryError` from the extension API in workers. Separate
   installations of 0.17.0 in the same process recognize the same permanent failure.
   Upgrade the plugin's copy too. A matching error name alone has no effect.

## Moving to 0.16.0

Upgrade the private archives together. The engine and SDK now use
`mapOperations` from `@akariworks/reserve-contracts` 0.16.0. Existing method signatures,
HTTP paths, request bodies, response codes and storage schema are unchanged.
Keep existing receipts and outbox jobs. Their identities and ordering are
preserved. A successful preview still requires a separate reschedule command
with a key and the expected revision. See [how operations run](./integration.md#how-operations-run).

## Moving to 0.15.0

Upgrade the eight private packages together. No database migration is needed.

1. Pass plain configuration objects. Remove unrelated fields from factory options,
   `rules`, plugin constraints and `delivery`. Unknown keys now fail at setup.
   For example, `maxActivePerOwneR` raises `ConfigurationError` with code
   `unknown_field` and path `rules.maxActivePerOwneR`. The Payload 4 plugin takes
   the rule fields directly. Keep request permissions and timezone in the request context.
2. Handle setup errors when creating the factory. Invalid grid steps, lifecycle
   settings, retry options and duplicate delivery handlers now fail before binding
   a storage factory. Keep the delivery configuration valid even on writer-only nodes.
3. [Check the catalog](./integration.md#check-the-catalog) in each scope before switching
   writers. Plan operations using an incompatible flexible service now report
   `flexible_duration_conflict` (409) before reading occupancy. Account for this
   conflict in HTTP clients and observers that enumerate reason codes.

## Moving to 0.14.0

Upgrade the private archives together. No schema or HTTP changes are required.
Observers that validate exact event keys should allow the optional
[`query` summary](./integration.md#measure-query-work). Custom meters should accept unit `1`
for count histograms. When a dependent step has no candidate in its time window,
the planner now retries its parent directly. Previously expensive queries may
finish within the same budget.

## Moving to 0.13.0

Upgrade the private archives together. The public API and database schema are unchanged.
`findPlans` now expands candidates in daily batches from one snapshot. A broad query
may return the requested number of offers where earlier versions hit the work budget.
Keep handling `narrow_range` for searches that still exceed the budget.

`first` skips alternatives that cannot improve the earliest result. `summary` skips
identical shifts when every start has already been counted. Keep policy callbacks
free of side effects because the number of evaluations depends on the query.

## Moving to 0.12.0

Upgrade the private archives together. No database changes are required.
The 0.12.0 release retained host rules and anonymous transition callbacks. For 2.0, [migrate configuration](./integration.md#migrate-configuration-to-20).
With `excludeReservationId`, availability now runs reschedule rules on each
complete candidate. Review callback cost and remove any I/O before upgrading.
Callbacks that throw or return a promise abort the operation. Preview and write
still evaluate the current proposal independently.

## Moving to 0.11.0

Upgrade the matching packages together. Stop older workers and writers before
activating the new ones. Older writers cannot append behind a stopped head.
Existing 0.10.0 SQL schemas need no DDL. Existing retries keep their deadline
and start counting failures on the next failed send. Review the new default
retry delay and alert on `dead > 0` before enabling workers.

Custom adapters implement `Transaction.deadLetters(consumer, limit)` and return
`dead` and `firstFailedAt` (minimum failure timestamp or null) in `outboxStats`.
Preserve the full job in the journal. Keep a dead head visible to `queueHead`
with a null deadline and exclude it from `dueDeliveries` and `blocked`.
Run `verifyStorage` to check recovery and fencing across sessions.

## Moving to 0.10.0

Install matching workspace packages together. From 0.9.0 the database schema is
unchanged. From 0.8.0 also apply the [queue migration](#moving-to-090). The Payload
adapter uses the Drizzle exports of the selected Payload SQL adapter for health
queries. Install the matching `@payloadcms/db-sqlite` or `@payloadcms/db-postgres`
peer in the host.

Custom adapters implement `Transaction.outboxStats(consumer, now)` returning
`OutboxStats` from `@akariworks/reserve/storage`. Compute the five counts above and
`earliestDueAt`, the minimum non-null deadline in epoch milliseconds, or null if
there is none. The engine calculates the overdue interval. Run `verifyStorage`
in an empty scope to check retries, leases, ordering and isolation. The observer
is optional and the engine has no runtime dependency on OpenTelemetry.

## Moving to 0.9.0

Upgrade the matching packages together and apply storage changes before enabling any queue.
Existing 0.8.0 delivery records remain valid. There is no automatic replay of old events.

- Native PostgreSQL users run `installPostgres(pool)` to install partial indexes on pending
  jobs in the existing deliveries table. Schedule index creation during a maintenance
  window on a large installation.
- Generate and apply the Payload migration for the nullable indexed fields `consumerRef`,
  `queueRef`, `jobRevision` and `dueAt` in each deliveries collection.
- Custom adapters implement `queueHead`, `dueDeliveries` and the `outbox` namespace for
  `lockKey`. Store the entire `DeliveryState` on replacement and clear secondary indexes
  when a job is acknowledged. A null `dueAt` blocks a later revision. Include blocked
  revisions in `queueHead` and exclude them from `dueDeliveries`. Run `verifyStorage` against
  a fresh scope before switching writers.
- Deploy consumers first. Enable the target names consistently on every writer, and keep
  the existing worker for any outstanding pre-cutover events. Switching back requires
  draining active jobs or reconciling them explicitly.

## Moving to 0.8.0

Upgrade the eight private workspaces together. Rehearse on an isolated database first.

- Run `installPostgres(pool)` before switching native writers. It adds the deliveries table
  and owner index. Generate and apply a Payload migration with the new deliveries collection
  and nullable indexed `ownerRef` on claims for every collection prefix. Existing claims with
  no owner index are read from their stored body. No old events are marked delivered
  automatically. Reconcile already processed rows before enabling the worker.
- Custom adapters need `ownerClaims`, `lockKey`, `event`, `delivery` and `setDelivery`.
  Mark transaction-bound storage with `joined: true`. Test with `verifyStorage` on a fresh scope.
  Lock order is command key, owner key if enabled, resources, then services. Imports lock owner
  keys in sorted order before the catalog rows. Never mix writers using different lock protocols.
- Definitions are opt-in. Existing unbound claims and receipts remain unbound. Retain a restricted
  path for their lifecycle and retries or finish them before enabling product-bound access.
  Changing to a new offering does not automatically migrate existing claims. Keep current
  definitions and their historical versions synchronized across the deployment.
- A new hold may be shorter than the configured TTL. Finish or reconcile outstanding holds
  and check the new owner limit against existing visits before enabling it.

## Moving to 0.7.0

Upgrade the matching packages together. From 0.4.0 the database format is unchanged.
Replace the engine's `bookingWindow` import with `bookingWindowPolicy` from
`@akariworks/reserve-booking-window` when using `policies`, or use the plugin above.
Add `availability.findPlans` to the host's HTTP authorization policy and verify access
to all step resources. Use package exports for server imports. Internal file paths changed.

### Migrating legacy writers before 0.4.0

The 0.4.0 transition changed the request and receipt formats. Replace top-level `stages` and `steps`
with `plan.steps`. Map `service` to `serviceId` and select `resourceIds`. Roles come from the catalog.
Use `principal` in HTTP authorization, move staff permissions under `grants` and replace
`externalBusy` with preloaded snapshots. Preview responses expose the plan instead of internal allocations.

Before switching writers, finish or expire outstanding holds, reconcile ambiguous checkout attempts
with their original receipt store, and retain the old namespace for audit. Use a fresh storage
namespace for the new engine. Preserve original allocation windows and capacity consumed when importing
bookings. Never infer step grouping from coincident start times. When step IDs are known, supply `stepId` on all lines of a claim.
Each resource can occur once per step. Without step IDs the importer accepts only one
allocation per resource and start per booking. Imported claims retain no editable plan or definition. The importer does not migrate old receipt keys or holds.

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
PostgreSQL use READ COMMITTED. In a shared checkout, acquire command locks
before owner and resource locks and keep a consistent order across host operations.
The lock is released at commit or rollback. SQLite still requires a single
serialized writer, including the host transaction. A receipt replay covers
one command. Keep a separate key for the host checkout and provider events.

Validate incoming hours with `validateSchedules` before updating the catalog.
Use zero-padded HH:mm intervals with a later end on the same day. Date-only
fields accept real calendar dates and absolute ISO timestamps. Each flexible
step must provide its own end.
