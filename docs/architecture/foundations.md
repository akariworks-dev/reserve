# Reserve architecture review before wider adoption

Base revision `b4c3805`. This review covers the source tree and local contracts.
It does not certify the published packages or a production deployment.

## What should remain stable

Keep one booking engine with optional workflows. A hold, a waitlist offer and
a recurring visit all compete for the same capacity. Splitting the writers
across independent services would require a new protocol to preserve the
atomicity of allocation, receipt and event. Keep that transaction local.
Keep identity, payments, network calls and telemetry exporters in the host.

- [Contracts](../../packages/contracts/index.ts) define the core operation table.
  The SDK and local bindings share it. Preserve this dependency direction and
  the browser-only consumer test.
- [Decision](../../packages/engine/src/decision.ts) evaluates supplied facts.
  Preserve the shared evaluator for previews, searches and locked writes.
  The [boundary tests](../../packages/contract/boundaries.test.js) already
  protect the pure runtime modules from I/O dependencies.
- [Commands](../../packages/engine/src/commands.ts) read once to determine
  locks and again to decide under those locks. Removing the second read can
  turn a preview into a stale write. Cache only facts whose validity is
  guaranteed by the transaction.
- Preserve receipt identity, command keys, lock ordering, event IDs and the
  timing of the final clock check. These are compatibility constraints even
  when TypeScript declarations and HTTP responses stay identical.

## First change in this branch

A host could successfully create a hold, catch an invalid second command and
commit the hold. The native adapter records failures inside its transaction
callback. The old engine validated fields and parsed the intent before that
callback. Both failure paths reproduced against PostgreSQL 16.16.

[Execution](../../packages/engine/src/execution.ts) now selects the transaction
boundary before preparing a write. All seven booking and hold commands share
the same execution path.

| Call | Validation | Failure handling |
| --- | --- | --- |
| Standalone command | Before checkout | Malformed input acquires no connection |
| Native joined command | Inside the existing checkout | A caught rejection still forces rollback |
| Joined Payload command | Inside the request session | The host must propagate errors and roll back |
| Read-only engine operation | On a reader | No automatic rollback guarantee for application errors |

The native guarantee applies to invoked commands. It does not cover request
construction, administrative validation or arbitrary host code. A successful
joined observation can still be followed by rollback. Count committed business
effects from durable records.

Internal types restrict the booking decision to reads and locking, import
capacity checks to occupancy reads, and queue mutations to three operations.
These are compile-time constraints. Existing adapters still implement the
same public Transaction interface.

[Engine tests](../../packages/contract/engine.test.js) check transaction entry.
[PostgreSQL tests](../../packages/contract/postgres.test.js) check the original
exception and absence of claims, allocations, receipts, events and deliveries.
Rebuild and retest release artifacts separately if adopting this change.

## Domain and data model

Treat a claim as the unit of occupancy and revision. A booking plan carries
customer intent. Its expanded lines capture actual units, buffers and resources
at the decision time. A later catalog edit must not rewrite history. A receipt
records the result of a command. A fresh query can report a different effective
status after expiry. Neither a receipt nor a successful observation proves
that an outer checkout committed.

| Invariant | Authority | Regression coverage |
| --- | --- | --- |
| A resource can be shared only within capacity, including mandatory resources and buffers | Decision, facts and locked catalog | [Engine](../../packages/contract/engine.test.js) |
| The deadline is exclusive. A pending move cannot renew an active confirmation window when the rule is enabled | Lifecycle and final batch validation | [Deadlines](../../packages/contract/pending.test.js), [series](../../packages/contract/recurrence-postgres.test.js) |
| One keyed intent has one receipt per scope and principal. Another intent with the same key fails | Command journal under lock | [Native adapter](../../packages/contract/postgres.test.js) |
| Exactly one competing customer can accept a given offer revision | Waitlist journal and shared checkout | [Waitlist](../../packages/contract/waitlist.test.js) |
| Old workers cannot acknowledge a new lease. Receivers may see repeat attempts | Delivery token and durable event ID | [Retry](../../packages/contract/retry.test.js), [waitlist](../../packages/contract/waitlist.test.js) |

