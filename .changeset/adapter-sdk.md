---
'@wojtowicz-artur/reservation-engine': minor
---

Prepare the first public candidate under the new npm scope. Install `@wojtowicz-artur/reservation-engine` for Payload 3 and import the UI-independent SDK from `@wojtowicz-artur/reservation-engine/api`. Review the [migration guide](https://github.com/wojtowicz-artur/reservation-engine/blob/main/migrations/README.md) and [adapter changes](https://github.com/wojtowicz-artur/reservation-engine/blob/main/docs/adapters.md) before upgrading from 4.x.

Discover the versioned adapter contract through `/reserve/capabilities`, subscribe to calendar offers with cancellation of outdated reads, and handle structured policy errors. Configure a booking window or custom synchronous booking policies for offers, holds, bookings and rescheduling.
