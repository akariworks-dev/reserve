# Standalone engine benchmarks

Run these commands from [the standalone workspace](./README.md). Historical timings describe the stated fixtures. Measure your own workload before selecting a layout.

## Series configuration

After building, run `node contract/configuration-benchmark.ts`. Compare
compiling a complete series context per operation with binding a new request
to a shared configuration. Alternate order each round. Report the median
of 11 batch averages after two warmups, in microseconds per request. Both
paths resolve options and check the owner limit and offering. Registration
of the shared factory is outside the timer. These timings exclude planning,
HTTP and database access.

## Historical import

Run `node contract/import-benchmark.ts` after building. Each sample imports
500 claims into a fresh memory store. The benchmark checks one owner lock
and one active-claim read per distinct owner for 1, 50 and 500 owners.

## Observer overhead

From `packages/`, build once and run the [standalone benchmark](./contract/observer-benchmark.ts).

```sh
npm run build
node contract/observer-benchmark.ts > observer.csv
```

Rotate three modes in each round. The first disables observation, the
second counts synchronous calls and the third also runs `createReserveMetrics`
against a counting meter. There is no exporter or network traffic. After
six warmup rounds, time 30 batches of 12 sequential calls per mode. Each
drain starts with a fresh one-job memory store. Setup and result checks
are outside the timer. The benchmark checks identical outputs across modes,
storage reads for queries, observation counts and metric point counts.

The [summary](../docs/architecture/observation-1.7.csv) compares the engine
at `4523bc3` with the synchronous observer change on Node 24.22.3. Use the
same benchmark file for both builds. Times below are medians of batch
means in microseconds per call. The CSV p95 also describes batch means.

| Operation | Off | Sync | Metrics | PROMISE resources with sync or metrics, before / after |
| --- | ---: | ---: | ---: | ---: |
| First available slot | 64.85 | 64.24 | 66.68 | 20 / 18 |
| First two-step plan | 164.61 | 161.77 | 163.28 | 20 / 18 |
| Drain one job | 48.56 | 48.27 | 48.17 | 73 / 71 |

After timing, a separate batch per mode counts Node async hook PROMISE
initializations. Its per-call average is repeated across that mode's rows.
Unobserved calls used 16, 16 and 69 respectively in both builds. Each
query used three reads. The change removes two promise initializations
per synchronous observation returning undefined. Timings varied even
with observation disabled. These runs establish no latency improvement.

## Booking outbox writes

Run the [outbox benchmark](./contract/outbox-benchmark.ts) from the repository
root with built packages and a disposable PostgreSQL database. Set
`RESERVE_TEST_PG` to a connection URL for `reserve_contract` on `127.0.0.1`.
The script installs the schema and leaves fixtures in random scopes.
Omit the argument for the current adapter alone. To compare adapters
on the same engine, supply a trusted baseline module.

```sh
baseline=$(mktemp -d)
git archive 26d60f1:packages/postgres | tar -xf - -C "$baseline"
ln -s "$PWD/packages/node_modules" "$baseline/node_modules"
node packages/contract/outbox-benchmark.ts "$baseline/index.js"
```

One connection rotates through all variants for eight warm-up rounds
and 60 measured rounds. Each round creates and cancels a booking, then
replays creation outside the timer. The benchmark checks the receipt,
event count, due heads and blocked successors. Calls count client queries
including transaction boundaries. Times include commit.

Local Node 24.22.3 and PostgreSQL 17.12 results in milliseconds, with
each pair showing baseline / current.

| Consumers | Calls per command | Create p50 | Create p95 | Cancel p50 | Cancel p95 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 10 / 10 | 2.45 / 2.33 | 4.63 / 4.87 | 2.19 / 2.04 | 4.37 / 4.01 |
| 1 | 13 / 13 | 3.29 / 3.03 | 6.28 / 5.65 | 2.79 / 2.59 | 5.59 / 4.61 |
| 4 | 22 / 13 | 4.77 / 3.20 | 7.77 / 5.97 | 4.29 / 2.87 | 9.08 / 5.73 |
| 16 | 58 / 13 | 10.86 / 3.63 | 21.97 / 6.02 | 10.68 / 3.19 | 30.13 / 6.53 |

A repeat on a fresh instance reproduced the 58 to 13 call reduction
with 16 consumers. Median creation took 10.90 / 3.61 ms.
The zero and one consumer paths are unchanged and illustrate timing noise.
Rows and locks still scale with consumer count. This short run measures
booking writes only. Worker throughput, waitlist webhooks and tail latency
under sustained contention require separate measurements.

### Booking outbox WAL and retention

Run `node packages/contract/outbox-benchmark.ts --wal` from the repository root
on an idle disposable cluster. The optional module argument only changes
storage calls. Both variants share the schema installed by the current adapter.
To compare index definitions, run once per fresh database with the same script
and engine. For the baseline, provision the schema first with the adapter
from `316a7a7`. The installer preserves an existing index by name.

Each probe reads the cluster-wide WAL insert position outside the command
timer and query counter. Background writes, checkpoints and page splits
can affect the deltas. Index size is measured before polling, across all
scopes including warm-ups. Each run queues 2,856 deliveries, half blocked
behind revision one. The worker polls in batches of up to 100 and verifies
revision order and all acknowledgments.

One paired run per server on Node 24.22.3, showing the original index /
the index restricted to jobs with a deadline. WAL columns are mean bytes
at 16 consumers. Delivery includes leasing, acknowledgment and promotion.

| PostgreSQL | Due index KiB | WAL/create | WAL/cancel | WAL/delivery |
| --- | ---: | ---: | ---: | ---: |
| 16.16 | 688 / 352 | 26,123 / 26,054 | 23,098 / 17,864 | 2,189 / 2,185 |
| 17.12 | 712 / 352 | 25,944 / 26,741 | 22,987 / 17,462 | 2,157 / 2,156 |

