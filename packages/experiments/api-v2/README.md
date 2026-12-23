# Reserve 2.0 distribution trial

**Decision for 2.0.** Give checkout a request-only binding. Keep catalog
administration and the outbox on the trusted host. The private distribution
is a design pilot.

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

The [paired scenario](./compare.mjs) compares the built workspace with its isolated archives.
Use `--clinic` to apply the [host migration patch](./clinic.patch) to a temporary copy of the demo.
The [earlier measurements](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/experiments/api-v2/README.md#historical-comparison) use an older API.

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
