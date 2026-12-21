# @akariworks/reserve-webhooks

Signed webhook delivery for committed Reserve booking events. Register the plugin with a destination and secret, enable its outbox consumer and schedule delivery.

Stable 1.10.0 is available as [@akariworks/reserve-webhooks](https://www.npmjs.com/package/@akariworks/reserve-webhooks) on npm.

```sh
npm install @akariworks/reserve-webhooks@1.10.0
```

```ts
import { webhooks } from '@akariworks/reserve-webhooks'
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

[Documentation](https://akariworks.dev/reserve/) · [Webhook delivery](https://akariworks.dev/reserve/engine-delivery/#register-plugins) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/plugin-webhooks) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
