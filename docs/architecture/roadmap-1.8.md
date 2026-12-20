# Reserve 1.8 engineering roadmap

Baseline on 2026-12-20 at ff79c5a, matching main on GitHub and the local
reserve-v1.7.0 tag. This is a work plan. No version bump or publication.

## What shipped

The [changelog](../../CHANGELOG.md) supersedes the earlier branch plans.
Keep the 1.7 host binding, shared occupancy and preview reads, synchronous
observer path, batched native deliveries, partial due index on fresh installs,
Payload allocation changes and atomic waitlist writes. Existing installations
retain their indexes unless administrators opt into maintenance.
Keep 26 HTTP operations and the [1.x aliases](public-api.md). The private
[host trial](api-core.md) and payments stay out of packages. Core's queue and
single-flight utilities cannot enforce database transaction ownership across
processes. No additional dependency is needed for adapter typing.

## Inventory at the tag

Count tracked files and newline characters including comments and blanks.
The eleven package directories contain 60 implementation TS files (6,402
lines), 33 JS files (2,887 lines), no MJS and 15 handwritten declarations
(229 lines). Engine, contracts, calendar and both plugins use TS.

| Workspace | JS files | JS lines | Declaration files | First boundary to check |
| --- | ---: | ---: | ---: | --- |
| postgres | 1 | 325 | 1 | Scoped query rows, joined rollback and bulk append |
| payload | 8 | 734 | 3 | Request lifetime, hooks and indexed writes |
| recurrence | 12 | 970 | 3 | Journal wrappers, ambient Edit and Replay exports |
| waitlist | 6 | 472 | 4 | Queue locks and delivery state |
| sdk | 4 | 49 | 3 | Browser-only inference and transport |
| testing | 2 | 337 | 1 | Memory isolation and shared storage fixtures |

Remaining JS/MJS by path (files / lines), excluding the workspaces above.
Classify contract files by name so counts can be reproduced with git ls-files
and wc -l. Support includes additional load drivers.

