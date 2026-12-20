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
to every engine adapter. At this checkpoint native recurrence still used the series namespace
from JS. The extension migration below preserves the existing lock key.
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

## Native extension journals after aa393c8

The native series journal now owns its creation lock. The old JavaScript
call passed a series namespace outside the storage contract. Keep the
existing PostgreSQL JSON array encoding, including spaces, and read the
receipt in a separate statement after acquiring the lock. The waitlist
uses a different key serialized by JSON.stringify. Changing either encoding
could allow concurrent writers to bypass each other during a rolling upgrade.
The [lock tests](../../packages/contract/extension-lock.ts) hold each 1.7
key in SQL and observe a replay waiting on that session. They simulate
the lock holder without installing a second release.

Strict TypeScript now covers the series journal, batch and catalog cache,
plus the waitlist journal, HTTP routes and delivery worker. The worker only
requires claim and finish. The waitlist entry declaration is generated.
The public API snapshot and dependency manifests are unchanged.

The journal type allows a missing hold even when the state is offered.
A malformed row reproduced a null dereference during acceptance. The shared
transition now checks for a held receipt with the same integer expiration
as the offer before converting or releasing it. Missing, released and
mismatched receipts abort the joined transaction even if the host catches
the failure. The regression test injects each inconsistency, verifies that
no event was appended and accepts the original offer after rollback.
No tested adapter produced these inconsistent rows during normal use.
Keep the public journal compatible in 1.x. A future internal discriminated
union can express this invariant after validation at the storage boundary.

Across eleven workspaces 21 tracked JS files and 12 manual declarations
remain. Relative to aa393c8 the two extensions changed by +147/-148
implementation lines and removed 17 declaration lines. Tests added 73
lines. Build, ignore rules, test configuration and the private trial
changed by +41/-5. The two benchmarks changed by +42/-18.

The default suite passed 308 tests with five database skips. Payload 3
passed 30 SQLite tests and 40 PostgreSQL 16.16 tests. Both native
extensions passed 77 tests on 16.16. PostgreSQL 17 passed 148 tests
including Payload 4, native adapters and diagnostics. All eleven npm
archives matched their clean build checksums and passed consumer tests.

### Comparison method

Two sequential comparisons on Node 24.22.3 and PostgreSQL 17.12 gave
different create medians for 100 visits (176 vs 252 ms and 189 vs 233 ms).
The second comparison ran current first and overlapped other database tests
during the first few rounds. The joined waitlist benchmark with 16 clients
and window preferences gave match medians of 16.62 vs 19.85 ms and 15.58
vs 18.01 ms. These sequential runs leave the waitlist difference unresolved.

