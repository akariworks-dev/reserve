# @akariworks/reserve-contracts

Shared request, receipt and operation types for Reserve. Use these types in browser and server code to keep the reservation protocol consistent.

Stable 1.10.0 is available as [@akariworks/reserve-contracts](https://www.npmjs.com/package/@akariworks/reserve-contracts) on npm.

```sh
npm install @akariworks/reserve-contracts@1.10.0
```

```ts
import type { BookingPlan, Receipt } from '@akariworks/reserve-contracts'
```

Use matching Reserve versions across your application. For a source build, follow the [local archive instructions](https://github.com/akariworks-dev/reserve/blob/main/packages/integration.md#build-from-source). This package ships ES modules and TypeScript declarations.

### Command schemas in the 2.0 RC source build

Use the JSON Schema 2020-12 files under `dist/commands/` to check a request body in an editor or API client.

| File | Operations |
| --- | --- |
| `change.schema.json` | `bookings.confirm`, `bookings.cancel`, `holds.release` |
| `entryChange.schema.json` | `waitlist.accept`, `waitlist.decline`, `waitlist.leave` |
| `seriesRef.schema.json` | `series.get` |
| `seriesRange.schema.json` | `series.previewCancellation` |
| `previewMove.schema.json` | `series.previewMove` |

The server checks ownership, current revisions, actual series length and local times. It limits identifiers to 128 UTF-16 code units, so a client counting Unicode code points can accept a longer identifier. The SDK does not load these files.

[Documentation](https://akariworks.dev/reserve/) · [HTTP API](https://akariworks.dev/reserve/rest-api/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/contracts) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
