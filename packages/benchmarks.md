# Benchmarking Reserve 2.0

Use a dedicated worker with Node 26.13.1 or later. Run `npm ci` and `npm run build` in
`packages/`. Run the following commands there. Record the Git revision, Node version,
database version, CPU allocation, storage, client count and warm-up period with each result.
[Archived measurements](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/benchmarks.md) apply to earlier builds.

Use a fresh disposable local PostgreSQL database for each database profile. Drivers can
create schemas, change data and retain fixtures. Keep these workloads off production hosts.

```sh
export RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract
```

## Native PostgreSQL scale profiles

After setting `RESERVE_TEST_PG` as above, use a fresh database for each run.
The generator retains synthetic claims, allocations and bookings. Use a
dedicated runner and an identical storage configuration for comparisons.

| Profile | Staff | Synthetic claims | Clients | Connection cap | Days | Steps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| small | 10 | 1,000 | 1 | 1 | 1 | 1 |
| medium | 100 | 100,000 | 25 | 25 | 30 | 3 |
| large | 1,000 | 1,000,000 | 100 | 32 | 90 | 8 |

```sh
RESERVE_REPORT=small.json npm run test:performance -- small
# On a fresh database with the same profile
RESERVE_REPORT=next.json RESERVE_BASELINE=small.json npm run test:performance -- small
```

Reports use exclusive creation. Pick a new filename for each run.
Each worker queries one staff member. Synthetic allocations block noon on
alternate days. Search checks every day's slot count. Planning checks the
first contiguous plan. Writes target distinct days. A separate race for
one slot must produce exactly one booking. Synthetic history exercises the
interval index and does not simulate full application records or HTTP traffic.

Each operation warms up with at least 10 calls and one per client. Measured
batches contain at least 100 calls and two per client. Latency percentiles
are milliseconds and include pool checkout. RSS is the Node process snapshot
after the batch. Lock statement time includes transport and execution of
lock-bearing SQL, so it cannot isolate server lock waits. Evaluations report
the engine's query counter. SQL budgets are 3 statements per search or plan
and 8 per booking (7 with `RESERVE_COMBINE_READS=1`). An optional baseline rejects p95 growth above 25% by
default. Set `RESERVE_P95_TOLERANCE` to a nonnegative fraction to adjust it.

The Reserve lifecycle and scale workflow runs nightly, on demand and before
publication. It uploads one JSON artifact per profile for 30 days. Correctness
and SQL budgets always apply. To enforce calibrated p95 limits, set the
repository variable `RESERVE_P95_LIMITS` to a JSON object keyed by
`small`, `medium` and `large`. Each value must provide positive millisecond
limits for `search`, `plan` and `book`. Leave it unset until repeated runs
on comparable workers establish normal variance.

## Concurrent PostgreSQL writes

Run `npm run benchmark:writes:postgres` in a fresh disposable database
using the URL above. The driver installs native storage and seeds 1,000
staff and one million synthetic claims. It retains all rows. It emits one
JSON header followed by one JSON record per batch. For machine-readable
output after building, use `node contract/write-profile.mjs > writes.jsonl`.

The default comparison runs twice, reversing the order on alternate passes.
Each worker submits one standalone fixed-resource booking at a time for
a different UTC day. The spread case uses a separate staff member per
worker. The shared case uses one staff member across all workers. The
benchmark leaves the default isolation and durability settings intact.

| Workload | Clients | Pool limit | Locking |
| --- | --- | --- | --- |
| Spread | 1, 8, 32, 100 | 32 | resource |
| Spread | 100 | 8, 16, 64 | resource |
| Shared | 32 | 32 | resource, resource-day |

For a longer comparison of pool limits 16, 32 and 64 at 100 clients,
run `RESERVE_WRITE_SAMPLES=1000 npm run benchmark:writes:postgres -- sustained`.
The same sample count applies to every batch within a run.

Use `RESERVE_WRITE_WAL=1 npm run benchmark:writes:postgres -- group` on
an isolated local cluster to compare `commit_delay` of 0 and 1000 µs
with 100 workers and 16 connections. The experiment sets these values
only for the worker sessions, requires permission to set `commit_delay`,
and checks `commit_siblings=5`, `synchronous_commit=on` and `fsync=on`.
Compare total latency and throughput alongside WAL sync counts. PostgreSQL
can group commits even at zero delay.

Use `npm run benchmark:writes:postgres -- reads` to compare separate
and combined receipt and service reads (8 and 7 statements respectively)
at 100 clients and pool limits 16, 32 and 64. Set `RESERVE_READ_POOL`
to one of those limits to repeat just that comparison. The `creationRead` phase
replaces `commandRead` and `catalogRead`. Use `npm run benchmark:writes:postgres -- locks`
to compare resource and resource-day locking on one shared staff member
with distinct days and 32 clients on 32 connections. Both locking modes
use `combineReads: true` for this comparison.

### One employee on one day

Run `RESERVE_WRITE_REPEATS=4 node contract/write-profile.mjs same-day > day.jsonl`
after building, then `node contract/write-summary.mjs day.jsonl`. Use a
disposable local database with enough connections for 64 workers plus
the observer. The driver adds a short service and retains the bookings.
Each wave starts on a fresh date, for staff0 alone from 09:00 UTC. The
first wave with eight clients warms each pool and is excluded. No request
retries. Each pass tests the following simultaneous requests.

| Requests | Slots | Minutes | Expected wins | Expected slot_taken |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 8 | 60 | 8 | 0 |
| 96 | 96 | 5 | 96 | 0 |
| 100 | 8 | 60 | 8 | 92 |
| 100 | 1 | 60 | 1 | 99 |

