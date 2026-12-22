# Reserve 1.7 research — host API and Core

Keep 1.x compatible. Start with a smaller server example and optional
credential sharing. Reserve a change to the root module for a major release
decision after adapter migration. The [private experiment](../../packages/experiments/api-core/)
uses Reserve at `9e011a3` and the four packages reviewed in
[Core](https://github.com/akariworks-dev/core/tree/4ac88c22af9b67785571a46ededafb03289396e9/packages).
Only the experiment installs Core. The [public inventory](./public-api.md)
covers the existing 11 packages, 27 paths and 108 runtime names.

## What a host could use

```ts
const reserve = createReserve(options)
const customer = reserve.forRequest(verifiedContext)
const admin = reserve.forAdmin(verifiedAdmin)
await reserve.outbox.inspectOutbox({ scope, consumer: 'email' })

await withPostgresTransaction(pool, async tx => {
  const checkout = reserve.inTransaction(tx).forRequest(verifiedContext)
  return checkout.bookings.create(input)
})
```

This example uses the experimental host module. It compiles options once
through the existing factory. The application authenticates callers and
provides grants. The original prototype exposed request and admin methods on a joined binding.
The [2.0 implementation](reserve-2.0.md) exposes only `forRequest` there and
checks joined storage when resolving a scope. The host still
owns the lifetime of the transaction and must use the correct database.
Grouping worker methods changes existing call sites even for hosts that
import only `createReserve`.

### Where the 24 root values could live

| Values | Decision |
| --- | --- |
| `createReserve`, `ReservationError`, `ConfigurationError` | Keep these three in the host prototype. Preserve error identities. |
| `fields`, `id`, `instant`, `mapOperations`, `normalizePlan`, `operations`, `requireThat` | Already available from `reserve-contracts`. Start with waitlist imports. |
| `PermanentDeliveryError`, `bookingWindowPolicy`, `definePlugin` | Already available from `reserve/extensions`. |
| `createReservationEngine`, `createReserveFactory` | Retain lower-level construction for adapters. Test a dedicated entry before moving them. |
| `capacityConflicts`, `importClaims`, `validateCatalog`, `validateSchedules` | Evaluate grouping with admin tools. Preserve direct offline analysis. |
| `createEventDispatcher`, `createReserveMetrics` | Evaluate separate delivery and diagnostics imports using real worker code. |
| `effectiveStatus` | Keep shared status semantics accessible to recurrence. Avoid a second implementation. |

The prototype projects the existing engine. It demonstrates a smaller
starting point for a host. It provides no evidence of smaller bundles or
faster execution. The remaining entry points and type migration need
separate consumer tests before any removals.

### Migration cost

At the baseline, a TypeScript syntax scan of tracked JS and TS under
`packages/` counted files with named static imports or re-exports of root
runtime values. It excluded explicit type imports. The last column counts
files referencing at least one of the 21 names outside the prototype.

| Group | Root callers | Would need import changes |
| --- | ---: | ---: |
| Payload | 2 | 2 |
| Recurrence | 1 | 1 |
| Testing | 1 | 1 |
| Waitlist | 4 | 4 |
| Examples | 2 | 1 |
| Payment experiment | 4 | 4 |
| Contract suite | 48 | 32 |
| Total | 62 | 45 |

This is a lower bound for workspace migration. It omits dynamic access,
type-only dependencies, method changes, documentation and external users.

## Core decisions

- **Single Flight 0.1.4**. With mocked Google HTTP, 16 simultaneous reads
  needed 16 token loads directly and one with sharing. Both sent 16 calendar
  requests. A later call loaded again. Bind one loader per credential and
  generation, set a timeout inside the loader and rotate the instance when
  credentials change. A negative control joined two different bookings by
  key and returned the first receipt twice. Direct execution rejected the
  second intent with `key_reused` (409). Keep the database command protocol.
- **Subscription 0.1.0**. Useful for dynamic diagnostic listeners. The probe
  isolates promise rejections per listener and uses Reserve's observer
  boundary for synchronous errors. Metrics still recorded success, replay
  and conflict. Delivery guarantees require the durable outbox. For one
  exporter the current observer is sufficient.
- **Queue 0.1.0**. Serial execution per database object recovers after
  rejection. The small local serializers in Payload and testing already
  cover this case. A process-local queue cannot coordinate other workers,
  replace SQL locks or enforce durable leases.
- **Key 0.1.0**. The structured key rejects undefined array entries and
  produced a different string from an existing stored command intent.
  A format change would need versioning and replay tests against old rows.
  Keep existing serialization.

## Results on the research branch

Waitlist now imports validation and errors from its direct contracts
dependency. Only its adapter still imports engine runtime values, and
only for the factory. The original four files shrink to one affected
file. This removes three import migrations from the baseline above.

The private recurrence planner exposes two operations, `rankTeam` and
`assessVisit`. Preparation and assignment now share one implementation
before and after lock acquisition. The write path reuses its normalized
intent after checking the journal. Both paths keep the team read cache
separate from each candidate's occupancy overlay. Tests cover assignment
order, exclusion, buffers, calendar coverage and parallel writers. The
read-count check still observes one services read, one resources read and
four occupancy reads. The six underlying engine helpers remain available.
The ordinary creation loop still uses `shiftPlan` directly.

### TypeScript migration trial

From a built Git checkout, run `node packages/contract/type-surface.js`.
The [report generator](../../packages/contract/type-surface.js) emits JSON
with all entry points, the proposed root names and the import paths of
each TypeScript symbol. It follows aliases in the declaration program.
File references cover named imports, named re-exports and qualified
`import()` types in tracked TypeScript and JavaScript, including JSDoc
under `packages/`. Namespace access, generated consumers, inferred types
and external applications can add migration work.

Across 27 paths, 261 names have no matching runtime value at that path.
They resolve to 130 distinct symbols. Of those, 121 are types and nine
are values forwarded through type-only exports. For example, the SDK
allows `typeof` on a type-only import of `operations`. A caller that
executes or iterates it must import the value from contracts.

| Root type-only names | Count | Suggested import |
| --- | ---: | --- |
| Booking plans, inputs, receipts and other wire contracts | 27 | `reserve-contracts` |
| Readers, transactions, rows and events | 16 | `reserve/storage` |
| Plugin and policy types excluding the shared event | 7 | `reserve/extensions` |
| Root only | 17 | Keep accessible to hosts during migration |

The 50 aliases refer to the same underlying declarations. Eight library
files moved to the specific paths. The probe maps the engine root to a
virtual declaration retaining 17 type-only names and all 24 runtime values.
All first-party public declarations compile with that mapping. As a
negative control, also removing `ReserveOptions` produced TS2305 in
the Payload declaration. This trial is independent of the three-value
host prototype. It does not change installed exports.

Three checked-in consumers still exercise 1.x aliases. A migration would
move `Storage` in the calendar example to `reserve/storage`, and
`BookingStep` and `BookingPlan` in the engine and waitlist examples
to contracts. Preserve these imports in 1.x. There is no runtime size
saving from deleting type aliases.

The [first booking](../../packages/experiments/api-core/first-booking.ts)
uses a PostgreSQL pool, a configured catalog and a trusted principal.
It imports zero named Reserve types. Contextual typing supplies the plugin
callback, request and receipt. The isolated test checks the confirmation
deadline and idempotent replay. Policy codes remain runtime validated.
A hyphen in a policy code passed string type checking and failed at startup.
The policy declarations now show the accepted pattern.

| Interface | Members | Required |
| --- | ---: | --- |
| `ReserveOptions` | 11 | `storage` |
| `RequestContext` | 10 | `scope`, `principal` |
| `Rules` | 9 | None |
| `ReservePlugin` | 5 | `name` |
| `EngineOptions` | 23 | `actor`, `storage` |
| `Reader` | 5 | All five reads |
| `Storage` | 7 | Five reads and `transaction` |
| `Transaction` | 23 | 22 methods, with optional `appendDeliveries` |

Keep the public transaction intact so a booking and its delivery jobs
share the same commit. Narrow the callback types internally. Polling,
health and dead-letter listing each see one method. A schedule replacement
sees two. Leasing and completing a delivery each see four, with event
lookup reserved for leasing and head lookup for completion. Only the
append path uses the optional bulk write. The
[compile checks](../../packages/contract/capabilities.ts) reject access
across responsibilities. These restrictions apply at compile time only.

### Availability planning and adapter reads

`search` and `findPlans` now use the same grid generator and step builder
in `rangeService`. Search keeps its fast fixed-duration check. The planner
retains multi-step backtracking and its work budget. Both exact queries
already share preparation and assessment. Internal helpers for claim
lookup, resource lookup and catalog checks accept only the reader methods
they use. The public storage interfaces are unchanged.

A local comparison against `1cceda9` matched all 2,160 structured results
and work counters. The matrix covered four time zones (UTC, Warsaw, Lord
Howe and New York), five dates around daylight saving transitions, three
duration modes, two party sizes and two cutoffs. Each combination exercised
five search projections and both planner projections on one and two steps.
The existing parity suite separately checks actual booking decisions.

Series availability and move previews share the catalog reader previously
used only by native PostgreSQL. Repeated selections reuse services and
resources within a single pass. A new preview starts with an empty cache.
A caller supplying a custom reader must provide snapshot consistency if
concurrent edits matter. The cache cannot make independent reads atomic.
Writes keep their own locking and revalidation.

- A 100-visit memory fixture went from 100 service and 100 resource reads
  to one each. Occupancy was checked 100 times in both runs. A subsequent
  preview saw a newly deactivated resource.
- The Payload SDK tests count one Local API lookup per catalog collection
  for a three-visit preview and again for a two-visit move. Both layouts
  passed on Payload 3 and 4 with PostgreSQL and SQLite.
- The [series benchmark](../../packages/benchmarks.md#recurring-bookings-on-postgresql)
  ran 21 measured rounds on Node 24.22.3 and PostgreSQL 17.12. Median driver
  calls for 1, 10 and 100 visits were 6, 15 and 105 for availability and
  10, 19 and 109 for moves. This preserves the previous native query counts.

### Package decisions

| Package | Recommendation |
| --- | --- |
| Engine | Keep the reusable factory for scoped adapters. Group worker methods in the private host trial. |
| Contracts | Keep validation and route definitions independent of storage and the engine. |
| SDK | Keep the browser installation limited to contracts. The archive test runs without the engine. |
| Testing | Keep fixtures and adapter verification outside runtime dependencies. |
| PostgreSQL | Retain explicit transaction ownership and the separate pg peer. |
| Payload | Keep CMS dependencies optional for other hosts. Exercise both supported major lines. |
| Booking window | The strongest consolidation candidate. Trial an engine policy subpath before retiring a package. A forwarding package would still require releases. |
| Webhooks | Keep signing and delivery reusable by waitlist and booking consumers. |
| Calendar | Keep Google, Microsoft, export and PostgreSQL imports separate. Credential ownership stays with the host. |
| Recurrence | Keep optional. Investigate separating pure previews from the native PostgreSQL entry before adding another package. |
| Waitlist | Keep optional. Its journal, offer deadlines and queue ordering have their own transactional requirements. |

### Payload allocation replacement

Payload 3 issued concurrent queries on one PostgreSQL connection during
bulk deletion. Serial Local API calls removed the warning but raised the
Payload 4 median for 12 allocations from 53.62 to 98.00 ms in the initial
comparison. The research branch now deletes the default derived rows in
one statement on the request transaction, scoped by tenant and claim.
The returned count must equal the previous allocation count. A collection
with configured hooks retains sequential Local API deletes.

The [final comparison](../../packages/benchmarks.md#indexed-allocation-replacement)
used Node 24.22.3, Payload 4.0.0-beta.14 and PostgreSQL 17 in Docker.
The baseline is the adapter from `07c17c3`, before serialization. Both
columns in each pair come from the same run. Each row represents 40
measured reschedules per variant and one sequential client.

| Allocations | Baseline p50 ms | Current p50 ms | Baseline p95 ms | Current p95 ms |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 21.73 | 18.66 | 30.92 | 23.72 |
| 4 | 29.82 | 26.16 | 36.13 | 34.17 |
| 12 | 46.06 | 42.48 | 53.48 | 49.25 |

All 288 moves including warm-ups passed the occupancy assertions. These
short local runs cannot establish production tail latency. They cover
the default collection. Custom collection hooks retain the slower path.
The SQL path bypasses the Local API, including any external wrappers on
`payload.delete`. Treat the allocation collection as an internal index.
Use booking events for business integrations.

Tests cover an error on the second replacement insert, an unexpected
extra row, another scope with an identical claim reference and rejection
by the second delete hook. Each failure rolled back and allowed retry.
The PostgreSQL warning was absent on the final Payload 3 run.

### Trial package layout

Run `node packages/experiments/api-core/packaging.mjs` after building.
It constructs a disposable consumer tree from compiled modules, checks
strict TypeScript imports and runs 64 existing tests with rewritten
imports. No published manifest changes. This is a source layout trial,
separate from the archive test of the current distribution.

- The engine can expose `reserve/booking-window` without changing the
  plugin implementation. Retiring the old path would break imports.
  Keep the standalone package in 1.7. Revisit at a major release if
  retiring the package reduces actual maintenance.
- `reserve-recurrence/preview` and the journal adapter worked without
  `pg`, its types or the PostgreSQL adapter. The preview declaration
  now uses the same pool-independent settings as the native root. This
  layout trial removes the native root. The [archive trial](#installation-cost-and-driver-types)
  below retains it and checks both adapter and native consumers.

### Installation cost and driver types

Run `npm run pack:local` and `node contract/install-footprint.js --trial`
from `packages`. The [probe](../../packages/contract/install-footprint.js)
uses a fresh consumer per row, disables lifecycle scripts and defaults
to offline npm. The trial uses tar to repack three local archives in a
temporary directory. It makes both pg and @types/pg optional peers in
PostgreSQL, recurrence and waitlist. Shipping manifests stay unchanged.

[All 11 package measurements and controls](./api-core-install.csv) used
Darwin arm64, Node 24.22.3, npm 11.19.1 and TypeScript 5.9.3. Installed
bytes count regular files excluding npm's hidden lockfile. External
counts include host packages. Each row includes the dependency closure.

| Consumer | External packages | Installed bytes |
| --- | ---: | ---: |
| Contracts | 0 | 19,973 |
| SDK | 0 | 26,556 |
| Engine | 0 | 241,382 |
| Testing | 0 | 261,706 |
| Booking window | 0 | 246,364 |
| Webhooks | 0 | 247,224 |
| Calendar | 0 | 285,732 |
| PostgreSQL | 17 | 3,458,004 |
| Recurrence | 17 | 3,513,001 |
| Waitlist | 17 | 3,502,998 |
| Payload with GraphQL | 93 | 71,989,919 |

Payload adds 283,609 bytes and zero external packages to its host.
The SDK needs only contracts. Neither the engine nor its standalone
plugins need an external runtime library. Keep the existing dependencies.

Both workflow adapter declarations used to reference native roots for
shared types. They now resolve through internal declarations. Strict
compilation with automatic type inclusion disabled checks that neither
adapter pulls in PostgreSQL or Node types. Both runtime imports also
worked in an extracted tree without the driver. This change alone adds
438 installed bytes across the two packages and leaves npm resolution
unchanged.

| Combined installation | Current bytes | Optional peers trial | Difference |
| --- | ---: | ---: | ---: |
| Recurrence and waitlist, using adapter paths | 3,557,995 | 361,169 | −3,196,826 |
| Payload SQLite with both workflows | 142,704,820 | 142,233,121 | −471,699 |

The trial kept all six Reserve packages in the first row, including
the native PostgreSQL adapter. External packages fell from 17 to zero.
SQLite already shared several dependencies. External packages fell
from 148 to the 134 in the base SQLite host. These checks cover installation
and strict compilation of the workflow adapters. The SQLite runtime
suite uses the normal workspace installation.

Keep automatic installation in 1.x. Both native roots compiled with
the default pg and @types/pg 8.23.1 and with the trial's explicitly
installed 8.20.0 pair. In an isolated negative control, native imports
without pg failed with TS2307. Supplying only pg 8.20.0 failed with
TS7016. Optional peers would shift a required installation step to
existing TypeScript consumers. Revisit this trade-off for a major
release or a separate native distribution.

### Private integration checks

The shared loader receives a separate timeout signal per refresh.
A Microsoft caller timing out left another caller free to complete with
the same token. A cooperative loader aborted and the next call retried.
A loader that ignores the signal can still hang. Both provider tests use
mock HTTP. No real credentials were used.

An isolated installation from locally generated tarballs exercised the
host with the existing PostgreSQL and waitlist adapters. Acceptance and
the booking read shared a transaction. The committed booking and retry
matched. This proves interoperability with the current adapters. A
migration that removes engine factories would still need adapter changes.

| Check | Passed |
| --- | ---: |
| Main suite including PostgreSQL 17 and Payload 4 | 390/390 |
| Payload 4 SQLite | 24/24 |
| Payload 3 SQLite | 24/24 |
| Payload 3 PostgreSQL | 34/34 |
| Trial package layout | 64/64 |
| Archive tests | 37/37 |
| Archive checksums | 11/11 |
| Isolated private host and Core tests | 12/12 |

Suites overlap. The local packages retain the baseline version for
testing and are separate from published artifacts.

## Observability and concurrency

Keep `createReserveMetrics` for operations, conflicts, planner work and
delivery attempts. The host prototype now records the time around the
entire transaction call, including pool acquisition and commit. A joined
booking operation can succeed while the enclosing call rejects and rolls
back. The PostgreSQL test verifies both observations and retry even when
the exporter throws. A rejected call during a disconnect may have an
unknown commit outcome. Never label every rejection as a rollback.

The private sample exposes duration and a bounded outcome only. Keep
scope, booking IDs and command keys out of metric labels. Track lock
waits and commit duration separately in adapter diagnostics before
adding public metrics. Keep asynchronous exporters off the write path.

A local probe submitted 32 independent mocked Google availability reads
with distinct credentials and one event loop turn per HTTP call. Peak
in-flight requests were 32 unbounded, 4 with p-limit 2.3.0 and 4 with
p-map 2.1.0 at concurrency four. All returned the expected bindings.
These versions were already installed transitively. No new dependency
is required by the engine. A host should declare its chosen library directly.

- [p-limit](https://github.com/sindresorhus/p-limit) fits independent
  jobs sharing a process-wide cap when the host reuses one limiter.
- [p-map](https://github.com/sindresorhus/p-map) fits one bounded batch.
- [p-queue](https://github.com/sindresorhus/p-queue) also supports a cap on
  starts per time interval. This option was reviewed only.

None of these local limits coordinates multiple processes. Defer a Core
limiter until real provider traffic demonstrates a remaining requirement.

## Booking outbox writes

The optional `Transaction.appendDeliveries` method adds one TypeScript
adapter capability. Existing implementations can keep the per-row loop.
Native PostgreSQL takes ordered advisory locks, reads heads in a new
READ COMMITTED statement and writes all jobs in a third statement.
Combining the first two would let a waiting writer use a stale snapshot.
The engine owns revision checks, delivery keys and deadlines on both paths.
A series journal that spreads the native transaction retains individual
writes because the native bulk method is non-enumerable.

The [paired benchmark](../../packages/benchmarks.md#booking-outbox-writes)
reduced client calls from 58 to 13 with 16 consumers. No schema change
or new runtime export is required. Review this optional contract with
adapter authors before release, particularly wrappers that forward methods.

Keep waitlist delivery separate. Its 90-second lease, expiry-aware retries
and stale offer checks address time-limited offers. Booking deliveries
use configurable jitter and can block successors until a dead letter is
resumed. Preserve receipts for deduplication and events needed by pending
jobs. The earlier waitlist WAL measurements cover a separate write path.

## Waitlist entry and event writes

The [shared commands](../../packages/waitlist/src/operations.ts) build the event
once from the new entry state. The [public adapter](../../packages/waitlist/src/adapter.ts)
keeps the existing insert or save followed by enqueue for Payload and custom
journals. Native PostgreSQL inserts the event from the row returned by the
entry write and requires exactly one event. The command receipt stays in the
same transaction. Lease handling and priority selection are unchanged.

The [comparison](../../packages/benchmarks.md#waitlist-entry-and-event-writes)
reduced a successful join, match and accept sequence from 41 to 38 calls.
The separate contention tests covered 126 measured races per transaction
mode with exact plans and windows at 1, 8 and 16 clients. A 12-second
diagnostic run used two processes, 16 clients and four queues. The
[SQL audit](../../packages/contract/waitlist-integrity.sql) found zero
discrepancies across 253 races plus one warm-up, including 4,064 entries,
1,016 accepted bookings and 6,096 waitlist events. Longer paired runs
are needed to assess sustained throughput and tail latency.

## Release recommendation

Keep the 11 packages and current public paths for 1.7. Prioritize indexed
write integrity and host-side transaction diagnostics. The private Host
type separates requests and worker methods. The sample checkout reuses
one configured factory across requests, binding storage on each transaction.
A smaller root remains a possible major-version change. Retain all current
aliases until a complete application migration demonstrates a net benefit.

## Reproduce

Use Node 24.22.3 and a clean workspace with the parent dependencies installed.

```sh
cd packages
npm run build
cd experiments/api-core
npm ci --ignore-scripts
npm test
```

The PostgreSQL tests install schemas and write fixtures. Set
`RESERVE_TEST_PG` to an isolated disposable database at
`127.0.0.1` named `reserve_contract` to include them. Without the variable the three
database tests skip. Coverage includes 13 core operations, grant checks,
rollback, retry and replay. Series and waitlist HTTP calls are outside
this prototype.
