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

## Next experiments in order

1. Switch waitlist validation imports to its existing contracts dependency.
   Verify error identity and replay in both adapters. Preserve 1.x aliases.
2. Prototype a single series planning session around the six planning
   helpers listed in the inventory. Compare ordering, locks, exclusion of
   moved visits, buffers and calendar coverage against the current path.
3. Exercise credential timeout and rotation against real calendar clients.
   Measure concurrent outbound calls across independent credentials.
   Core has no global concurrency limit across keys. Evaluate existing
   limiters if saturation appears. Require a second use case before building
   a shared library.
4. Rehearse a host and an adapter migration from packed 1.x artifacts.
   Decide on a major version only after measuring the remaining changes.

## Reproduce

Use Node 24.22.3 and a clean workspace with the parent dependencies installed.

```sh
cd packages
npm run build
cd experiments/api-core
npm ci --ignore-scripts
npm test
```

The PostgreSQL test installs the schema and writes fixtures. Set
`RESERVE_TEST_PG` to an isolated disposable database at
`127.0.0.1` named `reserve_contract` to include it. With PostgreSQL 17,
strict TypeScript and all eight tests passed. Without the variable the
database test skips. Coverage includes 13 core operations, grant checks,
rollback, retry and replay. Series and waitlist HTTP calls are outside
this prototype.
