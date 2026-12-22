# Reserve 2.0 distribution trial

**Decision for 2.0.** Give checkout a request-only binding. Keep catalog
administration and the outbox on the trusted host. The private distribution
is a design pilot. The measurements below the pilot describe earlier trials.

The [builder](./trial.mjs) creates private local archives from a built
checkout. It uses the engine's own host, admin, storage, extensions,
adapter and worker exports. It installs the ten archives outside the workspace
using their own entry points, including Booking Window in extensions. The version
`2.0.0-experiment.0` only identifies temporary files. The builder removes
its working directory on exit and has no publishing step.

## Host example

Provision the catalog and this application table before handling requests.
The application authenticates the principal and chooses the scope.

```sql
CREATE TABLE checkout_orders (
  scope text NOT NULL, principal text NOT NULL, purchase text NOT NULL,
  booking text NOT NULL, PRIMARY KEY (scope, principal, purchase),
  UNIQUE (scope, booking)
)
```

```ts
import type { Pool } from 'pg'
import type { Host } from '@akariworks/reserve'
import { requirePostgresCommit, withPostgresScope } from '@akariworks/reserve-postgres'

export function checkout(pool: Pool, inTransaction: Host['inTransaction']) {
  return async (scope: string, principal: string, key: string, startTime: string) =>
    requirePostgresCommit(await withPostgresScope(pool, async tx => {
      const session = inTransaction(tx).forRequest({ scope, principal })
      const receipt = await session.bookings.create({
        key,
        plan: { steps: [{ id: 'visit', resourceIds: ['staff0'], serviceId: 'visit', startTime }] },
      })
      const values = [scope, principal, key, receipt.id]
      const inserted = await tx.query(
        'INSERT INTO checkout_orders (scope, principal, purchase, booking) VALUES ($1,$2,$3,$4) ' +
        'ON CONFLICT (scope, principal, purchase) DO NOTHING', values)
      if (!inserted.rowCount) {
        const match = await tx.query(
          'SELECT 1 FROM checkout_orders WHERE scope=$1 AND principal=$2 AND purchase=$3 AND booking=$4',
          values)
        if (!match.rowCount) throw Error('Order already bound to another booking')
      }
      return receipt
    }))
}
```

Compile options once with `createReserve` and pass only `reserve.inTransaction`
to `checkout`. The host owns the SQL scope and transaction outcome. A retry
uses the same purchase key and intent. Keep order bindings immutable and
retain journal receipts through the retry window. A surviving order with a
different booking aborts a new write. Delivery and management run on
independent storage under `reserve.outbox`. The engine retains long method names such as
`reserve.outbox.inspectOutbox` to isolate the cost of regrouping.

The root exports `createReserve`, `ReservationError` and `ConfigurationError`.
Its eight type-only names are `Host`, `ReserveOptions`, `RequestContext`,
`Settings`, `BookingDefinition`, `CalendarSnapshot`, `ReserveObservation`
and `ReserveObserver`. Replace the previous host type `Reserve` with
`Host` when migrating the grouped methods.

## Checkout verification

The [test](checkout.mjs) runs the SQL and TypeScript above from a fresh
installation. Two concurrent submissions converge on one order. A changed
intent fails with `key_reused`. An earlier order bound to a different
booking rolls back the claim, allocations, command, event and delivery.
A booking policy receives frozen steps, allocations, time and time zone.
Replays bypass it. Only an explicit outbox drain invokes the consumer.
The host supplies trusted code. These checks cover the data passed to a
callback and cannot prohibit network access through its own dependencies.

The grouped outbox run checked 30 entry points, 104 runtime names and
222 type-only names including `ReserveOutbox` under `reserve/worker`.
The engine now groups the methods itself. The trial does not rewrite
worker calls. A separate install of SDK and contracts type-checks and imports
all three clients without the engine, drivers or Node type dependencies.
The checkout requires two Reserve paths and receives its binding from
the composition root. The prior example constructed the whole host and
returned a booking without persisting an application order.

## Migration map

The workspace exposes the three runtime names and eight host types
listed above. The isolated consumer imports all five engine subpaths
listed below and compiles their declarations without a database driver.
The builder no longer rewrites engine imports in adapters or consumers.

Paths omit `@akariworks/`. Existing storage, request, policy, transaction
and HTTP semantics come from the research branch.

