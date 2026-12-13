# Standalone reservation engine

This workspace is the breaking-change implementation for Payload 4. The repository root still builds the Payload 3 RC. Keep the two installs separate. The workspace packages are private. Build local archives with `npm run pack:local` and install the matching engine and adapter archives together. See [Host integration](./integration.md) for catalog updates, claim import and cutover.

## Running the workspace

Use Node 24.22.3 or a later 24.x release and npm. From this directory run

```sh
npm install
npm test
npm run benchmark
```

The build compiles the shared time, schedule, policy and capacity utilities from `../src` and the standalone TypeScript modules from `engine/src` into `engine/dist`. The standalone planner has no dependency on the Payload 3 primary-item model. The resulting engine uses ES modules and needs no CMS runtime. The workspace includes a TypeScript consumer check and Node contracts. The normal suite uses disposable SQLite. For the PostgreSQL contract, provide a fresh local database named `reserve_contract` on 127.0.0.1 and set `RESERVE_TEST_PG` for `node --test contract/payload.test.js`. Schema push is enabled on these fixtures. Never point them at an existing application.

## Architecture decision

Availability is a range query. The engine owns its internal snapshot and discards it after each search. The query loads a service, the union of alternative and mandatory resources with their schedules, and overlapping allocations. One call to each read port covers the entire request. A port can issue multiple storage queries. Calendar days use the business time zone and the exclusive upper bound. The engine reuses daily schedule windows and one capacity profile per resource. Neither the SDK nor the host can submit a previous snapshot as proof of availability.

Search, booking, rescheduling and holds call the same planner and decision code. The planner expands every service stage into allocations, including mandatory pools. Each allocation records its actual service interval and the interval expanded by buffers. Existing reservations keep their original buffers. Adjacent half-open intervals can touch. Each step needs at least one active schedule. A resource with `scheduleMode: 'required'` must contribute its own open hours. The [integration guide](./integration.md) covers resource modes, catalog conflicts and upgrade behavior.

Queries are advisory. A write starts or joins a storage transaction and locks the union of old and proposed resources in stable order, followed by services. It checks revision, catalog, occupancy and policies again under lock. A move excludes its own previous allocations. Conversion replaces the held claim and requires the complete unexpired plan. The claim, idempotency record and event commit together. On rollback none of them survive.

Use one server-generated principal per authenticated actor or guest session. The actor owns the claim, including after conversion. The actor and tenant must be stable across retries. The same key and normalized intent return the original receipt. A different intent with that key is rejected. PostgreSQL uses a transaction-scoped advisory lock on the command namespace, scope, actor and key before the first receipt read. Use READ COMMITTED and the same protocol on every writer. For a multi-command checkout, use one plan when possible or acquire locks across the checkout in a consistent order. After a deadlock or serialization failure, the host must roll back and retry the whole transaction. Retry the original request with that same key after a transient or ambiguous transport failure. A new intent needs a new key.

## Standalone example

```js
import { createReservationEngine } from '@reserve/engine'
import { memoryStorage } from '@reserve/testing'

const storage = memoryStorage({
  services: [{ id: 'visit', durationType: 'fixed', duration: 60, requiredResources: ['room'] }],
  resources: [
    { id: 'anna', quantity: 1, capacityMode: 'per-reservation', schedules: [{
      scheduleType: 'recurring',
      recurringSlots: [{ day: 'mon', startTime: '09:00', endTime: '17:00' }],
    }] },
    { id: 'room', quantity: 1, capacityMode: 'per-reservation', schedules: [] },
  ],
})
const engine = createReservationEngine({ storage, actor: 'customer-1', timezone: 'Europe/Warsaw' })
const [offer] = await engine.availability.search({
  serviceId: 'visit', resources: { anyOf: ['anna'] },
  range: { from: '2032-01-05', to: '2032-01-12' }, projection: 'first',
})
if (offer) {
  const steps = [{
    id: 'consultation', service: 'visit', startTime: offer.startTime,
    resources: offer.resources.map(id => ({ id })),
  }]
  const held = await engine.holds.create({ steps, key: 'cart-1-hold' })
  const visit = await engine.holds.convert({ id: held.id, revision: held.revision, key: 'cart-1-book' })
  const change = { id: visit.id, revision: visit.revision, startTime: '2032-01-05T13:00:00+01:00' }
  const preview = await engine.bookings.previewReschedule(change)
  console.log(preview.lines)
  await engine.bookings.reschedule({ ...change, key: 'cart-1-move' })
}
```

