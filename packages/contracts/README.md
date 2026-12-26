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
| `bookingPlan.schema.json` | The `plan` field shared by booking, hold, availability, series and waitlist operations |
| `bookingRef.schema.json` | `bookings.get` |
| `create.schema.json` | `bookings.create`, `holds.create` |
| `convert.schema.json` | `holds.convert` |
| `check.schema.json` | `availability.check` |
| `search.schema.json` | `availability.search` |
| `findPlans.schema.json` | `availability.findPlans` |
| `evaluate.schema.json` | `availability.evaluate` |
| `previewReschedule.schema.json` | `bookings.previewReschedule` |
| `reschedule.schema.json` | `bookings.reschedule` |
| `entryRef.schema.json` | `waitlist.get` |
| `join.schema.json` | `waitlist.join` |
| `change.schema.json` | `bookings.confirm`, `bookings.cancel`, `holds.release` |
| `entryChange.schema.json` | `waitlist.accept`, `waitlist.decline`, `waitlist.leave` |
| `previewSeries.schema.json` | `series.preview` |
| `createSeries.schema.json` | `series.create` |
| `seriesRef.schema.json` | `series.get` |
| `seriesRange.schema.json` | `series.previewCancellation` |
| `previewMove.schema.json` | `series.previewMove` |
| `occurrenceChange.schema.json` | `series.changeOccurrence` |
| `cancelSeries.schema.json` | `series.cancel` |
| `rescheduleSeries.schema.json` | `series.reschedule` |
| `startWindow.schema.json` | The `window` field of `waitlist.join` |

These documents check structure. For example, `autoAssign` requires a plan definition and a reschedule takes exactly one of `plan` or `startTime`.

Use `normalizePlan` to prepare a plan for comparison. It preserves step order, sorts each step's resource IDs, defaults `guestCount` to 1 and converts times to UTC. The server and Effect check step ID uniqueness and the limit of 16 resource selections **across all steps**. JSON Schema only limits each resource list.

A waitlist window takes exactly one of `resourceIds` (choose one ID) and `resourceSets` (choose one complete set). From 2.0 RC.5, a window can contain 1–100 sets of 1–16 distinct IDs each. The server and Effect also enforce the overall limit of 100 distinct IDs and reject repeated sets even when their members are reordered. When every set is a singleton, the returned window uses `resourceIds`. Readers of `StartWindow` must handle both shapes.

An optional `window.additionalRanges` accepts 1 to 15 more `{ from, to }` pairs for the same service, resources, duration and guest count. The primary range and all additional ranges form one set of allowed starts. Ranges may arrive in any order, overlap or touch. Each includes its start and excludes its end.

The Effect schemas in the source tree and the server also check that calendar dates exist and retain a four-digit year in UTC, every target index is at least `fromIndex` (default 0), each range ends after it starts, and the earliest start and latest end span at most 88 elapsed days including gaps. These checks do not transfer to JSON Schema. For example, February 31 can match the timestamp pattern.

Search ranges include `from`, exclude `to` and span at most 90 calendar days. In `findPlans`, omit `steps` only when the server supplies a booking definition. The first step cannot specify a dependency or gap. The schema uses `prefixItems` for that step and `items` for the remaining steps. With Ajv 2020, set `strictTuples: false` for this document to allow the variable-length tuple. A step selects one resource from an ordered `anyOf` list or every resource in an `allOf` team. The server and Effect also check dependencies on earlier steps, gap bounds and the combined resource limits. Service-specific durations and availability depend on the catalog and caller permissions.

For series previews and creation, `sameAssignee` requires `autoAssign` and a plan definition. The server and Effect expand new series to check the 365-day span, excluded dates and local starts in the requested time zone. JSON Schema checks the shape and individual limits of the rule. For example, a weekly series allows up to 53 dates or a gap of up to 52 weeks. The combined span still needs validation.

The server checks ownership, current revisions, actual series length and local times. It limits identifiers to 128 UTF-16 code units, so a client counting Unicode code points can accept a longer identifier. The SDK does not load these files.

[Documentation](https://akariworks.dev/reserve/) · [HTTP API](https://akariworks.dev/reserve/rest-api/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/contracts) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
