# Waitlist lock timing and webhook recovery

## Local contention

The [earlier checkpoint runs](./waitlist-io-1.7.md) grouped all row-locking
statements together. With separate timings, queue head selection was the
most expensive locking statement for empty direct matches. Stale acceptances
spent most of their time reading one owner entry for update. They failed
the revision check before acquiring catalog locks.

| Eight queues, two clients per queue | Total p95 (ms) | Queue head | Owner entry | Catalog |
| --- | ---: | ---: | ---: | ---: |
| Offer | 15.80 | 2.21 | — | 1.94 |
| Empty match | 19.64 | 12.81 | — | 1.87 |
| Accepted | 15.65 | — | 1.88 | 1.93 |
| Stale revision | 15.98 | — | 13.10 | — |

With all 16 clients on one queue, the empty direct match rose to 44.48 ms
and queue selection to 38.00 ms. Empty poll calls measured 14.81 ms and
queue selection 3.06 ms. Only 63 of 3,810 empty polls acquired catalog
locks, compared with all 2,310 empty direct matches. Poll also runs expiry
and pagination queries. It can defer a busy queue and leave capacity for
a later pass. Keep direct matches waiting so concurrent calls can fill
additional places. Keep the revision check under lock for acceptance.

Each number is the median of four window percentiles for one
outcome or phase. Percentiles cannot be added. Times include scheduling,
network and SQL execution. The [CSV](./waitlist-locks-1.7.csv) repeats window
race counts and outcome totals for each locking phase. It omits outcomes
without locking statements. The short sequential trials give no reliable
estimate of instrumentation overhead.

## Reproduction

On 2026-12-20 the runs used one isolated PostgreSQL 17 Alpine database,
Node 24.22.3 and runtime at `0619fcd`. Run the [contention driver](../../packages/benchmarks.md)
from packages with RESERVE_TEST_PG set. Use the original driver at that
commit for base and the typed workers for subsequent trials. Use two
processes, four three-second windows, no pacing and one warmup per trial.

| Profile in execution order | RESERVE_QUEUES | Arguments | Measured races |
| --- | ---: | --- | ---: |
| base | 8 | `--diagnostic` | 239 |
| split | 8 | `--diagnostic` | 242 |
| poll | 1 | `--diagnostic --poll` | 254 |
| one | 1 | `--diagnostic` | 154 |

The integrity query after the first two trials returned zero discrepancies
for 483 scopes including warmups. All four trials checked priority, one
winner per queue, replay identity, claim counts and event counts per race.

## Webhook failure boundaries

The [PostgreSQL contracts](../../packages/contract/waitlist.test.js) run two
waitlist instances with separate pools, a controlled clock and simulated
HTTP responses. One test interrupts the acknowledgment after its UPDATE
and before COMMIT. The second worker cannot send either revision at 89,999 ms.
At 90,000 ms it sends the same event ID again, then its successor. Receivers
must deduplicate by event ID even if the first HTTP response was successful.

Another test pauses both sends across a lease takeover. A late success
reports a lost lease. A third drain cannot send the successor while the
replacement owns the event. Once the replacement records a permanent HTTP
410 failure, the successor can proceed. These checks cover the native
PostgreSQL waitlist outbox only.