The sequence starts with 32 connections and resource locks, then increases
to 64, then enables resource-day locks, then combined reads. Combined
writes stay enabled. Alternate passes reverse both configuration and
scenario order. All slots for the employee share the same UTC day lock.
The driver checks stored intervals and claim IDs after each wave.
Unexpected errors, mismatched counts or unexpected connection churn
fail the benchmark. The raw trace contains only synthetic data.

For this profile, wave sizes are fixed and `RESERVE_WRITE_SAMPLES` does
not control the number of requests. Summary percentiles use individual
request timings across passes, including separate accepted and taken
distributions. The `lock` duration includes the entire catalog locking
statement. It overlaps `held` and includes transport and scheduling time.
`elapsedByPass` measures wall time until all requests settle, excluding
database verification. Do not equate requests per second with successful
bookings per second when capacity is exhausted.

### Compare time locks on one employee

Run `RESERVE_WRITE_REPEATS=6 node contract/write-profile.mjs resource-time > time.jsonl`
then `node contract/write-summary.mjs time.jsonl`. This pilot uses the four
same-day waves above for each of the three lock modes. Compare modes
within each configuration. The 32-connection pool uses separate receipt
and service reads, while 64 connections use combined reads. Both use
combined writes. The six passes balance the six configurations across
positions and consecutive pairs. Each pass reverses the previous wave
order and starts with an unmeasured eight-client warm-up per configuration.

With five-minute bucket locks, disjoint visits can proceed concurrently.
A 60-minute visit uses more advisory locks than a five-minute visit.
The 100-to-one race deliberately keeps all contenders in the same buckets.
Check pool checkout and lock statement time separately before choosing a
mode. The lock statement metric includes shared day and exclusive time
locks for `resource-time`. Distinct requests use distinct command keys.

### Repeated same-day traffic with 32 connections

Run `RESERVE_WRITE_REPEATS=6 node contract/write-profile.mjs resource-time-32 > extended.jsonl`
then `node contract/write-summary.mjs extended.jsonl`. Both variants use
a 32-connection pool, combined writes and separate reads. Only the lock
mode changes, between `resource` and `resource-time`. Each pass runs
both variants in alternating order. A pool is warmed once with eight
bookings and reused for four blocks of four waves. Each wave starts on
a fresh day for the same worker. The next wave begins after verification.
These are repeated bursts, with no background arrivals during verification.

| Clients | Slots | Workload | Expected slot_taken |
| ---: | ---: | --- | ---: |
| 96 | 96 | Five minutes each | 0 |
| 16 | 16 | Mixed durations including cleanup | 0 |
| 96 | 16 | Six clients per buffered slot | 80 |
| 96 | 1 | One hour, one winner | 95 |

The buffered schedule repeats a two-hour cycle four times. Appointments
last 5, 15, 30 and 45 minutes with 5, 5, 10 and 5 minutes of cleanup.
Stored intervals must cover the entire shift with no overlap or gap.
`elapsedByPass` contains one value per block in pass order, including all
responses. Compare matched blocks and inspect accepted and rejected
latencies separately. This profile fixes wave sizes independently of
`RESERVE_WRITE_SAMPLES`.

### Multiple Reserve processes sharing one PostgreSQL database

Run this profile on a disposable test host. Use a fresh local
`reserve_contract` database as described above. The driver installs the
schema, seeds one million historical records and keeps all writes.
Allow 32 worker connections plus the observer and room for PostgreSQL
administration. Record the CPU, storage, PostgreSQL version and connection
budget when comparing hosts. Do not point the benchmark at live data.

```sh
npm run build
RESERVE_WRITE_REPEATS=4 node contract/write-profile.mjs instances > instances.jsonl
node contract/write-summary.mjs instances.jsonl > instances-summary.json
```

The driver forks Node.js processes on the same host and uses the four
scenarios from the 32-connection comparison. Each configuration warms
its pools, then runs two blocks of four waves. Four passes balance the
position and predecessor of each configuration. The total limit is
always 32, with separate reads and combined writes.

| Processes | Pool per process | Lock mode |
| ---: | ---: | --- |
| 1 | 32 | resource-time |
| 4 | 8 | resource |
| 4 | 8 | resource on workers 0 and 2, resource-time on workers 1 and 3 |
| 4 | 8 | resource-time |

Requests are prepared before the start signal. The elapsed time includes
the start signal and result transfer. Individual durations are measured
in each process. Repeated contenders for the same slot rotate across
processes. After each wave the driver checks the committed allocations
and retries one winning command on the next process outside the timer.
The retry must return the original ID without a new occupancy check or
combined write. A mixed run represents simultaneous use of both lock
modes in one code version. It does not simulate network partitions or
different deployed binary versions.

### Mixed traffic

Use `npm run benchmark:writes:postgres -- mixed` to test 100 clients
at pool limits 32 and 64 with both lock modes and both read paths.
One in five requests books the same staff member. Eight consecutive
visits for that person use different hours of one day, starting at
09:00 UTC. The other requests use a separate staff member per worker
and different days. The mix follows the request index so slow responses
cannot reduce the shared fraction. All slots are distinct. This measures
contention between valid writes, without capacity rejections. Compare
`groups.shared` and `groups.independent` for customer latency and the
effect on unrelated requests. `mean.lockStatement` includes the entire
catalog locking statement, including network and scheduling time.

To aggregate one completed run, save the driver's JSONL directly with
`node contract/write-profile.mjs mixed > mixed.jsonl` after building.
Run `node contract/write-summary.mjs mixed.jsonl` for per-variant JSON.
It divides total operations by total measured seconds, reports mean
checkout and held time in ms and keeps each pass's p95 separate. Run
this command once per input file. For a longer comparison use
`RESERVE_WRITE_SAMPLES=800` and at least two passes. The mixed experiment
performs eight batches per pass plus warm-up.

