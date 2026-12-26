# @akariworks/reserve-postgres

Native PostgreSQL storage and transaction adapter for Reserve. Provide a pg Pool and a storage scope. Review the schema setup and transaction guide before deployment.

Stable 1.10.0 is available as [@akariworks/reserve-postgres](https://www.npmjs.com/package/@akariworks/reserve-postgres) on npm.

```sh
npm install @akariworks/reserve-postgres@1.10.0 pg@8
```

On the 2.0 development branch, `pg` and `@types/pg` are optional peers.
Native PostgreSQL hosts install `pg@8` directly. TypeScript hosts also
install `@types/pg@^8.20.0` as a development dependency.

```ts
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
```

When upgrading an existing 2.0 RC database, run the updated `installPostgres(pool)`
during a maintenance window before deploying the reader. Owner queries require
the new `reserve_core.owner_activity_upper_bound_v1(jsonb)` function. Building the owner
activity index can block writes.

In 2.0, `createPostgresStorage` combines inserts for standalone bookings
and holds with explicit resources by default. Set `combineWrites: false`
to restore separate writes. For these creations without owner quotas,
`combineReads` also combines the receipt lookup and preliminary service
read. It defaults to false. Compare end-to-end latency at your pool size
before enabling `combineReads: true`. The default locking
mode remains `resource`. Experimental `resource-time` locking lets standalone
fixed-resource creations on the same day use separate five-minute UTC
buckets. Buffered intervals and required pools count toward the lock
budget. See the [integration guide](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#experimental-postgresql-locking-in-20)
for fallback and compatibility details.
The optional `prepared: true` names adapter queries inside native storage
transactions. Verify support for session prepared statements in your
pooling proxy before enabling it.

Use `onCheckout({ waitMs, acquired, heldMs, commitMs })` to observe each native storage
transaction's attempt to acquire a client, including failed attempts.
The duration covers `pool.connect()`, including any connection setup.
A failed BEGIN still counts as acquired. `heldMs` runs from acquisition
to the release attempt, including rollback or commit. It is null if
acquisition failed. `commitMs` measures the COMMIT request through its
response or failure and is null if COMMIT was never attempted.
The callback runs after cleanup. Observer failures do not change the
transaction result. Direct pool reads and caller-owned transactions are
outside this measurement.

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [PostgreSQL](https://akariworks.dev/reserve/postgres/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/postgres) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
