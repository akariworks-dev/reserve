# Getting started

Try the Reserve 2.0 development branch with Node 26.13.1 or later. This example uses an in-memory store.
You can run it without a database, a web server or a published Reserve package.

From the repository root, build the local packages.

```sh
cd packages
npm ci
npm run build
```

In `packages/`, save this as `visit.mjs` and run `node visit.mjs`. The time is fixed so the example can be replayed. Each run starts with an empty store.

```js
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'

const store = memoryStorage({
  services: [{ id: 'visit', durationType: 'fixed', duration: 30, requiredResources: [] }],
  resources: [{ id: 'room', quantity: 1, capacityMode: 'per-reservation',
    schedules: [{ scheduleType: 'recurring', recurringSlots: [
      { day: 'mon', startTime: '09:00', endTime: '12:00' },
    ] }] }],
})
const reserve = createReserve({ storage: () => store, clock: () => Date.parse('2032-01-01T00:00Z') })
const api = reserve.forRequest({ scope: 'demo', principal: 'customer', timezone: 'UTC' })
const [offer] = await api.availability.search({
  serviceId: 'visit', resources: { anyOf: ['room'] }, projection: 'first',
  range: { from: '2032-01-05', to: '2032-01-06' },
})
if (!offer) throw Error('No opening')
const held = await api.holds.create({ plan: offer.plan, key: 'demo-hold' })
const booking = await api.holds.convert({ id: held.id, revision: held.revision, key: 'demo-book' })
const confirmed = await api.bookings.confirm({
  id: booking.id, revision: booking.revision, key: 'demo-confirm',
})
console.log(confirmed.id, confirmed.status)
```

Expect a booking ID followed by `confirmed`. Converting the hold creates a pending booking.
Confirmation uses that booking’s ID and revision. Give each command its own key and reuse it only to retry the same command. See [checkout and planning](../packages/integration.md#bind-checkout-and-policies).

## Before going live

Replace the memory store, clock and sample identity. Follow the [production checklist](./production.md). For an existing plugin installation use the [migration guide](./legacy.md).
