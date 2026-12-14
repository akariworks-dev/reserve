# @akariworks/reserve-payload

Experimental Payload CMS 4 adapter and HTTP handlers for Reserve. Requires Payload 4 beta and the matching database adapter. For Payload 3, use the separate [plugin guide](https://akariworks.dev/reserve/getting-started/).

Stable 1.2.0 is available as [@akariworks/reserve-payload](https://www.npmjs.com/package/@akariworks/reserve-payload) on npm. For this release candidate, use the matching 1.3.0-rc.1 archives.

```sh
npm install @akariworks/reserve-payload@1.2.0
```

```ts
import { reservationPlugin, createPayloadStorage } from '@akariworks/reserve-payload'
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/payload) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
