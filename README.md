# payload-reserve

[![npm version](https://img.shields.io/npm/v/payload-reserve.svg)](https://www.npmjs.com/package/payload-reserve)
[![npm downloads](https://img.shields.io/npm/dm/payload-reserve.svg)](https://www.npmjs.com/package/payload-reserve)
[![license](https://img.shields.io/npm/l/payload-reserve.svg)](./LICENSE)
[![Payload Directory](https://payloaddirectory.dev/badge/1157211530-root.svg)](https://payloaddirectory.dev/plugins/1157211530-root)

A headless reservation engine for Payload CMS 3. It manages schedules, holds, capacity, multi-resource bookings and status transitions. Connect an external UI with [`payload-reserve/api`](./docs/adapters.md).

Use it for staff appointments, shared equipment, flexible rentals and group bookings.

📦 **npm:** https://www.npmjs.com/package/payload-reserve

**[Website](https://payloadreserve.com)** · **[Documentation](https://docs.payloadreserve.com)** · **[Live demos](#live-demos)** · **[Demo source code](https://github.com/elghaied/payloadreserve-demos)**

---

## Compatibility

| payload-reserve | Payload | Install |
|---|---|---|
| Headless branch (unreleased) | 3.x (`^3.86.0`) | Run `pnpm build` and `pnpm pack` and install the generated tarball in the host. |
| 4.x (published) | 3.x (`^3.86.0`) | `pnpm add payload-reserve` |
| 5.x (prerelease) | 4.x beta — Next.js or TanStack Start | `pnpm add payload-reserve@next` — see the [`next` branch](https://github.com/elghaied/payload-reserve/tree/next) |

## Quick Start

```typescript
import { buildConfig } from 'payload'
import { payloadReserve } from 'payload-reserve'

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

## Live Demos

Four standalone booking apps, each fully themed and running the **same plugin** with completely different business logic — the fastest way to see whether payload-reserve fits your use case before wiring anything up.

| Demo | What it books | Plugin features it exercises |
|------|---------------|------------------------------|
| **[Salon](https://salon.payloadreserve.com)** — Lumiere Salon | Appointments with a specific stylist | 1:1 resource booking, per-resource schedules, 5 min buffer, abandoned-payment jobs |
| **[Hotel](https://hotel.payloadreserve.com)** — Grand Hotel | Multi-night stays across 5 room types | Date-range booking, `flexible` duration, quantity pools (2–40 units), 4–6 h turnover buffer |
| **[Restaurant](https://restaurant.payloadreserve.com)** — Le Jardin Doré | Tables by party size across 5 dining spaces | Custom reservation fields (`partySize`), per-guest capacity, 15 min turnover, 4 h cancellation notice |
| **[Events](https://events.payloadreserve.com)** — Éclat Festival | Tickets for events across 5 venues (50–500 seats) | Ticket quantities, per-reservation capacity mode, resource–event restrictions |

All four ship Stripe payments and EN/FR internationalization.

**Source code:** [`elghaied/payloadreserve-demos`](https://github.com/elghaied/payloadreserve-demos) — a Turborepo containing all four apps plus shared seed, email-template, and types packages. This is the reference implementation for taking the plugin from Payload config to a shipped Next.js 15 / React 19 frontend.

**Want your own instance?** [payloadreserve.com/demo](https://payloadreserve.com/demo) provisions a private, fully seeded copy of any demo — its own database, storage, and admin credentials, emailed to you. It self-destructs after 24 hours, so you can change anything without consequence.

## Documentation

Also published at **[docs.payloadreserve.com](https://docs.payloadreserve.com)**.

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
