# Reserve 1.7 roadmap and availability audit

## Baseline and scope

The stable source is `reserve-v1.6.0` at `432936d`. Merge `92b488c` preserves
the 15 research commits through `b7666e3`. Its diff against the release
splits as follows. Counts include declarations with their packages and
the public API snapshot with contract tests.

| Area | Files | Added | Removed |
| --- | ---: | ---: | ---: |
| Runtime and package types | 38 | 529 | 417 |
| Contract checks and fixtures | 11 | 267 | 21 |
| Benchmarks and measurement scripts | 5 | 341 | 4 |
| Documentation and result files | 9 | 1170 | 6 |
| Private experiments | 17 | 1254 | 0 |

Review the PostgreSQL writes, Payload deletion hooks, series catalog reuse,
waitlist boundaries and transaction types independently of the private
[API trials](./api-core.md). Keep all 11 public workspaces. Neither API 2.0
nor payments is a release input. The planner change below adds no public
export, schema change, new dependency or storage method.

## How decisions are made

| Path | Preparation and safeguards |
| --- | --- |
| search | Resolve one service, alternatives and required pools. Intersect constrained shifts and advance from the common grid anchor. Only fixed same-day slots without a move policy can reuse a template. Other cases use the full decision. |
| check and evaluate | Both call exact. A check builds one visit. Preparation validates distinct services, resolves duration, expands mandatory pools once per step and computes the buffered envelope. Assessment tests the complete plan. |
| findPlans | Resolve the graph, deduplicate catalog keys and reject statically ineligible groups. Build chronological candidate indexes lazily. Check partial capacity before descending. Apply full policies only to complete plans. Preserve equal-time alternatives until a plan succeeds. |
| Booking and holds | Discover the lock set, lock, reload the claim and use locked catalog rows or read again. Verify the proposed footprint and reassess current occupancy before writing. An offer has no lock or capacity guarantee. |
| Automatic assignment | Resolve the trusted graph under lock. Read internal load for the local day plus the plan envelope once. Rank by load or eligible shift gaps. Recheck each substitution against the complete plan, including mandatory pools and calendars. |

An ordinary successful availability query needs one call each to services,
resources and busy. These are reader calls, not a guarantee of one SQL
statement each or a repeatable-read transaction. Moves add a claim read.
An owner limit adds an owner lookup. Expiry is checked again after I/O.
Keep reads local to the operation. Reusing an earlier query at checkout
would miss competing writes. Payload embedded storage filters claim lines
after fetching overlapping claims. Indexed storage filters by resource
before materialization. Measure rows as well as calls.

The resource-day cache merges touching shifts, respects exceptions and
skips capacity-only constraints. A plan still needs a schedule anchor.
Buffers affect capacity and calendar coverage. They may extend beyond a
shift. Local day boundaries and elapsed durations differ across DST.
The fixed template avoids rebuilding identical allocations for every
grid point. Keep the existing parity matrix across 3,240 exact decisions,
including Warsaw clock changes, before simplifying that path.

The engine consumes policy functions and calendar snapshots. Recurrence
imports version-matched series support and keeps its catalog cache within
a preview. Waitlist and delivery adapters have no role in the capacity
calculation. Core at `964dce6` has no interval capacity index. Timeline
tracks undo history, Batch groups synchronous notifications and Single
Flight would require proving shared scope, freshness and transaction
identity. None removes the repeated work below.

## Shared capacity

Previously each joint check sorted all existing occupancy together with
the proposed entries for each repeated resource. A long range could
repeat that sort for every branch even with one storage read.

Compile the busy profile once per resource. Use the same change-point
calculation on proposed demand alone. Between adjacent boundaries demand
is constant, so adding it to the existing peak on that half-open interval
gives the exact combined peak there. Skip zero-demand gaps. At touching
boundaries apply the net change. The single-entry path keeps one lookup.
A lookup still scans changes inside its interval after binary search.
Long dense windows remain worth measuring.

The differential test compares 2,025 three-entry proposals at two capacity
thresholds with the previous combined profile. A separate public test
compares 72 buffered two-step plans with minute counts, ordered offers,
exact evaluation and fresh locked bookings. It covers overlapping,
touching and separated buffers on a per-guest pool.

## Local measurements

Run `npm run benchmark:planning` from `packages`. Use the same benchmark
file on the merged baseline and the changed build. Values are medians
in milliseconds across five paired Node 24.22.3 processes per build.
Each process discards two warmups and takes the median of eleven calls.
The final two cases request 100 parallel two-step plans over 30 days.
The busy reader returns either zero or 2,000 prebuilt ten-minute intervals
spaced 15 minutes apart. These timings exclude database access.