Use string IDs, absolute ISO timestamps and local YYYY-MM-DD dates. Choose `anyOf` for alternatives or `allOf` for simultaneous requirements. At equal start times `anyOf` follows caller priority. For simultaneous resources, submit one step with all of them. Two independent steps with their own IDs consume capacity separately, even at the same instant. The planner adds required pools. For a flexible service submit an explicit end time. The search advertises its minimum duration. Full-day offers run to the end of the business day.

| Projection | Result |
| --- | --- |
| slots | All matching offers, ordered by start within each day |
| first | Earliest matching offer across groups |
| days | One date per bookable day, stopping at its first match |
| resources | Earliest offer per selected group |
| summary | Every day, including closed days, with distinct start count and first instant or null |

For several valid combinations of people and rooms, replace `resources` with
`alternatives: [{ id: 'team-a', resources: ['anna', 'room-a'] }, { id: 'team-b', resources: ['anna', 'room-b'] }]`.
Each group is simultaneous. The query reads the union once. Offers carry the selected
`alternativeId`. A start available to both groups counts once in `summary`.

Check a chosen instant through the SDK or server engine with the same call.

```js
const result = await engine.availability.check({
  serviceId: 'visit', resourceIds: ['anna'], startTime: '2032-01-05T11:00:00+01:00',
})
if (result.available) console.log(result.startTime, result.endTime)
else console.log(result.reason)
```

By default the exact check, holds, conversions, bookings and moves use the
same start grid as search. The grid begins at the start of each common shift
and advances by the smaller of 15 minutes and the effective duration (the
minimum duration for flexible services). Set `slotStepMinutes` for a fixed
step. A full-day service has one start per common shift. Only a trusted
principal or server configuration can opt into `allowOffGrid: true` for
a manual appointment. Search always advertises the grid. An optional
absolute `notBefore` on search limits returned starts before aggregation.
Use a booking policy to enforce a minimum lead time on writes.
Both availability methods accept `excludeReservationId` for previewing a move
of the actor's own pending or confirmed booking. A successful preview confers no lock.

Requests reject unknown fields. In particular, sending `startTime` to search or
`holdToken` to create returns 400. For new holds, pass `id`, `revision` and `key` to `holds.convert`.
Older holds require an explicit plan. A missing hold returns 404.
For a fixed service, any supplied end must match the planned end. An authorized
staff member can set `durationMinutes` on search, check and individual stages
if the catalog service specifies e.g. `durationOverride: { min: 30, max: 90 }`
and the trusted engine configuration or authorization result grants
`allowDurationOverride: true`. Never derive this permission from request data.
The compact conversion and time-only move reuse the saved override and check
the current grant. An explicit replacement plan must supply its own duration.

The limits are 90 calendar days, 100 alternative resources or 16 simultaneous resources, 50,000 returned slots, 16 explicit resource assignments across up to 16 steps per command and 32 mandatory resources per service. Use smaller windows for dense calendars. Search handles a single service per request. A multi-stage checkout should claim all stages in one hold.

## Payload 4 integration

```ts
import { reservationPlugin, createPayloadStorage } from '@reserve/payload'

// Add to the Payload plugins array. authorizeReservation is supplied by the host.
const plugin = reservationPlugin({
  authorize: authorizeReservation,
  serialize: false, // true for a single SQLite instance
  layout: 'embedded',
  cancellationNoticeMinutes: 60,
  holdMs: 300000,
})

// Server-only provisioning on a new scope after booting Payload.
const store = createPayloadStorage(payload, { scope: 'clinic', layout: 'embedded' })
await store.seed(catalog)
await store.setSchedules('anna', validatedSchedules, 0)
```

