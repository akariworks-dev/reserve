# Reserve reservation engine

Reserve manages schedules, holds, capacity and multi-resource bookings. The [standalone workspace](./packages/README.md) contains the engine, shared contracts, Payload 4 and native PostgreSQL adapters, client SDK, plugins and testing tools. Start with the [clinic demo](./packages/README.md#clinic-demo) or the [host integration guide](./packages/integration.md).

This project builds on [elghaied/payload-reserve](https://github.com/elghaied/payload-reserve) under the [MIT license](./LICENSE). Earlier pull requests and releases are available in the [original fork](https://github.com/wojtowicz-artur/payload-reserve).

## Payload 3 plugin

The repository root builds `@wojtowicz-artur/reservation-engine` for Payload CMS 3. Connect your own calendar or form with the [adapter SDK](./docs/adapters.md).

The [product website](./website/README.md) includes searchable guides and a booking demo that runs locally in the browser.

## Compatibility

The 5.0 release candidate targets `payload ^3.86.0`. Before publication, run `pnpm build` and `pnpm pack` and install the generated tarball in the host. See [getting started](./docs/getting-started.md), [database migrations](./migrations/README.md) and [release instructions](./docs/releases.md).

## Quick Start

```typescript
import { buildConfig } from 'payload'
import { payloadReserve } from '@wojtowicz-artur/reservation-engine'

export default buildConfig({
  collections: [/* your collections */],
  plugins: [payloadReserve()],
})
```

The plugin adds Services, Resources, Schedules, Reservations and Customers collections and exposes the booking API under `/api/reserve/*`. When upgrading, follow the [adapter migration guide](./docs/adapters.md).

Two things to know before going live:

- **Database:** Writes require transactions. Use a MongoDB replica set, SQLite with `transactionOptions: {}` or PostgreSQL. For upgrades review the [adapter migration templates](./migrations/README.md). See [Concurrent Bookings](./docs/concurrency.md).
- **Your own users collection:** set `userCollection`, tell the plugin who is staff (`staff: { roleField: 'roles', roles: ['admin'] }`) and supply an access rule for customers. See [Access control for customers](./docs/configuration.md#access-control-for-customers).

## Features

- **Bookings that cannot collide** — conflict detection with per-service buffers, capacity (`quantity`, per-guest or per-reservation), and a database lock for simultaneous bookers
- **Three duration types** — fixed, flexible (customer picks the end) and full-day
- **Multi-resource bookings** — one reservation across several resources, including pools a service always requires
- **Schedules** — weekly or one-off hours, exceptions and multi-day time off, in your business timezone
- **Configurable status machine** — your own statuses and transitions, with a cancellation notice period
- **Guest bookings** — no account needed; cancel by token
- **Slot holds** — claim multiple stages and their required pools with one token
- **Reservation revisions** — reject stale edits and cancellations
- **Transactional outbox** — deliver committed changes from a host worker
- **Retry-safe booking** — recover a committed receipt after losing the HTTP response
- **Lifecycle hooks** — seven hooks for email, payments and webhooks
- **Booking plans** — build stays, timed rentals and group series or claim the first available resource from a list
- **Observability** — optional OpenTelemetry spans, metrics and queue health checks
- **External UI adapters** — a typed Fetch client with request cancellation and structured HTTP errors
- **Public REST API** — availability, slots, book, cancel, holds
- **Multi-tenancy** — resource-owner mode, and support for `@payloadcms/plugin-multi-tenant` with per-tenant timezones
- **External calendars** — fold busy time from Google/Outlook sync or a legacy system into availability
- **12 languages**, fully typed, MongoDB / Postgres / SQLite

## Documentation

| Start here | |
|---|---|
| [Getting Started](./docs/getting-started.md) | Install, quick start, what gets created, upgrading |
| [Configuration](./docs/configuration.md) | Every plugin option with its default |
| [Examples](./docs/examples.md) | Salon, hotel, restaurant, events, Stripe, email |

| Booking | |
|---|---|
| [Collections](./docs/collections.md) | Fields of each collection, the delete guard |
| [Booking Features](./docs/booking-features.md) | Duration types, multi-resource, capacity, guest bookings |
| [Status Machine](./docs/status-machine.md) | Statuses, transitions, the hook chain |
| [Booking commands](./docs/booking-commands.md) | Safe checkout retries and durable receipts |
| [Reliable writes and delivery](./docs/reliability.md) | Revisions, transactional outbox, worker operation and rollout |
| [Slot Holds](./docs/slot-holds.md) | Holding a slot during checkout |
| [Staff Scheduling](./docs/staff-scheduling.md) | Auto-provisioned staff resources, time off |
| [Timezones](./docs/timezones.md) | Business and per-tenant timezones |

| Integrating | |
|---|---|
| [REST API](./docs/rest-api.md) | Endpoints, parameters, responses |
| [Hooks API](./docs/hooks-api.md) | The seven lifecycle hooks and when they fire |
| [Booking policies](./docs/policies.md) | Set a booking window or add a custom rule |
| [External UI adapters](./docs/adapters.md) | Upgrading from the built-in UI and integrating a calendar |
| [External Busy](./docs/external-busy.md) | Calendar sync and other busy-time sources |
| [Internationalization](./docs/i18n.md) | Bundled languages, overriding strings |

| Running it safely | |
|---|---|
| [Access Control](./docs/access-control.md) | Default access per user type, how endpoints authorize |
| [Multi-Tenancy](./docs/multi-tenancy.md) | Resource-owner mode and the multi-tenant plugin |
| [Concurrent Bookings](./docs/concurrency.md) | Database requirements and measured behaviour per adapter |
| [Advanced](./docs/advanced.md) | Indexes, collection overrides, reconciliation |

Changes per release are in the [CHANGELOG](./CHANGELOG.md). Contributing and release steps are in [Development](./docs/development.md).

## License

MIT
