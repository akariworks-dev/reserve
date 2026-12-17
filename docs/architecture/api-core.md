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
provides grants. A joined binding exposes request and admin methods only.
The wrapper checks joined storage when resolving a scope. The host still
owns the lifetime of the transaction and must use the correct database.
Grouping worker methods changes existing call sites even for hosts that
import only `createReserve`.

### Where the 24 root values could live

| Values | Decision |
| --- | --- |
| `createReserve`, `ReservationError`, `ConfigurationError` | Keep these three in the host prototype. Preserve error identities. |
| `fields`, `id`, `instant`, `mapOperations`, `normalizePlan`, `operations`, `requireThat` | Already available from `reserve-contracts`. Start with waitlist imports. |
| `PermanentDeliveryError`, `cancellationWindow`, `ownerQuota`, `requireCalendar`, `rescheduleWindow` | Already available from `reserve/extensions`. |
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

A TypeScript symbol comparison followed aliases in the declaration
program. Of 67 type-only root names, 50 resolve to the same symbol through
`reserve/storage`, `reserve/extensions` or `reserve-contracts`. Prefer
those paths in adapter, plugin and transport examples. Keep host settings,
request context and observer types easy to find at the root. Preserve
the type aliases in 1.x. The prototype's three runtime names alone do
not describe a complete TypeScript migration.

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

The Payload 3 PostgreSQL test reproducibly emitted a pg warning during
multi-line claim changes. Payload 3 maps bulk deletion over documents in
parallel. Indexed updates now check the scoped row count before deleting
rows sequentially through the Local API on the same request. The warning
disappeared in the rerun. Injecting a failure on the second delete
restored the original claim and both allocations, and retry succeeded.
This costs one Local API delete per allocation. Benchmark large indexed
claims before adopting this change in a release.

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
| Main suite including PostgreSQL 17 and Payload 4 | 383/383 |
| Payload 4 SQLite | 22/22 |
| Payload 3 PostgreSQL | 32/32 |
| Archive tests | 36/36 |
| Archive checksums | 11/11 |
| Isolated private host and Core tests | 11/11 |

Suites overlap. The local packages retain the baseline version for
testing and are separate from published artifacts.

## Release recommendation

Keep the 11 packages and existing entry points for 1.7. Prioritize a
benchmark of indexed allocation writes, then test scoped adapter migration
and a booking-window subpath in isolation. Consider a major release only
if the resulting API eliminates real integration work.

For observability, combine the existing metrics observer with optional
listeners in the host. Measure concurrent outbound calls across independent
credentials before adding a limiter. Core has no global limit across keys.
Compare existing limiters and confirm a second consumer before building a
new library.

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
`127.0.0.1` named `reserve_contract` to include them. Without the variable both
database tests skip. Coverage includes 13 core operations, grant checks,
rollback, retry and replay. Series and waitlist HTTP calls are outside
this prototype.
