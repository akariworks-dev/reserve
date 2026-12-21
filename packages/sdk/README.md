# @akariworks/reserve-sdk

Typed HTTP client for Reserve availability and bookings. Connect a browser application to the Reserve HTTP handlers.

Stable 1.10.0 is available as [@akariworks/reserve-sdk](https://www.npmjs.com/package/@akariworks/reserve-sdk) on npm.

```sh
npm install @akariworks/reserve-sdk@1.10.0
```

```ts
import { createReserveClient } from '@akariworks/reserve-sdk'
const client = createReserveClient({ baseURL: '/api' })
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [TypeScript SDK](https://akariworks.dev/reserve/rest-api/#typescript-sdk) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/sdk) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
