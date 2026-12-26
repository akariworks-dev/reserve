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

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [PostgreSQL](https://akariworks.dev/reserve/postgres/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/postgres) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
