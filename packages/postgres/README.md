# @akariworks/reserve-postgres

Native PostgreSQL storage and transaction adapter for Reserve. Provide a pg Pool and a storage scope. Review the schema setup and transaction guide before deployment.

Stable 1.2.0 is available as [@akariworks/reserve-postgres](https://www.npmjs.com/package/@akariworks/reserve-postgres) on npm. For this release candidate, use the matching 1.3.0-rc.3 archives.

```sh
npm install @akariworks/reserve-postgres@1.2.0 pg@8
```

```ts
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/postgres) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
