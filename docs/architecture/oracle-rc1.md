# Reserve 1.6.0-rc.1 on Oracle Cloud

The December 17, 2026 run passed the [final SQL checks](../../packages/contract/waitlist-integrity.sql)
with zero discrepancies. The [480 windows](./oracle-rc1.csv) show stable
worker memory and no sustained increase in typical latency. Occasional
slow commits and writes still warrant investigation before setting a latency target.

## Workload

The isolated consumer installed the published RC1 packages with pg 8.20.0.
The harness came from 9e011a3. It ran on one VM (2 visible CPUs, 952 MiB
visible RAM) with Node 24 and PostgreSQL 16.16 in separate containers capped
at 320 and 288 MiB respectively. All windows reported fsync, synchronous
commit and WAL timing enabled, with a five-minute checkpoint timeout.

One worker used 16 clients across four queues in direct matching mode.
Each race used a fresh scope and exercised entry creation, competing matches,
acceptance and idempotent replay. One warm-up race was excluded from timing.
The two-second pacing target yielded 31 races per window, 14,880 races
and 952,320 measured calls in 29,022.96 seconds (32.81 calls/s including
pacing). This tests sustained correctness at a fixed load. It cannot establish
maximum throughput, multi-instance behaviour or the capacity of a single
growing queue. The later research branch was outside this run.

## Latency in milliseconds

Each group contains 60 consecutive windows. All p95 columns are medians
of window p95 values. Raw per-call timings are unavailable for a pooled p95.
The maximum is the slowest observed call across all windows.

| Outcome | Calls | First group p95 | All windows p95 median | Last group p95 | Maximum |
| --- | ---: | ---: | ---: | ---: | ---: |
| Join | 238,080 | 93.71 | 91.93 | 93.98 | 2,434.29 |
| Match with offer | 59,520 | 177.92 | 164.59 | 137.53 | 580.41 |
| Match without offer | 178,560 | 269.90 | 212.07 | 210.36 | 677.73 |
| Accepted | 59,520 | 184.67 | 180.15 | 180.19 | 810.16 |
| Stale revision | 178,560 | 187.56 | 183.35 | 182.52 | 813.00 |
| Replay | 238,080 | 85.17 | 84.88 | 84.88 | 189.51 |

Empty matches and stale revisions are expected outcomes of competition.
Eleven windows contained at least one call over 500 ms. Only window 162
exceeded one second. The summaries cannot count individual slow calls.

- In window 162 the slowest join spent 2,418.6 ms in COMMIT. The observer
  recorded 1,569 LWLock.WALWrite and 123 IO.WALSync samples against medians
  of 127 and 33. This points to WAL contention. The data cannot isolate a
  physical storage stall from host scheduling.
- In window 307 the slowest offer spent 400.9 ms in COMMIT. The slowest
  empty match spent 515.1 ms in the row locking stage.
- In window 379 the slowest successful acceptance spent 708.8 ms executing
  writes. The slowest stale attempt spent 727.2 ms in the row locking stage.
  These timings describe separate calls in the same window.

## Worker and database

Median worker RSS fell from 86.51 to 49.58 MiB across the first and last
groups. Median used heap moved from 11.89 to 12.15 MiB and peaked at
15.83 MiB across snapshots. All snapshots showed 16 idle connections and
zero waiting clients. Sampling at window boundaries can miss transient
pressure. Median window event loop p99 was 79.63 ms, peaking at 81.59 ms.
The next run should capture CPU throttling and disk latency alongside
transaction timing to distinguish host contention from database waits.

Total relation size including indexes grew from 3.58 to 1,101.68 MiB as
scopes accumulated. Measured WAL deltas summed to 3.82 GiB. Median WAL
per window rose from 5.70 to 8.75 MB between the first and last groups
at equal race counts. Track storage and retention separately from JS heap.

There were 95 timed checkpoints and zero requested checkpoints in measured
deltas. Two of 95 windows with a timed checkpoint and nine of 385 remaining
windows exceeded 500 ms. Counters do not capture exact overlap with checkpoint
work. These results provide no basis for weakening durability or tuning the
checkpoint interval.

## Data notes

CSV durations use milliseconds except for seconds. RSS, heap and tables
use MiB. Loop is worker event loop p99. WAL is in bytes and sync is aggregate
WAL sync time. cp and req count timed and requested checkpoints. lock counts
Lock.tuple observations. Wait samples come from active worker sessions polled
every 25 ms and are counts, not durations. Stage and stageMs identify the
longest measured component of each outcome's slowest call in that window.

Raw windows.jsonl SHA-256 from the archived run 20261217T092931Z is
`b8847eebd43920d2e00084a600c7bd1ac94f9247a546e5a9f589c6897ccb60f3`.
