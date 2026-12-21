# Reserve 1.9 audit and roadmap

The audit starts at `reserve-v1.8.0` (`d895360`). The PostgreSQL rollback
and memory journal fixes shipped in [1.8.1](../../CHANGELOG.md#181).
The [series changes](#series-occupancy) are under
review for 1.9. The database schema and dependency graph are unchanged.

## 1.9 release rehearsal

We compared an isolated 1.9.0 build with an independent installation of
1.8.1. All 27 entry points, 108 runtime exports and 26 routes were preserved.
The planner matched in 480 cases (272 nonempty). The old SDK exercised 13
HTTP operations and eight cross-client replays. PostgreSQL 16 and 19 covered
upgrade and rollback, including conversion one millisecond before expiry.
We also restored a PostgreSQL 16 dump on 19. See the
[migration guide](../../packages/integration.md#moving-to-190) for custom
storage and transaction requirements.

Two issues were visible only outside the usual engine tests.

- The demo imports capacity arithmetic directly from TypeScript. Keep that
  module independent of installed Reserve packages. Validate adapter rows in
  the claim status module instead. A website-only install passed the build,
  local link checks and all 12 browser tests.
- Ten of the eleven archives still advertised 1.8.1 after versioning.
  Stable versioning now updates package README labels and installation
  examples. Release candidates retain the stable instructions.

The rehearsal passed 335 default tests and checksum checks for all eleven
archives. The five skipped database checks ran separately. Measurements
below refer to the individual changes at the time they were made.

## Inventory

Count tracked files under packages at the tag, including comments and blank
lines. Use workspace names from package.json, separating declarations from TS.
Count public names per path with [the API check](../../packages/contract/public-api.js).

| Area | Files | Lines |
| --- | ---: | ---: |
| Workspace implementations, all TypeScript | 93 | 9,888 |
| Handwritten type-only declarations | 2 | 28 |
| Contract tests, JS | 50 | 9,539 |
| Contract benchmarks, JS and TS | 8 + 6 | 745 + 792 |
| Other contract helpers, JS and TS | 32 + 20 | 2,937 + 1,734 |
| Examples, JS | 9 | 1,188 |
| Root tools, JS and MJS | 1 + 7 | 88 + 398 |
| Payload 3 compatibility runner, MJS | 1 | 29 |

Exclude private experiments. The 11 packages expose 27 import paths,
108 runtime names and 26 HTTP operations. Keep recurrence/context.d.ts and
waitlist/options.d.ts as type-only inputs. Neither mirrors a JS implementation.
Generating empty runtime modules would add no type coverage.

A TypeScript AST walk over workspace implementation files found zero explicit
`any` keywords, 28 `as` expressions excluding `as const` and 20 non-null
assertions at the tag. The retained changes leave these counts unchanged.
This does not measure inferred types or validate rows returned by a database.
Review catalog membership before changing the non-null assertions in planning,
import and decision code. Many follow explicit validation or map construction.

## Failure analysis

### Native PostgreSQL

The [boundary test](../../packages/contract/postgres-boundary.ts) pauses a
joined callback after recording a receipt and before enqueueing the event.
An early host return on the original code resolved successfully. A separate
SQL query found one command without an event in that scope. Count outstanding
joined callbacks on the checked-out connection, across scopes. Check for an
earlier failure first. If any callback is outstanding, reject with
`transaction_lost`, roll back and invalidate the scoped writer before release.
The check adds no SQL and does not retry an uncertain commit.

This covers a started `storage.transaction` callback. The host must still
await every command, handle rejected promises and manage any raw client SQL.
Payload hosts continue to own rollback of their own transactions. The test
also holds the only connection in a pool, checks the acquisition timeout
never enters the callback, then releases it and retries successfully.

### Payload transaction ownership

The [Payload tests](../../packages/contract/payload.test.js) exercise two
different owners. For a Reserve-owned transaction, a hook clearing the
request ID used to leave the original session open. Replacing the ID could
redirect rollback to another transaction. Keep the original request for
normal Payload cleanup. If its identity changes, pass only the original
Payload instance and transaction ID to rollback. PostgreSQL tests keep a
second live session open and verify it survives.

For host-owned transactions, capture the Payload instance and ID before
reading JSON or awaiting authorization. Booking, series and waitlist routes
share this binding. An ID promise may resolve to the same session. A switch
to another session fails with `transaction_lost` on storage access and the
host retains responsibility for cleanup.

### Ambiguous commit over TCP

The [PostgreSQL fault suite](../../packages/contract/postgres-faults.ts)
now uses a local TCP relay in place of a simulated driver error. It arms
after the last awaited booking write. Dropping the next client bytes keeps
COMMIT from reaching the database. Dropping the next server bytes hides its
response from the driver. Both cases reject and evict the connection.

On PostgreSQL 16 and 19 an independent pool found zero rows in each of
claims, allocations, commands, events and deliveries in the first case,
and one per table in the second. The stored receipt matched the original
in the second case. Retrying twice with the same input left one row per
table in both cases. Changing the resource with that key failed with
`key_reused`. The host must deduplicate its own writes on retry.
This verifies a local connection loss with a live primary. It does not
test failover to a replica.

### Journal identity

On 1.8 the memory adapter overwrote an existing command and accepted two
events with the same ID. Looking up the second event returned the first.
Keep the command key scoped to the principal and index events by ID. Reject
duplicate inserts and preserve insertion order in the array returned by
`inspect()`. [Shared tests](../../packages/contract/transaction-lifetime.ts)
check the original record and rollback of a distinct earlier write on memory,
native PostgreSQL and both Payload layouts. Native PostgreSQL also enforces
a unique claim/revision pair. The shared test covers event identity only.

This exposed a dependency in the clinic example. Its series journal wrote
mutable state and lists through `Transaction.record`, despite the command
receipt contract. Keep a private per-scope, per-owner draft inside the
serialized memory callback. Publish the draft only after the series operation
succeeds. The demo depends on immediate memory commit and a writer that can
exclude a set of visits. Never use that journal with an arbitrary SQL store.
The clinic HTTP test covers edits, stale offers, DST and replay.

### Payload guard experiment and local timings

Retain the original implementation. The experiment shared a single guard
across the writer and journal methods, used `satisfies Writer` on the concrete
method table and replaced each method in place via Object.defineProperty.
It eliminated the double assertion through unknown. Dynamic rows and
the Payload 3 session boundary still required runtime validation.

[HTTP measurements](checkout-1.9.csv) use Node 24.22.3, Payload 4.0.0-beta.15,
in-memory SQLite and local HTTP. Run `node contract/benchmark.js` in packages
after building. Each sample discards ten calls and measures 100 sequential
calls per case. The first pair (benchmark, after) compares the original
release to the development build with the experiment. The indexed booking
p99 moved from 7.13 to 16.18 ms. Repeat in a clean installation, switching
only the compiled Payload storage module in ABBA ABBA order. In the CSV
`before1..4` means A (unchanged) and `current1..4` means B (discarded).
Values below are medians of four per-run percentiles in milliseconds.

| Booking layout | Variant | p50 | p95 | p99 |
| --- | --- | ---: | ---: | ---: |
| Embedded | Original | 5.120 | 6.310 | 8.230 |
| Embedded | Experiment | 4.910 | 6.335 | 7.915 |
| Indexed | Original | 5.690 | 7.065 | 7.550 |
| Indexed | Experiment | 6.035 | 8.010 | 8.850 |

No consistent benefit across layouts. Four runs cannot distinguish a
causal slowdown from machine noise. Keep the experiment out of the patch.
These samples say nothing about PostgreSQL latency or WAL.

Planning baseline at the tag from `node contract/planning-benchmark.ts`
after build, median of 11 timed runs following two warmups, in milliseconds.
First 0.90, late-first 0.52, summary 8.67, two-step 1.15, sparse-branch 6.34,
fragmented 4.95, empty-pool 1.80 and busy-pool 2.52.

## Reproducing abrupt process exits

Use Node 24, a fresh disposable local reserve_contract and a PostgreSQL
container that survives a restart. Work in packages after npm run build.
Set RESERVE_TEST_PG to a local postgres:// URL with 127.0.0.1. Use a fixed
host port or update the URL after the restart. The script only touches
Reserve tables in the disposable database. Use a new scope per trial.

```sh
set -e
scope=$(node -p 'crypto.randomUUID()')
fixture=contract/postgres-interruption.ts
code=0
node "$fixture" write "$scope" || code=$?
test "$code" = 81
effect=$(node "$fixture" deliver "$scope") || code=$?
test "$code" = 82
test -n "$effect"
# Restart only the disposable PostgreSQL container and wait for readiness.
docker restart "$RESERVE_PG_CONTAINER"
until docker exec "$RESERVE_PG_CONTAINER" pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
node "$fixture" recover "$scope" "$effect"
```

On PostgreSQL 16 and 19 the interrupted transaction left no claim, command,
event, delivery or occupied visit. The next process committed the booking
and exited after recording the external effect, before acknowledgment.
After database restart the same command replayed its receipt. A second
worker saw no delivery at 99 ms and retried at 100 ms using the original
delivery ID. The queue emptied. This is at-least-once delivery. Consumers
must deduplicate effects. The test uses a controlled clock, explicit process
exit and a normal database restart. It does not simulate power loss.

## Verification and change size for 1.8.1

The default suite passed 324 tests with five database-only skips. Each
native database suite passed 117 tests. Each Payload PostgreSQL run passed
43 tests (3.97.0 on 16 and 4.0.0-beta.15 on 19). The clean build packed
11 archives. The generated public API snapshot matched byte for byte.

Before the TCP follow-up, relative to d895360, workspace code changed by +16/-5 lines, contract tests
and compatibility tooling by +191/-4, and examples by +167/-56 excluding
Markdown. Benchmark code did not change. The CSV records 100 measurement
rows and a header. Count documentation separately with
`git diff --numstat d895360 -- '*.md'`.

## Adoption and 2.0 decisions

[Three independent installations](../../packages/examples/checkout/README.md)
used only npm packages at Reserve 1.8.0, Node 24 and new databases. The common
34-line checkout passed in a native PostgreSQL 19 host (14 lines) and in
Payload 3.97.0 on PostgreSQL 16 and 4.0.0-beta.15 on 19 (42 lines for
either host including SDK transport). Each produced a pending booking at
revision 2 and replayed the conversion. The SDK used in-process requests.
The main contract suite separately exercises loopback HTTP. The samples
are fixtures with a fixed identity and no production authentication.

| Priority | Next decision | Evidence required | Risk |
| --- | --- | --- | --- |
| P1 | Check any candidate pruning changes against the 1.8 oracle | Require identical candidate order, assignment, expiry and calendar coverage | High |
| P1 | Measure continuous outbox traffic with overlapping writers and workers | Separate SQL, lock wait, COMMIT, WAL and heap. Include retained acknowledgments and slow consumers | Medium |
| P1 | Pilot the new examples with independent hosts | Count setup failures, time to first conversion and custom glue, including real authorization | Low |
| P2 | Convert touched JS fixtures and simplify release tooling | Retain ESM, archive verification, provenance and clean installs | Low |

Keep the PostgreSQL 16 floor and the 19 development baseline. Keep the
[Core evaluation](api-core.md)
and [2.0 trial](../../packages/experiments/api-v2/README.md) private to
development. Revisit grouping worker methods or removing root aliases only
if host trials show a measurable benefit worth migrating existing clients.
No new business modules, dependency or infrastructure are needed here.

## Outbox workers and retention

The [worker benchmark](../../packages/benchmarks.md#concurrent-outbox-workers)
drained 10,240 jobs per cycle on Node 24.22.3 and local Docker. The
[eight cycles](outbox-workers-1.9.csv) preserved per-consumer revision
order, acknowledged every job and replayed the original commands after
retiring the synthetic scope. The PostgreSQL 16.16 single-worker control
used the same 128,312 driver calls as 19.0. The comparison below uses 19.0.

| Workers | Drain seconds, cycles 1 / 2 | Skipped | Driver calls |
| --- | ---: | ---: | ---: |
| One | 24.63 / 25.09 | 0 / 0 | 128,312 / 128,312 |
| Four sharing all targets | 20.18 / 21.73 | 24,020 / 25,366 | 225,130 / 230,553 |
| Four with distinct targets | 10.72 / 10.79 | 0 / 0 | 128,336 / 128,336 |

Each stale candidate cost four calls including transaction control.
Keep the lock and fresh read. Hosts with balanced independent consumers
can distribute them using existing plugin registration. Preserve failover
for every consumer. These fixed-order runs used one process and no remote
I/O. They cannot predict throughput with slow or uneven destinations.

After the second vacuum the delivery indexes occupied 12.65, 14.04 and
16.35 MiB respectively despite zero live deliveries. These runs do not
isolate worker count as a cause of index growth.

### Delivery index reuse

Run `node contract/outbox-benchmark.ts --split --cycles=8` from packages
on a fresh disposable database per version. The [cycle measurements](outbox-indexes-1.9.csv)
use four independent pools, 16 equally loaded consumers and 10,240
deliveries per cycle. Each cycle closes its own scope, removes the events
and acknowledgments and runs ordinary vacuum. Both runs ended with 5,120
command receipts and zero delivery rows. The delivery table occupied 24 KiB
after each vacuum. Combined delivery index sizes below are in KiB.

| PostgreSQL | Cycle 1 | Cycle 2 | Cycle 4 | Cycle 8 | Growth from 2 to 8 | Median drain |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 16.16 | 8,424 | 16,504 | 17,072 | 17,528 | 1,024 | 13.01 s |
| 19.0 | 8,592 | 17,064 | 17,096 | 17,136 | 72 | 11.37 s |

On 16.16 the due index accounted for 944 KiB of the later growth.
On 19.0 it held steady after cycle two. Median drain WAL was 21,841,924
and 21,768,296 bytes respectively. Each cycle used 128,336 driver calls
except cycle three on 19.0, which needed four fewer batch polls.

The much smaller increments after cycle two are consistent with reuse.
Keep the current indexes and host-owned retention. There is no evidence
here for scheduled reindexing. These fixtures fully empty the delivery
table between cycles. Continuously active scopes and long-lived receipts
need separate measurements. Run order was fixed, so the timings alone
cannot establish a version advantage.

### Worker lifetime

The benchmark owns one pool per worker. If one worker fails, wait for
the other workers to settle before closing their pools. Preserve the
failure and skip retirement of the incomplete scope.

A PostgreSQL 19 fault probe rejected one of four concurrent polls.
Pool shutdown previously began with three active polls. After the change
it began with zero. Both runs surfaced the injected failure.

An isolated Node 24 probe used two memory workers. One failed after the
other entered its handler. Both `Promise.all` and Effect 4.2.1
`acquireUseRelease` with concurrent `forEach` over `tryPromise` ran cleanup
before the delayed acknowledgment. The underlying promise continued
after interruption. Wrapping the operation with `Effect.uninterruptible`
or using `Promise.allSettled` allowed the acknowledgment to finish first.
Keep the latter in this finite benchmark. No library dependency is needed.
Core's queue at `964dce6` serializes operations within a queue, whereas
this comparison needs independent concurrent workers.

### Memory storage

Keep stored values private and replace them on write. Copy a map once
when a transaction first changes it. Read-only operations share the
committed maps. The [isolation test](../../packages/contract/outbox.test.js)
mutates returned jobs and claims, checks visibility during a transaction
and verifies rollback.

With the fixture catalog, clock and stage, create and cancel 160 bookings
for a single no-op mail consumer. Poll 25 jobs at a time through the first
empty poll. Compare `80ea63e` with `cfeff8f` in two ABBA rounds using fresh
Node processes. Median drain time for 320 jobs fell from 969 to 21 ms.
With all 320 acknowledgments retained, the median empty transaction
calling `dueDeliveries` fell from 1.389 to 0.008 ms (51 samples after ten
warmups per run). Writes still copy the affected map and polls scan it.
This adapter remains intended for tests.

## Planner time and schedule cleanup

The planner now checks flexible duration bounds when validating the plan.
Schedule resolution checks exceptions once per resource day and merges
shifts in the same module. Candidate selection and pruning are unchanged.
Compared with `1efc31a`, the engine lost 119 lines and two private modules.
The tests gained 21 lines covering millisecond limits and exception dates.

A local comparison across 96 cases in UTC, Warsaw and Apia produced
identical results for five search and two planning projections, including
the same work counters. Both revisions passed the timezone and validation
tests. The public API snapshot stayed unchanged.

Local `npm run benchmark:planning` timings on Node 24.22.3 showed no
consistent speedup. Each value is the median of six run medians in ms,
alternating the original and updated engine in three ABBA rounds.

| Case | Original | Updated |
| --- | ---: | ---: |
| first | 0.965 | 0.900 |
| late-first | 0.550 | 0.560 |
| summary | 9.325 | 9.000 |
| two-step | 1.230 | 1.225 |
| sparse-branch | 6.600 | 6.720 |
| fragmented | 5.180 | 5.285 |
| empty-pool | 1.865 | 1.910 |
| busy-pool | 2.610 | 2.610 |

Keep standalone validation before connection checkout. In a joined
transaction, validation must mark the transaction as failed even if the
host catches the error. Keep the claim lookup after lock acquisition
because a competing writer can commit while the caller waits.

## Occupancy across adapters and imports

The [shared fixture](../../packages/contract/series-occupancy.ts) compares
ordinary and series reads with duplicate IDs, an empty resource list,
touching boundaries, exclusions and expiry. Memory, embedded Payload and
series proposals now project the same five fields as PostgreSQL and indexed
Payload. Keep service, step and guest details on the claim. Each package
constructs the small result locally to avoid adding a runtime export.

On Node 24.22.3, save 500 distinct `historical()` fixtures in one memory
transaction with revision 1 and null expiry. Read staff0 from 09:00 to
10:00 UTC on 2032-01-05 with now set to zero. After 20 warmups, time 101
reads per process. Across two ABBA rounds the median of run medians fell
from 0.599 to 0.032 ms. JSON for the 500 rows fell from 107,001 to 52,501
bytes. These numbers measure the memory reader only.

A custom reader could return negative units to the importer or keep an
expired hold in a catalog capacity check. Share active row validation
across decisions, imports and catalog checks. Imports now call the same
`exceedsCapacity` function as checkout. Existing overload in gaps between
incoming intervals remains irrelevant. A local dry run of 500 overlapping
historical claims at capacity 500 took 4.68 and 4.61 ms before and after
(median of 51 samples after ten warmups). This single pair establishes
no speedup. The API snapshot drops the duplicate private `Busy` declaration.

## Series occupancy

Both preview paths now call the same synchronous occupancy merge. The
[overlay contract](../../packages/contract/recurrence-overlay.test.js)
found that repeating a resource ID duplicated its proposed allocations,
unlike memory storage. The engine normally passes unique resource keys.
This is an internal consistency fix. The merge copies the reader's array
on the first match, leaving cached rows untouched. Each candidate retains
its own overlay. Commit still reads SQL after successful saves.

The move transaction delegated bulk append but silently omitted the
optional combined delivery read introduced in 1.8.0. Rescheduling does
not poll deliveries today. Require an explicit entry for every Transaction
key at compile time, including optional methods. Keep an unsupported method
undefined and bind supported methods to the original session. Avoid a
generic proxy, which complicates delegation for frozen sessions.

Local Node 24 memory preview, 100 daily visits from 2032-01-05 at 09:00
UTC, default fixture catalog and one visit step. Compare the 1.8.1 source
and shared merge in alternating order, four warmup pairs then 32 pairs
of ten previews. Check identical results before timing. Baseline against
itself gave 3.67 and 3.68 ms per preview at p50. Two comparisons gave
6.75 vs 6.72 and 3.82 vs 3.77 ms at p50, and 12.57 vs 15.00 and 4.01
vs 4.01 ms at p95. No reliable speedup. Retain the change for consistent
occupancy semantics. These timings exclude database access.

## PostgreSQL occupancy at the series boundary

At 1.8.1 the PostgreSQL series journal duplicated the allocation query,
expiry comparison and row conversion. It correctly excluded multiple
visits. Passing that same set directly to the single-ID PostgreSQL reader
instead returned all three rows in the new fixture. This experiment used
an unsupported argument on 1.8.1. It does not show a booking error there.

Use the scoped native reader inside the same host transaction for both
cases. Keep the existing scalar predicate for an absent or single ID.
For a set, pass a fresh text array to the existing series predicate.
A successful save removes that visit from the pending set before the next
read. The next query must see the visit at its new location. Do not cache
the converted array. The scoped query also checks transaction lifetime.

The [declaration change](../../packages/contract/public-api.txt) adds
a Set overload to the result of `withPostgresTransaction`'s storage
factory. Keep the ordinary signature last for TypeScript Parameters.
No new exports, schema, locks or dependency. The generic Reader and
Storage interfaces retain the optional string argument. Tests that
construct a mock of the exact native callback context must support the
new overload. The series adapter already depends on the matching native
package. Use the fixed set together. Core at 964dce6 has no scoped
PostgreSQL allocation reader.

The [shared fixture](../../packages/contract/series-occupancy.ts) covers
a shrinking exclusion set, repeated resources, the exact end of a buffer
and hold expiry. Run the default suite and the database jobs to cover
memory, PostgreSQL, embedded Payload and indexed Payload.

Local diagnostic on Node 24.22.3 and PostgreSQL 19, one pooled client.
Use the default fixture catalog, clock and stage, a fresh scope and ten
daily visits starting 2032-01-05 at 09:00 UTC. In separate loops read
staff0 from the fixture clock through February 1 UTC and preview moving
the entire series forward one day at the same time. Require ten occupied
rows and a successful preview. Count calls to Client.query including
transaction control. Discard five warmups and measure 51 calls to each
operation with performance.now. Report sorted positions 26 and 49 in ms.

| Operation | Before p50 / p95 | Shared p50 / p95 | SQL calls before / after |
| --- | ---: | ---: | ---: |
| Ordinary read | 0.368 / 0.452 | 0.342 / 0.463 | 1 / 1 |
| Move preview | 7.107 / 8.204 | 6.508 / 8.642 | 19 / 19 |

One sequential pair cannot establish a latency improvement. Keep the
change for a single occupancy implementation. Use the existing
[paired benchmark](../../packages/benchmarks.md) for broader comparisons.

The default run passed 328 tests with five database-only skips. Each
native database run passed 118 tests. Payload passed 45 tests on each
pair (3.97.0 with PostgreSQL 16, 4.0.0-beta.15 with 19). A further native
run on both versions verified that retaining the scoped occupancy method
after commit rejects with `transaction_lost`. A clean rehearsal using
`npm run version:packages` aligned all 11 packages at 1.9.0 and passed
archive checks. Raw Changesets status predicts 2.0.0 because of optional
Payload peers. Use the repository version script in a disposable copy
to preview the actual release.
