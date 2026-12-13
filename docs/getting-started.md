# Getting started

This guide covers the **Payload 3 plugin**. For native PostgreSQL or Payload 4, use the [standalone engine](../packages/README.md).

[Try the booking demo](../website/README.md#booking-demo), then add the same 30-second hold to your app. You’ll check availability, hold a room and confirm a reservation.

## Installation

This release candidate works with `payload ^3.86.0`. [Download the plugin](../website/public/releases/reservation-engine-5.0.0-rc.1.tgz) and put the file next to your app’s `package.json`. You can check the [SHA-256](../website/public/releases/reservation-engine-5.0.0-rc.1.tgz.sha256) before you install it.

```bash
npm install ./reservation-engine-5.0.0-rc.1.tgz
npm ls @wojtowicz-artur/reservation-engine --depth=0
```

Look for `@wojtowicz-artur/reservation-engine@5.0.0-rc.1`. Building from source? [Here’s how to pack it yourself](./releases.md#test-a-release-candidate-locally).

## Quick start

Add the plugin to `payload.config.ts` and turn on holds for signed-in customers.

```ts
import { buildConfig } from 'payload'
import { payloadReserve } from '@wojtowicz-artur/reservation-engine'

export default buildConfig({
  // Keep your existing collections and plugins.
  plugins: [
    payloadReserve({
      slotHolds: { enabled: true, requireAuth: true, ttlMinutes: 0.5 },
    }),
  ],
})
```

[Enable transactions](./concurrency.md) before you take bookings. SQLite needs `transactionOptions: {}` and MongoDB needs a replica set.

## Check what’s free

In the Payload admin, create a 30-minute meeting as a service. Add the room as a resource with a capacity of one booking at a time. Link the service to the room and [give it some hours](./collections.md#schedules). In your frontend, pass their IDs and an open date to the client.

```ts
import { createReserveApi } from '@wojtowicz-artur/reservation-engine/api'

const api = createReserveApi()
const { slots } = await api.availability({ resource, service, date })
```

Use a date like `2030-06-10` in the room’s time zone. You can [show the slots in any calendar](./adapters.md#connect-a-third-party-calendar). Checking availability doesn’t reserve a slot.

## Hold it, then book it

Once a signed-in customer picks a slot, save the token and the exact details they picked.

```ts
const plan = { resource, service, startTime: selectedSlot.start }
const hold = await api.hold(plan)
```

When they confirm, send the same plan with the token.

```ts
const booking = await api.book({ ...plan, holdToken: hold.token })
```

Changed their mind? Call `api.release(hold.token)`. Someone beat them to it? [Handle the conflict](./slot-holds.md#one-slot-two-people) and show fresh times.

## Upgrading from an earlier version

Check the [migration templates](../migrations/README.md), remove old presentation options and regenerate the Payload import map. [See the adapter changes](./adapters.md#upgrading-from-4x).

## What gets created

Out of the box you get [five collections](./collections.md). Use `services` for what people can book, `resources` for rooms or staff and `schedules` for opening hours. The plugin gives customers their own `customers` login and stores bookings in `reservations`.

The [REST API](./rest-api.md) has eight routes by default. The example above adds two for holds. Want to retry checkout without creating a second booking? [Enable booking commands](./booking-commands.md).

If staff manage their own resources, see `resourceOwnerMode` and `staffProvisioning` in [configuration](./configuration.md). You can also [translate the admin UI](./i18n.md).

## Using your existing users collection

Already have a `users` collection? Pass its slug and tell the plugin how to spot staff.

```typescript
payloadReserve({
  userCollection: 'users', // your existing auth collection slug
  staff: { roleField: 'roles', roles: ['admin'] }, // who in it is staff
})
```

Without `staff` the plugin treats everyone in that collection as a customer. See [Telling staff from customers](./configuration.md#usercollection-mode--telling-staff-from-customers).

When `userCollection` is set, the plugin injects `name`, `phone`, `notes`, and a `bookings` join field into your existing collection rather than creating a separate Customers collection. Existing fields with the same name are preserved (the plugin only injects what's missing). See [Collections → Customers](./collections.md#customers) for details.

## Before going live

1. Hold the last available room in one session and try to book it in another. Expect `409 slot_taken`. Release the hold and check that the room becomes available.
2. With [booking commands](./booking-commands.md) enabled, retry a booking with the same key. Verify that the reservation ID stays the same and that changing the time with that key fails.
3. Rehearse [migrations](../migrations/README.md) on a copy of the database. Move and cancel an existing booking, checking the calendar after each change.

↑ [Documentation index](./README.md)
