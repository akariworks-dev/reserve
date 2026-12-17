# Reserve 2.0 distribution trial

**Decision.** Keep the 1.x distribution for now. The trial makes the host
entry easier to explore and keeps workers out of joined operations. It also
requires application changes and increases the number of import paths.
Pilot the host interface in a real checkout before removing existing imports.

The [builder](./trial.mjs) creates private local archives from a built
checkout. It compiles the [host prototype](../api-core/host.ts) into
the engine, rewrites selected copies of adapter imports and tests, then
installs the archives outside the workspace. The version
`2.0.0-experiment.0` only identifies temporary files. The builder removes
its working directory on exit and has no publishing step.

## Host example

This example requires a provisioned PostgreSQL pool, a populated catalog
and a principal verified by the application.

```ts
import type { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { bookingWindow } from '@akariworks/reserve/booking-window'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'

export function checkout(pool: Pool, clock = Date.now) {
  const reserve = createReserve({
    clock,
    storage: scope => createPostgresStorage(pool, { scope }),
    rules: { holdMs: 300_000, pendingMs: 120_000 },
    plugins: [bookingWindow({ minimumNoticeMinutes: 30 })],
  })
  return (scope: string, principal: string, key: string, startTime: string) =>
    withPostgresTransaction(pool, async tx => {
      const session = reserve.inTransaction(tx).forRequest({ scope, principal })
      return session.bookings.create({
        key,
        plan: { steps: [{ id: 'visit', resourceIds: ['staff0'], serviceId: 'visit', startTime }] },
      })
    })
}
```

The host compiles options once. Ordinary requests use `reserve.forRequest`.
A joined binding exposes `forRequest` and `forAdmin`. It validates the
storage's joined flag at first use. The transaction owner commits or rolls
back. Delivery and management run on independent storage under
`reserve.outbox`. The prototype retains long method names such as
`reserve.outbox.inspectOutbox` to isolate the cost of regrouping.

The root exports `createReserve`, `ReservationError` and `ConfigurationError`.
Its eight type-only names are `Host`, `ReserveOptions`, `RequestContext`,
`Rules`, `BookingDefinition`, `CalendarSnapshot`, `ReserveObservation`
and `ReserveObserver`. Replace the previous host type `Reserve` with
`Host` when migrating the grouped methods.

## Migration map

Paths omit `@akariworks/`. Existing storage, request, policy, transaction
and HTTP semantics remain in the underlying 1.x implementation.

| Need | Trial import or call |
| --- | --- |
| Construct the host | `reserve` |
| Bind an existing transaction | `reserve.inTransaction(tx)` |
| Poll, dispatch, inspect or resume deliveries | `reserve.outbox` on the independent host |
| Low-level factories and `EngineOptions` | `reserve/adapter` |
| Validation, capacity analysis, imports and catalog management | `reserve/admin` |
| Metrics, dispatch helpers and worker report types | `reserve/worker` |
| Booking windows | `reserve/booking-window` replaces the standalone package |
| Policies, constraints, plugin types and permanent delivery errors | `reserve/extensions` |
| Storage types, allocations and effective status | `reserve/storage` |
| Shared wire types and input validation | `reserve-contracts` |
| Driver-free series previews | `reserve-recurrence/preview` |
| Custom journals | `reserve-recurrence/adapter` and `reserve-waitlist/adapter` |

PostgreSQL, recurrence and waitlist make `pg` and `@types/pg` optional
peers in this experiment. Native PostgreSQL hosts must install the driver
and supply its declarations for TypeScript. The preview and custom journal
installation contains six Reserve packages and no external packages.
The low-level factory still builds a flat 1.x binding for integration code.
The host interface does not remove that implementation or the version-matched
series support interface.

## Comparison

| Measure | Research branch 1.x at ef49b7b | Integrated trial |
| --- | ---: | ---: |
| Packages | 11 | 10 |
| Import paths | 27 | 30 |
| Root runtime names | 24 | 3 |
| Root type-only names | 67 | 8 |
| Runtime names across paths | 108 | 98 |
| Distinct runtime values in one installation | 90 | 90 |
| Type-only names across paths | 261 | 211 |

The extra paths group worker and adapter APIs and isolate preview imports.
Moving Booking Window trades its independent installation for one engine
subpath. The smaller root does not imply less engine code or faster startup.

The [paired scenario](./compare.mjs) runs on the built 1.x checkout and
the isolated candidate using a fixed clock, deterministic IDs and separate
memory stores. It compares all 13 operations, keyed replays, eight delivered
events and final journals. The two paths share domain logic. The comparison
detects packaging and binding regressions and cannot establish compatibility
with historical persisted data.

| Verification | Result |
| --- | ---: |
| Runtime imports and first-party declaration checks | 30/30 paths |
| Selected series, waitlist, host, checkout and Core tests | 113/113 |
| Payload 4.0.0-beta.14 PostgreSQL / SQLite | 34/34 and 24/24 |
| Payload 3.86.0 PostgreSQL / SQLite | 34/34 and 24/24 |

These are selected suites with overlapping cases. The tests use adapted
copies of the fixtures. Payload tests also access the installed internal
request helper for setup. The Payload consumer uses the workspace's
`skipLibCheck` convention. The comparison independently checks first-party
declarations. The migration rules handle only the selected source patterns.
A general migration tool, external host migration and upgrade or rollback
rehearsal remain open. No Core dependency was added to a Reserve package.

## Reproduce

Use Node 24.22.3 with npm 11.19.1, installed workspace dependencies and
the private Core experiment's dependencies available to npm. From `packages`
run the following commands. Each PostgreSQL run needs a fresh disposable
`reserve_contract` database on `127.0.0.1` supplied via `RESERVE_TEST_PG`.
Payload pushes schemas and the fixtures write data. Use a different database
instance for each major version.

```sh
npm run build
node experiments/api-v2/trial.mjs
# Switch RESERVE_TEST_PG to a fresh instance before running the next command.
node experiments/api-v2/trial.mjs --payload3
```

The default run checks the full selected suite with Payload 4. The second
repeats installation, comparison and Payload checks using the Payload 3
compatibility lockfile. SQLite runs in memory. Without `RESERVE_TEST_PG`
the database-specific PostgreSQL checks are skipped. npm runs offline by
default. Add `--prefer-offline` to allow missing dependencies to download.
