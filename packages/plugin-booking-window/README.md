# @akariworks/reserve-booking-window

Minimum notice and booking horizon policies for Reserve. Pass the plugin in the plugins array when creating the engine.

Stable 1.2.0 is available as [@akariworks/reserve-booking-window](https://www.npmjs.com/package/@akariworks/reserve-booking-window) on npm. For this release candidate, use the matching 1.3.0-rc.6 archives.

```sh
npm install @akariworks/reserve-booking-window@1.2.0
```

```ts
import { bookingWindow } from '@akariworks/reserve-booking-window'
const policy = bookingWindow({ minimumNoticeMinutes: 10 })
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/plugin-booking-window) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
