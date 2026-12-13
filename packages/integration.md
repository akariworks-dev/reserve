# Connecting a host application

## Install the private packages

From this repository's `packages/` directory, run `npm install` and
`npm run pack:local`. Copy the matching archives from `dist/` to a
vendor directory in your application and install them together.

```sh
npm install ./vendor/reserve-engine-0.2.3.tgz ./vendor/reserve-payload-0.2.3.tgz
```

The optional SDK and testing packages use the same version. The engine
runs without Payload. The server adapter expects Payload 4 and its matching
SQL adapter. No registry publication or root Payload 3 package is required.

## Register storage once

When the host already owns HTTP routes and authorization, register only
the collections in Payload. This avoids duplicate endpoints and lets an
older plugin continue to own its original collections during a rehearsal.

```ts
import { createPayloadStorage, reservationCollections } from '@reserve/payload'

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
Conflicts must roll back. Refresh state before retrying concurrent updates.
Use the host transaction for multi-step sync when needed.

## Bind checkout and policies

```ts
import { createReservationEngine } from '@reserve/engine'

const engine = createReservationEngine({
  storage: createPayloadStorage(req.payload, { ...namespace, scope: organizationId, req }),
  actor: verifiedOwner, timezone: location.timezone,
  pendingUntil: 'start', rescheduleStatus: 'pending', slotStepMinutes: 15,
  externalBusy: readBlockedIntervals,
  policies: [{ code: 'location', allows: ({ allocations }) =>
    allocations.every(line => eligibleAtLocation(line)) }],
  transitionPolicies: [({ action, claim, nowMs }) =>
    action !== 'reschedule' || claim.lines.every(line => Date.parse(line.startTime) > nowMs)],
})
```

Bind only an active request transaction. The host must roll back on every
failure. Keep the CRM record, payment state, consents, request key, claim
and outbox writes in the same transaction. Keep provider calls outside it.
Retain the external booking reference, engine ID, owner mapping and revision
in the host. A retry of a successful command returns the original receipt.

Preload the server-side facts needed by synchronous policies. A booking
policy sees every allocation, including rooms. Apply opening hours, buffers,
lead time and worker assignments here so first and summary include eligible
starts only. Transition policies run for changes to existing claims after
ownership and revision checks under lock. They must return true to permit
the change. An authorization result may add policies to plugin defaults.
Host code remains responsible for confirming the actor, payment state and
any delegated access inside the transaction. Never spread a client body
into these options.

For custom durations, keep the override in the host and pass it on each
search, check, hold, conversion and reschedule. Rescheduling supplies a new
plan. Omitting the override uses current service duration. Server options
`allowDurationOverride`, `allowOffGrid` and `allowExpiredReschedule`
are independent grants. The last allows a new future move of an expired
pending claim. It cannot confirm the expired interval.

Search ranges are local calendar dates with an exclusive upper bound.
Convert inclusive end dates by adding one local calendar day. Summary
returns every date, with `firstAvailableAt: null` for an empty day.
Use stable alternative IDs to map offers back to workers and rooms.

## Import historical claims

The server-only importer accepts normalized allocation records. Extract
and map legacy rows in the host, retaining all original occupied resources,
including rooms, actual elapsed times, capacity units and original buffers.
Do not infer missing intervals from current prices, defaults or schedules.

```ts
import { importClaims, type HistoricalClaim } from '@reserve/engine'

const claims: HistoricalClaim[] = [{
  id: 'legacy-42', actor: 'owner-42', status: 'confirmed',
  lines: [{
    service: 'consultation', resource: 'worker-17', guestCount: 1, units: 1,
    startTime: '2032-01-05T09:00:00Z', endTime: '2032-01-05T09:45:00Z',
    blockedStart: Date.parse('2032-01-05T08:55:00Z'),
    blockedEnd: Date.parse('2032-01-05T09:55:00Z'),
  }],
}]
const input = { claims, pendingUntil: 'start' as const }
const preview = await importClaims(storage, input)
// After reconciliation, execute in a separate, controlled migration step.
const applied = await importClaims(storage, { ...input, dryRun: false })
```

The default dry run checks up to 500 records per batch and reports planned,
inserted and unchanged counts. It takes no write locks. Applying reruns
checks under locks. Each batch is atomic. Reusing an identical revision-one
claim skips it. A changed record or a later revision rejects the batch.
Pending cutoffs use the earliest real start. Accepted statuses are pending,
confirmed and cancelled. Drain transient holds separately. Imports do not
generate notifications, command receipts or outbox events.

The importer checks references, intervals and remaining capacity against
stored and incoming allocations from now onward. It preserves historical
exceptions and does not replay current schedules, requirements or external
calendars. Reconcile those against source data separately. Dry runs of
separate batches cannot detect conflicts between batches until applied.
Rehearse the full sequence on a copy. A second identical pass should insert
zero records. Compare occupancy and day summaries, including DST changes
and shared rooms. Freeze old writers, reconcile deltas, switch both paths
together and retain a rollback copy. Never run two independent writers for
the same physical resources.

## Upgrading from 0.2.2

All writers for a scope must use the same command locking protocol. On
PostgreSQL use READ COMMITTED. In a shared checkout, acquire command locks
before resource locks and keep a consistent order across host operations.
The lock is released at commit or rollback. SQLite still requires a single
serialized writer, including the host transaction. A receipt replay covers
one command. Keep a separate key for the host checkout and provider events.

Validate incoming hours with `validateSchedules` before updating the catalog.
Use zero-padded HH:mm intervals with a later end on the same day. Date-only
fields accept real calendar dates and absolute ISO timestamps. Each flexible
stage must provide its own end. A duplicate resource at the same instant in
a legacy stages request is rejected regardless of its position.