Keep UTC instants for writes and local timezone rules for calendar expansion.
Keep expired status derived from stored deadlines. Introducing an expiry
worker as the owner of availability would make capacity depend on worker lag.
Keep plans and receipts separate from allocations. Reconstructing old
allocations from the latest schedules would change past capacity decisions.

## Storage and adapter changes

The public Transaction interface combines catalog administration, booking,
command receipts and delivery state. [Internal capabilities](../../packages/engine/src/capabilities.ts)
now limit which operations each use case can call. Booking execution saves a
decision. The decision itself can only read and lock. Catalog sync cannot
write claims. Imports have no event producer. A delivery worker cannot edit
the catalog. Each view is a TypeScript constraint over the same transaction.

[Strict JavaScript checks](../../packages/contract/tsconfig.adapters.json) now
cover the native waitlist journal and bindings, HTTP and delivery paths,
series proposal storage and PostgreSQL batch cache. The series cache now
returns promises for cache hits as well as misses. SQL result shapes still
require runtime integration tests. Extension lock namespaces such as series
and the Payload waitlist journal remain adapter-specific. Changing their
encoding would let writers using different versions bypass one another.

### Transaction lifetime and locks

[Reader](../../packages/engine/src/types.ts) exposes five reads. Storage adds
a transaction callback and an optional joined flag. Transaction adds 17
methods to Reader. Keep a single commit boundary for catalog locks, claims,
receipts and events. Use the existing capability types to limit access within
the engine. Changing the public method set would affect external adapters.

| Adapter | Transaction owner | Serialization and expiry of the handle |
| --- | --- | --- |
| Native PostgreSQL | `withPostgresTransaction` owns the connection | Transaction-scoped advisory locks and ordered catalog row locks. The scoped query rejects calls after the outer transaction ends. |
| Payload PostgreSQL | Local request or host request | Advisory keys include collection and scope. Check the original session before each transaction method and before returning control to the owner. |
| Payload SQLite | Local request or host request | The adapter queues independent transactions per database instance. Host requests retain their own transaction responsibilities. |
| Memory | Serialized callback | Publish the draft only on success. Disable retained methods on both completion paths. |

The [lifetime test](../../packages/contract/transaction-lifetime.ts) retains
a receipt writer and reader, then calls them after commit and rollback.
It checks for `transaction_lost` (503) and verifies in a fresh transaction
that the late receipt is absent. Before the fix a detached Payload writer
could run through the Local API after its request ended. A detached memory
writer could mutate a published draft. Native PostgreSQL already passed.
The tests cover independent transactions. For joined Payload requests the
host still owns rollback on failure. Await all work inside the callback.

Both PostgreSQL implementations lock resources before services. Normal
booking operations share service locks and catalog edits take exclusive
locks. Native storage orders by reference and Payload orders by primary key.
Payload now shares one advisory lock helper across command and other keys
while preserving each collection namespace and the existing JSON encoding.
Keep the native SQL and Payload Drizzle statements separate because they
target different schemas and use different key encodings.

## Configuration lifetime

The [public factories](../../packages/engine/src/index.ts) share [configuration](../../packages/engine/src/factory.ts), request
defaults, timezone validation, policy registration and calendar snapshots.
Keep the three public constructors for their distinct binding lifetimes.

| Constructor | Prepared once | Supplied later |
| --- | --- | --- |
| `createReservationEngine` | Flat rules and one actor's options | Operation input |
| `createReserve` | Factory configuration and scoped storage resolver | Request or admin context |
| `createReserveFactory` | Constraints, default policies, consumers, outbox targets and definition graphs | Storage resolver, then request or admin context |

An empty request policy list reuses the compiled registry. Additional rules
are checked against default codes without changing other requests. Only
the host grants permission to act for another owner. Storage resolution
follows authorization. The clock stays callable at each decision point.