The [paired series benchmark](../../packages/benchmarks.md#recurring-bookings-on-postgresql)
alternates handler order while keeping dependencies, connection and database
constant. Use the same schema and a fresh scope per sample. Each baseline used the corresponding extension directory at aa393c8
with current workspace dependencies. The committed results cover 21 rounds
per variant with two warm-ups on macOS arm64, Docker and loopback.

| Operation | Baseline p50 / p95 ms | Current p50 / p95 ms |
| --- | ---: | ---: |
| Create 100 visits | 222.62 / 269.59 | 221.90 / 331.43 |
| Reschedule 100 visits | 260.97 / 359.75 | 296.00 / 381.22 |
| Cancel 100 visits | 208.29 / 281.51 | 201.93 / 360.93 |
| Match window, 16 clients | 14.91 / 23.38 | 14.45 / 21.98 |

The [series results](series-paired-1.8.csv) show identical median driver
call counts in all 27 cases. Rescheduling took 13% longer at p50 in this
run. An earlier paired trial gave 237.40 vs 235.43 ms for the same case.
The higher tail latencies warrant repeated paired runs with SQL and commit
timings before attributing a regression to the migration. The [joined
waitlist results](waitlist-paired-1.8.csv) did not reproduce the sequential
slowdown for window matching at 16 clients.

## Waitlist commands after e260b30

All executable waitlist sources now use strict TypeScript. The public
journal still supports separate entry and event writes. The native journal
combines them in SQL. Both paths use the same event constructor and command
logic. Saving an offer requires a held receipt with a numeric expiration.
The engine result and stored offer are checked before use.

A waiting entry may contain a plan with optional fields. An offer promises
a normalized plan. The regression test removes guestCount from a stored
step to simulate a valid adapter response. At e260b30 the returned offer
omitted guestCount. Normalizing at selection now supplies 1 and preserves
the value on readback. The standard join path already supplies defaults.

One assertion remains at command replay. The adapter returns an unknown
receipt and the command checks the stored intent, including its action,
before returning the receipt. A future adapter contract could tie each
action to its result type. Persisted JSON would still need runtime checks.

Relative to e260b30, waitlist implementation and declarations changed by
+221/-199 lines, ignore rules by +6 and contract tests by +10. Benchmark
sources are unchanged. The eleven workspaces retain 18 tracked JS files
and 10 manual declarations. The public API snapshot is unchanged.

The [paired run](waitlist-commands-1.8.csv) compared e260b30 with f5a61f0
in joined mode on Node 24 and PostgreSQL 17 over 21 measured rounds.
At 16 clients, median match latency went from 18.67 to 17.67 ms for
exact plans and from 17.34 to 17.58 ms for windows. One run cannot
establish a performance change.

Verification passed with 308 default tests and five database skips,
30 Payload 3 SQLite tests, 40 Payload 3 and 78 extension tests on
PostgreSQL 16.16, and 149 tests on PostgreSQL 17 including Payload 4.
All eleven npm archives matched a clean build and passed consumer tests.

## Series planning after 257020e

Strict TypeScript now covers rule expansion, common assignment, availability,
proposed occupancy and moves. Rules and shifts share the time and fold checks
while keeping their respective error formats. Preview readers forward claim
lookups to storage and keep proposed occupancy and quota counts local to
each candidate. The owner and time window caches live for one team search.
The engine rechecks expiry at decision time.

The [move regression](../../packages/contract/recurrence-overlay.test.js)
reproduced a missing lockCommand on a frozen class session. Object spread
copied only enumerable own properties and lost the inherited method.
[Move execution](../../packages/recurrence/src/recurrence-move.ts) now calls
the original receiver, including for methods that use private fields.
Only the occupancy query and the pending set after a successful save
need special handling.

The current series API accepts a full Storage even for a single reschedule.
Consequently this wrapper forwards unrelated catalog and outbox methods.
For a future API review, evaluate accepting the engine's existing
BookingWriter capability at the command boundary. Keep the 1.x API intact.
The native batch wrapper still depends on the built-in PostgreSQL adapter's
plain objects. Recheck that assumption before changing its representation.

Relative to 257020e, implementation changed by +187/-122 lines, tests by
+40/-1, configuration by +6/-2 and documentation links by +5/-5.
Benchmark sources are unchanged. The eleven workspaces retain 13 JS files
and ten manual declarations. Four JS files remain in recurrence.

The [paired benchmark](series-planner-1.8.csv) compared 257020e with
53269a4 on Node 24.22.3 and PostgreSQL 17.12 in Docker on macOS arm64.
All 27 cases had identical median driver call counts. For 100 visits,
reschedule p50 was 261.28 vs 261.83 ms and preview p50 was 34.24 vs
33.39 ms. Cancellation p95 rose from 223.21 to 273.08 ms. Repeat the
comparison before drawing conclusions from the 20th of 21 samples.
An in-memory preview of 100 daily visits with two candidates and a
single least-loaded assignee took 4.59 vs 4.49 ms at p50 across 41
samples after five warm-ups.

The clean checkout passed 310 default tests with five database skips.
Payload 3 passed 30 SQLite tests and 40 PostgreSQL 16.16 tests. The
native extensions passed 78 tests on 16.16. PostgreSQL 17 passed 149
tests including Payload 4. The API snapshot was unchanged and all eleven
archives matched the clean build checksums and passed consumer tests.

## Series commands and package entry points after 5696b3b

All recurrence runtime sources now compile from strict TypeScript. The
root and adapter declaration files come from the implementation. Keep
the existing ESM paths and the exported Edit and Replay type aliases.
The remaining context declaration only defines shared configuration
types. The adapter entry must still work without pg or ambient Node types.

The [host regression](../../packages/contract/recurrence-availability.test.js)
reproduced a detached transaction method during creation. Bind the method
to the original host and pass the reader separately for previews so a
prototype getter for the actor also works. A replay uses the same host
and creates no additional claims.

The [edit path](../../packages/recurrence/src/operations.ts) checks for
replay before comparing revisions. A batch move compares the ordered
indices, booking revisions and normalized destination instants directly.
The PostgreSQL regression checks rollback on a mismatch and retries the
same key with an equivalent UTC offset. Preview may return conflicts or
proposed states. Execution requires complete receipts and aborts on the
first failure. Both paths reuse the same eligibility and move selection.

Two assertions remain at the journal boundary. The stored creation
intent is opaque and the change receipt is a union across actions.
A matching intent selects the expected receipt type. This assumes the
adapter returns the corresponding stored record. Consider correlating
actions and results in a future adapter contract and validating persisted
records separately. No public type change is required for this migration.

Relative to 5696b3b, implementation and declarations changed by +254/-203
lines, tests by +46 and build configuration and ignore rules by +5/-8.
Benchmark sources are unchanged. Nine tracked JS files remain in the
eleven workspaces, five in Payload and four in the SDK. Eight manual
declarations remain.

The [paired series run](series-commands-1.8.csv) compared 5696b3b and
94f7ce7 on Node 24.22.3 and PostgreSQL 17.12. All 27 cases retained
the same median driver call counts. For 100 visits, median create time
was 201.58 vs 200.43 ms, move preview 49.88 vs 54.06 ms and reschedule
260.76 vs 266.97 ms. Cancellation p95 was 249.73 vs 276.07 ms. The
direction of the tail difference matches the preceding comparison, but
each run has only 21 observations and the baselines differ. Investigate
latency with repeated runs and separate SQL and commit timings.

The clean checkout passed 311 default tests with five database skips.
Payload 3 passed 30 SQLite tests and 40 PostgreSQL 16.16 tests. Native
extensions passed 79 tests on 16.16 and the PostgreSQL 17 suite including
Payload 4 passed 150. The public API snapshot was unchanged. All eleven
archives matched the clean build and passed consumer tests.

## Payload storage and HTTP routes after 88121e3

All five remaining Payload runtime files now compile under strict TypeScript.
The package generates declarations for the root, series and waitlist entry
points. The compatibility fixture also compiles the implementation against
Payload 3.97.0. The regular build uses 4.0.0-beta.15. Both versions use one
adapter with a version-specific local request factory.

A Payload request can omit its JSON reader. The previous series route
returned HTTP 500 in the regression fixture. Missing readers, synchronous
throws and rejected reads now follow the same error path. Series and
waitlist return invalid_json and the base routes preserve invalid_input.
Joined routes propagate the error for rollback by the host.

The [storage implementation](../../packages/payload/src/storage.ts)
passes the reader and transaction together to createAdmin. Catalog locks
still acquire resources before services. Transaction guards now only wrap
asynchronous methods. Dynamic collection slugs, SQL sessions and wrapping
methods via Object.entries still require local type assertions. The shared
session type comes from the SQL adapter declarations. No new runtime
dependency or schema change was introduced.

Relative to 88121e3 the Payload implementation and declarations changed
by +309/-238 lines, tests and compatibility checks by +22, build and
ignore rules by +3/-3 and documentation links by +6/-6. Benchmark sources
are unchanged. Four tracked JS files remain in the SDK. There are five
manual declarations across the eleven workspaces.

The [layout measurements](payload-types-1.8.csv) used Node 24, Payload 4
and PostgreSQL 17 in Docker. In separate HTTP runs the median for overlapping
queries went from 13.88 to 14.53 ms embedded and 5.85 to 5.43 ms indexed.
These runs cannot establish a speed change. The paired expiry benchmark
alternated the two storage implementations on the same fixtures for 40
measured reads each. All 12 combinations returned the expected allocations
and identical document counts.

The clean checkout passed 312 tests with five database skips. Payload 3
and 4 each passed 31 tests on SQLite and 41 on PostgreSQL (16.16 and 17
respectively). The public API snapshot and all eleven clean archive
checksums matched. Consumers compiled against the unpacked archives with
both CMS versions and registered all 26 endpoints.

## Browser SDK after c38b20c

All eleven published workspaces now use TypeScript for runtime sources.
Only recurrence/context.d.ts and waitlist/options.d.ts remain as handwritten
type-only files. JavaScript still exists in test infrastructure and tools.

The SDK generates declarations for all three entry points. Series and
waitlist share a route binder. The transport reads errors as unknown and
checks the code and occurrence index before exposing them. Successful JSON
still relies on the server contract. Assertions at the route bindings
connect those responses to the operation types without validating each
response at runtime.

A regression test reproduced a lost cancellation after HTTP 409 headers.
If reading the error body fails with an aborted signal, the caller now
receives the original abort reason. Unreadable error bodies otherwise
retain the HTTP status and request_failed fallback.

The SDK sources and declarations changed by +91/-84 lines, tests by +31
and build and ignore rules by +12/-1. Benchmark sources are unchanged.
The HTTP layout benchmark ran 160 requests per case on Node 24, Payload 4
and PostgreSQL 17 in Docker. Separate runs cannot establish a speed change.

| Layout and query | Before p50/p95 (ms) | After p50/p95 (ms) |
| --- | ---: | ---: |
| Embedded overlap | 13.88 / 16.56 | 14.09 / 18.16 |
| Embedded empty | 5.52 / 7.22 | 5.80 / 7.68 |
| Indexed overlap | 5.64 / 7.01 | 5.54 / 7.00 |
| Indexed empty | 5.54 / 7.16 | 5.52 / 6.77 |

The clean checkout passed 314 tests with five database skips. The PostgreSQL
17 run covered the skipped cases and passed all 151 tests. PostgreSQL 16.16
passed 79 extension tests and 41 Payload 3 tests. Payload 3 also passed 31
SQLite tests. The public API snapshot matched and all eleven archive
checksums agreed between the clean checkout and the working tree.

## Lock observation after a0f8010

The shared PostgreSQL observer now covers the separate planning process
and the series benchmark. The worker has one connection identified by a
unique application name. Other callers supply a backend ID. The observer
checks both sides of the wait and returns the server's wait start time.
It checks the five-second budget between queries. Only the measurement
path polls without sleeping, since the observer holds the row under test.

Two deterministic tests reproduced races in the original observer. A
failed waiter could be reported as a timeout on the last poll. A waiter
that finished during a query could also pass on a stale observation.
The observer now checks completion again before trusting query results.
Two additional tests cover a wait beyond 100 polls and a missing lock.
The original intermittent failures and long COMMIT stalls remain
unattributed. No production lock settings or package sources changed.

PostgreSQL 16.16 passed 105 native and extension checks plus 41 Payload 3
checks. PostgreSQL 17.12 passed 151 checks including Payload 4. Each
server passed three more runs of all 26 native tests.
The default suite passed 318 tests with five database skips. Short runs
also checked the four existing benchmark modes on PostgreSQL 16.16.

The [probe comparison](series-probes-1.8.csv) used Node 24.22.3 and
PostgreSQL 17.12 in Docker. In separate runs all nine medians rose.
Alternating probes on the same writer for 21 measured rounds per case
gave six lower medians, two higher and one unchanged. For 100 visits,
median create wait was 247.00 vs 246.59 ms, reschedule 321.73 vs 318.43 ms
and cancel 233.04 vs 243.57 ms. The across-the-board increase did not
repeat. These waits include synchronization and writer work. They cannot
isolate the cost of the observer query or COMMIT.

Relative to a0f8010, test code changed by +94/-45 lines, benchmark code
by +42/-30 and TypeScript configuration by +1. The published code is
unchanged. See the [benchmark instructions](../../packages/benchmarks.md)
for the paired procedure.

## Separating COMMIT timing after c3e6d3b

The waitlist driver can now [pair client and server durations](../../packages/benchmarks.md#comparing-client-and-server-commit-times)
before dispatching the next operation to the workers. Each matched pair
refers to one COMMIT. The server interval includes deferred triggers.
The residual cannot distinguish transport, protocol and scheduling costs.
The driver never exports the backend ID. It uses the pg client's processID
internally and fails explicitly if unavailable. The extra observer queries
run only with `--commit-timing`. Production transactions are unchanged.

The [window data](commit-timing-1.8.csv) come from independent disposable
Docker databases on macOS arm64 with Node 24.22.3, PostgreSQL 16.16 or
17.12, WAL and I/O timing, fsync and synchronous commits enabled.
Each run used 16 clients and four queues. The uninstrumented server
timing columns are empty for the `before` control on 16.16 with one
worker and the existing `--wal` diagnostics.

The paced runs used three ten-second windows per configuration and a
two-second target between race starts. All 2,640 commits across 66 races
matched. The maximum client duration on 17.12 with one worker was 5.140 ms,
including 1.087 ms on the server. With two workers the maximum was 5.626 ms,
including 3.658 ms on the server. These short runs do not reproduce the
resource limits or duration of the Oracle workload.

The continuous runs used two workers, five-second windows and a 30-second
checkpoint timeout. The driver retained only counters and three extrema per
window for commit timing, replacing the initial post-window aggregation
used in the paced measurements.

| Server | Windows | Races | Matched commits | Max client ms | Server ms for that call |
| --- | ---: | ---: | ---: | ---: | ---: |
| 16.16 | 2 | 191 | 7,640 | 9.111 | 8.584 |
| 17.12 | 8 | 746 | 29,840 | 12.890 | 6.423 |

The timed checkpoint counter advanced in window six on 17.12, the same
window as the largest client duration. The next window included a 12.041 ms
client call with 11.722 ms on the server. A single counter change cannot
attribute either call to checkpoint I/O. No run reproduced the long stalls.
All 40,120 instrumented commits matched. The seven final integrity reports
covered 1,027 scopes including warmups and the control, with no discrepancies.

Compared with c3e6d3b, benchmark code changed by +87/-15 lines and tests
by +35/-3. No public API or dependencies changed.

## Blocked delivery backlog and retention after 4022d02

The [backlog benchmark](../../packages/benchmarks.md#blocked-backlog-and-physical-storage)
now follows the same database through two complete cycles. Each starts
with a new scope, 5,120 due deliveries and 5,120 blocked successors.
The [measurements](outbox-backlog-1.8.csv) include table and index bytes
after enqueue, drain, retirement and ordinary vacuum. Drain metrics appear
on drained rows and deletion WAL on retired rows. The commands table
retains 640 additional receipts per cycle.

These are isolated Node 24.22.3 runs on macOS arm64 with a single local
Docker database, one worker connection, 16 no-op consumers and a poll
limit of 100. No handler performed external I/O. Each delivery uses one
transaction for the lease and another for acknowledgment. The first
revision also promotes its successor. At this mix, 10,240 deliveries
account for 138,240 driver calls before polling. Each poll adds three
calls including transaction control. The final empty poll counts too.

| PostgreSQL | Cycle | Drain seconds | Driver calls | Drain WAL bytes | Delivery indexes after vacuum (KiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 16.16 | 1 | 24.525 | 138,552 | 21,483,824 | 8,240 |
| 16.16 | 2 | 28.923 | 138,552 | 22,067,272 | 12,816 |
| 17.12 | 1 | 20.785 | 138,552 | 21,415,472 | 8,328 |
| 17.12 | 2 | 24.584 | 138,552 | 22,274,936 | 14,072 |

Deleting rows left allocated sizes unchanged in all four cycles.
Vacuum reduced the empty deliveries table to 24 KiB each time. Its
indexes retained their pre-vacuum size and grew again in cycle two.
Record index bytes separately from live jobs and heap bytes. Two cycles
do not establish sustained growth, the amount of reusable space or a
causal link between index size and the longer second drain. These results
do not justify automatic reindexing or a default expiry policy.

On PostgreSQL 16.16 a temporary BEFORE DELETE trigger suppressed event
deletion. The row-count assertion aborted retirement and rollback preserved
all 10,240 acknowledgments, 640 events and 640 commands. On 17.12 the
benchmark refused a nonempty database and all three counts stayed unchanged.
The default and WAL modes retained their command call counts. The WAL mode
also matched the original retained column sizes and delivery counts.
The change touches benchmark code (+68/-9) and documentation only.

## PostgreSQL 18 and 19 compatibility after 9d403b5

Fresh PostgreSQL 18.7 and 19.0 Alpine instances each passed 152 checks
across native storage, Payload 4, recurrence, waitlist and diagnostics
on Node 24.22.3. Separate databases passed 41 Payload 3 checks per version.
Both same-major logical restore rehearsals passed, including receipt replay,
ordered delivery and clinic HTTP checks. These are local compatibility
results. They do not certify a major upgrade of an existing host database.

The benchmark previously rejected version 18 and later. PostgreSQL 18
[moved WAL I/O timing](https://www.postgresql.org/docs/18/release-18.html)
to pg_stat_io. The updated collector retains the same JSON output and
uses a separate reset check for I/O. Two three-second windows on each
of 16.16, 17.12, 18.7 and 19.0 with two workers, four queues and sixteen
connections matched 20,520 commits with no missing samples. All eight
windows reported nonzero WAL writes, syncs and timings. Integrity checks
passed for 517 scopes including warmups.

Keep the storage SQL portable to 16. No schema or runtime changes are
needed to test 19. Existing databases require an independent
[upgrade plan](https://www.postgresql.org/docs/19/release-19.html)
including host extensions and restore validation. For the official Docker
image, [check the changed data volume path](https://hub.docker.com/_/postgres)
when crossing version 18.

The [logical restore rehearsal](../../packages/README.md#rehearse-a-postgresql-restore)
also passed from 16.16, 17.12 and 18.7 to a separate 19.0 cluster, and from
19.0 to itself. Each source used its own pg_dump and the target used
pg_restore 19. The test compared all six native tables, protected occupied
capacity, replayed commands and verified clinic HTTP, ordered delivery,
series and waitlist recovery. Each cross-version run left zero temporary
restore databases. The fixtures exclude host-specific Payload schemas,
external extensions and production roles. This test does not run pg_upgrade.

## Combined outbox poll read after 8860de8

The native adapter now reads the delivery and event together after the
delivery lock. The optional Transaction.deliveryWithEvent method adds
four lines to the storage snapshot. The application API, schema, packages
and runtime exports stay unchanged. Older adapters use separate reads.
The method is non-enumerable so spread wrappers keep their read overrides.
A real lock test commits an acknowledgment while another worker waits.
The waiter must skip the stale candidate. Lease checks, error handling,
acknowledgment and promotion still have one engine implementation.

The [driver measurements](outbox-read-1.8.csv) compare the adapter built
at 44742c3 with the combined read under the same new engine on Node 24.
Each pair used separate scopes on one cluster and the same schema.
Subtract three calls per poll including the final empty one. The mixed
workload then takes 12.5 calls per delivery instead of 13.5 for all six
comparisons. Different batch counts reflect ordering of due jobs and
their promoted successors. Two PostgreSQL 19.0 backlog drains of 10,240
deliveries took 128,312 calls each, down 10,240 (7.39%) against the earlier
103-batch workload. This includes 312 calls for polling.

A first PostgreSQL 19 comparison included a 599-second sample spanning
macOS idle sleep. The CSV uses the repeated comparison with idle sleep
inhibited. A second sleep occurred during the separate backlog process.
Use those backlog results for counts only. The comparison order was fixed
for each drain, so these runs cannot establish a latency or WAL improvement.

The default suite passed 320 tests with five database skips. Native,
extension and diagnostics checks passed on 16.16, 17.12 and 18.7 (113 each).
On 19.0 the same checks plus Payload 4 passed 154 tests. Production sources
changed by +22/-4 lines, tests by +38, the declaration snapshot by +4 and
the benchmark by +6/-1.

## PostgreSQL development baseline after cbdac6e

Use 19 for new development fixtures and isolated benchmarks. Keep 16 as
the compatibility floor. It passes the same native contracts without
production branches or extra dependencies. Review the floor if a required
feature needs a newer server or before the [upstream support deadline](https://www.postgresql.org/support/versioning/)
on 9 November 2028. The 17 and 18 local compatibility results above remain
relevant for host upgrades.

The two existing CI jobs now run `npm run test:postgres` in separate
databases. The 19 job adds Payload 4 and rehearses restore. The 16 job
runs Payload 3 in its own workspace. The same two jobs still gate the
prerelease and only the 19 job prepares candidate archives. The runner
requires RESERVE_TEST_PG and serializes files while preserving concurrency
within each suite.

Local verification passed 154 checks on 19 and 113 plus 41 on 16. The
default suite passed 320 with five database skips. A one-minute worker
smoke test on PostgreSQL 19.0 with 288 MiB for the database and 320 MiB
for Node completed 31 races and 1,984 measured calls. The final integrity
report was empty. On macOS the temporary launcher used the local Docker
CLI and host disk path and omitted Linux flock. The committed Linux
script passed Bash syntax checks. No application database was upgraded.