The authorization callback receives the Payload request, operation and untrusted input. Return null to deny or return a verified `{ scope, actor, timezone }`. Enforce tenant membership, allowed resource/service IDs, staff-only confirmation, CSRF, quotas and guest session identity in the host. A principal can mutate only its own claims. A staff workflow acting on behalf of another owner needs explicit delegated authorization in the host. All storage collections deny direct client CRUD. Internal writes use privileged Local API calls with explicit scope filtering. Trusted host code must preserve this boundary. Schedule replacements require validated schedules and the last schedule revision, initially zero. The host can return a scoped `externalBusy` callback with the principal. Return blocked intervals in epoch milliseconds, already filtered to the requested resources. Invalid or unavailable data fails closed. Use a synchronized local source, as writes read under lock.

The HTTP endpoints accept POST JSON at `/api/reserve/{group}/{operation}`. Use `createReserveClient({ baseURL: '/api' })` from `@reserve/sdk`. The client mirrors the engine operations, accepts an optional abort signal and never retries a write. The automatically provisioned collections include an outbox. The host still needs to consume events, deduplicate by eventId and implement its retention policy.

### Checkout in a host transaction

The workspace tests target Payload 4.0.0-beta.14. A server checkout can share
one active SQL transaction with CRM updates, consent records and the outbox.

```js
import { createPayloadRequest, initTransaction, commitTransaction, killTransaction } from 'payload'

const req = await createPayloadRequest({ payload })
if (!await initTransaction(req)) throw Error('Checkout needs a transaction')
try {
  const storage = createPayloadStorage(payload, { scope, req })
  const engine = createReservationEngine({
    actor, storage, timezone: 'Europe/Warsaw',
    pendingUntil: 'start', rescheduleStatus: 'pending', externalBusy,
  })
  const receipt = await engine.holds.convert(command)
  await persistCheckout({ req, receipt })
  await commitTransaction(req)
} catch (error) {
  await killTransaction(req)
  throw error
}
```

Use the same request for every Local API call. The owner must roll back on
any failure and send mail only after commit. Bound storage rejects missing,
ended or replaced transactions. Without a request, each command owns its
transaction. The plugin joins an active request transaction and rethrows
errors to the owner. For SQLite, serialize the entire host checkout.

PostgreSQL locks selected resource rows in primary-key order with `FOR UPDATE`, then uses ordered service
row locks with `FOR SHARE`. Separate workers can book the same service while
catalog edits wait. Shared resources such as rooms still serialize. Keep
the matching PostgreSQL adapter installed. Its Drizzle session registry
and table mapping are integration points to retest on Payload upgrades.

Use the same lifecycle options on all writers in a scope. By default a
pending claim occupies its windows through the end and a move preserves
confirmation. With `pendingUntil: 'start'`, a pending claim's `expiresAt`
is the first actual stage start in epoch milliseconds, independent of buffers.
All allocations then stop blocking and late confirmation fails. Confirmation
before expiry clears the cutoff. With `rescheduleStatus: 'pending'`, a move
requires fresh confirmation. Moving an expired pending claim fails unless
a trusted server explicitly grants `allowExpiredReschedule`. Expired
confirmation always fails. Switching options does not rewrite existing
claims. Backfill pending cutoffs and indexed allocation expiries together
before enabling this rule on existing data.

### Comparing availability between releases

Fixed-duration searches reuse the planner's simultaneous allocations once per
selection. The intersection of shifts supplies the grid and duration bounds.
Only the request snapshot reuses schedule conversions and capacity profiles.
Each candidate still has to pass capacity and host policies before it can
contribute to the result. Summary counts distinct accepted instants, including
both occurrences of a repeated local time. Checks and writes evaluate the full
plan independently, as do flexible, full-day and cross-date fallback searches.

To compare against 0.2.1, install its engine and adapter tarballs together in
a separate directory with Payload 4.0.0-beta.14. Run from `packages/` with a
fresh disposable local PostgreSQL database. The harness pushes the schema and
creates scoped data. Only use a trusted installation as the baseline.

```sh
export RESERVE_TEST_PG=postgres://postgres:password@127.0.0.1:5432/reserve_contract
export RESERVE_BASELINE=/path/to/baseline/node_modules/@reserve/payload
RESERVE_CSV=timings.csv RESERVE_MAX_P95_RATIO=1 npm run benchmark:availability
```

