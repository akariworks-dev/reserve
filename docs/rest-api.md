# REST API

The Payload adapter mounts JSON POST operations under `/api/reserve/` by default. A standalone host supplies its own transport. Use the operation registry in `@akariworks/reserve-contracts` for input validation and success codes.

| Path after /api/reserve/ | SDK method | Success |
| --- | --- | --- |
| availability/findPlans | availability.findPlans | 200 |
| availability/search | availability.search | 200 |
| availability/check | availability.check | 200 |
| availability/evaluate | availability.evaluate | 200 |
| bookings/get | bookings.get | 200 |
| bookings/create | bookings.create | 201 |
| bookings/confirm | bookings.confirm | 200 |
| bookings/cancel | bookings.cancel | 200 |
| bookings/previewReschedule | bookings.previewReschedule | 200 |
| bookings/reschedule | bookings.reschedule | 200 |
| holds/create | holds.create | 201 |
| holds/convert | holds.convert | 200 |
| holds/release | holds.release | 200 |

## Optional series operations

The [waitlist API](../packages/waitlist/README.md#http-and-sdk) adds five JSON POST operations under `/api/reserve/waitlist/`. Use `@akariworks/reserve-sdk/waitlist` for customer requests. Run matching, expiry and webhook delivery on the server.

The [1.5.0 series API](./recurrence.md#edit-a-series) adds eight JSON POST operations under `/api/reserve/series/`. Use the separate `@akariworks/reserve-sdk/series` entry point. The standard client and routes above stay unchanged.

## TypeScript SDK

```ts
import { createReserveClient } from '@akariworks/reserve-sdk'
const api = createReserveClient({ baseURL: '/api' })
const offers = await api.availability.search({
  serviceId: 'visit', resources: { anyOf: ['anna'] },
  range: { from: '2032-01-05', to: '2032-01-06' },
})
```

The host resolves identity. Never send a principal or tenant in the operation input. Handle invalid input (400), denied access (403), unavailable bookings (404), conflicts (409) and unavailable calendar data (503). The SDK leaves [write retries](./booking-commands.md) to the caller.
