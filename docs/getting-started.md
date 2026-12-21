# Getting started

Install the stable engine and its disposable memory store with Node 24.22.3 or later in the 24.x line.

```sh
npm install @akariworks/reserve@1.10.0 @akariworks/reserve-testing@1.10.0
```

Save this as `visit.mjs` and run `node visit.mjs`. The time is fixed so the example can be replayed. Each run starts with an empty store.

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
console.log(booking.id, booking.status)
```

Conversion returns the booking status. If it is pending, your server still needs to confirm it. See [checkout and planning](../packages/integration.md#bind-checkout-and-policies).

## Before going live

Replace the memory store, clock and sample identity. Follow the [production checklist](./production.md). For an existing plugin installation use the [migration guide](./legacy.md).
