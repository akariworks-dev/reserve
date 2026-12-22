# Reserve guides

Reserve is a headless TypeScript booking engine. Your application supplies identity, storage and a user interface. Reserve plans the work and commits all resources together.

These guides cover the **2.0 development branch**. For 1.10.0, use the [stable documentation](https://github.com/akariworks-dev/reserve/tree/reserve-v1.10.0/docs).

| Area | Guide |
| --- | --- |
| Setup | [Build the workspace](../packages/integration.md#install-the-reserve-packages) |
| Calendar (experimental) | [Google Calendar and Outlook](../packages/integration.md#calendar-preview) |
| Payload (experimental) | [Payload 3 and 4 beta](./payload.md) |
| Capacity | [Waitlists](../packages/waitlist/README.md) with timed offers and signed webhooks |
| Series | [Recurring bookings](./recurrence.md) with individual exceptions |

## Build a booking flow

1. Run the [quick start](./getting-started.md) and try the [interactive examples](./examples.md).
2. Configure [resources and services](./configuration.md), then [plan a visit](../packages/integration.md#find-a-complete-plan).
3. [Hold capacity](./slot-holds.md) and [handle retries](./booking-commands.md).
4. Connect the [SDK](./rest-api.md) and [deliver committed events](../packages/integration.md#consume-committed-events).
5. Review [Metrics](../packages/integration.md#observe-decisions-and-deliveries) and the [production checklist](./production.md).

Moving an existing installation? Read the [upgrade notes](../packages/integration.md#upgrade-to-reserve-20) or the [legacy migration guide](./legacy.md).
