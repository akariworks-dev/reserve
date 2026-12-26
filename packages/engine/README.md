[![AKARI Works — Reserve](https://raw.githubusercontent.com/akariworks-dev/reserve/main/assets/reserve-banner.svg)](https://akariworks.dev/reserve/)

# @akariworks/reserve

TypeScript engine for resource availability, slot holds and bookings. Provide a storage adapter and create a scoped booking API for each request.

[Playground](https://akariworks.dev/reserve/playground/) · [AI & Agents](https://akariworks.dev/ai/#reserve-booking)

Stable 1.10.0 is available as [@akariworks/reserve](https://www.npmjs.com/package/@akariworks/reserve) on npm.

```sh
npm install @akariworks/reserve@1.10.0
```

```ts
import { createReserve } from '@akariworks/reserve'
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

In the 2.0 RC source build, point your editor at `dist/settings.schema.json` or `dist/constraints.schema.json` inside the engine package to check the corresponding configuration object. The engine also checks JavaScript object prototypes and the 128 UTF-16 code unit limit for calendar identifiers.

[Documentation](https://akariworks.dev/reserve/) · [Quick start](https://akariworks.dev/reserve/getting-started/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/engine) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