| Case | 92b488c | Profile reuse |
| --- | ---: | ---: |
| first | 0.91 | 0.89 |
| late-first | 0.53 | 0.53 |
| summary | 8.75 | 8.73 |
| two-step | 1.15 | 1.17 |
| sparse-branch | 6.63 | 6.34 |
| fragmented | 4.98 | 4.95 |
| empty-pool | 1.90 | 1.78 |
| busy-pool | 37.38 | 2.70 |

Order matters. Running pool cases first across ten pairs, reversing build
order halfway, gave 37.655 vs 2.995 ms for busy-pool but 6.62 vs 7.07 ms
for sparse-branch. The original harness alone gave 6.57 vs 6.54 ms for
sparse-branch. Keep the historical cases first. Only the dense shared
pool showed a large consistent gain. Avoid inferring SQL or checkout
latency from these results.

## Verification and release gates

The merged baseline passed 390 tests on PostgreSQL 16.16. The changed
build passed 392 on 16.16 and 392 on 17.12 with zero skips, including
Payload 4. Each PostgreSQL version used its own disposable database.
All 37 consumer tests passed against the 11 local archives on Node
24.22.3 with npm 11.19.1 and Node 26.14.0 with npm 12.2.3. Packing
ran in a temporary copy to preserve stable archives.

Relative to the merge this pass changes runtime by +29/-13 lines,
tests by +74 and the planning benchmark by +24. Documentation is tracked
separately in this report and the architecture index.

### Database and process follow-up