The version-matched `series-support` export `prepareSeriesRequest` compiles
once per series operation. It selects the offering and copies calendar
facts on first use, so a saved command can replay before these checks.
Common assignment, previews, writes and final notice checks share the
resolved options. A move can bind a different storage overlay without
rebuilding those options. A standalone availability preview needs no scope.
Binding writes requires one.

The [assignment test](../../packages/contract/recurrence-availability.test.js)
changes the host rules and definition during receipt lookup. The
[PostgreSQL tests](../../packages/contract/recurrence-postgres.test.js)
replace a notice plugin during the last transition. The original constraint
still applies when the clock advances and the batch rolls back. Changes
to host configuration take effect on the next compilation. Callback closures
can still read mutable host state. Avoid caching a series context across
requests because hosts can resolve different policies and definitions per actor.

## Recurrence and delivery

The [series preview](../../packages/recurrence/src/recurrence-move.ts) now uses
the same read-only evaluation as a single reschedule preview. The version-matched
`series-support` entry point exposes `createMovePreview` so the adapter can
stage successful allocations with their buffers, units and expiry in a local
[proposal index](../../packages/recurrence/src/proposals.ts). The HTTP and SDK
responses omit these allocations. Observers now see `bookings.previewReschedule`
for proposed moves and `bookings.reschedule` for actual commands.

The preview excludes original allocations only for the selected visits.
A rejected move adds nothing. [Tests](../../packages/contract/recurrence-overlay.test.js)
cover 90 combinations of resources, deadlines and occupancy windows plus
a rejected proposal followed by two competing moves. A real move keeps the
adapter's locked reads and writes. Production packages no longer depend on
reserve-testing.

A batch move could cross a pending deadline after the first visit had been
evaluated. The old preview returned available in the new regression scenario.
The preview now flags affected visits. The writer checks resulting receipts
after saving the batch journal, while rollback is still possible. Previously
committed receipts remain replayable. Common-assignee selection also supports
adapters that return no catalog from lock by reading it after the lock on the
same transaction.

Core and waitlist delivery share webhook classification tests. A throwing
error property no longer strands a waitlist lease, and invalid clock values
fail before the journal stores an invalid lease. Keep separate delivery
policies. A stale offer must be skipped and its retry cannot pass its deadline.
The core has configurable jitter and dead-letter recovery. A shared table or
a general-purpose queue would expand the migration surface without eliminating
those domain decisions.

### Outbox ownership and delivery order

| Property | Core queued delivery | Waitlist |
| --- | --- | --- |
| Ordering | Per scope, consumer and claim | Per scope and entry |
| Default lease | 30 seconds, configurable | 90 seconds |
| Retry | Configurable exponential backoff and jitter | Exponential delay capped by offer expiry |
| Permanent failure | A dead letter blocks later revisions until resumed | Stop the event and allow the next revision |
| Recovery after a lost acknowledgment | Same delivery key, new lease token | Same event ID, new lease token |

The core checks independent storage for dispatch, polling, health reads
and dead-letter operations. The lease uses the same clock reading as the
takeover decision. A worker finishing after takeover cannot overwrite the
new token. Manual dispatch without a queued job retains its separate retry
rules.

The native [waitlist journal](../../packages/waitlist/src/index.ts) locks one
eligible event and updates its deadline, token and attempt count in one
statement. Earlier unfinished revisions still block successors even if a
worker skips the locked row. The [PostgreSQL test](../../packages/contract/waitlist.test.js)
counts two outbox statements for a successful single-item drain, down
from three. An empty poll uses one. Counts exclude transaction control.
The number of row updates is unchanged. No WAL or latency reduction was
measured here.

Both workflows use the same webhook sender. Once the receiver has sent
an HTTP status, failure to discard its unused response body no longer
overrides that result. [Regression coverage](../../packages/contract/retry.test.js)
checks success, permanent rejection and transient failure. A crash between
an external effect and local acknowledgment can still cause redelivery.
Receivers must deduplicate by the stable idempotency key. Retain delivered
markers while their event IDs can be dispatched again. No automatic
retention period is assumed.

