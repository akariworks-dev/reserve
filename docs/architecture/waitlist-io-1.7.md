# Waitlist contention and checkpoint timing

Two local runs on 2026-12-20 covered 318,464 measured operations. None
exceeded 500 ms. In all 48 windows the largest measured component of
the slowest operation was SQL that locks rows. This timing includes
execution and client round trips. It cannot isolate lock wait time.

## Method

Use the [Linux sampling procedure](../../packages/benchmarks.md#align-linux-counters-with-diagnostic-windows)
with a fresh PostgreSQL 17.12 Alpine container per run. Both runs used
Node 24.22.3, Reserve runtime at `921d0b7`, fsync and synchronous_commit
enabled, both I/O timing settings enabled and checkpoint logging.
Run the default five-minute checkpoint timeout first, then repeat with
`-c checkpoint_timeout=30s`. The first run used the JS driver with diagnostic
timestamps and the second used its TypeScript port.

Each run used two worker processes, 16 clients, eight queues and no pacing.
Each of 24 five-second windows finished its last race of 64 operations.
The final integrity query found zero discrepancies across 2,540 and 2,438
scopes respectively, including one warmup per run.

| Measure | Default (normal) | 30 seconds (fast) |
| --- | ---: | ---: |
| Measured races | 2,539 | 2,437 |
| Timed checkpoints started / completed in logs | 0 / 0 | 4 / 3 |
| WAL bytes | 398,933,582 | 505,531,421 |
| WAL bytes per race | 157,122 | 207,440 |
| Full-page images | 93 | 21,277 |
| Mean WAL sync time (ms) | 0.280 | 0.285 |
| Median of window p95 COMMIT for successful joins (ms) | 1.569 | 1.558 |
| Maximum COMMIT across operations (ms) | 28.223 | 28.851 |
| Slowest operation / row-lock SQL within it (ms) | 153.838 / 126.507 | 81.052 / 78.456 |
| Median sampled database CPU cores | 1.116 | 1.101 |
| Cgroup bytes written | 1,622,401,024 | 1,710,936,064 |
| Mean VM write / flush time (ms) | 0.107 / 0.109 | 0.108 / 0.110 |

The [per-window CSV](./waitlist-io-1.7.csv) uses Unix milliseconds for
`start_ms`. The checkpoint column marks log boundaries. PostgreSQL statistics
can lag those boundaries. The last checkpoint was still running when
measurement ended. The three completed checkpoints spent 43, 71 and 105 ms
in sync. The highest COMMIT in the fast run occurred in window 5, before
the first timed checkpoint. Both slowest operations rejected a stale
accept in window 10. Sampled lock ages reached 111 and 59 ms in those windows.

WAL per race was 32% higher with frequent checkpoints and many more
full-page images. One sequential pair cannot quantify a throughput effect.
The database cgroup had no CPU quota and recorded zero throttling.
One-second samples include the sampler and device timings cover the shared
Docker VM disk (vda). Their means use summed milliseconds divided by
completed operations. They can hide short stalls.

Keep durability and checkpoint defaults unchanged. These two-minute
runs did not reproduce the [Oracle RC1 COMMIT spike](./oracle-rc1.md).
Repeat on constrained storage with the original pacing, one worker and
four queues before attributing that spike to a specific cause.
