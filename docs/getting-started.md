# Getting Started

Everything you need to install `@wojtowicz-artur/reservation-engine` and have it running in your Payload CMS project.

## Installation

Before an npm release, run `pnpm build` followed by `pnpm pack` in the engine repository. Install that tarball in the host with `pnpm add /path/to/package.tgz`. After the first release candidate is published, use the scoped package.

```bash
pnpm add @wojtowicz-artur/reservation-engine@rc
# or
npm install @wojtowicz-artur/reservation-engine@rc
```

The server plugin requires `payload ^3.86.0`. The peer is optional for clients that only use `/api`.

### ⚠️ Upgrading from an earlier version

Remove custom UI paths and the old plugin presentation options, regenerate your Payload import map and restart. See [External UI adapters](./adapters.md).

## Quick Start

Add the plugin to your `payload.config.ts`:

```typescript
import { buildConfig } from 'payload'
import { payloadReserve } from '@wojtowicz-artur/reservation-engine'

export default buildConfig({
  collections: [
    // Your existing collections including your users/auth collection
  ],
  plugins: [
    payloadReserve(),
  ],
})
```

The plugin registers collections and REST endpoints. Payload provides the standard admin screens.

> **Using SQLite?** Set `transactionOptions` on the adapter, or concurrent bookings can double-book — see [Concurrent Bookings](./concurrency.md).

## What Gets Created

By default, with no options set, the plugin creates:

**5 collections:**
- `services` — what can be booked (treatments, room types, service offerings)
- `resources` — who/what performs the service (staff, rooms, equipment)
- `schedules` — when resources are available (recurring weekly patterns + manual dates)
- `customers` — a standalone auth collection for customers to log in (a customer can read and update only their own document and their own reservations; staff see everything — see [Configuration → Access control for customers](./configuration.md#access-control-for-customers))
- `reservations` — the core booking records

**REST endpoints:**
- `GET /api/reserve/availability` — available slots for a date (guest-count and multi-resource aware)
- `GET /api/reserve/slots` — slots with richer metadata + guest count support
- `GET /api/reserve/resource-availability` — shift windows, time off and busy intervals for authorized staff
- `POST /api/reserve/book` — create a booking (supports account-less `guest` bookings and multi-resource `items`)
- `POST /api/reserve/cancel` — cancel a booking (authenticated owner/admin, or guest via cancellation token)
- `GET /api/reservation-customer-search` — customer search (privileged staff/admin only)
- `GET /api/reserve/effective-timezone` — the business timezone for the signed-in user's selected tenant
- `POST /api/reserve/hold` and `/api/reserve/hold/release` — only when [`slotHolds`](./slot-holds.md) is enabled

> For multi-tenant setups where staff own their own resources, see [`resourceOwnerMode` and `staffProvisioning`](./configuration.md). The admin UI is fully translatable — see [Internationalization](./i18n.md).

## Using Your Existing Users Collection

By default the plugin creates a standalone `customers` auth collection. To extend your own users collection instead, set the `userCollection` option:

```typescript
payloadReserve({
  userCollection: 'users', // your existing auth collection slug
  staff: { roleField: 'roles', roles: ['admin'] }, // who in it is staff
})
```

Staff and customers then share one collection, so `staff` tells the plugin which users are staff; without it every user is treated as a customer. See [Telling staff from customers](./configuration.md#usercollection-mode--telling-staff-from-customers).

When `userCollection` is set, the plugin injects `name`, `phone`, `notes`, and a `bookings` join field into your existing collection rather than creating a separate Customers collection. Existing fields with the same name are preserved (the plugin only injects what's missing). See [Collections → Customers](./collections.md#customers) for details.

---

← [Back to README](../README.md) | → [Configuration](./configuration.md)