This runs both embedded handlers through loopback HTTP using the same SDK,
Payload instance and database. The Warsaw fixture uses four staff, one required
room, a policy and a one-hour booking on alternate days. It compares single
and four-person searches on open and busy days and 7/18-day summaries at
concurrency 1 and 8. Each case warms up 16 calls per version, alternates the
order over four rounds of 40 timed calls and checks all responses against
the baseline, including offer order. The reported p50 and p95 use nearest rank.
Throughput excludes assertions and setup. The benchmark excludes the host
application, authentication, payment and writes.

The optional CSV path must be new. The optional ratio sets a failure threshold
for candidate/baseline p95 on the eight-client empty team day and 18-day
calendar only. Repeat on an idle machine before drawing conclusions.

### PostgreSQL concurrency benchmark

Use the same disposable database requirements as the PostgreSQL contract.
Run `npm run benchmark:postgres` on a fresh database. Each scenario warms up
with 16 requests and measures two rounds of 80, reversing scenario order.
Four concurrent loopback HTTP calls use eight staff members, 10,000 synthetic
historical claims outside the queried dates and the embedded layout. The
read requests cover two staff members. Concurrent bookings use independent
workers without a shared room, with either one common service or separate
services. Compare runs on the same host and dependency versions. The harness
excludes the public application RPC, CRM and email.

### Creating, moving and cancelling visits

With a fresh, disposable local PostgreSQL database and the same `RESERVE_TEST_PG`
guard, run `npm run benchmark:writes`. Four concurrent clients book adjacent
one-hour windows in separate or shared rooms, move to the afternoon and cancel.
Both layouts get 16 warmups and 160 measured requests per operation and case,
alternating order over four rounds. The harness verifies revisions, statuses,
event and command counts and removal of indexed allocations. It reports p50,
p95, p99 and requests per second. It excludes the host checkout and payments.

## Layout and rollout

[First matched run](https://github.com/wojtowicz-artur/payload-reserve/actions/runs/49038818462) on SQLite, in milliseconds per operation. The sample contains 110 bookings for a single service with a shared pool. The day view has ten alternative staff members. Values are p50 / p95.

| Operation | 4.5.0 | RC on Payload 3 | Embedded on Payload 4 | Indexed on Payload 4 |
|---|---:|---:|---:|---:|
| Single staff member | 10.44 / 12.73 | 5.19 / 6.91 | 3.27 / 5.03 | 2.92 / 4.58 |
| Ten staff members | 80.37 / 86.00 | 50.50 / 56.22 | 6.67 / 7.87 | 6.36 / 7.41 |
| Booking | 17.84 / 21.58 | 10.01 / 13.07 | 11.06 / 14.25 | 12.93 / 16.50 |
| Bookable days in a month | — | — | 11.72 / 13.32 | 14.97 / 16.43 |

Embedded keeps a single copy of each allocation and performed well for bookings and the month query on this small fixture. For busy organizations, run `npm run benchmark:layouts` against a fresh disposable PostgreSQL database using the same RESERVE_TEST_PG guard. It compares two-worker HTTP searches over 192 overlapping-day appointments across 48 workers and an empty day. It warms each case and measures 160 calls per layout and case at concurrency four. When a query needs only a small fraction of a busy calendar, indexed can avoid loading most claims.

The default `embedded` reader scans overlapping claim documents and filters their allocations. The `indexed` reader stores an extra row per allocation, filters by resource and interval and writes both representations atomically. Use a single layout per scope. The adapter checks the layout on catalog access. The benchmark runs both on fresh scopes with the same logical dataset, 10 warmups and 100 timed requests per case. The HTTP harness includes loopback, JSON, endpoint logic and the database. It excludes Next.js, TLS and application authentication. The pinned legacy scripts use ten sequential single-resource requests for a ten-resource day. The new SDK uses one request. The single-resource case is a closer latency comparison. Booking payloads differ because the old plugin stores guest details and the new host supplies a principal.

Migrating from the Payload 3 plugin requires a new schema. Rehearse on an isolated copy. Map tenant and principal IDs, convert services and resources to the catalog format and validate schedule exceptions. Reconstruct occupied intervals from historical items with original buffers and per-guest counts. Resolve missing pools and ambiguous items manually. Drain existing holds, stop old writers, reconcile active occupancy, and switch reads and writes together. No automatic import of legacy data, UI replacement or event delivery worker is included. Keep the previous database for rollback and reconcile new writes before reverting. Only SQLite and PostgreSQL are covered by the adapter contracts.