| Group | JS | MJS |
| --- | ---: | ---: |
| contract/*.test.js | 49 / 9,172 | 0 |
| contract/*benchmark* | 8 / 706 | 0 |
| other contract | 33 / 2,991 | 0 |
| examples | 9 / 1,188 | 0 |
| compat | 0 | 1 / 27 |
| experiments | 15 / 3,480 | 5 / 500 |
| package root, website and GitHub tooling | 1 / 88 | 12 / 769 |

The [snapshot](../../packages/contract/public-api.txt) lists 27 paths,
108 runtime exports and 369 TS exports counted per path, including aliases.
The manifests have 18 internal direct dependency edges and three external
direct entries, all @types/pg. Count peers separately (8 declarations).
The browser SDK depends only on contracts. Keep pg types off browser paths.

## Local reference measurements

Run from packages with Node 24.22.3. One run per command, no latency target.
Use a fresh disposable PostgreSQL 17 Alpine container on loopback with
database reserve_contract for the last command only. Payload was 4.0.0-beta.14.

- npm run benchmark, in-memory SQLite Payload loopback, 100 calls per case.
  Booking p50/p95 in ms was 4.53/5.95 embedded and 5.54/6.91 indexed.
  Month summary p95 was 5.12 and 7.27 respectively.
- npm run benchmark:planning, memory median ms in output order.
  First 0.93, late first 0.53, summary 9.01, two steps 1.13, sparse branch
  6.24, fragmented 4.94, empty pool 1.78 and busy pool 2.56.
- RESERVE_TEST_PG set, node contract/planning-postgres.ts, 2,000 rows,
  four warmups and 40 samples. Native p50/p95 was 5.10/7.60 ms, including
  busy reads at 1.77/2.33 ms. Payload indexed measured 31.06/32.82 ms
  (busy 25.60/26.40), embedded 30.07/31.60 ms (busy 24.43/25.89). Check equal offers and planner work first
  (232 candidates, 100 evaluations, 200 combinations, 1,280 units).
  Repeat alternating builds on an idle host before judging speed.

## Delivery order

1. **High benefit, low runtime risk.** Compile native storage against Reader,
   Transaction and Storage. Generate declarations. Preserve the package file
   list, exports, SQL order and non-enumerable batch method. Reject snapshot
   drift and exercise failures, stale handles and real PG 16/17 consumers.
2. **High benefit, moderate risk.** Check queue wait tests against both
   backend identities and early completion. Repeat under contention before
   changing timeouts. Compare memory, Payload and native rollback and
   retained methods with the same fixtures. Keep host ownership explicit
   through reserve.inTransaction(tx). Check the provisioning test's use of
   PoolClient where installPostgres currently declares Pool.
3. **High benefit, higher risk.** Type Payload request and journal boundaries
   against both CMS lines. Preserve hook order and rollback before sharing
   code with extensions. Migrate memory fixtures, series and waitlist in
   separate steps. Reuse existing planner rules where parity tests show
   duplication. Leave standalone tooling in JS unless checking catches errors.
4. **High diagnostic value, moderate cost.** Repeat the [paced run](oracle-rc1.md)
   locally with one worker, four queues and 16 clients, then multiple workers.
   Correlate individual slow SQL, lock and COMMIT samples with WAL sync,
   checkpoints, host I/O, RSS and heap. Compare query/write counts, relation
   and index growth before and after retention and blocked backlog drains.
   [Short runs](waitlist-io-1.7.md) did not explain the spike. Preserve
   durability and run final integrity SQL. No cloud provisioning.
5. **Release checks.** Rehearse Payload 3 and 4, examples, browser builds,
   upgrade and rollback. Reconcile the website's docs/reserve-booking-1.6.0
   worktree with its main before updating the agent guide. Review artifact
   action v4 references in standalone and release workflows. Share checks
   only if tag, digest, manifest, trusted publication and downloaded archive
   verification in the [procedure](../../packages/RELEASING.md) remain intact.

## Native implementation decision

Compile postgres/src/index.ts with strict TypeScript after engine. Emit
index.js and index.d.ts in the workspace root to retain the exact 1.7
archive paths without staging changes. Both are ignored build outputs.
Use the engine storage types for methods, catalog variants and the hidden
batch callback. SQL result types document the default pg parsers and
trusted JSONB shapes. They cannot validate corrupted data at runtime.
Keep bulk append non-enumerable so spread-based journals still intercept
individual delivery writes. Public declarations remain snapshot-checked.

## Lock observation and compatibility checks

The old queue probe accepted any advisory waiter behind the host. A
concurrent installer could meet that condition. Owner and Payload probes
only identified the waiter. Five polling loops now share one typed probe
that matches both backend IDs and reports early completion or rejection.
The queue worker uses a single connection for a stable PID. Catalog, owner
and Payload probes now use the same five-second observation budget as the
queue tests instead of 100 polls. Production lock timeouts are unchanged.
These weaknesses made false results possible. The historical intermittent
failure and long COMMIT stalls remain unattributed.

Checks on this branch with Node 24.22.3, using a fresh reserve_contract
database for each CMS line. Never push the Payload 3 test schema over the
Payload 4 fixtures. Their generated version tables differ.

| Environment | Result |
| --- | --- |
| Clean npm ci, npm test | 304 passed, 5 database checks skipped |
| PostgreSQL 16.16 and 17, Payload 4.0.0-beta.14 | 144 passed per server across Payload, native, recurrence, waitlist and diagnostics |
| Three additional native runs on 16.16 | 26 passed per run |
| Payload 3.86.0 on 16.16 | 39 passed |
| Local archives with Payload 3.97.0 and 4.0.0-beta.15 | Per version, consumer compiled, 29 SQLite and 39 PostgreSQL 17 tests passed |

The last row used temporary npm installations of all eleven local tarballs
with matching versions of payload and its two database adapters. These
versions came from the npm latest and beta tags on 2026-12-20. Keep the
pinned workspace versions as separate compatibility evidence. No dependency
or lockfile changes. The npm 12.2.3 archive checks and all eleven SHA-256
checks passed. The PostgreSQL archive retains its five original file paths.
The API snapshot is unchanged.

After migration, 32 workspace JS files and 14 manual declarations remain.
Native implementation grew by 23 lines and lost nine handwritten declaration
lines. Test and compatibility code, including its type-check configuration,
changed by +63/-65 lines. Benchmark code is unchanged.

## Payload transaction and journal review

At 9512822 the transaction wrapper checked the session when creating a
journal. Its returned methods could still call the Local API later. A
retained series load completed after commit on SQLite. The new
[regression test](../../packages/contract/payload.test.js) covers reads
and writes through both internal interfaces after commit and rollback.
Each must reject with transaction_lost and both collections must stay empty.

The [request module](../../packages/payload/src/request.ts) now owns
session checks, transaction ownership and the per-database writer queue.
Series and waitlist share the same joined storage binding and scoped
write helpers. The caller still commits or aborts a joined transaction.
Both journals compile against the extension contracts. Their type imports
add no runtime dependency on optional peers. The three internal modules
emit JS at their original paths. Public Payload declarations still describe
the remaining JS entry points.

Relative to 9512822, implementation changed by +310/-205 lines, tests by
+24/-0, build and ignore configuration by +18/-1 and benchmarks by zero.
Five JS files remain in Payload and 29 across all eleven workspaces.
The increase includes explicit persisted record types and checks before
using a record as a creation, edit, queue entry or delivery. These checks
do not validate arbitrary JSON documents supplied by a host.

### Occupancy read profile

Repeated the [existing probe](../../packages/benchmarks.md#payload-busy-read-breakdown)
before changing the adapter. Node 24.22.3, Payload 4.0.0-beta.14,
PostgreSQL 17.12, four warmups and 40 samples per layout over 2,000 rows.
Times are milliseconds. Layer columns are separate medians.

| Layout | Busy p50 | Busy p95 | Pool | Database outside pool | Local API outside database | Reserve outside Local API |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Indexed | 25.411 | 26.401 | 2.823 | 10.406 | 11.746 | 0.274 |
| Embedded | 24.630 | 25.891 | 4.785 | 8.799 | 10.505 | 0.331 |

Keep the current read path. Most time in this dense fixture was spent
inside the CMS layers outside the pool. Rewriting the final mapping would
save little. Any later experiment reducing returned rows should preserve
full document hooks, expiry boundaries, session identity and planner work.
This measurement does not establish a performance change from typing.

### Verification after migration

| Payload | SQLite | PostgreSQL |
| --- | ---: | ---: |
| 3.86.0 | 30 passed | 40 passed on 16.16 |
| 3.97.0 from local Reserve archives | 30 passed | 40 passed on 17 |
| 4.0.0-beta.14 | 30 passed | 40 passed on 17 |
| 4.0.0-beta.15 from local Reserve archives | 30 passed | 40 passed on 17 |

Each PostgreSQL run used a new database. A clean checkout passed 305 tests
with five database checks skipped. The API snapshot and all fourteen Payload
archive paths are unchanged.
A clean build from git archive at 36aa8ed with npm 12.2.3 produced the
same SHA256SUMS as the workspace build for all eleven local archives.

## Payload support policy after the migration

Keep one adapter and two exact CMS versions. On 2026-12-20 the npm latest
and beta tags matched across Payload and both SQL drivers at 3.97.0 and
4.0.0-beta.15. Those versions replace the previous fixtures and peer ranges.
Older results above remain historical. The archived plugin has a separate
schema and release history.

This deliberately narrows installation compatibility for the experimental
adapter. Future patch or beta releases require updating the relevant fixture,
lockfile and three peer declarations together. Test SQLite and a fresh
PostgreSQL database for each line before accepting the update. The
[boundary test](../../packages/contract/boundaries.test.js) checks that the
declared peers match both fixtures. The published 1.7.0 artifacts are unchanged.

## Shared transaction guarantees and memory storage

The [storage contract](../../packages/testing/src/storage.ts) now attempts
to cancel a live claim while skipping a revision. The original memory
adapter accepted this write. Require stale_revision (409) and compare
both the stored claim and occupied intervals after rejection. A direct
save in memory must start at revision one and advance by one. Duplicate
catalog inserts and updates to missing IDs also fail. An enqueue suspended
by a hook rechecks the transaction lifetime before appending an event.
Hosts must still await all operations inside the transaction.

The [lifetime fixture](../../packages/contract/transaction-lifetime.ts)
checks visibility inside the transaction, persistence after commit, absence
after rollback and stale methods during a subsequent transaction. These
checks cover independently owned transactions. When a host owns a Payload
transaction, it remains responsible for rolling back a failed checkout.

TypeScript now generates both declarations in reserve-testing. The extra
storage.d.ts file resolves the re-export of verifyStorage. No new import
path was added. The single change to the API snapshot widens installPostgres
to accept PoolClient alongside Pool. The existing schema installer issues
one query and leaves transaction ownership with the caller. The shared
PostgreSQL test setup now compiles against this signature.

Keep extension locks private to Payload. Waitlist journal acquisition
takes the same scoped advisory lock. Series receives its own lock callback
and a guarded occupancy reader that accepts a set of excluded claim IDs.
Neither operation requires adding extension namespaces or multiple exclusions
to every engine adapter. The native recurrence implementation still calls
lockKey with the series namespace from JS. Preserve its existing lock key
encoding in a future typed migration so concurrent versions serialize.
The distinction between Reserve and the result of createReserve remains
a 1.x compatibility decision as described in the [host guide](../../packages/integration.md#bind-an-existing-transaction).

Relative to a66692b, PostgreSQL and Payload implementation changed by
+34/-30 lines, testing implementation by +121/-53 plus nine manual
declaration lines removed, and contract fixtures, snapshot and contract
configuration by +49/-7. Benchmark sources are unchanged. The eleven
workspaces retain 27 JS files and 13 manual declarations.

One local run of node contract/planning-benchmark.ts on Node 24.22.3
before and after the memory change gave median milliseconds as follows.
These single runs check the workload and cannot establish a speed change.

| Case | Before | After |
| --- | ---: | ---: |
| First | 0.91 | 0.95 |
| Late first | 0.53 | 0.56 |
| Summary | 9.13 | 9.25 |
| Two steps | 1.11 | 1.25 |
| Sparse branch | 6.57 | 6.55 |
| Fragmented | 5.13 | 5.21 |
| Empty pool | 1.79 | 1.74 |
| Busy pool | 2.54 | 2.51 |

Verification passed with 308 tests and five database skips in the default
suite, 30 Payload 3 SQLite tests, 40 Payload 3 and 26 native tests on
PostgreSQL 16.16, and 145 tests on PostgreSQL 17 including Payload 4,
recurrence, waitlists and diagnostics. The npm 12.2.3 archive consumers
and the checksums of all eleven local archives passed.
