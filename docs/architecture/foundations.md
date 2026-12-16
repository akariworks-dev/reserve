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

## Recurrence and delivery

The [series preview](../../packages/recurrence/recurrence-move.js) now uses
the same read-only evaluation as a single reschedule preview. The version-matched
`series-support` entry point exposes `createMovePreview` so the adapter can
stage successful allocations with their buffers, units and expiry in a local
[proposal index](../../packages/recurrence/proposals.js). The HTTP and SDK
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

## Public API and dependency audit

The 11 manifests expose 27 entry points and 107 runtime exports counted per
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

The [native poller](../../packages/waitlist/index.js) now selects one eligible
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
and [reproduction instructions](../../packages/benchmarks.md#postgresql-16-wal-and-checkpoint-diagnostics).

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