## Public API and dependency audit

The 11 manifests expose 27 entry points and 108 runtime exports counted per
entry point. All existing declarations and runtime names match the reviewed
[API snapshot](../../packages/contract/public-api.txt). A new test walks emitted
runtime imports across public entry points and rejects cycles. It does not
inspect dynamically constructed specifiers or the internals of third parties.

| Packages | Direction and decision |
| --- | --- |
| contracts, sdk | Keep the three typed route groups independent of the server and CMS. Preserve 13 core, 8 series and 5 waitlist routes. |
| engine | Prefer createReserve for hosts and createReserveFactory for request-bound adapters. Keep createReservationEngine for lower-level integrations. |
| postgres, payload | Keep both behind the same domain rules. Explicitly document transaction ownership. Never mix their physical stores for one inventory. |
| recurrence, waitlist | Keep optional workflows. Version-match series-support. Avoid new dependencies on internal planning helpers. |
| calendar, booking-window, webhooks | Keep remote synchronization and transport outside booking decisions. |
| testing | Keep contract fixtures separately installable. Assert absence from production dependencies. |

The primary usability risk is choosing the wrong level of API or assuming
that all joined adapters have the same rollback semantics. Keep authenticated
identity, grants and scope out of request bodies. Keep the distinction between
a successful command and a committed transaction visible in integration guides.
Do not add another factory or a universal workflow package.

## Package boundaries after the configuration refactor

The 11 manifests contain 18 direct dependencies between Reserve packages.
Payload also declares two optional workflow peers. The table counts only
first-party dependencies. External driver and CMS requirements remain in
the manifests. See the [API inventory](./public-api.md) for individual paths.

| Package | Direct Reserve dependencies | Decision |
| --- | --- | --- |
| contracts | None | Keep wire validation, normalization and route metadata usable without a server. Capacity, clocks and transitions belong in the engine. |
| sdk | contracts | Keep clients independent of the engine, drivers and CMS. The archive test installs this pair first. |
| engine | contracts | Share request compilation with recurrence. Bind admin operations at the root so planning helpers avoid catalog administration. |
| postgres | engine | Keep the narrow storage import. The host supplies the pool. |
| payload | engine, contracts | Load each workflow peer only through its corresponding subpath. Keep CMS transaction ownership here. |
| testing | engine, contracts | Keep memory storage and contract verification out of production imports. |
| booking-window | engine | Keep the optional plugin. Its inclusive lead-time boundary and hold expiry are a policy choice. Moving it to core would still require the old package for existing imports. |
| webhooks | engine | Keep signing and HTTP delivery separate from domain events. Waitlist reuses the sender. |
| calendar | engine, contracts | Use the extensions entry point for the permanent failure class. Snapshot readers and provider clients need no engine root import. |
| recurrence | engine, contracts, postgres | Keep native persistence in the PostgreSQL entry path. The adapter shares planning with the engine and accepts a journal. |
| waitlist | engine, contracts, postgres, webhooks | Keep transaction and journal binding separate from PostgreSQL. Retain the engine error constructor for checks against engine failures. |

### Runtime imports

The [boundary test](../../packages/contract/boundaries.test.js) follows
emitted JavaScript from each manifest entry through relative files and
Reserve subpaths. It checks dependency isolation alongside cycle detection.
The counts include the starting file and count a shared file once per entry.
They describe reachable first-party files before bundling. They do not
measure startup latency or installed size.

| Entry | After configuration refactor | After boundary review |
| --- | ---: | ---: |
| `reserve-calendar/export` | 45 | 8 |
| `reserve/series-support` | 41 | 37 |
| `reserve-recurrence/adapter` | 50 | 50 |
| `reserve-waitlist/adapter` | 50 | 50 |

