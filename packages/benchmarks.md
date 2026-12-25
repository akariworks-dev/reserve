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
| How much time does planning take in memory? | `npm run benchmark:planning` |
| How does PostgreSQL affect shared pool planning? | `npm run benchmark:planning:postgres` |
| What does a recurring booking cost? | `npm run benchmark:series` |
| How long do writes take? | `npm run benchmark:writes` |
| How does sustained HTTP traffic affect workers? | `npm run benchmark:soak` |
| What does observation add? | `node contract/observer-benchmark.ts` |

## Capacity profiles

Run `npm run benchmark:capacity` to build a single resource profile from 10,000 bookings
and query 2,000 windows. Cases cover touching bookings, 3,000 overlapping bookings,
short windows and varying guest counts. The benchmark reports median build and read times
over seven runs after two warm-ups. It estimates retained heap and ArrayBuffer memory per profile across 64
live profiles after eight reads each and forced garbage collection. Small deltas can be noisy.
The varying-guest case exercises the segment tree. A reused profile needs at least
4,096 changes and a window covering at least 32 complete blocks to promote its index.
These measurements exclude storage, locking and peak memory during construction.

## Dense planning

`npm run benchmark:planning` includes the first available visit across 100 staff on a one-minute grid in UTC and Europe/Warsaw. It checks the preferred staff member and reports candidate counts alongside median latency. The planner retains one head per open iterator and looks ahead across local dates for non-UTC zones.

The server-window case checks that a zero-gap offering limits a looser client query
to two joined candidates per accepted two-step plan. The deep-parallel case
requests 100 plans with eight simultaneous steps and a choice of 100 staff
at the penultimate step. It checks preference order and the transition to
the next start after 93 valid assignments.

## Search eligibility

Run `npm run benchmark:search` with the memory adapter. The workload requests daily
summaries for 90 UTC days with 100 staff, a required pool and a one-minute grid.
It places eligible staff last and checks every summary. Compare candidates and evaluations
for 100, one and zero eligible staff. The median uses five runs after one warm-up.
A second workload checks seven days with 100 staff and a mandatory pool blocked
for one or eight hours per day. Both cases must visit each grid point only once.
These UTC workloads use a 180-byte bit mask per day for settled starts. The
search contract tests compare distinct offers with summaries across a repeated
hour and on both sides of the five-minute grid threshold.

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
