# Booking outbox under uneven receiver latency

Run from packages after installing dependencies. Use a disposable database
on 127.0.0.1 named reserve_contract. Each run installs the native schema
and leaves synthetic scopes for inspection.

```sh
npm run build
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract node experiments/outbox/check.mjs
```

Four workers in one Node 26.14.0 process each use one connection. In each
fresh scope 16 bookings are created and cancelled before polling. Eight
consumers receive 32 revisions each. One takes 25 ms per send, the rest
return immediately. Poll limit is 16. The engine clock stays fixed during
timing, so no leases expire. Each stream must deliver revisions 1 and 2
in order. All 256 acknowledgments must succeed.

- Shared workers all poll all eight consumers.
- Split workers poll two each. One fast destination shares the slow worker.
- Hybrid assigns two workers to the slow consumer alone. The others cover
  disjoint groups of four and three fast consumers.

Medians of three runs per layout, rotating the starting layout each round.
Drain includes final empty polls. Fast p95 measures time from drain start to
handler entry across the 224 fast deliveries, before acknowledgment.
Skipped counts include stale candidates across all workers.

| PostgreSQL | Layout | Drain ms | Fast p95 ms | Skipped |
| --- | --- | ---: | ---: | ---: |
| 16.16 | Shared | 708 | 652 | 527 |
| 16.16 | Split | 1085 | 706 | 0 |
| 16.16 | Hybrid | 485 | 385 | 30 |
| 19.0 | Shared | 674 | 620 | 526 |
| 19.0 | Split | 1081 | 701 | 0 |
| 19.0 | Hybrid | 486 | 429 | 30 |

Zero skips coincided with the longest drain. A known slow destination
benefited from dedicated concurrency across independent bookings. Check
receiver rate limits and measure the actual mix before allocating workers.
This small fixed backlog does not establish steady-state capacity, fairness
under continuous writes or a universal worker count.

## Loss of coverage and retention

A separate one-booking probe omits one subscription. After seven consumers
finish and report an empty poll, the missing stream has one due head aged
500 simulated ms and one blocked successor. Both events are still required.
The 14 acknowledgments occupy 2,128 bytes in key and body columns on both
servers, excluding scope, row overhead and indexes. Keep markers through
the replay window. See [retention rules](../../integration.md#delivery-retention-and-native-index-maintenance)
and the [larger benchmark](../../benchmarks.md#retained-data-after-drain).

A handler records the first side effect and stalls. The host explicitly
starts another worker covering the missing name. At 99 simulated ms it
cannot claim the job. At the 100 ms lease boundary it can retry and then
deliver the successor on a separate poll. Three attempts yield two effects
with receiver deduplication by deliveryId. The original acknowledgment
fails with delivery_lease_lost. Manual dispatch of both retained events
adds no attempts. This models a stalled handler and late completion.
No process is killed and there is no automatic reassignment.

## Upgrade and rollback across a process exit

From packages with the candidate built, the reserve-v1.10.0 Git tag
available and a disposable local database, run the following with Node
26.13.1 or later. Set RESERVE_NODE24 to the full executable path.

```sh
RESERVE_NODE24=/path/to/node24/bin/node \
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract \
node experiments/outbox/upgrade.mjs
```

The runner builds contracts, engine and PostgreSQL adapter from the tag
in a temporary directory, sharing the workspace TypeScript compiler and
pg driver. It leaves two synthetic scopes in the database. Each direction
uses the existing postgres-interruption fixture in three separate processes.

1. The source exits inside the booking transaction.
2. The source verifies rollback including occupancy, creates the booking
   again and exits after emitting the delivery ID before acknowledgment.
3. The destination replays the original command, checks the receipt and
   row counts, then verifies takeover at lease expiry with the same ID.

Both directions passed on PostgreSQL 16 and 19 with Node 24.22.3 for
1.10.0 and Node 26.13.1 for the candidate. This covers one native booking
and one consumer. It does not exercise mixed concurrent writers, packaged
artifacts, custom journals or Payload upgrades.

The separate postgres-faults contract interrupts the COMMIT request or
response and polls before and after the client retries. Only a committed
booking can be sent before retry. Both paths produce one acknowledged
delivery even after another replay and a conflicting use of the key.