Use `npm run benchmark:writes:postgres -- combined` to compare
`combineWrites: false` (9 statements) with combined writes (8 statements).
This comparison disables combined reads in both variants.
The `combinedWrite` phase replaces `writeSql` and `journalWrite`.
These counts include BEGIN and COMMIT for the benchmark fixture.

Use `npm run benchmark:writes:postgres -- prepared` to compare unnamed
and named parameterized statements on 32 connections with 100 workers.
The adapter toggles `prepared` with combined writes enabled. This experiment requires stable
per-session prepared statements. Review pooling proxies before applying
this approach to a deployment.

- `RESERVE_WRITE_SAMPLES` sets measured writes per batch (100–5000, default 300).
- `RESERVE_WRITE_REPEATS` sets passes (1–10, default 2).
- `RESERVE_PROFILE_SCOPE` reuses a fixture from the JSON header on the same
  disposable database. Run comparisons serially. The driver chooses dates
  after the last stored allocation and keeps the previous batches.
- `RESERVE_WRITE_WAL=1` adds cluster-wide WAL and checkpoint deltas on
  PostgreSQL 16–19 with `track_wal_io_timing=on`. The driver requests a
  statistics flush on each worker session before and after the batch,
  outside the timer. Use an isolated cluster. Background writes can still
  contribute. WAL sync time is cumulative across backends and does not
  measure the time any individual client spends in COMMIT.
- `RESERVE_PG_STATEMENTS=1` adds database-wide deltas from an existing
  `pg_stat_statements` extension. Use a dedicated database without concurrent
  jobs. Enable `pg_stat_statements.track_planning` for the optional planning
  metric. The driver never resets counters or changes cluster configuration.

Each batch opens up to the smaller of the pool limit and client count,
warms up for at least one operation per worker and rejects new connections
during measurement. `held` measures the interval from acquisition to
release. It includes all SQL phases, COMMIT and work between statements.
Do not add it to the phase durations. `checkout` times the promise returned by `pool.connect()`
including scheduling. `checkoutPercent` uses mean checkout divided by mean
end-to-end latency. The batch includes its initial ramp and final drain.
Use more samples to approximate sustained traffic. Never add per-stage
percentiles. Use `atP95` to inspect the actual operation at the 95th percentile.

Times are milliseconds. Statement phases include transport, driver and
event-loop delays. `catalogLock` and `dayGate` include complete catalog SQL.
`waits` counts observations of active backends about every 25 ms plus probe
time. These are neither durations nor counts of distinct blocked operations.
`maxLockAgeMs` is the longest observed pending lock age by type. The optional
server execution and planning counters overlap client timings. `outside`
is elapsed time outside the measured checkout and query spans.
`afterCommandLock` and `afterCatalogLock` run from the corresponding lock
response to the COMMIT response. The intervals overlap. These are client
timings, since PostgreSQL acquires and releases locks inside the statements.