Cancellation adds a blocked successor in this workload. Its WAL fell by
23–24% with 13 client calls in both cases. Creation and worker WAL showed
no consistent improvement. The index saving depends on backlog composition.
The 2,176 acknowledged rows at 16 consumers retained 132,736 bytes of JSONB
bodies (61 bytes each), excluding keys, row overhead and indexes. See
[delivery retention](./integration.md#delivery-retention-and-native-index-maintenance).

### Retained data after drain

The same `--wal` run on PostgreSQL 16.16 and 17.12 measured identical
column sizes. Each scope contained 68 create/cancel pairs. The 136 event
bodies used 33,184 bytes and the 136 command bodies used 35,904 bytes
at every consumer count shown. The delivery key includes scope, event ID
and consumer name. Its size depends on those strings.

| Consumers | Acknowledgments | Delivery key bytes | Delivery body bytes |
| ---: | ---: | ---: | ---: |
| 1 | 136 | 12,376 | 8,296 |
| 4 | 544 | 49,504 | 33,184 |
| 16 | 2,176 | 198,832 | 132,736 |

These are sums of `pg_column_size` for selected values. They exclude other
columns, tuple overhead, indexes and unused space. After measuring WAL
the benchmark replays both commands for one booking, checks journal counts,
manually dispatches one acknowledged event and verifies an empty poll.
All checks passed on both versions. The benchmark keeps receipts intact.

### Blocked backlog and physical storage

Run from `packages` with built workspaces and a fresh disposable local
`reserve_contract` database for each PostgreSQL version. Keep other writers
off the instance. The driver requires empty deliveries, events and commands.
It does not accept a baseline module in this mode.

```sh
node contract/outbox-benchmark.ts --backlog
```

The default is two cycles. Add `--cycles=N` to `--backlog`, `--shared` or
`--split` to repeat on the same database. Use a positive integer. For
example, run `node contract/outbox-benchmark.ts --split --cycles=8` to
compare index allocation after successive retirements.

Each cycle uses a new scope and 16 no-op consumers. The driver
creates and cancels 320 bookings, including eight warmups. It checks for
5,120 due jobs and 5,120 blocked successors before polling in batches of
up to 100. The drain timer and query count include transaction control,
lease acquisition, acknowledgment, promotion and the final empty poll.
The batch count excludes that poll. Drain WAL uses cluster-wide insert
positions. The later replay checks and retention transaction are outside
the drain measurement.

The driver verifies revision order per booking and consumer, then replays
commands and dispatches a previously acknowledged event. Only after these
checks does it delete the synthetic scope's acknowledgments and events in
one transaction. It retains command receipts and replays a create/cancel
pair again before running ordinary `VACUUM (ANALYZE)` on the two tables.
This assumes a closed test scope with no future dispatch. See the
[host retention rules](./integration.md#delivery-retention-and-native-index-maintenance)
before setting a policy for live data.

Each snapshot records live row counts and relation sizes in bytes.
The `indexes` array reports each delivery index separately using
`pg_total_relation_size`. Compare the same phase across cycles and
keep the growing command journal separate from delivery storage.
`pg_table_size` includes auxiliary storage such as TOAST. `pg_indexes_size`
covers the indexes on each table. These values include allocated space
that PostgreSQL may reuse. Compare the second cycle with the first at
the same phase. Table-wide sizes cannot be attributed to an individual
scope when other data exists.

### Concurrent outbox workers

Run each command on a **separate fresh database** with the same setup as
the backlog benchmark. Both modes use the full two-cycle retention check.

```sh
node contract/outbox-benchmark.ts --shared
node contract/outbox-benchmark.ts --split
```

Four Reserve instances run in one Node process with independent single-client
pools. Each polls up to 100 candidates at a time until its first empty poll.
With `--shared` all four register all 16 consumers. With `--split` each
registers four distinct consumers. The writer always targets all 16.
Compare with `--backlog` for one worker. The drain output reports successful
deliveries per worker in `distribution` and stale candidates in `skipped`.
A batch consisting entirely of skips still counts as a nonempty poll.
The benchmark checks revision order, exact delivery totals, query budgets
and replay after drain. Worker callbacks perform no external I/O.

## Indexed allocation replacement

Run from the repository root with built packages and a fresh disposable
`RESERVE_TEST_PG` database named `reserve_contract` on `127.0.0.1`. The
[benchmark](./contract/allocation-benchmark.js) installs Payload tables
and leaves test data in random scopes. With no argument it measures the
current adapter only. Pass an absolute path to a trusted baseline module
to alternate implementations while keeping the engine and Payload fixed.

```sh
baseline=$(mktemp -d)
git archive 07c17c3:packages/payload | tar -xf - -C "$baseline"
ln -s "$PWD/packages/node_modules" "$baseline/node_modules"
node packages/contract/allocation-benchmark.js "$baseline/storage.js"
```

Each variant moves one booking between two slots, with 8 warm-ups and
40 timed moves per allocation count. The timer covers the engine command
including commit. Each move checks revision, resource IDs, row count and
start time outside the timer. See the [research results](../docs/architecture/api-core.md#payload-allocation-replacement).

## Recurring bookings on PostgreSQL

From `packages/`, set `RESERVE_TEST_PG` to an empty, disposable database named
`reserve_contract` on `127.0.0.1`. The [benchmark](./contract/series-benchmark.js)
installs the native schemas and leaves data in randomly named scopes. Run both
commands in order against the same database. Progress goes to stderr.

```sh
npm run --silent benchmark:series > series.csv
node contract/series-benchmark.js --locks > series-locks.csv
```

For a paired comparison, point `RESERVE_SERIES_BASELINE` at a trusted,
built recurrence entry point with compatible schemas and installed dependencies.

```sh
RESERVE_SERIES_BASELINE=../../baseline/packages/recurrence/index.js \
  npm run --silent benchmark:series > paired.csv
```

The two handlers share one process, pool, SDK and current schema installer.
Each handler gets a fresh scope per size. The first handler alternates between
rounds. The CSV adds a leading `variant` column with `baseline` and `current`.
Dependencies resolve relative to each handler. Use the same dependency tree
to isolate changes to recurrence.

To compare lock observation overhead, use `RESERVE_SERIES_PROBE_BASELINE`
with `--locks` and leave `RESERVE_SERIES_BASELINE` unset. Supply a trusted
module exporting `lockProbe`. Each probe opens its own waiter. Both use
the current handler and the same writer. To reproduce the comparison
against the previous JavaScript probe, run from `packages` with the
disposable database configured.

```sh
(
  set -e
  tmp=$(mktemp -d ./contract/lock-probe.XXXXXXXX)
  trap 'rm -f "$tmp/before.js"; rmdir "$tmp"' EXIT
  git show a0f8010:packages/contract/series-lock.js > "$tmp/before.js"
  RESERVE_SERIES_PROBE_BASELINE="$tmp/before.js" \
    node contract/series-benchmark.js --locks > paired-probes.csv
)
```

These local 1.4 development results used Node 26.14.0 on macOS arm64 with
PostgreSQL 16.16 in Docker on loopback. Each pass rotates the three sizes
over two warm-up rounds and 21 measured rounds. Each size starts each round
with a fresh catalog and scope. The fixture uses daily 60-minute visits at
09:00 UTC, one named person, one required shared resource and one outbox
consumer. The client calls the Fetch handler in process. Timing includes SDK
serialization, JSON parsing and PostgreSQL transactions. It excludes catalog
setup, network HTTP, CMS overhead and delivery to an external calendar.

Cells show **p50 ms / p95 ms / median driver calls**. Calls include transaction
control. Percentiles use nearest rank, so p95 is the 20th of 21 sorted samples.
Use these results as a local baseline. Tail estimates vary between runs.

### Results after batching

| Operation | 1 visit | 10 visits | 100 visits |
| --- | ---: | ---: | ---: |
| `preview` | 1.77 / 5.46 / 6 | 4.62 / 18.24 / 15 | 32.21 / 111.47 / 105 |
| `create` | 4.26 / 10.86 / 14 | 25.00 / 74.51 / 68 | 217.30 / 641.93 / 608 |
| Create replay | 1.16 / 3.21 / 4 | 1.56 / 8.36 / 4 | 1.47 / 3.23 / 4 |
| `get` | 2.08 / 5.00 / 7 | 2.36 / 8.88 / 7 | 3.36 / 11.24 / 7 |
| `previewMove` | 3.02 / 10.15 / 10 | 8.43 / 47.19 / 19 | 109.03 / 489.69 / 109 |
| `reschedule` | 5.95 / 14.65 / 18 | 31.75 / 151.44 / 81 | 298.19 / 729.08 / 711 |
| `previewCancellation` | 2.08 / 4.50 / 7 | 2.78 / 13.65 / 7 | 5.33 / 13.68 / 7 |
| `cancel` | 5.11 / 13.03 / 16 | 24.28 / 54.69 / 70 | 218.15 / 456.51 / 610 |
| `changeOccurrence` | 5.20 / 13.05 / 16 | 4.81 / 15.72 / 16 | 5.98 / 13.80 / 16 |

The first series is created, replayed with the same key, read, moved to 11:00
and cancelled. The single change cancels the last visit of a second series
created in the released slots. This keeps all visits eligible for the bulk
operations, including the one-visit case. Each round checks receipt identity,
final times and states, remaining allocations, events and outbox jobs.

### Waiting for a shared resource

In a separate pass the [probe](./contract/series-lock.ts) requests the same
staff row from a second session immediately after the writer's first catalog
lock. The writer checks that it is blocking this session before continuing.
Cells show **p50 / p95 wait in ms**, from PostgreSQL's `pg_locks.waitstart`
to a server timestamp taken after the row lock is granted. This includes the
synchronization check and resuming the waiter. It excludes the writer's work
before that lock. The scenario measures forced contention on one row.
It does not estimate the probability of contention in production.

| Operation | 1 visit | 10 visits | 100 visits |
| --- | ---: | ---: | ---: |
| `create` | 3.20 / 10.17 | 24.29 / 101.09 | 210.07 / 645.34 |
| `reschedule` | 3.35 / 17.39 | 31.46 / 146.61 | 331.88 / 713.81 |
| `cancel` | 3.03 / 8.01 | 24.00 / 94.79 | 243.03 / 427.13 |

For 100 visits, the earlier run before batching had median waits of 267.44 ms
for creation, 357.47 ms for rescheduling and 289.84 ms for cancellation.
The corresponding p95s were 552.12, 797.30 and 631.08 ms. The two runs had
different timing variability. In particular, creation wait p95 increased.

### Alternating comparison for 100 visits

The initial separate runs showed a higher p95 for several operations after
batching, including creation (301.64 to 641.93 ms) and rescheduling (374.89
to 729.08 ms). To compare under similar load, a second experiment ran both
versions against the same database, alternating which ran first in each
round. It used the same SDK scenario with only the 100-visit size, a fresh
scope per version, two warm-ups and 21 measured rounds per version.
This comparison excludes the competing lock probe.

| Operation | Before p50 / p95 (ms) | After p50 / p95 (ms) | Calls before → after |
| --- | ---: | ---: | ---: |
| `preview` | 217.86 / 297.53 | 65.46 / 113.10 | 303 → 105 |
| `create` | 700.16 / 1027.22 | 328.06 / 668.48 | 1105 → 608 |
| Create replay | 3.11 / 8.30 | 3.34 / 9.22 | 4 → 4 |
| `get` | 55.37 / 90.99 | 5.83 / 20.49 | 106 → 7 |
| `previewMove` | 667.42 / 1037.92 | 285.35 / 572.70 | 706 → 109 |
| `reschedule` | 883.72 / 1323.31 | 557.87 / 1014.74 | 1407 → 711 |
| `previewCancellation` | 46.42 / 81.57 | 7.03 / 14.10 | 106 → 7 |
| `cancel` | 609.09 / 772.11 | 388.10 / 472.80 | 1207 → 610 |
| `changeOccurrence` | 11.91 / 23.48 | 8.79 / 15.59 | 18 → 16 |

The native adapter loads current visits in one query and reuses locked catalog
rows. Each edit still checks the current revision under lock. Claims and
allocations are written immediately. The transaction inserts command receipts,
events and delivery jobs together before saving the series receipt. The
number of driver calls is reproducible for this fixture. Timing depends on
database latency and host load.

## Assignment and short gaps

Run `npm run benchmark:assignment` in `packages/`. For a CSV file after the build,
run `node contract/assignment-benchmark.js > assignment.csv`. Each strategy sees
the same 20 seeded permutations of 60 requests per grid. Each fixture starts empty
and uses ten people with identical shifts, five requests per start, twelve distinct
starts and 30-minute visits. The benchmark checks for overlaps, duplicate events
and free people at rejected times. It runs sequentially in memory to control the
order. It measures allocation outcomes, not elapsed time.

Reference results from 1.2.0-rc.3 with Node 24.22.3 are below. Spread is the
mean difference between the busiest and least busy person's visit counts per run.

| Start interval | Strategy | Accepted out of 1200 | Rejected | Mean spread |
| --- | --- | ---: | ---: | ---: |
| 15 min | `round-robin` | 1045 | 155 | 1.50 |
| 15 min | `least-loaded` | 1055 | 145 | 1.35 |
| 15 min | `best-fit` | 1142 | 58 | 1.00 |
| 30 min | `round-robin` | 1200 | 0 | 3.05 |
| 30 min | `least-loaded` | 1200 | 0 | 0.80 |
| 30 min | `best-fit` | 1200 | 0 | 1.90 |

On the overlapping grid, grouping appointments reduced rejections. On the other
grid all strategies accepted every request and `least-loaded` balanced work most
evenly. Repeat with representative shifts, durations and pools before choosing.

## Assignment under contention

Set `RESERVE_TEST_PG` to a disposable `reserve_contract` database on `127.0.0.1`
and run `npm run benchmark:assignment:postgres` in `packages/`. To save the CSV
after building, run `node contract/assignment-postgres.js > timings.csv`.
The [benchmark](./contract/assignment-postgres.js) installs the native schema
and leaves rows in new, randomly named scopes. Use a fresh database for each run.

Each of the 32 cases warms up for one simulated day, then records ten days of
twelve consecutive 30-minute visits. Each day starts empty. A single client books
in sequence or twelve clients submit the same set of distinct times concurrently.
Named requests cycle through the team. Delegated requests share the whole team.
There is no shared equipment, external calendar, policy, HTTP or retry.
The script checks successful writes, distinct receipt IDs within each day, the
number of locked resources and one occupancy read per checkout.

The table reports median p95 values across three runs after the RC3 midnight
fix, using Node 24.22.3 and PostgreSQL 17.12 on loopback. Each run has 120
measured requests per case. Each cell gives **checkout / lock call** in ms.
The lock call includes waiting, two catalog queries, transfer and decoding.
Its percentile and the checkout percentile are calculated independently.

| People | Clients | Named | Round-robin | Least-loaded | Best-fit |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1 | 4.45 / 0.65 | 5.08 / 0.71 | 5.70 / 0.73 | 5.34 / 0.72 |
| 10 | 1 | 4.58 / 0.66 | 5.46 / 0.87 | 5.36 / 0.84 | 5.51 / 0.91 |
| 50 | 1 | 4.72 / 0.71 | 5.90 / 1.40 | 5.98 / 1.34 | 6.20 / 1.49 |
| 100 | 1 | 5.30 / 0.71 | 7.11 / 2.04 | 8.17 / 2.59 | 9.22 / 2.23 |
| 1 | 12 | 38.80 / 32.19 | 39.21 / 31.98 | 40.12 / 32.67 | 42.24 / 34.40 |
| 10 | 12 | 21.83 / 7.84 | 44.61 / 35.78 | 43.02 / 35.40 | 46.78 / 37.88 |
| 50 | 12 | 21.26 / 5.78 | 49.49 / 40.35 | 52.06 / 42.39 | 53.46 / 43.03 |
| 100 | 12 | 19.92 / 5.58 | 66.82 / 51.60 | 71.21 / 53.29 | 65.25 / 54.17 |

Even distinct appointments contend when they need the same catalog rows.
Named requests to different people can proceed concurrently. Changing the
ranking strategy keeps the same lock set. Repeat with representative data,
concurrency and policies before setting latency targets.

### RC4 comparison

The baseline is the [audited RC3 source](https://github.com/akariworks-dev/reserve/commit/d91dd20d08c0a3545cdf345ea43f68a4bd253284)
including the midnight fix. Three additional runs of the same PostgreSQL fixture
on each version gave 11,520 measured writes per version. The table shows medians
of the three run percentiles in ms, with 12 clients. The versions ran in separate
processes with fresh databases. Timing varies between runs. Across all 32 cases
including sequential writes, p50 fell in 20 and p95 fell in 22.

| People | Mode | Before p50 | RC4 p50 | Before p95 | RC4 p95 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | named | 22.00 | 20.67 | 39.36 | 36.01 |
| 1 | round-robin | 24.33 | 22.82 | 40.71 | 38.99 |
| 1 | least-loaded | 22.76 | 21.96 | 39.71 | 37.22 |
| 1 | best-fit | 22.14 | 22.01 | 39.22 | 45.00 |
| 10 | named | 11.41 | 10.89 | 15.40 | 22.19 |
| 10 | round-robin | 25.27 | 24.53 | 43.23 | 40.97 |
| 10 | least-loaded | 25.17 | 23.45 | 47.22 | 40.60 |
| 10 | best-fit | 26.18 | 23.50 | 45.94 | 43.12 |
| 50 | named | 11.99 | 11.86 | 16.30 | 15.98 |
| 50 | round-robin | 28.49 | 27.54 | 48.91 | 47.49 |
| 50 | least-loaded | 27.29 | 27.14 | 48.79 | 46.17 |
| 50 | best-fit | 30.42 | 30.46 | 51.05 | 67.53 |
| 100 | named | 12.45 | 12.53 | 19.61 | 22.94 |
| 100 | round-robin | 34.10 | 32.28 | 70.84 | 60.82 |
| 100 | least-loaded | 33.77 | 32.01 | 60.46 | 63.13 |
| 100 | best-fit | 36.76 | 35.32 | 63.93 | 65.19 |

The native adapter now takes the same locks in a single catalog statement.
The occupancy read still runs separately to see transactions committed while
waiting. The pool remains shared across writes even at different times.

A follow-up used the packaged adapters in the same process, alternating the
order of the two versions by day. Separate scopes shared a fresh database.
With 12 clients, 50 measured days and 600 requests per version per case,
p95 was lower in six of seven selected cases. The large increase for 50
people using best-fit did not recur. These results show run-to-run variation.

| People | Mode | Before p95, ms | RC4 p95, ms |
| ---: | --- | ---: | ---: |
| 1 | best-fit | 42.94 | 41.29 |
| 10 | named | 15.58 | 15.18 |
| 50 | best-fit | 53.64 | 53.26 |
| 100 | named | 17.81 | 16.63 |
| 100 | round-robin | 57.84 | 55.57 |
| 100 | least-loaded | 56.59 | 56.82 |
| 100 | best-fit | 68.40 | 63.51 |

### Time spent evaluating a dense day

After building in `packages/`, run `node contract/assignment-decision.js`.
To compare earlier code, copy [this script](./contract/assignment-decision.js)
alongside its fixtures in the baseline checkout. The timer starts as the in-memory
adapter returns occupancy and stops on entry to `save`. It excludes catalog access,
waiting for locks, database I/O and persistence. Each of 100 people has twelve
half-hour allocations ending by 15:00. All 1,200 rows affect the daily ranking.
None overlaps the new 15:00 visit. A policy accepts the first or the last person.
The script verifies the assignee and the number of attempts. Each cell gives
the median of three p50s in ms, with 20 warmups and 100 measured writes per run.

| Strategy | Attempts | Before | RC4 |
| --- | ---: | ---: | ---: |
| round-robin | 1 | 0.583 | 0.203 |
| least-loaded | 1 | 0.511 | 0.175 |
| best-fit | 1 | 0.969 | 0.656 |
| round-robin | 100 | 1.925 | 1.259 |
| least-loaded | 100 | 1.704 | 1.118 |
| best-fit | 100 | 1.601 | 1.075 |

The largest savings apply when many rows affect ranking but few intersect
the buffered plan. A long plan may need all of those rows for capacity checks.

## Clinic HTTP and PostgreSQL

From `packages/`, set `RESERVE_TEST_PG` to the URL of a fresh disposable
`reserve_contract` database on `127.0.0.1` and run `npm run benchmark:clinic`.
The [benchmark](./contract/clinic-soak.js) refuses existing `clinic` or
`reserve_core` schemas. The default run uses eight one-minute windows
after five seconds of warmup. Set `RESERVE_WINDOWS` and
`RESERVE_WINDOW_SECONDS` to positive integers to adjust the duration.

Four concurrent browser sessions use separate times on the same day.
Each fetches the calendar, submits a form, reads the visit and cancels it
over loopback HTTP. Each round includes four outbox polls to deliver all
revisions to the clinic inbox. The test clock advances from a fixed Friday.
The `CLINIC_HTTP` lines show nearest-rank p50, p95 and p99 request times
by action. Window duration includes polling and completion of the last round.
The `CLINIC_VERIFIED` totals include warmup. The harness verifies the queue,
orders, receipts, events, inbox and release of capacity. It uses synthetic
sessions and a local receiver. Measure authentication and external delivery
on deployment hardware separately.

## Sustained HTTP writes

Use a fresh disposable PostgreSQL database. The harness pushes the Payload schema.
It requires a URL on `127.0.0.1` with database name `reserve_contract` and no query parameters.

```sh
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract npm run benchmark:soak
```

Four SDK clients each create, reschedule and cancel bookings over loopback HTTP
through the Payload 4 handlers. They share a mandatory resource pool and use
distinct booking dates. Each client waits for its response before sending
the next request. The test measures successful writes under contention.
The native PostgreSQL suite separately races 1,000 attempts for a single slot.

For each layout (`embedded`, then `indexed`), warm up for up to five seconds,
then run four 30-second windows. Finish outstanding cycles before starting
the next window. Set `RESERVE_WINDOWS` and `RESERVE_WINDOW_SECONDS` to positive
integers for longer runs. Each `RESERVE_SOAK` line contains JSON with the
action, sample count, elapsed window time including drain, and nearest-rank
p50, p95 and p99 request latencies in milliseconds. Compare the same action
across windows. No latency thresholds apply by default. Set `RESERVE_P95_MS`
or `RESERVE_P99_MS` to a positive integer to fail if any window exceeds it.

Each request has a 30-second timeout. The harness checks receipt IDs, revisions
and statuses, then counts bookings, commands, events and remaining allocations
for each scope. A `RESERVE_SOAK_VERIFIED` line includes the warmup cycles,
which are excluded from the latency samples. Use representative hardware
and traffic to establish deployment budgets.

One local 0.19.0 run with Node 24.22.3 and PostgreSQL 17.12 completed
10,500 measured requests. The table shows the highest p95 and p99 across
the four windows for each action. Both scopes had zero allocations left
after 3,630 cycles including warmup. These figures reflect a shared test
machine and exclude external network and authentication costs.

| Layout | Action | Requests | Highest p95 (ms) | Highest p99 (ms) |
| --- | --- | ---: | ---: | ---: |
| Embedded | Create | 1,963 | 103.4 | 172.5 |
| Embedded | Reschedule | 1,963 | 113.7 | 150.5 |
| Embedded | Cancel | 1,963 | 116.8 | 140.6 |
| Indexed | Create | 1,537 | 119.3 | 146.7 |
| Indexed | Reschedule | 1,537 | 157.6 | 196.7 |
| Indexed | Cancel | 1,537 | 147.0 | 168.0 |

## Catalog statements per command

Use a fresh disposable PostgreSQL database named `reserve_contract` on
`127.0.0.1`. Set `RESERVE_TEST_PG` to its connection URL. The benchmark installs
the native tables and pushes the Payload schema. Run `npm run benchmark:catalog`
from `packages/`. Set `RESERVE_CHECK_CATALOG_SQL=1` to assert the RC4 counts.

The fixture books one staff member and a mandatory shared pool, replays the
same command, moves the booking to noon and cancels it. It counts calls to
the PostgreSQL client referencing catalog tables, including row locks.
Each cell shows the counts in 0.17.0, 0.18.0 and 1.2.0-rc.4, in order.

| Adapter | Create | Replay | Move | Cancel |
| --- | ---: | ---: | ---: | ---: |
| Native PostgreSQL | 5 → 3 → 2 | 0 → 0 → 0 | 5 → 3 → 2 | 1 → 1 → 1 |
| Payload, embedded | 7 → 3 → 3 | 0 → 0 → 0 | 7 → 3 → 3 | 2 → 1 → 1 |
| Payload, indexed | 7 → 3 → 3 | 0 → 0 → 0 | 7 → 3 → 3 | 2 → 1 → 1 |

These runs used PostgreSQL 17.12 and Node 24.22.3. To reproduce the baseline,
copy [the benchmark](./contract/catalog-benchmark.ts) into a built 0.17.0
workspace and run `node contract/catalog-benchmark.ts` without the assertion
flag. A new plan write needs one lookup to determine the initial lock set
plus one locking statement in native PostgreSQL or two in Payload. These counts exclude receipt, occupancy, quota and
event queries. They do not measure end-to-end latency.

## Shared pool planning on PostgreSQL

Use a fresh disposable PostgreSQL database on 127.0.0.1 named
`reserve_contract`. Set `RESERVE_TEST_PG` to its connection URL. The
benchmark pushes the Payload schema, installs the native schema and leaves
test data behind. Run it from `packages/` and discard the database afterwards.

```sh
npm run benchmark:planning:postgres
# Optionally compare another built engine on exactly the same rows.
npm run benchmark:planning:postgres -- /absolute/path/to/engine/dist/index.js
```

The [TypeScript benchmark](./contract/planning-postgres.ts) shares its
[fixture](./contract/planning-fixture.ts) with the in-memory benchmark.
The engine reads 2,000 confirmed ten-minute pool allocations across a
30-day range. Each of the 100 returned plans has two parallel visits using
distinct staff and the same three-unit pool. Four warmups precede 40
measured calls per build per adapter. The build order reverses each round.
The comparison checks all ordered offers, planner counters and exactly one
reader call each for services, resources and busy. The reported busy time
includes adapter work, row transfer and decoding. The total excludes HTTP,
catalog setup, import and result comparison.

Node 24.22.3 and Payload 4.0.0-beta.14 ran on the same local
machine. Baseline engine `92b488c` and current engine `53c060e` shared the
same adapters. All times are milliseconds.

| PostgreSQL / adapter | Baseline p50 | Current p50 | Baseline p95 | Current p95 | Current busy p50 | Current busy p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 16.16 native | 42.02 | 6.73 | 44.01 | 8.17 | 2.09 | 3.00 |
| 16.16 Payload indexed | 97.91 | 35.18 | 103.57 | 40.88 | 29.05 | 32.41 |
| 16.16 Payload embedded | 106.47 | 41.32 | 108.88 | 46.93 | 35.12 | 38.59 |
| 17.12 native | 39.30 | 6.00 | 40.14 | 6.61 | 1.93 | 2.02 |
| 17.12 Payload indexed | 97.71 | 34.75 | 103.54 | 44.09 | 29.21 | 36.24 |
| 17.12 Payload embedded | 101.10 | 38.28 | 103.77 | 41.60 | 32.39 | 35.41 |

Every call generated 232 candidates, tried 200 combinations, evaluated
100 complete plans and spent 1,280 work units. All stopped at the limit.
The dense fixture makes every allocation relevant. For filtering across
many unrelated resources, use the separate layout benchmark. These are
sequential samples from one run per PostgreSQL version. Do not extrapolate to concurrent throughput
or use the small p95 difference to choose between Payload layouts.

### Payload occupancy projections

To compare adapters while keeping the engine fixed, supply a baseline
Payload package entry with its relative modules and peer dependencies
available. Use a fresh database as above.

```sh
npm run benchmark:planning:postgres -- --payload /absolute/path/to/payload/index.js
```

With the same 2,000-row fixture, Node 24.22.3, Payload 4.0.0-beta.14 and
PostgreSQL 17.12, each pair alternated between the adapter at `59ccfd0`
and a narrower Local API select. Times below are milliseconds for the
same run. The earlier engine comparison used a separate database and run.

| Layout | Busy p50 before / after | Plan p50 before / after | Plan p95 before / after |
| --- | ---: | ---: | ---: |
| Indexed | 37.15 / 24.38 | 42.64 / 30.05 | 50.64 / 31.21 |
| Embedded | 41.94 / 24.70 | 47.58 / 30.50 | 52.36 / 32.96 |

Both readers returned the expected row count and produced the same ordered
offers and work counters. This comparison covers the default collections.
Custom read hooks can require the complete documents.

The separate `npm run benchmark:layouts` HTTP test passed all 640 measured
requests. With eight relevant visits among 192, p50 was 5.72 ms indexed
and 14.30 ms embedded. With no overlaps it was 5.49 and 5.85 ms respectively.
These HTTP timings cover only the changed build.

### Payload busy read breakdown

Run `npm run benchmark:planning:postgres -- --profile` against a fresh
disposable database as above. This mode exercises both Payload layouts
without a baseline module or native schema. The [probe](./contract/planning-reads.ts)
reuses the planner's actual busy arguments. It requires a dedicated process,
an idle pool and the current node-postgres array-mode SELECT. It temporarily
wraps the Local API, database adapter and pool, restores them before SQL
replay and verifies all occupancy rows against an uninstrumented read.

Node 24.22.3 and Payload 4.0.0-beta.14, one local run per server (16.16 and
17.12), 2,000 rows, four warmups and 40 measured calls per layout. Times
are milliseconds. Each layer excludes its nested call except the pool,
which includes the complete client query. Subtraction happens per sample.
The independently reported medians need not sum to the total.

| PG / layout | Busy p50 | Busy p95 | Pool p50 | DB outside pool p50 | Local API outside DB p50 | Reserve outside Local API p50 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 16 indexed | 25.596 | 28.137 | 3.074 | 10.662 | 11.625 | 0.321 |
| 16 embedded | 26.277 | 29.291 | 6.027 | 9.187 | 10.629 | 0.336 |
| 17 indexed | 24.506 | 26.792 | 2.780 | 10.212 | 11.049 | 0.260 |
| 17 embedded | 24.214 | 26.258 | 4.888 | 8.622 | 10.347 | 0.240 |

The second pass replays the captured SELECT and parameters in a read-only
transaction. Server times come from separate EXPLAIN ANALYZE runs with
node timing disabled. PostgreSQL 17 additionally measures execution with
SERIALIZE TEXT. The text fetch uses identity type parsers. The probe then
applies the original field parsers in memory and checks every decoded row
against normal driver output. Field parsing includes array mapping and JSON
decoding where applicable.

| PG / layout | Plan | Execute | Execute with output | Text fetch | First chunk | Receive span | Parse fields |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 16 indexed | 0.035 | 0.829 | — | 2.262 | 1.076 | 0.967 | 0.189 |
| 16 embedded | 0.088 | 0.833 | — | 4.315 | 1.105 | 3.114 | 1.677 |
| 17 indexed | 0.030 | 0.676 | 1.046 | 2.087 | 0.918 | 0.958 | 0.188 |
| 17 embedded | 0.043 | 0.886 | 3.194 | 4.205 | 1.049 | 3.113 | 1.615 |

All replay columns are medians. Text fetch includes SQL, transport, protocol
processing, UTF-8 conversion and row construction. First chunk measures time
from query submission to the first socket data event. Receive span measures
the interval from first to last data event. Server output, transfer and client
processing overlap, so the span cannot isolate network latency. Do not add
these figures to the pool time.

Both servers returned 163,998 bytes indexed and 674,974 embedded including
PostgreSQL framing (93,783 and 644,890 bytes of field text). Each run
produced the same 100 ordered offers and work counters across layouts.
These dense fixtures do not predict the relative cost of selective queries.

### Indexed allocation expiry

Run the [layout benchmark](./contract/layout-benchmark.ts) from the repository
root with built packages and a fresh disposable PostgreSQL database as above.
Omit the baseline path for a single build. The comparison must load both
adapters against the same Payload installation.

```sh
baseline=$(mktemp -d)
git archive 6efb009:packages/payload | tar -xf - -C "$baseline"
ln -s "$PWD/packages/node_modules" "$baseline/node_modules"
node packages/contract/layout-benchmark.ts --expiry "$baseline/index.js"
```

Each of 48 resources has three pending visits that expire at 09:00, 10:00
and 11:00 UTC and one confirmed noon visit. The full-day window stays fixed.
Reads at 08:00, 10:00 and 11:00 check every active resource and start time.
The probe counts documents returned by Payload before Reserve maps them.
It reverses adapter order each round and discards four warmups before
40 samples per case. These direct reads exclude HTTP and planning.

Indexed results for 48 resources on Node 24.22.3 and Payload 4.0.0-beta.14.
Each pair shows baseline / current. Times are medians in milliseconds.

| Expired | Documents | PostgreSQL 16.16 | PostgreSQL 17.12 |
| ---: | ---: | ---: | ---: |
| 0% | 192 / 192 | 2.962 / 3.049 | 3.003 / 3.005 |
| 50% | 192 / 96 | 2.851 / 1.921 | 2.830 / 1.869 |
| 75% | 192 / 48 | 2.809 / 1.334 | 2.832 / 1.319 |

The extra predicate has a small cost when all rows are active. With only
two resources requested, resource filtering already reduced the input to
eight rows. At 75% expiry the new query returned two documents and saved
0.010 ms on PG16 and 0.030 ms on PG17. Embedded still returned all 192
overlapping claims in every case. The separate default HTTP run on PG17
verified all 640 measured searches across both layouts and both days.

## Planning and search in memory

Run `npm run benchmark:planning` from `packages/`. The fixture uses 30 days of identical
09:00–17:00 shifts and a shared pool. The original cases have no bookings.
The added busy-pool case uses the same allocations as the database benchmark. Search considers 100 staff.
Planning selects five offers with two sequential one-hour steps and 20 choices per
step. Each case warms up twice and reports the median of 11 calls.

| Scenario | 0.12.0 | 0.13.0 |
| --- | ---: | ---: |
| First available | 3.53 ms | 1.20 ms |
| First available after a cutoff on day 30 | 39.37 ms | 0.87 ms |
| Daily summaries | 40.39 ms | 11.15 ms |
| Five two-step plans | 253.92 ms | 1.80 ms |

Both runs used the same script and Node 24.22.3 in one cloud workspace. To repeat the
baseline, use the historical JavaScript benchmark from commit `9ca3b73`
in a built 0.12.0 workspace.
This fixture favors early matches and repeated shifts. It excludes HTTP and SQL.
Sparse calendars and restrictive policies may require scanning the entire range.

### Long stays and calendar blocks

After building, run `node contract/calendar-benchmark.ts` from `packages/`.
The [benchmark](./contract/calendar-benchmark.ts) measures snapshot publication
and reads separately. It then searches a 30-day window for the first visit
after 21 days of pool occupancy. A single imported stay, 2,016 touching
15-minute claims and 2,016 external calendar blocks all release the same pool.
Each fixture checks one busy read per search, the first plan, exact decisions,
rejection of a blocked booking and successful checkout of the offer.
Snapshot capture, import and checkout are outside the search timer.

Local Node 24.22.3 medians in milliseconds over 31 searches after five warmups.
The baseline is `687417f`. Preloaded runs reuse only the returned busy rows
for this fixed query. The engine rebuilds the capacity profile on every call.

| Pool input | Baseline search | Numeric search | Baseline busy | Numeric busy |
| --- | ---: | ---: | ---: | ---: |
| One stay | 1.265 | 1.270 | 0.004 | 0.005 |
| Claims in memory | 4.081 | 3.915 | 2.160 | 2.227 |
| Preloaded claims | 1.583 | 1.414 | <0.001 | <0.001 |
| Calendar | 1.917 | 1.630 | 0.001 | <0.001 |

The last probe isolates profile construction and a batch of 2,016 one-hour
lookups (20 warmups, 101 samples). In a separate alternating comparison,
building from numeric rows took 0.292 ms with the old Date conversion and
0.154 ms with direct input. Lookups with precomputed endpoints took
0.421 and 0.261 ms respectively. These probes exclude adapter decoding.

The existing 2,000-row PostgreSQL 17.12 comparison matched all 100 ordered
plans, counters and reads for both engines on all three adapters. Median
times changed from 6.07 to 5.87 ms native, 25.84 to 25.60 ms indexed and
24.62 to 24.26 ms embedded. Native p95 rose from 8.27 to 9.08 ms in this
short run. The data does not establish a general latency improvement.
Payload busy reads alone took 19.98 and 18.52 ms respectively.

### Foundations planning comparison

Run `npm run benchmark:planning` from `packages/`. The added `fragmented`
case gives two staff members and one mandatory pool 96 shifts each in
one day. Each intersection fits one five-minute visit. The benchmark
checks the count and first start before reporting timings.

Local Node 26.14.0 results are the median of three process medians in ms.
Each process discarded two warmups and measured eleven calls per case.
The same script ran before and after the planner changes on Foundations.

| Case | Before | After |
| --- | ---: | ---: |
| First available | 0.84 | 0.88 |
| Late first available | 0.52 | 0.54 |
| Daily summaries | 8.36 | 8.44 |
| Five two-step plans | 1.10 | 1.18 |
| Sparse branch | 9.21 | 6.95 |
| Fragmented shifts | 9.17 | 5.08 |

The two largest reductions occurred with fragmented schedules and sparse
dependencies. The other medians increased by 0.02 to 0.08 ms. These short
in-memory samples cannot establish the significance of small differences
or predict end-to-end latency with storage and concurrent writers.

### Sparse dependencies

The `sparse-branch` case in `npm run benchmark:planning` requests one three-step
plan for a single day. The first two steps start together, each with a choice
of 20 staff. The last must immediately follow the first and opens only at 16:00.
The earliest plan starts at 15:00. Changing the parallel team cannot open the
last step earlier.

Using the same script and Node 24.22.3 in one cloud workspace, the median fell
from 82.82 ms in 0.13.0 to 16.94 ms in 0.14.0. This in-memory result applies to
empty dependency windows. A policy veto or a conflict between steps still
requires checking other teams.

## Comparing availability between releases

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
export RESERVE_BASELINE=/path/to/baseline/node_modules/@akariworks/reserve-payload
RESERVE_CSV=timings.csv RESERVE_MAX_P95_RATIO=1 npm run benchmark:availability
```

This runs both embedded handlers through loopback HTTP using the same SDK,
Payload instance and database. The Warsaw fixture uses four staff, one required
room, a policy and a one-hour booking on alternate days. It compares single
and four-person searches on open and busy days and 7/18-day summaries at
concurrency 1 and 8. Each case warms up 16 calls per version, alternates the
order over four rounds of 40 timed calls and checks all responses against
the baseline, including offer order. The comparison omits the new plan field for older baselines. The reported p50 and p95 use nearest rank.
Throughput excludes assertions and setup. The benchmark excludes the host
application, authentication, payment and writes.

The optional CSV path must be new. The optional ratio sets a failure threshold
for candidate/baseline p95 on the eight-client empty team day and 18-day
calendar only. Repeat on an idle machine before drawing conclusions.

## PostgreSQL concurrency benchmark

Use the same disposable database requirements as the PostgreSQL contract.
Run `npm run benchmark:postgres` on a fresh database. Each scenario warms up
with 16 requests and measures two rounds of 80, reversing scenario order.
Four concurrent loopback HTTP calls use eight staff members, 10,000 synthetic
historical claims outside the queried dates and the embedded layout. The
read requests cover two staff members. Concurrent bookings use independent
workers without a shared room, with either one common service or separate
services. Compare runs on the same host and dependency versions. The harness
excludes the public application RPC, CRM and email.

## Creating, moving and cancelling visits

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

## Waitlist entry and event writes

Run the [paired comparison](./contract/waitlist-writes.js) from the repository
root after building the packages. Set `RESERVE_TEST_PG` to an isolated local
`reserve_contract` database on `127.0.0.1`. Each command sequence leaves a
new scope in the database. Omit the argument to measure the current version
alone. Use a trusted baseline module for paired measurements.

```sh
baseline=$(mktemp -d)
git archive 4f8db0b:packages/waitlist | tar -xf - -C "$baseline"
ln -s "$PWD/packages/node_modules" "$baseline/node_modules"
node packages/contract/waitlist-writes.js "$baseline/index.js"
```

The driver alternates variant order on one connection for eight warm-ups
and 80 measured rounds. It times each complete command through commit.
Catalog setup, receipt replays and checks of all three event revisions,
statuses and offer deadlines run outside the timer.

Local Node 24.22.3 and PostgreSQL 17.12 results, baseline / current.
Calls include transaction boundaries. Times are milliseconds.

| Operation | Calls | p50 | p95 |
| --- | ---: | ---: | ---: |
| Join | 7 / 6 | 1.04 / 1.01 | 1.64 / 1.37 |
| Match | 16 / 15 | 3.14 / 3.06 | 4.09 / 4.16 |
| Accept | 18 / 17 | 3.46 / 3.36 | 4.41 / 4.55 |

Each successful transition saves one client round trip. The p95 results
were mixed. The combined statement still writes both rows and maintains
the same indexes. Attribute its SQL time to both operations when comparing
with historical outbox-only totals. This measurement cannot establish
a reduction in WAL or server CPU.

## Waitlist contention on PostgreSQL

From `packages/`, run `npm run build` then `node contract/waitlist-benchmark.js`
with `RESERVE_TEST_PG` pointing to an isolated local `reserve_contract` database.
The script leaves fixtures in unique scopes. It measures the native adapter,
without HTTP, Payload or webhook delivery.

Use the default mode to compare releases that support waitlists. In 1.6,
add `--joined` to run acceptance and replay in host PostgreSQL transactions
with a two-minute confirmation deadline. This mode also checks the deadline
on the winning receipt. Set `RESERVE_WAITLIST_ROUNDS` to a positive integer
to override the default 21 measured rounds per combination. Two warm-up
rounds per combination still run. For example, with the disposable database
URL already set, run the following command for 3,600 measured races.

```sh
RESERVE_WAITLIST_ROUNDS=600 node contract/waitlist-benchmark.js --joined
```

For a paired run, set `RESERVE_WAITLIST_BASELINE` to the path of a trusted,
built waitlist entry point. Both adapters share the pool and current schema.
Each round alternates the order for every preference and client count.
The CSV gains a leading `variant` column. Both adapters must support
host transactions when using `--joined`.

Each round submits one entry per client for a single place, then races the
same number of matching workers. All clients attempt to accept the winning
offer with different keys. Finally each client repeats the successful command.
The test checks priority, exactly one offer, one booking, one acceptance event
and identical replay receipts. The window allows either of two staff members
but both need the same shared resource. Only one start fits the window.

Local results on Node 24.22.3 and PostgreSQL 16.16 in Docker on macOS arm64.
Each row covers 21 measured rounds after two warm-ups. Cells give p50 / p95
milliseconds across individual calls, including conflicts and empty matches.
Percentiles use nearest rank. These are local observations, not service targets.

| Preference | Clients | Join | Match | Accept | Replay |
| --- | ---: | ---: | ---: | ---: | ---: |
| Exact | 1 | 1.18 / 1.51 | 3.66 / 5.33 | 3.68 / 4.74 | 0.51 / 0.72 |
| Exact | 8 | 3.23 / 4.31 | 9.60 / 15.22 | 5.59 / 8.72 | 1.99 / 3.30 |
| Exact | 16 | 5.51 / 7.33 | 17.43 / 31.61 | 8.87 / 11.76 | 3.73 / 6.93 |
| Window | 1 | 1.48 / 2.01 | 4.27 / 5.40 | 3.54 / 4.31 | 0.53 / 0.68 |
| Window | 8 | 3.40 / 4.05 | 9.51 / 14.56 | 5.65 / 6.95 | 1.99 / 3.47 |
| Window | 16 | 5.65 / 7.90 | 15.38 / 25.12 | 7.52 / 9.62 | 3.68 / 6.49 |

## Waitlist contention across Node processes

Run from `packages/` after `npm run build` on a disposable local PostgreSQL
database named `reserve_contract`. Set `RESERVE_TEST_PG` as in the previous
section. The [driver](./contract/waitlist-soak.ts) keeps all fixtures.
Use a dedicated database and check free space before a long test.

```sh
# Compare one process and two processes with the same worker connection budget.
for n in 1 2; do
  RESERVE_PROCESSES=$n RESERVE_WINDOWS=1 RESERVE_WINDOW_SECONDS=20 node contract/waitlist-soak.ts
  RESERVE_PROCESSES=$n RESERVE_WINDOWS=1 RESERVE_WINDOW_SECONDS=20 node contract/waitlist-soak.ts --diagnostic
done

# Six consecutive windows at maximum closed-loop throughput.
RESERVE_WINDOWS=6 RESERVE_WINDOW_SECONDS=20 node contract/waitlist-soak.ts --diagnostic

# Two hours of repeated bursts targeting one race start per second.
RESERVE_WINDOWS=24 RESERVE_WINDOW_SECONDS=300 RESERVE_RACE_INTERVAL_MS=1000 \
  node contract/waitlist-soak.ts --diagnostic
```

The driver splits 16 worker connections evenly across 1, 2 (default), 4, 8
or 16 processes. One additional connection provisions fixtures, reads final
state and samples PostgreSQL. One warm-up race precedes the measured windows.
The default is two 30-second windows with no delay between races.

Each race uses a fresh scope and a single exact preference. The workers share
one database and compete for one offer. The driver checks priority, a single
successful conversion, the confirmation deadline, identical replay receipts,
claim count and the waitlist event counts. Each of the four phases issues 16
calls. Workers time individual calls locally, excluding IPC. The controller
includes IPC and setup in window duration. The business clock is fixed.
This workload does not measure HTTP, flexible preferences or webhook workers.

Each line of JSON reports one window. Latency groups split successful matches
and acceptances from empty matches and stale revisions. Values are in ms
except worker RSS in bytes. Nearest-rank p50 and p99 are totals. The p95 object
contains the total and, with `--diagnostic`, the stages of that specific call.
They include pool checkout, BEGIN, advisory and row-locking statements, other
SQL and COMMIT or ROLLBACK. Application work accounts for the remaining time.
Individual stages are sums within one attempt, never sums of percentiles.
The [lock comparison](../docs/architecture/waitlist-locks-1.7.md) separates
queue head selection (`queueLock`), owner entry reads (`entryLock`) and
catalog locking (`catalogLock`). Other locking statements, including expiry
scans, retain `rowLock`. Earlier traces grouped all four under `rowLock`.
Only sum these times within the same attempt. They include query execution,
transport and scheduling. The classifier records no SQL or identifiers.
With diagnostics, `latency[label].stages[phase]` gives a separate count,
nearest-rank p50, p95, p99 and maximum in milliseconds. Each distribution
includes only calls that reached that phase. For example, a rollback does
not add a zero-duration commit. The `over500ms` count uses a strict threshold
on the total duration. Old JSONL files lack these fields.

Diagnostics sample active sessions in pg_stat_activity every 25 ms and count
observed wait events. The observer joins pending locks in pg_locks.
`maxLockAgeMs` groups the longest observed elapsed time since waitstart by
lock type. Both timestamps come from PostgreSQL. Treat the observed age
as a lower bound for a wait in the window. It cannot be assigned to the
slowest call, added to statement times or used to count distinct waits. Worker event loop delay uses a 10 ms resolution. A sample
can miss a short wait or observe the same wait repeatedly. Statement time
includes scheduling, transport and execution. Keep the aggregate benchmark for
historical comparisons. These runs differ in process topology and workload.

### Local transaction timing check

Use an isolated database for each version, with WAL timing enabled.

```sh
node --test contract/waitlist-diagnostics.test.js
RESERVE_QUEUES=4 RESERVE_WINDOWS=3 RESERVE_WINDOW_SECONDS=5 \
  node contract/waitlist-soak.ts --wal
```

On Node 24.22.3 the controlled test held the only worker connection for
30 ms, blocked an advisory statement until the observer saw a wait of at
least 25 ms, slept 30 ms inside SQL and deferred another 30 ms to COMMIT
using a session-local trigger. The PostgreSQL 17 run measured 31.5, 33.0,
31.4 and 31.4 ms respectively. The trigger validates timing boundaries.
It does not simulate a storage stall.

Three five-second windows per version used two processes, 16 connections
and four disjoint queues. The table shows extrema across those windows.
The join column is a range of per-window commit p95 values.

| PostgreSQL | Operations | Join COMMIT p95 ms | Max COMMIT ms | Slowest total ms | Max observed lock age ms | WAL bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 16.16 | 18,624 | 1.64–1.86 | 12.62 | 187.11 | 76.74 | 33,018,346 |
| 17.12 | 20,288 | 1.68–1.96 | 11.17 | 27.09 | 9.36 | 35,954,005 |

Both slowest calls were empty matches. The 187.11 ms attempt spent
108.19 ms in row-locking statements and ended in rollback. Neither
run recorded a checkpoint or a call above 500 ms. These short runs
cannot explain the [Oracle COMMIT outlier](../docs/architecture/oracle-rc1.md).
The integrity report returned zero rows for 426 scopes on 16 and 666
on 17 including warmups and additional diagnostics trials.

On 17, four separate four-second runs with diagnostics off, on, on and
off reached 1,319, 1,284, 1,378 and 1,480 operations/s. Combined rates
were 1,400 off and 1,331 on. The spread between runs warrants longer
paired trials before estimating overhead. Keep diagnostics opt-in.

### Comparing disjoint queues and competing scans

```sh
export RESERVE_WINDOW_SECONDS=10 RESERVE_WINDOWS=1
for n in 1 4 16 16 4 1; do
  RESERVE_QUEUES=$n node contract/waitlist-soak.ts --diagnostic
done
node contract/waitlist-soak.ts --diagnostic --poll
```

With RESERVE_QUEUES set, the driver uses a 16-person catalog without a
mandatory shared room. Each queue has its own staff member. The same 16
clients split evenly across the queues. Each queue must produce one offer
for its highest priority owner, one accepted booking and identical replays.
With 16 queues all clients succeed. There are no empty matches or stale
revisions, and each race performs more durable writes than with one queue.

Without RESERVE_QUEUES the original shared room fixture remains in use.
The optional `--poll` mode replaces 16 direct matches with 16 competing
scans of one queue. The match timing then covers the entire poll including
expiry, page discovery and any offer attempt. Checkout and SQL stage totals
span all transactions within that call. An empty scan may indicate that
another worker already holds the head lock. Never use an empty scan as a
global signal that the queue is empty.

### PostgreSQL WAL and checkpoint diagnostics

Use a dedicated PostgreSQL 16 through 19 instance with `track_wal_io_timing=on`.
Keep `fsync` and `synchronous_commit` enabled. The optional `--wal` flag includes
`--diagnostic` and reads cluster counters without resetting them. Set
`RESERVE_TEST_PG` to the disposable local database described above.

```sh
RESERVE_QUEUES=16 RESERVE_WINDOWS=8 RESERVE_WINDOW_SECONDS=10 \
  node contract/waitlist-soak.ts --wal
```

For a checkpoint comparison, use separate fresh instances with the same
settings except for `checkpoint_timeout`. The local experiment used 30 seconds
and the 5-minute default. Both had `track_io_timing=on` and pg_stat_statements
loaded for a separate, cumulative SQL review. The driver requires no extension.

Each window includes server settings and differences in pg_stat_wal and
checkpoint counters. The [collector](./contract/waitlist-diagnostics.ts)
reads pg_stat_bgwriter on 16 and pg_stat_checkpointer from 17 onward.
On 18 and 19 it sums writes, fsyncs and their times across all WAL rows
in pg_stat_io and checks the I/O reset timestamp separately. On 16 and
17 these counters come from pg_stat_wal. The four
checkpoint counters and written buffer count use the same output names
across versions. Only 16 reports `buffers_backend` here. A reset during a
window or a decreasing counter rejects that window. WAL bytes include setup writes within the window
and other cluster activity. Statistics can lag. Checkpoint write and sync
times may be reported in a different window from the start of a checkpoint.
Do not interpret the write time as a pause experienced by each request.

The driver separates write statements (INSERT, UPDATE, DELETE and the native
claim-saving CTE) from other SQL for diagnostic runs. Earlier results include
those writes in otherSql. The write and commit durations at p95 belong to the
call whose **total** is at that percentile. The driver never emits SQL text,
bound parameters or customer data.

Use a separate disposable PostgreSQL instance for the Payload contract
suite. Its safety check requires the database name `reserve_contract`,
and schema synchronization can try to drop views owned by
`pg_stat_statements` when the extension is installed in `public`.

### Align Linux counters with diagnostic windows

The [TypeScript driver](./contract/waitlist-soak.ts) includes `startedAt`
(Unix milliseconds) in diagnostic output. It still measures elapsed time
with the monotonic clock. For an optional offline comparison, sample the
PostgreSQL container's cgroup v2 counters and one whole block device.
Use synchronized client and server clocks. Check the PostgreSQL data mount
with `df` first. The example uses `vda` and assumes its major and minor
numbers also appear in `io.stat`. Adjust the device and sample count for
the host. Run from `packages/` with the disposable database described above
and `db` set to the name of its running container.

```sh
docker exec "$db" sh -c '
  for i in $(seq 1 133); do
    echo SAMPLE $(date +%s)
    cat /sys/fs/cgroup/cpu.stat /sys/fs/cgroup/io.stat
    grep " vda " /proc/diskstats
    sleep 1
  done' > os.log &
monitor=$!
RESERVE_QUEUES=8 RESERVE_PROCESSES=2 RESERVE_WINDOWS=24 RESERVE_WINDOW_SECONDS=5 \
  node contract/waitlist-soak.ts --wal > windows.jsonl
wait "$monitor"
node contract/waitlist-host.ts os.log windows.jsonl > enriched.jsonl
```

Check the workload exit status and [integrity report](./contract/waitlist-integrity.sql)
independently. The [offline reader](./contract/waitlist-host.ts) assigns
second-resolution timestamps to their midpoints and uses the nearest samples
within one second of each window boundary. Keep windows several seconds long.
Missing coverage, counter resets and gaps over two seconds reject the trace.

`host.cpuCores` is cgroup CPU time divided by sampled wall time.
`throttledUs` counts quota throttling and `writeBytes` counts cgroup writes
to the selected device. The sampler also runs in this cgroup. The disk
counters include all activity on the device, including other containers.
Divide total write and flush milliseconds by the corresponding completed
operations for mean device times. These aggregates cannot identify a
physical disk stall or explain a single COMMIT. See the [paired local
run](../docs/architecture/waitlist-io-1.7.md) for results.

### Two-hour contention and integrity check

Use an empty, isolated PostgreSQL 16 database with the settings above. The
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

Each window reports matched commits in `commits.n` and unmatched commits
in `commits.missing`. Rollbacks are excluded. The observer skips reused
backends and sessions whose last visible statement is no longer an idle
COMMIT. Backend IDs stay internal. Each of `maxClient`, `maxServer` and
`maxOutside` describes a single matched commit, with a client start time
in Unix milliseconds and three durations in milliseconds.

- `clientMs` spans the driver's query call through promise settlement.
- `serverMs` uses the server's own `state_change - query_start`. It includes
  deferred work and waits. It does not isolate a disk flush.
- `outsideMs` is the signed difference for that call. It can include network
  and scheduling delays, protocol overhead and clock measurement error.

The two durations use separate clocks. Do not subtract independent
percentiles or assign cluster-wide WAL counters to an individual call.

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

Both diagnostic drivers retain every call over 500 ms in `slow`. The
owner driver with commit timing also keeps both sides of each slow race
in `slowRaces` and the longest pair per window in `longestRace`. These
overlap. Count individual calls using `slow` only. Each timing contains
a Unix start in milliseconds and spans with monotonic offsets and durations.
No SQL, parameter values, booking data or backend IDs are written to these
traces. For a matched COMMIT, `timing.commit.outsideMs` is the client
minus server duration. In contrast, `timing.outsideMs` covers gaps outside
the union of checkout and query spans across the whole attempt. It can
include application work, garbage collection and scheduling delays.

`ownerLock`, `commandLock` and `dayGate` distinguish owner keys, command
keys and the combined resource-day catalog statement. Other advisory calls
remain under `advisory`. Durations include round trips and execution.
Compare both attempts on the same timeline before interpreting a lock wait.
Window-level lock age samples, WAL counters and event loop maxima cannot
identify the cause of an individual delay on their own.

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
