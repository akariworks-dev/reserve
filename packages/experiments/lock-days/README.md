# PostgreSQL resource and UTC day lock trial

Reserve 2.0 keeps exclusive row locks by default. The native adapter
now offers the standalone variant through `locking: 'resource-day'`.
The unrestricted variant remains a deadlock reproduction only.
The original comparison below used an in-memory loader on Node 26.14.0.
The typed implementation requires no new schema or dependency.

## Protocol

The baseline locks resource catalog rows in reference order FOR UPDATE,
then service rows FOR SHARE. The trial uses FOR SHARE for both kinds on
eligible creates and holds. Existing exclusive writers still conflict.
A materialized CTE acquires transaction advisory locks for sorted unique
(scope, resource, UTC day) keys. Its count dependencies ensure all resource
and service locks precede day locks. Keep the next occupancy read in its
own READ COMMITTED statement so that it sees a commit after waiting.

Use every buffered interval [low, high), including required pools. Compute
the last bucket from high minus one millisecond. UTC defines the keys even
when requests use different business timezones. Same-day non-overlapping
visits can still wait. The 64-key limit is a trial fallback to exclusive
rows, not a product limit. The current locked plan fingerprint protects
against changes to preliminary resource IDs or buffers.

Preserve command locks, owner quotas and delivery ordering. Auto-assignment
can rank a full local day of work across all candidates. Keep its exclusive
locks. Changes, cancellations, catalog edits and operations without a plan
also retain exclusive resource locks. The standalone variant excludes
joined calls, including native series and waitlist checkouts.

## Why the unrestricted variant fails

1. A creates a booking and keeps its host transaction open. It holds a
   shared resource lock and an exclusive advisory day lock.
2. B takes a compatible shared resource lock and waits on A's day lock.
3. A cancels the new booking. Its resource lock upgrade waits on B.
4. PostgreSQL aborts a deadlock victim with 40P01 on both 16 and 19.

The row baseline and the restricted variant serialize B before it can
hold a conflicting share. The test deliberately expects the deadlock only
in the unrestricted variant. This addresses one cycle. Arbitrary host
sequences still need consistent ordering and whole-transaction recovery.

## Checks and measurements

Each server passed all 20 test runner checks per mode. The controlled
races inspect pg_locks or require a second commit before the first checkout
ends. They cover commit and rollback, holds, quota, replay, weighted units,
pooled resources, calendar edits, cross-midnight buffers and lock upgrades.
The joined races exercise day locking in the unrestricted mode. Separate
standalone cases hold the first actual checkout immediately before COMMIT.
The restricted hook also passed 127 PostgreSQL contract checks per server.

Median milliseconds for 128 bookings, eight concurrent requests per wave.
Each workload uses the same 16 days and eight distinct appointments per day.
Spread submits eight different days per wave. Packed submits one day per wave.

| Server | Workload | Row | Standalone days |
| --- | --- | ---: | ---: |
| 16 | Spread | 274.2 | 113.4 |
| 16 | Packed | 237.6 | 228.9 |
| 19 | Spread | 247.7 | 119.8 |
| 19 | Packed | 243.8 | 249.6 |

Both variants issued ten driver queries per booking including BEGIN and
COMMIT. Each run checked durable counts and absence of overlapping allocations.
Four fresh processes per variant per server, 32 warmup bookings each. The
database was reused with unique scopes. Spread always ran first. Packed
ranges overlap on both servers. These results describe short local runs
with one busy resource. They cannot establish sustained throughput,
tail latency, or the costs of shared-row MultiXacts and WAL under load.

## Reproduce

From packages/ after npm run build, set RESERVE_TEST_PG to an isolated
local reserve_contract database. Use a fresh database for each server.
The scripts retain their test scopes until the disposable database is removed.

```sh
for mode in row days standalone; do
  node experiments/lock-days/check.mjs "$mode" || exit 1
done
npm run test:postgres
for mode in row standalone standalone row standalone row row standalone; do
  node experiments/lock-days/load.mjs "$mode" || exit 1
done > ../notes/day-samples.jsonl
node experiments/lock-days/report.mjs ../notes/day-samples.jsonl
```

The row and standalone runs now use the native adapter directly. Only
`check.mjs days` installs the in-memory loader for the rejected protocol.
The PostgreSQL contract suite covers mixed modes in both directions and
midnight buffer boundaries. Measure sustained contention, pool usage,
WAL and MultiXact costs before revisiting the default.
