# @akariworks/reserve-sdk

Typed HTTP client for Reserve availability and bookings. Connect a browser application to the Reserve HTTP handlers.

```sh
npm install @akariworks/reserve-sdk@1.2.0-rc.1
```

```ts
import { createReserveClient } from '@akariworks/reserve-sdk'
const client = createReserveClient({ baseURL: '/api' })
```

Use matching Reserve versions across your application. This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/sdk) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