The [database comparison](../../packages/benchmarks.md#shared-pool-planning-on-postgresql)
replayed the dense fixture through native PostgreSQL and both Payload
layouts. On PostgreSQL 17.12 the median for 100 offers fell from 39.30 to 6.00 ms natively,
97.71 to 34.75 ms indexed and 101.10 to 38.28 ms embedded. Payload now
spends most of this workload in its busy reader. The observed mean server
execution times for the native allocation, Payload allocation and Payload
claim selects were 0.61, 4.00 and 7.17 ms in pg_stat_statements. These
aggregates include setup reads where the query shape matches. They cannot
be subtracted from per-call medians to estimate framework overhead.

The [two-process test](../../packages/contract/planning-race.ts) gives each
team different staff and two units of the same three-unit pool. A worker
sees the same start before the host commits. A separate connection must
observe that specific worker blocked by that host before the host exits.
A generic wait can also belong to concurrent schema provisioning. A commit
must reject the stale offer with `slot_taken`. A rollback must let the
worker book. Both paths check the final owner and two pool allocations.
The full suite passed 394 tests on each of PostgreSQL 16.16 and 17.12
with zero skips. Ten additional alternating races passed on 17.12.

The planner benchmark and new supporting code use directly executable
TypeScript. The contract projects check erasable syntax with no output.
Keep shared JavaScript fixtures usable in isolated consumers. Migrate
published adapter modules only with a build that preserves JavaScript
exports, declarations and archive contents.

### Payload occupancy reads

The [adapter comparison](../../packages/benchmarks.md#payload-occupancy-projections)
isolates a second change after capacity profile reuse. Embedded reads need
the claim body. Indexed reads need the claim and resource references,
both interval boundaries, expiry and units. Keep scope and overlap filters
in the Local API query and keep passing the original request. Preserve
exclusions and expiry checks for both layouts. Catalog reads are unchanged.

Use complete documents for collections with hooks or a custom select,
fields with afterRead hooks and nested or rich text fields. Check this
on each read so configuration changes cannot leave a stale choice. A
lower-level database probe was faster but bypassed Local API processing.
The narrower select preserves that boundary without additional adapters,
migration or configuration.

The updated suite passed 396 tests on each PostgreSQL version. Payload
3.86.0 passed 36 on PostgreSQL 17 and 26 on SQLite. Payload 4 passed 26
on SQLite. All 37 archive consumer tests passed. A separate local comparison
against `59ccfd0` matched all rows for 45 reads per layout across three
start times, five window lengths and three exclusion modes. With one,
seven and 21 days blocked on the shared pool, both adapters returned
the same 100 ordered offers per layout starting at the end of each block.

### Transaction timing

Keep detailed timings in the benchmark while measuring observer overhead.
The [two-process probe](../../packages/benchmarks.md#local-transaction-timing-check)
records client-side phases separately from server-side pending lock ages.
A lock statement can spend time executing, waiting for transport and
waiting for the Node event loop. A sampled wait is only a lower bound
and cannot be linked to an individual request from the aggregate report.

The full suites passed 399 tests on each of PostgreSQL 16.16 and 17.12.
Separate checks requested one checkpoint per instance after the workload
and observed a delta of one on each. No durability setting changed.
The short run found no evidence that would justify changing checkpoint
frequency, transaction isolation or the public observer contract.

### Native booking outbox

Restrict the due index to jobs with a deadline. The poll already requires
`dueAt <= now`, and the head index still covers the entire unfinished stream.
Generic poll plans used the narrower index on PostgreSQL 16.16 and 17.12.
The [paired measurements](../../packages/benchmarks.md#booking-outbox-wal-and-retention)
support the change for blocked backlogs. Leave existing installations under
host control and retain replay receipts. The two-worker regression covers
ordered promotion, command replay and manual dispatch after drain.
All 400 tests passed on each server. The legacy index also passed the
25 native PostgreSQL tests on 17.12. Rehearsing index replacement inside
a transaction and rolling back restored the original definition on both.

### Booking outbox recovery across adapters

The [shared recovery contract](../../packages/contract/outbox-recovery.ts)
uses three successive revisions of a booking and a controlled 100 ms lease.
Each interruption is injected at the storage transaction boundary. The
adapter executes its normal writes. Consumers record the delivery ID
before reporting success.

| Revision | Interruption | Verified result |
| --- | --- | --- |
| Create | Acknowledgment rolls back after the external effect | Both successors stay blocked. A second worker retries the same delivery ID at expiry. |
| Confirm | The original sender finishes during the replacement lease | The stale worker gets `delivery_lease_lost`. Only the replacement can release the cancellation. |
| Cancel | The acknowledgment commits and its response is lost | The caller sees a failure. The queue stays empty after another lease interval. |

For the mail consumer, five sends used three distinct delivery IDs. Consumers must deduplicate
effects by delivery ID. A failed drain report alone cannot establish
whether an acknowledgment committed. The test checks pending, blocked,
leased and due counts from a second worker between transitions.

On 2026-12-20 the contract passed in memory, on independent native
PostgreSQL pools and on both indexed and embedded Payload layouts.
Payload uses separate storage handles on one Payload instance. SQLite
serializes transactions. These tests simulate failures within one process.

| Suite | Passed |
| --- | ---: |
| Full suite including PostgreSQL 17 and Payload 4 | 412/412 |
| Native PostgreSQL 16 | 26/26 |
| Payload 4 SQLite | 29/29 |
| Payload 3 PostgreSQL 16 | 39/39 |
| Payload 3 SQLite | 29/29 |

Use a fresh disposable database for each Payload major. Schema push
can otherwise request removal of tables from the previous major.

### Numeric capacity profiles

Keep half-open epoch millisecond boundaries from storage through capacity
checks, imports and catalog impact analysis. Calendar expansion and local
schedules still handle wall time. The previous profile converted numeric
rows to Date objects and immediately extracted their timestamps. Preserve
Date clipping for custom rows. The internal helper has two direct website
callers and no public export. Core timeline manages undo history and offers
no capacity sweep.

The [long-stay comparison](../../packages/benchmarks.md#long-stays-and-calendar-blocks)
uses an imported allocation because new fixed services are capped at 1,440
minutes. A single long stay remained essentially unchanged. Dense input
benefited from dropping the conversions. A separate seeded comparison
matched 100,000 peak queries and 100,000 multi-demand checks against
`687417f`. Both PostgreSQL suites passed 402 tests each.

### Payload read cost

The [2,000-row profile](../../packages/benchmarks.md#payload-busy-read-breakdown)
on PostgreSQL 16 and 17 places most busy time in the database adapter
outside the pool call and in Local API document processing. Reserve's own
filtering and mapping took under 0.35 ms at the median in each run.
Embedded claims transferred about 4.1 times as many bytes as indexed rows,
but their lower document processing costs narrowed the total difference.

Keep the Local API boundary for host hooks, projections and transaction
context. This fixture provides no evidence for another capacity index,
a shared occupancy cache or changing the default layout. The [expiry comparison](../../packages/benchmarks.md#indexed-allocation-expiry)
shows when a narrower database predicate is worthwhile.

For standard indexed projections, pass the supplied read time to Payload
and request only allocations with no expiry or an expiry strictly after
that instant. Keep the existing scope, interval and resource predicates.
Use the same eligibility check as the narrow field selection. Hooks can
observe or change overlapping documents, so full-document reads retain
their original query and the adapter still checks expiry after reading.
The planner rechecks time after I/O. Embedded claims store expiry and
resource lines inside the body. Keep that layout unchanged to avoid a new
schema, backfill or database-specific JSON expression.

### Host transactions in 1.x

The [source build](../../packages/integration.md#bind-an-existing-transaction-in-the-17-source-build)
adds explicit binding only to the result of `createReserve`. Independent and
joined requests share one compiled registry, scope validation and grant checks.
Joined bindings expose only request and admin entry points. They cannot poll
or dispatch uncommitted jobs. A missing storage function fails immediately.
A non-joined store fails on scope resolution, before any engine operation.
The adapter owns lifetime enforcement and the host supplies the database.

Keep the structural `Reserve` interface and the curried factory unchanged so
existing implementations still type-check. The constructor result gains a
required method. Mocks typed as `ReturnType<typeof createReserve>` must supply
it or use the base interface. The 1.6.0 consumer compiled against this build.
No module export, package path, worker method or HTTP operation moved.

A temporary clinic copy used the new constructor and checkout binding while
retaining all 1.x imports and worker calls. It changed 1,151 lines to 1,150
and 48,980 bytes to 48,957, with 11 imports across nine package paths in
both versions. Each passed seven in-memory tests. All four source and target
recovery pairs passed on PostgreSQL 16.16, including rollback, replay, order
state and delivery recovery. Both variants used the same engine build.
The reason to keep the method is the checked transaction boundary. Existing
factory integrations have little reason to migrate for code size alone.

### Checkpoint and host measurements

The [paired PostgreSQL 17 runs](./waitlist-io-1.7.md) found 32% more WAL
per race with a 30-second checkpoint timeout. Row-lock SQL dominated the
slowest operation in every window. No operation exceeded 500 ms.

The [waitlist lock breakdown](./waitlist-locks-1.7.md) isolates queue head
contention in direct matches and entry contention in stale acceptances.
Independent PostgreSQL pools verified duplicate delivery after acknowledgment
rollback and fencing while a replacement lease is active.

### Observation cost and retention

Keep the existing operation, query and delivery metrics and their bounded
labels. The [observer benchmark](../../packages/benchmarks.md#observer-overhead)
found two fewer promise initializations for a synchronous observer returning
undefined. Async rejection handling remains active for returned promises
and thenables. Neither planner read counts nor public results changed.
Exporter cost depends on the host.

Keep retention under host control. The extended recovery contract stops
an independent audit consumer on revision one. Once mail has drained,
audit has zero due, one dead and two blocked jobs. Resuming the stopped
head delivers all three revisions in order with the original delivery ID
on retry. A policy based on one consumer's backlog or due count would
risk losing those events. Manual dispatch also depends on acknowledgment
markers. The [retained column measurements](../../packages/benchmarks.md#retained-data-after-drain)
show why estimates should include keys as well as delivery bodies.
No cleanup task, schema change or automatic expiry was introduced.

The extended suite passed 413/413 on both PostgreSQL 16.16 and 17.12
with Payload 4. Payload 3 passed 39/39 on PostgreSQL 17.12. Both Payload
majors passed 29/29 on SQLite.

### Compatibility rehearsal and agent guide

The 2026-12-20 rehearsal used research runtime `65fa5bd`, Node 24.22.3
and clean, separate installations of 1.6.0 and 1.5.0. The research
manifests still use 1.6.0. Build local test archives outside the release
directory to avoid overwriting stable artifacts.

| Check | 1.6.0 | 1.5.0 |
| --- | ---: | ---: |
| Previous entry points loaded | 27 | 27 |
| Previous runtime exports present with matching kinds | 108 | 105 |
| Route contracts matched | 26 | 26 |
| Identical planner cases on PostgreSQL 17 | 480 | 480 |
| Nonempty cases | 272 | 272 |
| Receipt replays / rollback replay / deliveries | 8 / 1 / 9 | 8 / 1 / 9 |
| SDK operations / cross-client replays per database | 13 / 8 | 13 / 8 |

The [upgrade check](../../packages/contract/upgrade.js) verified persisted
deadlines after rollback to both releases. For 1.6.0 it also verified
conversion before upgrade, replay after expiry and capacity at both sides
of the pending deadline. The [HTTP check](../../packages/contract/upgrade-http.js)
used Payload 4 on a separate PostgreSQL 17 database and on SQLite, including
the missing-booking 404. Five TypeScript consumer examples from the 1.6.0
tag compiled against the research build. These checks cover selected uses
of the declarations. The public API snapshot still records additions such
as `inTransaction` and optional `appendDeliveries`.

All 37 consumer tests passed against the eleven local archives. The Reserve
site passed 12 Playwright tests. In the separate AKARI website repository,
the Reserve Booking skill now targets the published 1.6.0 API. The shipped
snippet test uses a memory store, competing holds, conversion immediately
before hold expiry and replay after pending expiry. The website passed 73
checks, four skill tests and browser checks including agent downloads at
320, 768 and 1440 pixels. Publishing the guide remains a separate step.

### Remaining release gates

1. Repeat the paced Oracle workload on constrained storage. Correlate
   slow commits with host counters, WAL and checkpoint logs.
2. Repeat Payload 3, upgrade and rollback, browser and archive checks on
   the versioned candidate following the [release procedure](../../packages/RELEASING.md).
   Revisit the agent guide if the released checkout contract changes.
   Publication requires a separate decision.