| Need | Trial import or call |
| --- | --- |
| Construct the host | `reserve` |
| Bind an existing transaction | `reserve.inTransaction(tx)` |
| Poll, dispatch, inspect or resume deliveries | `reserve.outbox` on the independent host |
| Low-level factories and `EngineOptions` | `reserve/adapter` |
| Validation, capacity analysis, imports and catalog management | `reserve/admin` |
| Metrics, dispatch helpers, `ReserveOutbox` and worker reports | `reserve/worker` |
| Booking windows | `bookingWindowPolicy` from `reserve/extensions` |
| Policies, constraints, plugin types and permanent delivery errors | `reserve/extensions` |
| Storage types, allocations and effective status | `reserve/storage` |
| Shared wire types and input validation | `reserve-contracts` |
| Driver-free series previews | `reserve-recurrence/preview` |
| Custom journals | `reserve-recurrence/adapter` and `reserve-waitlist/adapter` |

PostgreSQL, recurrence and waitlist make `pg` and `@types/pg` optional
peers in the workspace. Native PostgreSQL hosts must install the driver
and supply its declarations for TypeScript. The preview and custom journal
installation contains six Reserve packages and no external packages.
The trial uses the workspace preview entry, declarations and optional
peers directly. Installing recurrence alone brings four Reserve packages,
including the PostgreSQL adapter, with no external packages.

## Historical comparison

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
A general migration tool and a rehearsal with an external application
remain open. No Core dependency was added to a Reserve package.

## Reproduce

Use Node 26.13.1 with native Temporal, installed workspace dependencies and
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

## Historical clinic migration

[The migration patch](clinic.patch) applies only to a temporary copy of the
clinic. The baseline uses the workspace 1.x API. The candidate installs six
private archives and uses the same underlying engine. Across eight JavaScript
files the patch adds 14 lines and removes 15 in three files.

| Metric | Baseline | Candidate |
| --- | ---: | ---: |
| Lines | 1,151 | 1,150 |
| Bytes | 48,980 | 48,971 |
| Reserve import statements | 11 | 11 |
| Distinct Reserve import paths | 9 | 9 |
| In-memory tests | 7/7 | 7/7 |

The clinic can replace the curried factory with a single constructor.
`reserve.inTransaction(tx).forRequest(context)` makes the transaction
explicit where the host also writes orders through `tx.client`. The host
still owns the transaction and supplies configuration to the series handler.
Moving the booking window into the engine saves one package dependency.
Grouping worker methods adds repetition such as `reserve.outbox.drainOutbox`.
The series UI still consumes `series-support`. Keep the 1.x API for now and
evaluate explicit transaction binding independently before removing factories.

On PostgreSQL 17 both sources passed recovery into both targets (4/4).
Each source exercised rollback, concurrent duplicate submissions and a lost
delivery acknowledgement. Each target started from a separate database
cloned from that source with one retry and two blocked deliveries. Checks
covered receipt replay, ownership, moving and cancelling the visit, five
ordered inbox revisions, released capacity, HTTPS patient sessions and
recurring visits. This tests application changes on cloned data within one
cluster. Live mixed writers and historical npm versions remain untested.
The ordinary 1.x logical backup and restore rehearsal also passed separately.

A short local HTTP run used four concurrent clients, five seconds of warmup
and two eight-second windows per installation on separate fresh clusters.

| Metric | Baseline | Candidate |
| --- | ---: | ---: |
| Measured search/book/view/cancel cycles | 688 | 696 |
| Booking p95 by window (ms) | 35.50, 34.55 | 35.50, 34.63 |
| Verified cycles including warmup | 868 | 904 |
| Failed writes | 0 | 0 |

Both runs verified final row counts, cancelled orders, zero allocations and
four delivered revisions per cycle. One run per variant cannot establish a
performance improvement.

Run from `packages` after building. Use an isolated local instance as above
with permission to create databases. Without PostgreSQL only the in-memory
checks and source measurements run. Omit `--soak` to skip HTTP load.

```sh
export RESERVE_WINDOWS=2 RESERVE_WINDOW_SECONDS=8
node experiments/api-v2/trial.mjs --clinic --soak
# Point RESERVE_TEST_PG at another fresh instance for the baseline.
node contract/clinic-soak.js
```
