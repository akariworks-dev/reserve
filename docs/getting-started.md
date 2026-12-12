# Getting Started

Add scheduling and reservations to a Payload CMS project. The server plugin requires `payload ^3.86.0`. Your frontend can use the [adapter SDK](./adapters.md) without installing Payload.

## Installation

To try the release candidate before its first npm publication, build the package from source with Node 22 and pnpm 9.15.9.

```bash
git clone https://github.com/wojtowicz-artur/payload-reserve.git
cd payload-reserve
pnpm install --frozen-lockfile
pnpm build
bash scripts/check-package.sh /tmp/reservation-engine.tgz
```

In your Payload project, install the archive you just checked.

```bash
pnpm add /tmp/reservation-engine.tgz
```

After the first [npm release](./releases.md), you can also install `@wojtowicz-artur/reservation-engine@rc`.

### Upgrading from an earlier version

Review the [database migration templates](../migrations/README.md), remove old presentation options, regenerate your Payload import map and restart. See [External UI adapters](./adapters.md).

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

> Booking, hold and schedule writes require transactions. Set `transactionOptions: {}` on the SQLite adapter or use a replica set with MongoDB. See [Concurrent Bookings](./concurrency.md).

## What Gets Created

By default, with no options set, the plugin creates:

**5 collections:**
- `services` — what can be booked (treatments, room types, service offerings)
- `resources` — who/what performs the service (staff, rooms, equipment)
- `schedules` — when resources are available (recurring weekly patterns + manual dates)
- `customers` — a standalone auth collection for customers to log in (a customer can read and update only their own document and their own reservations; staff see everything — see [Configuration → Access control for customers](./configuration.md#access-control-for-customers))
- `reservations` — the core booking records

**REST endpoints:**
- `GET /api/reserve/capabilities` — [discover supported features](./adapters.md#discover-server-features)
- `GET /api/reserve/availability` — available slots for a date (guest-count and multi-resource aware)
- `GET /api/reserve/slots` — slots with richer metadata + guest count support
- `GET /api/reserve/resource-availability` — shift windows, time off and busy intervals for authorized staff
- `POST /api/reserve/book` — create a booking (supports account-less `guest` bookings and multi-resource `items`)
- `POST /api/reserve/v2/book` — retry-safe checkout with [booking commands](./booking-commands.md) enabled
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
