# Standalone reservation engine

The TypeScript engine runs independently of the storage adapter. Choose native PostgreSQL, the shared experimental adapter for Payload 3 and 4 beta, or an in-memory test store. See the [Payload guide](https://akariworks.dev/reserve/payload/).

For Reserve 2.0, [build matching archives](./integration.md#build-from-source) with Node 26.13.1 or later.
The [npm installation](./integration.md#install-from-npm) covers the stable 1.10.0 release.

See [Host integration](./integration.md) for adapter installation, local builds, catalog updates, claim import and cutover.

Use the optional calendar package,
[`@akariworks/reserve-calendar`](./integration.md#calendar-preview), for importing external busy time.

Reserve supports [waitlists](./waitlist/README.md) for individual visits, including places freed by series changes. See the [recurring bookings guide](../docs/recurrence.md) for the clinic demo, native PostgreSQL, Payload and SDK examples.

For competing Waitlist jobs, see the [host example](./examples/waitlist/README.md) for limiting matches before acquiring a database connection.

## Package boundaries

The 2.0 development branch has ten packages. Its configuration examples use
[settings, constraints and grouped policies](./integration.md#migrate-configuration-to-20). Import
`bookingWindowPolicy` from `@akariworks/reserve/extensions`. The policy
is opt-in. See the [upgrade guide](./integration.md#upgrade-to-reserve-20) and [plugin guide](./integration.md#write-a-plugin).

| Package | Responsibility |
| --- | --- |
| [`@akariworks/reserve-contracts`](https://www.npmjs.com/package/@akariworks/reserve-contracts) | Browser-safe protocol, plan validation and operation registry |
| [`@akariworks/reserve`](https://www.npmjs.com/package/@akariworks/reserve) | Decisions, transactions, lifecycle and administrative operations |
| [`@akariworks/reserve-sdk`](https://www.npmjs.com/package/@akariworks/reserve-sdk) | Fetch client using only contracts |
| [`@akariworks/reserve-payload`](https://www.npmjs.com/package/@akariworks/reserve-payload) | Experimental Payload 3 and 4 beta storage and HTTP |
| [`@akariworks/reserve-postgres`](https://www.npmjs.com/package/@akariworks/reserve-postgres) | Direct PostgreSQL storage and transaction integration |
| [`@akariworks/reserve-testing`](https://www.npmjs.com/package/@akariworks/reserve-testing) | Memory adapter and shared storage contract |
| [`@akariworks/reserve-webhooks`](https://www.npmjs.com/package/@akariworks/reserve-webhooks) | Signed HTTPS delivery of committed events |
| [`@akariworks/reserve-calendar`](./calendar/README.md) | Experimental busy imports and booking exports |
| [`@akariworks/reserve-recurrence`](./recurrence/README.md) | Recurring bookings, PostgreSQL and HTTP |
| [`@akariworks/reserve-waitlist`](./waitlist/README.md) | Timed offers and flexible start windows |

## Running the workspace

Build with the pinned TypeScript 7.1.2 compiler. Server packages target ES2026 on Node 26.13.1 or later. Contracts and SDK retain ES2022 for browser consumers. The private `typescript-api` alias supplies the earlier compiler API used by declaration and documentation tests. It is absent from published packages.

Use Node 26.13.1 or later and npm. From this directory run

```sh
npm ci
npm run build
npm test
```

Run [benchmarks](./benchmarks.md) separately on a dedicated worker.

The engine compiles from `engine/src` in strict TypeScript mode. It imports the browser-safe contracts and Node standard library. The [dependency test](./contract/boundaries.test.js) checks imports between packages. `npm run pack:local` packs ten local archives on this branch and checks SDK and core installations outside this workspace. The resulting engine uses ES modules and needs no CMS runtime. The workspace includes a TypeScript consumer check and Node contracts. The normal suite uses disposable SQLite.

### Focused test runs

The following commands work from this directory and the repository root.
Each command builds the workspace first. After a build, use
`node contract/groups.mjs core` here to rerun a group without rebuilding.
Run `npm test` before submitting changes. It also checks TypeScript consumers
and verifies that every test file belongs to exactly one group.

| Command | Coverage |
| --- | --- |
| `npm run test:core` | Availability, capacity, planning, time zones, recurrence and reservation state |
| `npm run test:contracts` | SDK, transport, configuration, policies, delivery, calendar fixtures and diagnostics |
| `npm run test:integration` | Clinic, storage and Payload 4 with a disposable local PostgreSQL database as described below |
| `npm run test:architecture` | Dependencies, API snapshots and declaration boundaries |
| `npm run test:release` | Documentation examples, archive checks, registry, versioning and tags |
| `npm run test:mutation` | Four targeted changes to capacity, hold expiry, service buffers and conflicts |
| `npm run test:performance -- small` | Native PostgreSQL [scale profiles](./benchmarks.md) |
| `npm run test:calendar -- google --local` | Read a real busy interval using a local calendar fixture |

The default suite uses SQLite for Payload when `RESERVE_TEST_PG` is unset.
CI runs the integration group with `--sqlite` first and exercises database
contracts separately. Keep the two Payload majors on separate databases.
The root suite additionally runs the Payload 3 compatibility workspace.

For model testing, run `RESERVE_MODEL_RUNS=1000 node contract/lifecycle-model.test.js`
after building. Each seed drives 32 operations. Failures report the seed, step,
slot and action. The default 12 histories run on every pull request. The
mutation runner checks an unmodified baseline, then changes one expression
in memory per process and requires a specific test to fail. Update the
mutation targets when compiled expressions change.

Calendar fixture tests use simulated responses. For a live check, put
`BUSY_START` and `BUSY_END` in the repository's ignored `.env.local` as UTC
timestamps with milliseconds. Use a single busy interval with five free minutes
on either side. For Google set `GOOGLE_CALENDAR_ID` and `GOOGLE_ACCESS_TOKEN`.
For Microsoft set `MICROSOFT_MAILBOX` and `MICROSOFT_ACCESS_TOKEN` and replace
`google` with `microsoft`. Omit `--local` to read process variables instead.
Use a dedicated test calendar. Live credentials are never required in CI.

### PostgreSQL development and CI

Use PostgreSQL 19 for new local fixtures. The tested compatibility range
is 16 through 19. Use the latest maintenance release of the chosen major.
CI exercises native storage, recurrence, waitlist and diagnostics on 16
and 19. The 16 job also runs Payload 3 and the 19 job runs Payload 4 beta
and the restore rehearsal. Each job has a fresh database. Keep Payload 3
and 4 schema pushes on separate disposable databases.

After building, run this example from `packages` in Bash. It binds a random
port on loopback and removes its own container on exit. Never point the
contracts at an application database.

```bash
(
  set -e
  db=$(docker run --rm -d -e POSTGRES_PASSWORD=local -e POSTGRES_DB=reserve_contract \
    -p 127.0.0.1::5432 postgres:19-alpine)
  trap 'docker stop "$db" >/dev/null' EXIT
  for i in {1..60}; do
    docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres && break
    sleep 1
  done
  docker exec "$db" pg_isready -h 127.0.0.1 -U postgres
  export RESERVE_TEST_PG="postgres://postgres:local@$(docker port "$db" 5432/tcp)/reserve_contract"
  npm run test:postgres -- contract/payload.test.js
)
```

Run `npm run test:postgres` alone to omit Payload. The runner serializes
test files so schema installation does not interfere with lock observation.
Individual tests still race independent workers.

## Review a public API change

The [reviewed baseline](./contract/public-api.txt) covers [multi-step planning](./integration.md#find-a-complete-plan) and the optional `assignment` and `autoAssign` fields for [server offerings](./integration.md#define-an-offering-on-the-server).
`npm test` checks all 11 import paths, JavaScript export names and kinds, TypeScript
export names and the first-party declarations they reference. The list includes
experimental packages so changes there also receive review. The [HTTP test](./contract/protocol.test.js)
keeps the expected operations, fields and success codes separate from the shared registry.

To inspect a change, run `npm run build` and
`node contract/public-api.js > /tmp/reserve-api.txt`, then
`diff -u contract/public-api.txt /tmp/reserve-api.txt`. Review the diff before
updating the baseline. TypeScript printer changes can also produce a diff.
Keep an old consumer and run the [upgrade check](#check-a-postgresql-upgrade)
for behavior that declarations cannot describe.

## Check a PostgreSQL upgrade

For an upgrade from 1.10.0, follow the [cutover and rollback rehearsal](./integration.md#upgrade-to-reserve-20).

From `packages/`, build the workspace and point [the upgrade check](./contract/upgrade.js)
at a separate trusted installation of a previous **2.0 build** with the same
host API. Install all ten archives together under `node_modules/@akariworks` with their peers, including
Payload. The check loads code from both installations. Give each run a fresh
local database, since the older adapter creates its schema first.

```sh
npm run build
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract node contract/upgrade.js /path/to/previous-install
```

This checks runtime export names and kinds, operation names, paths and success
codes for the core, series and waitlist routes present in the previous release,
receipt replay, planner results, delivery of existing jobs and a return to
the older code after a new write. It replays a series creation, a member
edit and a Waitlist acceptance across the two installations. The new
worker and operator must leave the previous owner's access intact.
The data checks exercise native PostgreSQL.
It also checks a booking created before enabling the
confirmation window and a timed booking read by the old adapter on each
side of its deadline. The [deadline fixture](./contract/upgrade-deadline.ts)
also converts a hold one millisecond before expiry on the original release.
After upgrade the new reader checks the stored confirmation window, replay,
capacity release and rejection of late confirmation with the rule omitted.
Test host migrations and backup restoration separately.

To check a previous 2.0 SDK against the current experimental Payload handlers,
run `node contract/upgrade-http.js /path/to/previous-install` from this
directory. Pass multiple trusted installation directories to check several
versions. The [HTTP rehearsal](./contract/upgrade-http.js) calls all 13
operations over loopback, replays writes with the current SDK and checks
a missing booking. It uses in-memory SQLite by default. If `RESERVE_TEST_PG`
is set, use a separate empty local test database for Payload schema push.

## Rehearse a PostgreSQL restore

Use a fresh disposable local PostgreSQL cluster (tested on 16 through 19). Provide a role that can
create databases, matching `pg_dump` and `pg_restore` binaries, and OpenSSL on `PATH`.
Build once, then run [the restore test](./contract/restore.js) from `packages/`.

```sh
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract node contract/restore.js
```

The rehearsal needs a fresh database named `reserve_contract` on `127.0.0.1`.
With Docker, set `RESERVE_PG_CONTAINER` to the PostgreSQL container ID to run
the client tools inside it. If the published port differs from the internal
port, set `RESERVE_PG_CONTAINER_PORT` to the internal port (usually `5432`).

To rehearse a major upgrade, set `RESERVE_RESTORE_PG` to a second local
`reserve_contract` URL with its own published port. Give the target role
permission to create databases. With Docker, set `RESERVE_RESTORE_CONTAINER`
to the target container ID (internal port 5432). The source container
runs pg_dump and the target runs pg_restore. Without container IDs the
tools come from PATH. Use a disposable source because the test writes
fixtures there. The generated restore database is dropped after verification.

The test takes one logical snapshot of `reserve_core`, `reserve_series`, `reserve_waitlist` and
`clinic`, then restores it into a temporary database on the selected target (by default the same cluster). The
[series rehearsal](./contract/series-recovery.js) compares all six core tables
and both series tables, replays creation and four edits, verifies occupied and
released slots, then appends another revision. It checks that acknowledged
events stay delivered and failed deliveries retain their retry deadlines and
per-visit ordering. The fixture uses a local consumer without external calls.

The waitlist rehearsal restores an active offer, checks its command receipt and blocked capacity, then retries a signed webhook using the original delivery ID. Advancing the test clock promotes the next owner.

The [clinic recovery test](./contract/clinic-recovery.js)
also reopens browser sessions, replays checkout, protects occupied capacity,
cancels the visit and retries an interrupted delivery without duplicating the
inbox entry. The [patient test](./contract/clinic-patients.js) uses a temporary
certificate and a key issued before backup to verify login, isolation, expiry
and logout over HTTPS after restore. An intentional failed order produces one HTTP 500 before backup.
The test removes its temporary database and retains the source fixtures.
Rehearse the host's own restore, roles and permissions separately.

## Clinic demo

From `packages/` run `npm run demo:clinic` and visit `http://127.0.0.1:4300`. Set `PORT` to change the port.
The [clinic](./examples/clinic/server.js) offers a 30-minute consultation followed immediately by
a 30-minute scan on the next five weekdays, using Europe/Warsaw time. The doctor, office,
technician and scanner must all be available. The scanner has a ten-minute cleanup buffer.
Open two separate browser sessions and choose the same offer. On the confirmation page,
choose the rescheduling option to open the calendar. Select a new slot and confirm the move for both steps.
If another customer has taken the new slot, the original booking remains in place.
Reload the visit before cancelling if another tab has moved it.
The second customer can reserve the released time. Retry keys are scoped to a session and offer.

Choose the recurring booking option for 2–12 visits with the same doctor every 1, 2 or 4 weeks.
Pick the first slot to preview all dates in Warsaw time. A conflict blocks the entire series.
In the list of recurring bookings, move or cancel a visit, or change all remaining visits starting
at a selected occurrence. Bulk edits skip individual exceptions and cancelled visits.
Series reserve capacity as pending bookings. This demo has no confirmation step for
series and keeps them separate from single-visit orders and the list of individual visits.
Guest access ends with the session, even if the series still occupies capacity.

The default demo uses synthetic data, an in-memory store and a 30-minute cookie.
Restarting clears in-memory data. The [HTTP tests](./contract/clinic.test.js)
cover booking, rescheduling, stale forms, cancellation, session expiry and the offer limit.

## Clinic with PostgreSQL

Use a dedicated local demo database and set `RESERVE_CLINIC_PG` to its
connection URL. From `packages/` after `npm ci`, run the first command once
to provision the schemas and example catalog. The second checks the database. Use the third to start or
restart the server on `127.0.0.1:4300`.

```sh
npm run demo:clinic:postgres -- --setup
npm run demo:clinic:postgres -- --check
npm run demo:clinic:postgres
```

The [PostgreSQL host](./examples/clinic/postgres.js) uses the same HTML forms
as the in-memory demo. It stores a hash of the session cookie and up to 256
recent offers per session. A valid cookie survives a restart. Expired sessions
lose access after 30 minutes and are removed when a new session opens.
The default guest mode loses access on expiry. The optional [patient portal](#patient-portal-over-https)
supports signing in again. Both modes use synthetic data in the same clinic
scope with no external messaging.

For an existing demo database, rerun `--setup` before `--check` to install the series schema.
The runtime role needs USAGE on `reserve_series`, SELECT, INSERT and UPDATE on
`reserve_series.creations` and SELECT and INSERT on `reserve_series.changes`.
Signed-in patients can reopen their series after logging in again.

For single visits the hold, conversion, confirmation and clinic order commit together.
Each reschedule or cancellation updates the order in the same transaction as the booking. An older receipt
cannot overwrite a later order revision. A worker polls the outbox and
writes to a local inbox keyed by delivery ID. Stop the process with SIGTERM
or Ctrl+C to finish the current poll and close the pool.

Every 30 seconds the host writes aggregate JSON diagnostics to standard output.
`writes` counts host transactions by outcome, including retries. An engine
operation in `outcomes` may succeed before the host commit fails. Check
`writes.failed` alongside conflict counts, `pool.waiting` and the queue's
`oldestDueMs`, `retrying` and `dead`. Inspect dead letters before resuming
delivery. Process counters reset on restart. The queue is read from the database.
See the [clinic load test](./benchmarks.md#clinic-http-and-postgresql).

See [multi-step planning and plugins](./integration.md#find-a-complete-plan) for the corresponding API.

## Patient portal over HTTPS

From `packages/` after `npm run build`, set `RESERVE_CLINIC_PG` as above.
Provision the demo with a setup role, then issue one random access key per
test account in a private terminal. Keep keys out of logs and version control.

```sh
node examples/clinic/postgres.js --setup --patients
node examples/clinic/postgres.js --new-patient
```

The optional setup adds `clinic.patients`, a nullable foreign key on
`clinic.sessions` and an order index. Guest sessions and the engine schema
stay unchanged. The runtime role also needs SELECT on `clinic.patients`.
Issuing keys requires INSERT. Use a locally trusted certificate with an
IP SAN for `127.0.0.1`. Set both variables to file paths outside this repo.

```sh
export RESERVE_CLINIC_TLS_CERT=/path/to/clinic.pem
export RESERVE_CLINIC_TLS_KEY=/path/to/clinic-key.pem
node examples/clinic/postgres.js --check --patients
node examples/clinic/postgres.js --patients
```

Visit `https://127.0.0.1:4300/login` and enter the key. The visits page lists
this account's visits, including cancellations. Use the booking button to schedule a visit.
Signing out invalidates this browser session. Signing back in with the same
key restores access, even after 30 minutes or a restart. Earlier guest visits
stay with their original sessions. To run the guest host, unset both TLS
variables and omit `--patients`.

The [portal](./examples/clinic/patients.js) checks the loopback host and POST
origin and rotates the Secure, HttpOnly, SameSite=Strict cookie on login.
It stores hashes of random keys and session tokens. The reusable key grants
full access to the test account. This example has no identity verification,
lost-key recovery or production abuse controls. Use only on loopback with
synthetic data. The separate monitoring listener still uses HTTP.

## Monitor the clinic

Use `node examples/clinic/postgres.js --check` with the runtime database role
after provisioning. It checks table privileges and required catalog IDs without
creating tables or changing bookings. Startup runs the same check. Test a real
checkout separately to cover constraints, role policies and delivery.

Set `RESERVE_CLINIC_OPS_PORT=4301` before starting the PostgreSQL host to
enable a separate listener at `127.0.0.1:4301`. The default is off. Keep this
port private. The endpoints have no authentication. They do not create sessions.

| GET path | Meaning |
| --- | --- |
| `/livez` | HTTP process responds, independent of PostgreSQL. |
| `/readyz` | The runtime database check passes. A failure returns 503. |
| `/metrics` | Prometheus text with transaction outcomes, operation counts and duration sums, pool usage and queue state. A failed queue read returns 503. |

Compare `clinic_planner_candidates_total` (step slots) with
`clinic_planner_evaluations_total` (complete plans checked). A rise in
`clinic_planner_budget_exceeded_total` counts searches stopped by the work budget
(`narrow_range`, HTTP 413 in the engine API). Review team qualifications and the date
range before increasing the number of alternatives. These process counters carry no
patient or staff identifiers.

Alert on an increasing `clinic_poll_errors_total`, a stale
`clinic_last_poll_timestamp_seconds`, or nonzero
`clinic_outbox_jobs{state="dead"}`. The queue states overlap. For example,
a retry can also be due. Compare `clinic_oldest_due_seconds` with the
host's delivery target and inspect `clinic_writes_total{outcome="failed"}`
alongside engine conflicts. Keep a separate alert for missing scrapes.
The worker timestamp records completed polls, including polls with failed deliveries.

## Architecture decision

Availability is a range query. The engine owns its internal snapshot and discards it after each search. The query loads a service, the union of alternative and mandatory resources with their schedules, and overlapping allocations. One call to each read port covers the entire request. A port can issue multiple storage queries. Calendar days use the business time zone and the exclusive upper bound. The engine reuses daily schedule windows and one capacity profile per resource. Neither the SDK nor the host can submit a previous snapshot as proof of availability.

Search, booking, rescheduling and holds call the same planner and decision code. The planner expands every service stage into allocations, including mandatory pools. Each allocation records its actual service interval and the interval expanded by buffers. Existing reservations keep their original buffers. Adjacent half-open intervals can touch. Each step needs at least one active schedule. A resource with `scheduleMode: 'required'` must contribute its own open hours. The [integration guide](./integration.md) covers resource modes, catalog conflicts and upgrade behavior.

Queries are advisory. A write starts or joins a storage transaction and takes the optional owner lock, then locks the union of old and proposed resources in stable order, followed by services. It checks revision, catalog, occupancy and policies again under lock. A move excludes its own previous allocations. Conversion replaces the held claim and requires the complete unexpired plan. The claim, idempotency record and event commit together. On rollback none of them survive.

Use one server-generated principal per authenticated actor or guest session. The claim belongs to the designated owner, defaulting to the principal. Keep scope, principal and owner stable across retries. The same key and normalized intent return the original receipt. A different intent with that key is rejected. PostgreSQL uses a transaction-scoped advisory lock on the command namespace, scope, principal and key before the first receipt read. Use READ COMMITTED and the same protocol on every writer. For a multi-command checkout, use one plan when possible or acquire locks across the checkout in a consistent order. After a deadlock or serialization failure, the host must roll back and retry the whole transaction. Retry the original request with that same key after a transient or ambiguous transport failure. A new intent needs a new key.

## Standalone example

```js
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'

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
// Single scope for this example. In production, bind a store per authorized scope.
const reserve = createReserve({ storage: () => storage })
const engine = reserve.forRequest({ scope: 'clinic', principal: 'customer-1', timezone: 'Europe/Warsaw' })
const [offer] = await engine.availability.search({
  serviceId: 'visit', resources: { anyOf: ['anna'] },
  range: { from: '2032-01-05', to: '2032-01-12' }, projection: 'first',
})
if (offer) {
  const { plan } = offer
  const decision = await engine.availability.evaluate({ plan })
  if (!decision.available) throw Error(decision.reason)
  const held = await engine.holds.create({ plan, key: 'cart-1-hold' })
  const visit = await engine.holds.convert({ id: held.id, revision: held.revision, key: 'cart-1-book' })
  const change = { id: visit.id, revision: visit.revision, startTime: '2032-01-05T13:00:00+01:00' }
  const preview = await engine.bookings.previewReschedule(change)
  console.log(preview.plan)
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
All availability methods accept `excludeReservationId` for previewing a move
of the designated owner's pending or confirmed booking. A successful preview confers no lock.

Requests reject unknown fields. In particular, sending `startTime` to search or
`holdToken` to create returns 400. For new holds, pass `id`, `revision` and `key` to `holds.convert`.
A missing hold returns 404.
For a fixed service, any supplied end must match the planned end. An authorized
staff member can set `durationMinutes` on search, check and individual steps
if the catalog service specifies e.g. `durationOverride: { min: 30, max: 90 }`
and the trusted engine configuration or authorization result grants
`allowDurationOverride: true`. Never derive this permission from request data.
The compact conversion and time-only move reuse the saved override and check
the current grant. An explicit replacement plan must supply its own duration.

The limits are 90 calendar days, 100 alternative resources or 16 simultaneous resources, 50,000 returned slots, 16 explicit resource assignments across up to 16 steps per command and 32 mandatory resources per service. Use smaller windows for dense calendars. Search handles a single service per request. A multi-stage checkout should claim all steps in one hold.

## Native PostgreSQL

Use `@akariworks/reserve-postgres` with `pg` 8, `@akariworks/reserve` and `@akariworks/reserve-contracts` for a deployment independent of Payload.

```ts
import { Pool } from 'pg'
import { createReserveFactory } from '@akariworks/reserve/adapter'
import { createPostgresStorage, installPostgres, withPostgresTransaction } from '@akariworks/reserve-postgres'

const pool = new Pool()
await installPostgres(pool) // Provision the reserve_core schema once with a migration role.
const bind = createReserveFactory({ settings: { slotStepMinutes: 15 } })
const reserve = bind(scope => createPostgresStorage(pool, { scope }))
await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog)

await withPostgresTransaction(pool, async ({ client, storage }) => {
  const api = bind(storage).forRequest({ scope, principal, timezone })
  const receipt = await api.bookings.create({ plan, key })
  await persistOrder(client, receipt)
})
```

The callback owns one checkout. Use the supplied client for application SQL. Leave commit,
rollback and connection release to the adapter. Keep scope names stable and use the same
backend for every writer of a physical pool. Native tables and Payload collections are distinct.
In this source build, a rejected booking or hold command on the supplied storage marks the native
PostgreSQL checkout for rollback, including invalid input rejected before the first query.
Catching the rejection inside the callback cannot commit earlier writes. Handle failures
outside `withPostgresTransaction`. Read-only calls and errors raised by host code do not
provide this guarantee. Propagate any error that should abort the checkout. For a joined
Payload session the host remains responsible for rolling back.

For a custom adapter implement the interfaces from `@akariworks/reserve/storage` and run
`verifyStorage(emptyDisposableStore)` from `@akariworks/reserve-testing` against a fresh scope.

## Payload 4 integration

**Experimental.** The adapter uses the Payload request session. See the [supported versions](./payload/README.md).
Test CMS upgrades with the matching SQL adapter before moving live traffic.
The Payload adapter and consumer fixture skip third-party declaration checks.

```ts
import { reservationPlugin, createPayloadStorage } from '@akariworks/reserve-payload'

// Add to the Payload plugins array. authorizeReservation is supplied by the host.
const plugin = reservationPlugin({
  authorize: authorizeReservation,
  serialize: false, // true for a single SQLite instance
  layout: 'embedded',
  constraints: { cancellationNoticeMinutes: 60 },
  settings: { holdMs: 300000 },
})

// Server-only provisioning on a new scope after booting Payload.
const store = createPayloadStorage(payload, { scope: 'clinic', layout: 'embedded' })
await store.seed(catalog)
await store.setSchedules('anna', validatedSchedules, 0)
```

The authorization callback receives the Payload request, operation and untrusted input. Return null to deny or return a verified `{ scope, principal, timezone }`. Enforce tenant membership, allowed resource/service IDs, staff-only confirmation, CSRF, custom quotas and guest session identity in the host. To act for another owner, staff need an explicit verified `owner` and `grants.actForOwner` from the host. All storage collections deny direct client CRUD. Internal writes use privileged Local API calls with explicit scope filtering. Trusted host code must preserve this boundary. Schedule replacements require validated schedules and the last schedule revision, initially zero. See the [integration guide](./integration.md) for delegated ownership, immutable calendar snapshots and the event dispatcher.

The HTTP endpoints accept POST JSON at `/api/reserve/{group}/{operation}`. Use `createReserveClient({ baseURL: '/api' })` from `@akariworks/reserve-sdk`. The client mirrors the engine operations, accepts an optional abort signal and never retries a write. The automatically provisioned collections include an outbox. The host schedules `reserve.outbox.drainOutbox` for explicitly queued targets or runs a manual worker, and manages retention. The [dispatcher](./integration.md#consume-committed-events) tracks each consumer separately. Receivers deduplicate by delivery ID.

### Checkout in a host transaction

This example targets Payload 4 beta. For Payload 3, import and use `createLocalReq({}, payload)` instead. A server checkout can share
one active SQL transaction with CRM updates, consent records and the outbox.

```js
import { createReserve } from '@akariworks/reserve'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { createPayloadRequest, initTransaction, commitTransaction, killTransaction } from 'payload'

const req = await createPayloadRequest({ payload })
if (!await initTransaction(req)) throw Error('Checkout needs a transaction')
try {
  const reserve = createReserve({
    storage: scope => createPayloadStorage(payload, { scope, req }),
    settings: { pendingUntil: 'start', rescheduleStatus: 'pending' },
  })
  const engine = reserve.forRequest({ scope, principal, timezone: 'Europe/Warsaw', providers })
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

## Layout and rollout

Use one storage layout per scope. The default `embedded` layout reads overlapping claims. The `indexed` layout stores extra allocation rows for resource-specific reads. Compare both on a representative dataset with the [benchmark guide](./benchmarks.md).

Migrating from the Payload 3 plugin requires a new schema. Rehearse on an isolated copy. Map tenant and principal IDs, convert services and resources to the catalog format and validate schedule exceptions. Reconstruct occupied intervals from historical items with original buffers and per-guest counts. Resolve missing pools and ambiguous items manually. Drain existing holds, stop old writers, reconcile active occupancy, and switch reads and writes together. The host performs data import, provides the UI and schedules delivery polling. Keep the previous database for rollback and reconcile new writes before reverting. Only SQLite and PostgreSQL are covered by the adapter contracts.