Separate Node 26 processes confirmed the final counts with module load
hooks. Neither calendar export nor series support loaded Node built-ins.
Both workflow adapters loaded crypto and util. Neither loaded the native
PostgreSQL adapter, pg or Payload. The package manifests still require
the PostgreSQL adapter and pg peer for the native entry points. Consumers
installing only for Payload can therefore still incur installation costs.
The installation measurements below quantify that cost for SQLite.
See [transaction lifetime and locks](#transaction-lifetime-and-locks) for the
separate storage and host responsibilities.

### Installed dependencies

Run `npm run pack:local` and then `node contract/install-footprint.js` from
`packages`. The [probe](../../packages/contract/install-footprint.js) installs
each Reserve dependency closure from local archives in a fresh directory.
It disables lifecycle scripts and uses the offline npm cache by default.
Pass `--prefer-offline` to allow missing dependencies to download. Host
versions come from the workspace lock. Transitive versions resolve afresh
and can vary by cache, platform and date.

This run used Darwin arm64, Node 26.14.0 and npm 12.2.3. External counts
include installed package locations outside Reserve, including host packages
and automatically installed peers. Archive bytes cover only Reserve tarballs.
Installed bytes sum regular files in node_modules, excluding npm's hidden
lockfile and symlinks. These figures exclude build outputs from install
scripts and do not estimate bundle size or startup time.

| Consumer | Reserve | External | Archive bytes | Installed bytes |
| --- | ---: | ---: | ---: | ---: |
| contracts | 1 | 0 | 6044 | 19973 |
| engine | 2 | 0 | 62832 | 240350 |
| sdk | 2 | 0 | 8743 | 26556 |
| postgres | 3 | 17 | 68559 | 3455487 |
| testing | 3 | 0 | 69645 | 260674 |
| plugin-booking-window | 3 | 0 | 65119 | 245332 |
| plugin-webhooks | 3 | 0 | 65513 | 246192 |
| calendar | 3 | 0 | 76220 | 284700 |
| recurrence | 4 | 17 | 84529 | 3509445 |
| waitlist | 5 | 17 | 83747 | 3498564 |
| payload | 3 | 93 | 74841 | 71981727 |
| host | 0 | 93 | 0 | 71700417 |
| sqlite | 0 | 134 | 0 | 141823832 |
| sqlite-base | 3 | 134 | 74841 | 142105142 |
| sqlite-workflows | 7 | 148 | 111726 | 142692187 |
| sqlite-workflows-omit-peers | 7 | 143 | 111726 | 142507548 |

The host includes Payload 4.0.0-beta.14 and GraphQL 16.15.0. The payload
row adds reserve-payload. The sqlite row adds @payloadcms/db-sqlite at
the matching beta to the host. Adding reserve-payload to either host
cost 281,310 bytes and zero additional external packages. The two database
peers and two workflow peers are optional.

Adding recurrence and waitlist together to sqlite-base cost 587,045 bytes
and 14 external package locations. npm selected pg and @types/pg 8.23.1.
Postgres, recurrence and waitlist each declare a pg peer and depend on
@types/pg for Pool declarations. The three share one installed driver.
The boundary test now checks each direct dependency against source and
declaration imports.

Omitting all peers saved 184,639 bytes and five package locations in that
consumer. It left @types/pg installed. This diagnostic changes resolution
for the whole application and does not isolate a change to one manifest.
Keep the existing peer contracts for 1.x. Making pg optional in just the
workflow manifests would still leave the native adapter's peer. Revisit
separate native entry packages if SQLite consumers need to exclude the
driver entirely. Test both declaration resolution and native consumers
before changing those contracts.

## Availability planning

[Search](../../packages/engine/src/search.ts) and
[findPlans](../../packages/engine/src/planner.ts) share service validation,
resource lookup and [buffered range reads](../../packages/engine/src/ranges.ts).
Each query reads services, resources and occupancy once. Excluding a booking
and enforcing an owner quota can require additional reads. Keep the second
catalog check under the write lock because availability can change during
the wait.

Resource schedules are sorted and merged before intersection. Advancing
the window that ends first makes each pairwise intersection linear in the
two window counts. A touching endpoint contributes no time. Each evaluation
resolves the local day and endpoints once per step while checking each
resource's own schedule and capacity. The planner skips the duplicate
conflict check for the first prefix of a multi-step plan. Complete plans
still pass through the full evaluator, including host policies.

The [parity test](../../packages/contract/parity.test.js) compares single-step
plans per team against search, exact checks, evaluation and booking on a
regular Warsaw date and both clock changes. The split-shift case exercises
overlapping, unsorted and touching windows across staff and a required pool.
See the [local benchmark](../../packages/benchmarks.md#foundations-planning-comparison)
for both improvements and small increases in measured time.

## Contention measurements

Node 26.14.0, local PostgreSQL 16.16 in Docker, 16 worker connections and one
controller connection. See the [reproduction steps](../../packages/benchmarks.md#waitlist-contention-across-node-processes)
and [window results](./foundations-contention.csv). Each operation row repeats
its window metadata. Count races and server samples only once per window.
The stage columns describe the attempt at p95. Worker RSS is the largest
per-process snapshot at window end.

The following p95 values in milliseconds come from four sequential 20-second
runs. Each race produced one offer, one booking, one acceptance event and
identical replays. The 15 losing acceptances returned stale_revision.

| Processes | Diagnostics | Races | Offer | Empty match | Accepted | Stale revision | Replay |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Off | 234 | 11.83 | 52.41 | 13.21 | 17.88 | 13.49 |
| 1 | On | 261 | 9.94 | 45.53 | 11.14 | 15.72 | 11.03 |
| 2 | Off | 217 | 12.01 | 57.40 | 15.63 | 19.94 | 13.71 |
| 2 | On | 223 | 10.71 | 52.81 | 13.02 | 17.89 | 13.92 |

With two instrumented processes, 3,801 of 5,344 active backend samples
reported Lock.tuple. The empty match at p95 spent 47.01 of 52.81 ms in
row-locking SQL. The six subsequent 20-second windows completed 1,361 more
races. In the slowest window the corresponding times were 72.22 of 80.99 ms.
These observations point to contention around the same queue head. They
cannot separate waiting from statement execution, identify the cause of the
historical RC spikes or quantify instrumentation overhead. The test uses one
exact preference and a fixed business clock. Reordering candidates with
SKIP LOCKED could bypass a higher priority entry. Keep ordering unchanged.

## Extended two-process run

At a target of one 16-client burst per second, the first run completed 6,928
measured races and 443,392 calls with no failed integrity assertions. The
worker RSS snapshots started at 143.9 and 143.3 MB and ended at 144.3 and
144.0 MB. The largest end-of-window worker snapshot was 150.2 MB. These
samples do not rule out transient peaks or long-term leaks.

Window 23 contained only 24 races and took 617.5 seconds. The host power log
recorded sleep and wake events in that interval. Keep the interrupted window
in the CSV for traceability and exclude it from performance comparisons.
The process continued to pass after wake. A separate five-minute repeat
completed 300 races. The 23 complete original windows plus the repeat cover
7,204 races and 461,056 calls over 7,200.56 measured seconds. This is a
combined two-hour sample with an interruption. Empty-match p95 ranged from
44.62 to 172.32 ms across complete windows. Successful acceptance p95 ranged
from 8.72 to 43.21 ms. These ranges describe window percentiles.

Window 20 showed the largest empty-match p95 at 172.32 ms, with 152.42 ms
in row-locking statements on that attempt. The successful acceptance at p95
in the same window took 43.21 ms, including 3.42 ms of row-locking statements,
25.92 ms of other SQL and 10.46 ms of commit time. A single locking change
cannot be justified by those samples. Compare the hot queue against disjoint
queues on a continuously available host and capture PostgreSQL I/O and
checkpoint statistics before changing the lock strategy.

## Follow-up on queue contention

The [follow-up](./waitlist-queues.csv) used two Node processes, 16 clients
and ten-second windows. See the [driver options](../../packages/benchmarks.md#comparing-disjoint-queues-and-competing-scans).
The ten windows completed 1,588 races and 101,632 measured calls. Every
queue had exactly one successful conversion per race and consistent replays.

Direct matches on one queue had empty-match p95 of 42.17 and 33.40 ms.
Four disjoint queues gave 18.16 and 19.26 ms. With 16 disjoint queues all
calls created offers and no tuple waits were sampled. Offer p95 still varied
from 95.15 to 22.95 ms. Each race now writes 16 offers. Removing queue
contention alone does not ensure predictable latency.

The [native poller](../../packages/waitlist/src/index.ts) now selects one eligible
entry before applying SKIP LOCKED to that entry alone. A locked head defers
the entire queue until a later pass. Lower-priority owners cannot jump ahead.
A regression test holds the first row from another session while an independent
queue gets an offer. The previous scan timed out at two seconds. Direct match
retains its blocking semantics so competing calls can fill additional places.
Payload keeps its own scope serialization.

Two trials per implementation used 16 competing scans on the same queue.
Empty-scan p95 fell from 38.16 and 50.39 ms to 13.71 and 18.56 ms. Successful
scan p95 rose from 12.14 and 17.46 ms to 16.84 and 24.65 ms. The two new
windows completed 381 races versus 277 previously. These local runs support
isolating blocked queues during scans. They do not establish a general latency
improvement. The extended run above predates the poll change.

## Upgrade rehearsal and version decision

The main suite passed 365 tests with PostgreSQL, including Payload 4. Separate
SQLite runs passed 19 tests each on Payload 3 and 4. Payload fixtures now use
fresh scopes to avoid collisions on repeated runs. Test suites overlap.


Local archive tests passed 35 cases and verified all 11 checksums. The
updated waitlist archive passed 25 PostgreSQL tests. The following upgrade
rehearsal predates the poll change. A separate
extraction of the 11 local 1.5.0 archives and 11 new archives used the
workspace's pg and Payload dependencies. It passed 67 series and waitlist
tests, retained 27 entry points, 105 existing exports and 26 route definitions,
and matched 480 planner results including 272 nonempty results. Eight command
replays, one rollback replay, nine deliveries and timed expiry after rollback
passed. The previous SDK exercised 13 core HTTP operations, eight cross-client
replays and a missing-record response against current Payload handlers.

Keep the 1.6 minor release line. The stricter native rollback behavior enforces
the documented atomicity guarantee. Hosts catching invalid commands inside a
checkout must validate ahead of time or start another transaction. Upgrade
all writers before enabling pendingMs. No storage migration or new package
is required. Preserve the audited RC archives separately. This branch is a
local build and has not been published.

Reserve a major version for a deliberate incompatible change with a migration
path, such as retiring a public factory or changing receipt identities. A
production-like deployment with representative traffic, calendars and a
real network remains outside this local verification.

## Waitlist write pressure on PostgreSQL 16.16

Two sequential local runs used fresh instances, two processes, 16 clients
and 16 separate queues. Each run measured eight ten-second windows with
synchronous commits and fsync enabled. See the [window results](./waitlist-wal.csv)
and [reproduction instructions](../../packages/benchmarks.md#postgresql-16-and-17-wal-and-checkpoint-diagnostics).

| Checkpoint timeout | Races | Operations | Timed checkpoints | WAL bytes per race | Match p95 range (ms) | Accept p95 range (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 30 seconds | 1,259 | 80,576 | 2 | 301,384 | 22.29–30.39 | 25.28–36.37 |
| 5 minutes | 1,252 | 80,128 | 0 | 248,368 | 19.89–35.97 | 23.15–38.77 |

All race assertions passed. The ranges compare window percentiles. Neither
run reproduced the earlier latency spike. The shorter timeout coincided
with more full-page images (11,670 versus 71) and more WAL per race.
The slowest window occurred in the control run with no recorded checkpoint.
These short samples cannot isolate the cause of the earlier spike.

Cumulative pg_stat_statements totals including warm-up ranked outbox inserts
first, followed by claim updates and inserts with allocation writes. Both
runs used waiting_order, allocations_busy and allocations_claim. This
workload does not cover expiry or webhook delivery. Keep the existing
indexes and durability settings. For longer runs, correlate slow windows
with host disk latency and CPU scheduling as well as database counters.

## Paired contention over 65 minutes

The [minute samples](./waitlist-soak.csv) cover 65 complete windows of
the [paced eight-queue profile](../../packages/benchmarks.md#two-hour-contention-and-integrity-check).
The application was at 54cc44e with additional benchmark diagnostics.
Two Node 26.14.0 workers used 16 clients on a dedicated local PostgreSQL
16.16 container with fsync and synchronous commit on, a five-minute
checkpoint timeout and WAL timing enabled. Each race used a new scope,
two contenders per queue and a fixed business clock. The target interval
between race starts was 500 ms.

We stopped the planned two-hour run between bursts after 65 full minutes.
The 3,901.596 measured seconds cover 7,819 races and 500,416 calls.
All measured races passed the driver's priority, acceptance, deadline,
replay and count assertions. The database also contained one warm-up and
36 races from the unfinished minute. The final [SQL audit](../../packages/contract/waitlist-integrity.sql)
used 7,856 scopes and eight queues. It returned zero discrepancies across
125,696 entries, 62,848 bookings, 62,848 allocations, 125,696 core events
and 251,392 waitlist outbox rows. PostgreSQL reported zero deadlocks.

Each value below summarizes the 65 individual window percentiles in ms.
The last column is the slowest individual call.

| Operation | Median p95 | Highest p95 | Median p99 | Highest p99 | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Join | 13.75 | 15.77 | 15.54 | 45.05 | 67.83 |
| Match, offer | 18.43 | 22.92 | 20.89 | 93.18 | 130.39 |
| Match, empty | 22.18 | 26.99 | 25.79 | 110.10 | 166.69 |
| Accept, winner | 16.25 | 25.25 | 19.38 | 92.62 | 136.20 |
| Accept, stale revision | 16.57 | 26.04 | 19.76 | 101.87 | 136.32 |
| Replay | 3.58 | 5.39 | 4.40 | 31.79 | 95.97 |

Winning acceptance p99 exceeded 50 ms in two of 13 windows reporting a
timed checkpoint and six of 52 other windows. No requested checkpoints
were recorded. In window 17, the 92.62 ms acceptance included 32.3 ms
in commit and 25.5 ms in other SQL. Counter lag and checkpoint work
spanning windows prevent causal attribution. Row-locking statements were
the longest measured stage of the p99 empty match and stale acceptance
in every window. These durations include statement execution and transport.

Window deltas totaled 1,891,736,599 WAL bytes. The two schemas grew
from 14,163,968 bytes at the first boundary to 805,044,224 at the last
because all fixtures were retained. All 130 worker samples reported
eight idle connections and no waiters. Combined worker RSS peaked at
316,882,944 bytes. Its median rose from 304,906,240 in the first ten
windows to 315,998,208 in the last ten. Longer runs under deployment
conditions are needed to assess sustained growth.

The [RC1 joined run](./readiness-1.6.md#joined-acceptance-after-the-fix)
recorded exact-match p95 of 100.04 ms and acceptance p95 of 36.36 ms
with 16 clients competing for one offer. The process count, queue width,
pacing and aggregation differ here. A version comparison needs the same
driver and load on both builds before attributing changes to the refactor.

## Claim status and series deadlines

The engine derives effective status in `domain/claimStatus.ts`. Reads,
transition checks, owner quotas, historical imports and series deadline
checks share the same expiry boundary. A held or pending claim expires
when the clock reaches its deadline. Owner quotas stop counting a visit
at its last scheduled end. Capacity checks still include cleanup buffers
until each allocation's blocked end.

A series edit can spend time writing its journal after the core booking
decision. Single occurrence moves now recheck the pending deadline after
that write, just like batch moves. Expiry at this final check raises
`pending_expired` with the occurrence index and rolls back the transaction.
An earlier successful edit still replays its saved receipt after expiry.
This check samples the application clock before returning from the
transaction callback. Database commit latency can follow that sample.
