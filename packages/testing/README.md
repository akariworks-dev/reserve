# @akariworks/reserve-testing

In-memory storage and storage contract checks for Reserve tests. Use disposable in-memory data in tests. Production deployments require durable storage.

Stable 1.2.0 is available as [@akariworks/reserve-testing](https://www.npmjs.com/package/@akariworks/reserve-testing) on npm. For this release candidate, use the matching 1.3.0-rc.6 archives.

```sh
npm install -D @akariworks/reserve-testing@1.2.0
```

```ts
import { memoryStorage, verifyStorage } from '@akariworks/reserve-testing'
const storage = memoryStorage({ resources: [], services: [] })
await verifyStorage(storage)
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/testing) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
