# Payload contention pilot

Compare the compiled adapter with npm 2.0.0-rc.5 on an isolated Linux Docker host.
The engine, contracts, waitlist, Payload 4.0.0-beta.15, pg and schema are held
constant. This is an optional release experiment. It does not run in the default
suite and does not change any package defaults.

## Prepare a directory

From `packages/` in a checkout with the workspace dependencies installed, build
the packages, then stage the pilot outside the checkout. Skip this step if
you already have a prepared directory with `SHA256SUMS`.

```sh
npm run build
node experiments/payload-contention/prepare.mjs /tmp/reserve-pilot
```

Copy just the prepared directory to a test machine. No deploy credentials,
database URL, OCI CLI, host Node install or source checkout are needed there.
`COMMIT` identifies the base revision. A `+local` suffix marks a modified
adapter. Preserve `SHA256SUMS` to identify the exact tested files.

## Run

Use Linux with a local Docker Engine, Bash, GNU tar and coreutils. Docker
pulls pinned multi-architecture images for Node 26.13.1 and PostgreSQL.
An install-only container reads the two npm manifests and fetches the
locked public dependencies with lifecycle scripts disabled. For a trusted
registry proxy, `PILOT_NPM_CA` can point to its public CA certificate.

```sh
cd /tmp/reserve-pilot
bash pilot.sh smoke 2 19 quick
bash pilot.sh full 2 19 measured
bash pilot.sh full compare 19 pools
(cd measured && sha256sum -c SHA256SUMS)
```

Use a new output directory for each run. The first argument accepts `smoke`
(one pass), `full` (32 adapter rounds or 24 pool rounds) or 2–128 measured
rounds. The second sets the pool per process to 1, 2, 4 or 8, or selects
`compare` for the pool experiment. The third selects PostgreSQL 16
or 19. Without a fourth argument the script creates a unique output directory.
Use the same options on each host and run one pilot at a time. Avoid running
this on a machine serving live customers.

The runner creates a new database without published ports, then shares its
isolated network namespace with the test process. No production data is
read. Only the coordinator synchronizes the schema. On exit the script
removes its own containers and volumes. The base images stay in Docker.
A failure before the final checksum list leaves an incomplete run. The fast
instrumentation checks run in the developer checkout with
`node --test experiments/payload-contention/measure.test.mjs` from `packages/`.

## Workload

The fixed-pool profile runs both adapters in adjacent batches on the same tables with
fresh scopes. The order alternates and the scenario order rotates. Multi-round
runs discard the first round as warmup. Four independent Node workers each
warm their own pool. The coordinator uses a separate pool for setup and
verification. Timed work starts with dispatch and ends on the last response.
The driver calls the Local API directly without an HTTP server.

One shift spans 09:00–17:00 UTC. A 25-minute visit and a five-minute cleanup
occupy one employee and one room. Capacity is one. The start grid is five
minutes. The business clock is fixed.

| Case | Expected state per batch |
| --- | --- |
| same | 16 competing bookings at one start, one success |
| day | 16 adjacent half-hour blocks for one employee, all accepted |
| parallel | 16 independent employees and rooms, all accepted |
| room | 16 employees sharing one room, one success |
| buffer | Eight pairs overlap only in cleanup, eight successes |
| retry | 16 identical requests, one receipt and one effect |
| race | Eight bookings and eight matches at one start, one booking or one hold |
| desk | Four independent bookings without background work |
| hot | 16 matches for one employee at one start, one offer and four unrelated bookings |
| spread | 16 disjoint starts for one employee, 16 offers and four unrelated bookings |

The waitlist sees one blocked room through `readLocalOccupancy` on its live
Payload request. Each entry also has a different eligible room. A successful
match rechecks occupancy under the resource lock. In a race, a lost slot
between the search and write can return null after rollback (`lost`). A
clean miss returns null after commit (`empty`).

In `hot` and `spread` the front desk submits one booking per worker after
the background burst. `direct` sends all matches at once. `process` permits
one active match on each of the four workers. `scope` routes all matches
to a single worker, one at a time. This routing is a host policy. The
in-process dispatcher does not coordinate across machines.

After each batch the pilot checks owners, bookings, holds, waitlist state,
event and receipt IDs, exact resource intervals and absence of overlaps.
It replays a successful booking and match, when present, through the other
adapter and checks that the records are unchanged.

Each run also forces both outcomes of a booking versus a match outside the
timed workload. The competitors either share just the employee at one
start, or share only the room during the cleanup buffer. The leader pauses
with the shared resource locked. A separate
session checks the other writer is blocked by that exact backend in
`pg_locks` and `pg_blocking_pids()` before releasing the leader. Each
adapter takes each role. These eight checks require a single booking or hold,
a matching event and receipt, two allocations, the expected waitlist state
and a successful replay. The results are in `end.controls`. They do not
count toward the measured totals.

## Pool comparison

The `compare` profile times the candidate adapter only. It interleaves
direct dispatch with 1, 2, 4 and 8 connections per worker for `same`,
`day`, `parallel`, `hot` and `spread`. The two background cases also
run the two admission limits with 2 connections per worker. The front desk
control uses 2. Each block rotates its variants and reverses the order on
alternate rounds. The full 24 rounds balance every position in each block.

Each worker holds four separate warm pools, so the database has 60 worker
sessions and a separate coordinator pool. Only one pool per worker is
active during a batch. This avoids timing reconnections and keeps idle
session overhead constant. Use the fixed-pool profile to confirm a choice
with just that number of sessions.

## Interpret the results

Read `report.html` offline. `summary.csv` contains one row per scenario,
adapter and operation group. `summary.json` includes the database settings,
counter deltas and warmup totals. `samples.jsonl` contains client samples.
`data.jsonl` adds recorded lock waits. It contains synthetic IDs and backend
process numbers. Raw PostgreSQL logs stay in the disposable containers.

- All times use milliseconds. The tables use nearest-rank percentiles. Do
  not add per-stage percentiles. A smoke run only checks the test path.
- `total` includes the application queue. `active` starts at admission.
  `pool` covers the call to `pool.connect()`. `untilRelease` measures the
  interval until the previous user of that particular client returned it,
  or zero for an already released client. `dispatch` is the remaining time
  to checkout. The result can include event-loop delays. `lease` spans
  checkout through the release event. `saturated` counts callers seeing
  the pool at capacity after accounting for queued borrowers. `reclaimed`
  counts those who actually waited for the assigned client to be released.
  `disagreed` counts mismatches between the two indicators.
- Driver timings include transport and scheduling. `covered` uses the union
  of SQL spans. `outside` is the remainder of active time after checkout
  and SQL. `commit` and `rollback` are conditional on executing that phase.
- `server` sums completed PostgreSQL lock waits per operation. The pilot
  logs waits past the 10 ms deadlock check and calibrates the log with a
  controlled blocker. A zero is no recorded wait. Short waits can be
  missing. A statement may wait on multiple locks. Logging and the lower
  deadlock timeout are test settings.
- `sql` counts driver calls for the group per batch. `first` is time to
  the first offer in batches with an offer. `batch` includes every worker
  and all front desk responses. `cpuMs` sums process CPU during the timed
  worker calls. WAL counters include preparation, warmup and verification.
  Their publication can lag. Keep durability on when comparing hosts.

To regenerate summaries, copy `data.jsonl` into an empty working directory
and run `node /path/to/your/bundle/bin/report.mjs` there with Node 26.
Use the same bundle when comparing runs. Results are specific to these
fixtures, the Docker host and the tested adapter versions.