Compare the [locking modes](./integration.md#experimental-postgresql-locking-in-20)
with your own mix of shared resources, dates, buffers and host transactions.
In particular, two appointments on the same UTC day can still serialize.

## Choosing a workload

| Question | Command |
| --- | --- |
| How many slots does search evaluate for mixed staff eligibility? | `npm run benchmark:search` |
| How much time and heap do repeated capacity checks use? | `npm run benchmark:capacity` |
| Which numeric layout works best for capacity profiles? | `npm run benchmark:capacity:layouts` |
| How often can the planner reuse a failed search? | `npm run benchmark:planning:memo` |
| How much time does planning take in memory? | `npm run benchmark:planning` |
| How does PostgreSQL affect shared pool planning? | `npm run benchmark:planning:postgres` |
| How do interval scans and booking conflicts affect latency? | `npm run benchmark:availability:postgres` |
| Which interval index fits the read/write mix? | `npm run benchmark:intervals:postgres` |
| What do catalog and owner reads cost? | `npm run benchmark:reads:postgres` |
| What does a recurring booking cost? | `npm run benchmark:series` |
| How long do writes take? | `npm run benchmark:writes` |
| How does sustained HTTP traffic affect workers? | `npm run benchmark:soak` |
| What does observation add? | `node contract/observer-benchmark.ts` |

## Comparing interval indexes

Use a disposable PostgreSQL instance with `btree_gist` available and a role
allowed to create the extension. The benchmark rolls back each candidate.
To compare the extra indexes against Payload's default ones, first run the
reads benchmark on a fresh database. Then use that database for
`npm run benchmark:intervals:postgres -- --payload 1000000`. It copies the
schema of `public.reserve_allocations` into a temporary table. For the larger
native case run `npm run benchmark:intervals:postgres -- 10000000`.

Compare windows at the start, middle and end of the data separately. At small
sizes the last window can run past the fixture. Check row counts and the index
PostgreSQL actually chose. A range GiST also requires rewriting the predicate
to use `&&`. Native uses `int8range` and Payload uses `numrange`.

Timings use seven warm EXPLAIN ANALYZE executions per window. Inserts measure
five batches of 1,000 rows on temporary tables. Use them to compare index
maintenance. Durable commit, WAL, foreign keys and host hooks are excluded.

### RC interval audit

Native shape at `879d582`, PostgreSQL 19.0, four-CPU quota, container overlay
storage, one session and ten million synthetic rows across 100 staff. Each
one-day lookup returned the same 24 intervals. Times are medians in ms.
Other benchmarks shared the host for part of the run. Treat differences
between close timings as noise.

| Index | Day at 1% | Day at 50% | Day at 99% | 30 days at 50% | Insert 1,000 | MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| B-tree high first | 42.52 | 10.65 | 0.22 | 4.08 | 11.22 | 474 |
| B-tree low first | 0.24 | 5.54 | 15.31 | 3.99 | 10.45 | 474 |
| Covering B-tree | 58.65 | 11.07 | 0.19 | 10.31 | 18.85 | 735 |
| Two partial B-trees by expiry | 21.69 | 5.08 | 0.25 | 6.83 | 14.23 | 474 |
| Range GiST | 0.90 | 0.99 | 2.14 | 54.72 | 219.12 | 480 |
| Scope, resource and range GiST | 0.44 | 0.47 | 0.38 | 1.04 | 140.85 | 585 |

Keep high first for recent availability and frequent writes. Test scoped
GiST for read-heavy historical workloads. On the middle day it touched
27 local blocks versus 637 for high first. At the recent end high first
touched only 49. Position in the data matters even for identical result sizes.

## Catalog and owner reads

Pass `-- --baseline /absolute/path/to/previous/index.js` to compare with a
previous build of the Payload adapter on identical fixtures. Add `--load`
to the same command for the concurrent comparison. Use the same Payload
dependencies for both builds.

Without a baseline, the SQL control (`projected`) reads only the needed columns on the default
Payload schema. It bypasses hooks and cannot replace a transaction-bound
adapter. Each case checks results against the native reader. The legacy case
clears `owner_ref` only in the synthetic scope so a single active owner can
be compared before and after the loss of that lookup key.

Compare `quota/` with `owner/` for the same actor. The quota projection
keeps one row per visit and all line ends. Measure one visit as well as many
visits since JSON extraction also costs database CPU. The benchmark checks
both projections against the full native claims, including legacy owner keys.

Pass `-- --load` to the reads benchmark for a one-day summary with an active
owner limit and no overlapping visits. This isolates catalog and quota work.
Each level runs 200 requests in a closed loop. Check the observed pool queue
alongside throughput and p95. The p99 depends on very few samples. RSS covers
the whole shared process. Repeat on a quiet worker before setting targets.

On Node 26.13.1, Payload 4.0.0-beta.15 and local PostgreSQL 19.0 with four
CPUs, the indexed adapter returned the same data as `7fe9e62` and the native
reader. Medians in milliseconds use 40 samples after five warm-ups. The legacy
case has 2,000 overlapping claims without owner keys, one for the requested
actor.

| Read | Payload at 7fe9e62 | Direct reads |
| --- | ---: | ---: |
| One service | 2.48 | 0.99 |
| Three resources | 1.70 | 0.79 |
| 100 resources | 11.36 | 3.05 |
| Claim by ID | 2.43 | 1.03 |
| One claim by owner | 2.44 | 1.04 |
| 100 claims by owner | 9.15 | 2.82 |
| One claim by owner, legacy | 132.22 | 4.57 |

At 100 clients with ten connections, summary p95 fell from 533 to 192 ms
and throughput rose from 203 to 582 requests per second. Both versions
queued up to 90 requests. At one client p95 fell from 12.38 to 11.16 ms
while p99 rose from 14.15 to 16.70 ms. A longer single-client run
alternated versions for 1,000 pairs after 50 warm-up pairs. The p99
increase did not repeat (21.56 to 12.45 ms), and p95 fell from 14.15
to 8.96 ms. Retest with host hooks enabled
because extended collections still use the Local API.

## Capacity profiles

Compare build and read times separately when deciding whether profile reuse
pays off. For layout comparisons, use `totalMs`. Adding the component medians
can give a different result. Compare both small and large profiles after warm-up.

Retained memory includes heap and ArrayBuffers. A null `retainedKiB` means
GC noise exceeded the measured difference. These figures exclude temporary
construction buffers, storage and lock waits.

## Planner memoization

With 80 staff and 29 starts, the shifted parallel step should need only 29
root probes. A policy veto still requires all 2,320 assignments because
two plans at the same instant can have different policy outcomes.

## RC decision on layouts and memoization

Measurements used the engine at `f0e35c0` with the benchmark extraction,
Node 26.13.1 on a Xeon Platinum 8573C, a four-CPU quota and one in-memory
client. Each value below is the median of three run medians. Wall times
varied between runs. They are observations for these fixtures, not CI limits.

| Layout | 100 rows, 10 min (ms) | 10,000 rows, 10 min (ms) | 10,000 rows, 3,600 min (ms) | Large wide profile (KiB) |
| --- | ---: | ---: | ---: | ---: |
| Production arrays | 0.510 | 6.289 | 8.672 | 226.3 |
| Typed times | 0.648 | 5.647 | 7.168 | 210.5 |
| Typed times and levels | 0.781 | 5.900 | 7.909 | 210.7 |
| Adaptive times | 0.656 | 6.893 | 8.778 | 210.5 |

Times include construction and 2,000 reads with varying guest counts.
Typed times saved about 7% of retained memory on large profiles. Their
wide-window totals ranged from 4.787 to 8.408 ms. The production range was
8.142 to 9.860 ms. The small-profile advantage changed with warm-up order,
and mixing layouts did not consistently improve the workload. Keep the
existing arrays for now. Reassess with a representative distribution of
profile sizes and ordering, including peak memory during conversion.

The current planner skips root alternatives when the second step has no
candidate and the root duration is fixed. It uses the next slot already in
the cursor. No cache of failed plans is required.

The veto workload evaluated 2,320 distinct assignments with zero duplicates.
Allowing only the last employee still produced 29 valid offers. Caching a
rejection by time alone would lose them. Keep the existing per-step candidate
index and empty-window backtracking without an additional cache.

## PostgreSQL availability and booking contention

Use the disposable database described above. The runner retains its data.
Use a separate database for Payload schema sync. Keep `pg_stat_statements`
outside Payload's managed schemas to avoid proposed view deletions.

### Local RC measurement

Engine f408353, Node 26.13.1, PostgreSQL 19.0 on loopback, four CPU quota,
container overlay filesystem. Four concurrent calls per batch, five warm-up
batches and 100 measured batches per case. Cases alternate order. Times in ms
include the Reserve API and database, excluding HTTP and fixture construction.
The one-day search checks 13 slots and the parallel planner returns ten offers.
Writes target dates beyond the synthetic history and use one staff member per
case without a shared pool.

| Operation | Locking | Samples | p50 | p95 | p99 |
| --- | --- | ---: | ---: | ---: | ---: |
| Summary | — | 400 | 7.67 | 19.15 | 28.53 |
| findPlans | — | 400 | 10.45 | 32.55 | 48.12 |
| Different days, accepted | resource | 400 | 21.29 | 47.26 | 58.92 |
| Different days, accepted | resource-day | 400 | 16.51 | 29.75 | 37.68 |
| Same slot, accepted | resource | 100 | 10.61 | 18.43 | 20.87 |
| Same slot, accepted | resource-day | 100 | 11.22 | 22.67 | 29.85 |
| Same slot, slot_taken | resource | 300 | 16.05 | 27.28 | 35.45 |
| Same slot, slot_taken | resource-day | 300 | 16.24 | 34.99 | 101.60 |

Every measured race produced one pending booking and three conflicts. All
different-day writes succeeded. Keep resource locking as the baseline. Test
resource-day for independent dates on busy resources, especially if conflicts
are rare. Repeat before interpreting the tail. With 100 winners, p99 is the
second slowest sample. Operation time includes any lock waits.

### Interval index

EXPLAIN ANALYZE with BUFFERS for two staff and the pool used allocations_busy
(scope, resource, high, low) in every case. All reported shared reads were zero.

| Window relative to 2032-01-05 | Rows | Shared hits | Scan |
| --- | ---: | ---: | --- |
| Day −250 | 24 | 261 | Index |
| Day 0 | 24 | 136 | Bitmap heap |
| Day +250 | 24 | 26 | Index |
| 30 days from day 0 | 720 | 280 | Bitmap heap |

The same row count can cost more near the start of the history because more
intervals satisfy the lower bound on high. In a separate post-write probe,
adding (scope, resource, low, high) inside a rolled-back transaction cost
8,544 KiB. PostgreSQL chose it for day 0 and day +250. Shared hits fell from
141 to 12 for day 0 but rose from 31 to 80 for day +250. Keep the existing
index pending a representative date distribution and write-cost measurements.

### Shared pool cross-check

Payload 4.0.0-beta.15 on local PostgreSQL 19, Node 26.13.1, four CPUs and
container overlay storage. The RC comparison alternated the adapter from
`4478ed1` with direct Drizzle reads on the same 2,000 shared-pool allocations.
Each operation ran five warm-ups and 40 timed calls per adapter. Standalone
occupancy rows and all 100 ordered offers for two parallel steps over 30 days
matched. Times are milliseconds. Compare within this run only.

| Layout | Operation | Local API p50 / p95 | Direct p50 / p95 |
| --- | --- | ---: | ---: |
| Indexed | busy | 112.63 / 192.96 | 10.75 / 24.77 |
| Indexed | findPlans | 101.77 / 142.30 | 25.02 / 53.05 |
| Embedded | busy | 107.09 / 157.79 | 17.20 / 32.62 |
| Embedded | findPlans | 115.11 / 229.16 | 32.86 / 72.81 |

For a selective historical lookup, also check the query plan. On a temporary
one-million-row PostgreSQL table, an extra `(scope, resource_ref, high, low)`
index reduced median SQL time for a day midway through the data from 123.49
to 1.02 ms. Near the end PostgreSQL still chose the existing high index.
The extra index used 47 MiB and a 5,000-row insert rose from 100 to 116 ms.
Measure the read/write mix before adding an index to a host migration.

To separate driver time
from the rest of `busy()`, run `npm run benchmark:planning:postgres -- --profile`.
The SQL replay measures execution separately from fetching rows. For an
alternating comparison, pass `-- --payload /absolute/path/to/baseline/index.js`
instead. Both adapters must resolve the same Payload and Reserve dependencies.

## Dense planning

Compare candidate counts and latency together. Check UTC and a local time zone
separately. A fast first result can hide expensive backtracking when several
steps compete for the same resources.

In the `delayed-second` workload, 20 teams wait for a second appointment
that opens 270 grid steps later than the earliest possible handoff.
Expect at most 41 candidates across both steps. A much larger count with
only three combinations means the planner is still generating skipped starts.

In `alternating-blocks`, two required people alternate one-minute blocks
while a shared pool has spare capacity. Doubling the blocked time should
roughly double `intervalScans` even when no candidates reach the planner.
In `moving-window`, compare `maxIndexRows` with total evaluations. The
second step can release old rows because its window only moves forward.
Wider windows, ties and later steps that can rewind may retain more rows.

## Search eligibility

For fixed summaries with steps up to 30 minutes, compare three and four starts
remaining after the cutoff. With occupancy in the snapshot, one team and one
shift, up to three starts use individual checks. Without occupancy, a single
shift per grid can be counted directly. Compare UTC with a local zone on both
sides of a clock change. Count repeated hours by
instant. Both `candidates` and `evaluations` count individual starts, so zero
is expected even on a fully open day. Booking policies, plan definitions and
clock changes that cross a date boundary can still require individual checks.

In `npm run benchmark:search`, blocking the first hour on every staff calendar
or on the shared pool should leave 361 starts per day. A full pool outage
should leave none. Neither workload should generate individual candidates.

For `first`, `days` and `resources`, compare a blocked opening hour with a
full outage. The former should jump to the first possible grid start. The
latter should emit no candidates. Counts exclude starts skipped by capacity
intervals. Compare elapsed time too, since reading those intervals costs work.

The manual calendar workload compares short scans and repeated date lookups
across ten staff with 365 shifts each. Compare seven and eight days around
the index threshold, then 30 and 90 days for the amortized cost. Include
catalog copying in both paths. A one-day query should never pay to build
a full calendar index.

## Assignment under contention

Run `npm run benchmark:assignment:postgres` with a fixed catalog and pool size.
Compare latency together with the number of successful assignments and conflicts.
Use `npm run benchmark:assignment` to isolate the in-memory search.

## Booking outbox

### Concurrent outbox workers

Compare `node contract/outbox-benchmark.ts --shared` and
`node contract/outbox-benchmark.ts --split` on separate fresh databases.
Keep the worker count and PostgreSQL settings constant.

### Retained data after drain

Run `node contract/outbox-benchmark.ts --backlog` to inspect backlog size.
Measure events, delivery keys and per-consumer rows separately. Check index and
TOAST sizes alongside column bytes. A drained queue can still retain replay data.
See the [outbox experiments](./experiments/outbox/README.md) for the measurement procedure.

## Clinic HTTP and PostgreSQL

From `packages/`, set `RESERVE_TEST_PG` to the URL of a fresh disposable
`reserve_contract` database on `127.0.0.1` and run `npm run benchmark:clinic`.
The [benchmark](./contract/clinic-soak.js) refuses existing `clinic` or
`reserve_core` schemas. The default run uses eight one-minute windows
after five seconds of warmup. Set `RESERVE_WINDOWS` and
`RESERVE_WINDOW_SECONDS` to positive integers to adjust the duration.

## Waitlist dispatch and duplicate scans

Run the [dispatch pilot](./contract/waitlist-dispatch.mjs) from `packages/`
after a build. Use a disposable loopback database. The pilot installs the
schemas and retains its fixtures. The argument sets measured rounds (1–100,
default 12) after two warmup rounds.

```sh
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract \
  node contract/waitlist-dispatch.mjs 12 > dispatch.jsonl
```

Four processes each warm two connections. A separate parent pool seeds
and verifies each burst outside the measurement. Six variants rotate over
16 distinct queues for the same practitioner on one day. Each queue allows
two rooms. Visits last 30 minutes. The first `hot` queues compete for 09:00
UTC and the others have disjoint starts, giving 1, 9 or 16 expected offers.
The driver checks entries, holds, allocations and offer event counts.

| Mode | Work submitted |
| --- | --- |
| direct | 16 immediate matches distributed round-robin |
| bounded | Same assignment, at most two matches per process before checkout |
| local | Same bound, one active match per known slot in each process |
| routed | Same bound, hash each slot to one worker instead of round-robin |
| poll-one | One call to poll the full scope |
| poll-four | Four processes each poll the same scope from the beginning |

Each JSON line describes one burst. Durations are milliseconds on a common
host clock. Top-level `elapsed` includes routing and inter-process replies.
Each worker reports individual `checkout` times, transaction outcomes and
driver statement counts including transaction control. Direct match
`attempts` record local time to admission in `queue` and time from burst
start to the worker receiving the result in `elapsed`. Polling reports
per-queue outcomes and page latency. Compare polls separately because a
page has no caller match key and can visit several queues. Compare percentiles
of individual checkouts, time to the relevant offer and whole bursts
separately. Do not add percentiles. See the [host example](./examples/waitlist/README.md)
for the scope and limitations of each concurrency control.

## Payload contention on a test host

The [portable pilot](./experiments/payload-contention/README.md) compares
the compiled Payload adapter with npm 2.0.0-rc.5. It runs four workers
against disposable PostgreSQL 16 or 19 and exercises simultaneous bookings,
buffer conflicts, retries, and front desk traffic during waitlist matching.
It requires no application secrets or existing database.

```sh
# From packages/ after a build
node experiments/payload-contention/prepare.mjs /tmp/reserve-pilot
cd /tmp/reserve-pilot
bash pilot.sh smoke 2 19 quick
bash pilot.sh full 2 19 measured
bash pilot.sh full compare 19 pools
```

Compare checkout time with time to the previous client's release. The
offline report separates driver timings from lock waits logged by the
server after a 10 ms threshold. Check time to first offer and front desk
latency together. The same setup can limit matching per process or route
all matches in one scope to a single worker.

## Waitlist contention across Node processes

Run from `packages/` after `npm run build` on a disposable local PostgreSQL
database named `reserve_contract`. Set `RESERVE_TEST_PG` as shown above. The [driver](./contract/waitlist-soak.ts) keeps all fixtures.
Use a dedicated database and check free space before a long test.

Start with a short sample. Use `--poll` with `--diagnostic` to compare competing scans.

```sh
RESERVE_PROCESSES=2 RESERVE_WINDOWS=1 RESERVE_WINDOW_SECONDS=20 node contract/waitlist-soak.ts --diagnostic
```

### PostgreSQL WAL and checkpoint diagnostics

Use a dedicated PostgreSQL 16 through 19 instance with `track_wal_io_timing=on`.
Keep `fsync` and `synchronous_commit` enabled. The optional `--wal` flag includes
`--diagnostic` and reads cluster counters without resetting them. Set
`RESERVE_TEST_PG` to the disposable local database described above.

```sh
RESERVE_QUEUES=16 RESERVE_WINDOWS=8 RESERVE_WINDOW_SECONDS=10 \
  node contract/waitlist-soak.ts --wal
```

### Two-hour contention and integrity check

Use an empty, isolated PostgreSQL 16 database with the WAL settings above. The
following profile pairs 16 clients across eight queues. Each pair competes
for one offer and retries the winning acceptance. The 500 ms interval is a
target between race starts. The driver never overlaps races to catch up.

```sh
RESERVE_PROCESSES=2 RESERVE_QUEUES=8 RESERVE_WINDOWS=120 \
  RESERVE_WINDOW_SECONDS=60 RESERVE_RACE_INTERVAL_MS=500 \
  node contract/waitlist-soak.ts --wal > soak.jsonl
```

Check the process exit status before inspecting the final database. With
no other writers and no previous fixtures, run the following from
`packages/`. The expected scope count includes the unmeasured warm-up.

```sh
scopes=$(node --input-type=module -e "
  import { readFileSync } from 'node:fs'
  const rows = readFileSync('soak.jsonl', 'utf8').trim().split('\\n').map(line => JSON.parse(line))
  if (rows.length !== 120 || rows.some((r,i) => r.window !== i+1 || r.queues !== 8)) throw Error('Unexpected run')
  console.log(1 + rows.reduce((total,row) => total + row.races, 0))
") && psql -X "$RESERVE_TEST_PG" -v ON_ERROR_STOP=1 -v scopes="$scopes" -v queues=8 \
  -f contract/waitlist-integrity.sql
```

The [read-only report](./contract/waitlist-integrity.sql) should return no
rows. Each row describes a discrepancy. SQL execution alone can succeed
even when the report finds inconsistencies. The report assumes direct
matches with the split catalog and a single allocation per booking.

Worker `heapUsed` and `rss` are bytes. The pool snapshot counts total, idle
and waiting clients between windows. It cannot reveal peak demand during a
burst. With diagnostics enabled, `atP99` and `slowest` contain the same
stage detail as `p95`. With `--wal`, `postgres.tableBytes` includes indexes
and TOAST at the end of each window. Retained scopes grow throughout the
run. Window percentiles cannot be averaged to recover a run-wide percentile.

### Comparing client and server COMMIT times

For direct matches on a dedicated local PostgreSQL 16 through 19 instance,
add `--commit-timing`. Use the same setup and final integrity check as
above. This example requires WAL timing. Repeat with two processes and a
fresh database.

```sh
RESERVE_PROCESSES=1 RESERVE_QUEUES=4 RESERVE_WINDOWS=3 \
  RESERVE_WINDOW_SECONDS=10 RESERVE_RACE_INTERVAL_MS=2000 \
  node contract/waitlist-soak.ts --wal --commit-timing > commits.jsonl
```

The driver waits for all workers to finish each operation, then reads
`pg_stat_activity` before dispatching more work. This adds four observer
queries per race outside the timed attempts. Keep it disabled for
throughput comparisons. It requires direct pg connections, activity
tracking and one checkout per attempt. It cannot be combined with `--poll`.
Adjust the integrity check for the chosen file, window and queue counts.

### Diagnosing slow quota and waitlist transactions

Use a fresh disposable local `reserve_contract` database with WAL timing,
fsync and synchronous commits enabled. Finish the waitlist SQL integrity check
before running any other workload against the same database. The
[owner driver](./contract/owner-soak.js) uses a new scope per cycle. It runs
the configured number of windows for each of three phases in sequence.

```sh
RESERVE_WINDOWS=2 RESERVE_WINDOW_SECONDS=8 \
  node contract/owner-soak.js --commit-timing > owner-windows.jsonl
```

Booking cycles create, move, cancel and replay two visits. Quota cycles
race two creates for one owner on different resources and check that a
historical import is vetoed. Mixed cycles run both concurrently. Each cycle
checks stored claims, allocations, receipts and events. The observer uses
a separate connection. With `--commit-timing`, only the two competing
creates use a dedicated pair of connections. The observer checks their
last statements before the next race. Inspect `commits.missing` before
interpreting the matched server durations. This adds work outside timed
attempts and changes pooling, so keep it separate from throughput tests.

### Isolated Linux worker with 1 GiB RAM

The [small worker script](./contract/waitlist-isolated.sh) runs one Node
process with 16 clients across four queues, targeting a race every two
seconds. Use it for stability checks. Its timings depend on CPU credits,
storage and memory pressure and cannot be compared directly with the
two-process profile. Run on a dedicated Linux VM with Docker, Bash, flock,
timeout and passwordless sudo for Docker. Keep at least 10 GiB free.
The script accepts 1 to 1440 minutes and prevents overlapping runs in the
same directory. Check disk growth before extending a run.

Prepare a standalone consumer from matching local archives. Include the
engine, contracts, postgres, webhooks and waitlist packages and pg 8.20.0.
Use a package.json with type module and copy fixtures.ts, waitlist-soak.ts,
waitlist-workers.ts, waitlist-diagnostics.ts, waitlist-integrity.sql and
waitlist-isolated.sh into contract/. Keep secrets outside this directory.
Pre-pull the two images on the VM. Start with one minute from the consumer
directory as a non-root user.

```sh
sudo docker pull postgres:19-alpine
sudo docker pull node:26-bookworm-slim
sudo systemd-run --unit=reserve-soak --collect --uid="$(id -un)" \
  --working-directory="$PWD" /bin/bash contract/waitlist-isolated.sh 1
sudo journalctl -u reserve-soak --no-pager -n 20
```

The default image is `postgres:19-alpine`. For a comparison, pre-pull the
matching image and add `--setenv=RESERVE_PG_VERSION=16.16` to the
`systemd-run` options to reproduce the original 16.16 profile. The script
accepts major versions 16 through 19 with an optional minor version.

The transient service continues after SSH disconnects. Replace 1 with the
desired duration after a successful smoke test. To stop it early, run
`sudo systemctl stop reserve-soak`. Only completed windows reach
`results/<UTC timestamp>/windows.jsonl`. A successful run also writes
image IDs, an empty discrepancies file and a status file with the measured
call count. The SQL check includes the unmeasured warm-up. The exit trap
removes the worker and disposable PostgreSQL container with its anonymous
volume. Check Docker after an abrupt VM shutdown or forced termination.
Keep reports as needed and remove old runs manually.

### Mixed API traffic across Node processes

Run from packages after building, with RESERVE_TEST_PG pointing to a fresh,
disposable local reserve_contract database per history size. Provisioning
requires permission to issue CHECKPOINT. Keep the hardware idle otherwise.

```sh
node contract/traffic-seed.mjs 10 # or 1
node contract/traffic.mjs matrix 100 > matrix.jsonl
node contract/traffic.mjs soak 200 > soak.jsonl
```

The last argument is the first day offset from 2032-01-05. Never reuse
overlapping dates in scope load. The fixture has 1000 staff, one historical
allocation per staff per day and synthetic claim bodies. It measures the cost
of indexed history, not the cost of loading full historical appointments.
The fixed clock keeps holds alive. The selected service is one hour long.
Each wave advances one day. Readers target the same staff as writers, but
new bookings and holds deliberately have distinct slots. Use the same-day
tests separately for races over a single slot.

Each process warms its pool, creates transition inputs and runs an untimed
wave. Each measured wave schedules 1600 calls in a bounded queue split across
processes. Peak concurrency is the client count and drops as the wave drains.
The mix is 55% one-day summary search, 15% check, 10% book, 8% hold,
5% confirm, 4% reschedule and 3% cancel. Transitions consume real revisions
from preceding waves. A failed operation or a replacement connection aborts
the run. Each JSON line records elapsed milliseconds including IPC, throughput
and nearest-rank percentiles in ms. Wait, held and commit refer only to the
480 write transactions. Held includes commit. Never sum their percentiles.
The matrix varies one factor at a time around 100 clients, 4 processes and
32 pooled connections, with three measured waves per case. The soak uses
the baseline until measured wave durations total at least 900 seconds.

#### Alternating process and admission pilot

Use a fresh traffic fixture as above. The pilot additionally requires Linux
cgroup v2 and PostgreSQL 19 with track_wal_io_timing enabled.

```sh
node contract/traffic.mjs pilot 100 > pilot.jsonl
```

The first eight windows run 225 measured seconds each, then finish the
current wave. Use 100 clients with 2 then 4 processes, 500 clients with
4 then 2, then reverse the order. The total worker pool stays at 32.
A separate observer connection reads PostgreSQL and cgroup counters between
waves. Each window uses new warmed workers and advances by the number of
waves plus two days for setup. Do not mix the following four short windows
with the first eight in reports.

The last four windows run 60 measured seconds each with 500 clients and
2 processes. Compare admission caps 0, 32, 32, 0 in that order. Zero means
unlimited. Each capped process admits up to 16 API calls at a time in FIFO
order and queues the rest. The latency clock starts before admission.
The queue does not reject or shed load. This is a benchmark-only policy.
All operation metrics include admission. The wait metric still starts at
the transaction's request for a PostgreSQL connection. Reads and writes
are reported separately. A failed operation aborts the pilot.

Subtract the first before snapshot from the final after snapshot per
window. Counters are cumulative and may lag, especially around checkpoints.
CPU is shared cgroup time, including the database when it shares the cgroup.
WAL write and sync times are cumulative backend times, not transaction
latencies. Use commit for observed transaction commit response times.

### Waitlist page cost versus queue depth and distinct windows

After building the packages, point RESERVE_TEST_PG to a fresh, disposable
local PostgreSQL database named reserve_contract on 127.0.0.1. From packages:

```sh
node contract/waitlist-scale.mjs > waitlist-scale.jsonl
```

The driver creates a fresh scope per case and retains the data. For each of
1,000, 10,000 and 100,000 waiting entries it compares 100 equal-depth queues
with one distinct window per entry. All windows include the same 09:00 UTC
start on a one-hour shift already occupied by a real booking. The fixture
uses the built waitlist normalizer, queue keys and deadlines. It bulk inserts
waiting entries, join receipts and events. The reported seedMs covers that
work, ANALYZE and cursor preparation, outside the poll timings.

One warm connection runs two untimed polls and 21 measured polls of 25 queues
at evenly spaced offsets across the ordered keys. Each poll checks 25 owners
and must return the expected cursor with no errors, expirations or offers.
After timing, cancelling the booking must yield exactly one offer for the
first queue's highest-priority entry. Each JSON line contains the scope,
entry count, queue count, depth, page size, setup time, nearest-rank p50 and
p95 and maximum page latency in pollMs, plus the offset and elapsed milliseconds
of each sample. These timings describe a bounded page with no capacity.
A full sweep of distinct windows needs more pages as queue count grows.
Use the separate contention benchmark for concurrent workers.

### Waitlist cost per entry with multiple start windows

After building each revision, run the same driver against a fresh disposable
local reserve_contract database using RESERVE_TEST_PG. The label only
identifies the build in the JSONL output.

```sh
node contract/waitlist-windows.mjs before --early > before.jsonl
node contract/waitlist-windows.mjs after --early > after.jsonl
```

To isolate a Waitlist change, add `--baseline /path/to/previous/waitlist`.
This imports that directory's index.js. Use only a trusted build compatible
with the current engine and schema. The driver alternates which build runs
first each round and labels the comparison rows `baseline`.

One warm connection rotates through 1, 4 and 16 disjoint ranges per entry,
each case in a separate scope. Each JSON line reports 60 samples after six
warm-ups, nearest-rank p50 and p95, maximum latency in ms and distinct counts
of client queries including transaction control. Timing covers the whole
`poll({ limit: 1, diagnostics: true })` call.

In same-day, one-minute ranges start three minutes apart, ending with the
only scheduled start at 09:00 UTC. In booked-days, hourly ranges cover the
last 1, 4 or 16 days of a fixed 16-day sequence of bookings. Both cases expect
no offers until the final booking is cancelled outside timing. The optional
early case frees the first eligible day before measuring and expects an
offer on every poll. Decline and rejoin run between samples. Every case
checks the selected entry and start and verifies that another poll cannot
issue a duplicate offer.
