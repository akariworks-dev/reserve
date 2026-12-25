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
