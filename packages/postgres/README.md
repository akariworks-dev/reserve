# @akariworks/reserve-postgres

Native PostgreSQL storage and transaction adapter for Reserve. Provide a pg Pool and a storage scope. Review the schema setup and transaction guide before deployment.

```sh
npm install @akariworks/reserve-postgres@1.2.0-rc.2 pg@8
```

```ts
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
```

Use matching Reserve versions across your application. This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/postgres) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
