# Reserve guides

Reserve is a headless TypeScript booking engine. Your application supplies identity, storage and a user interface. Reserve plans the work and commits all resources together.

| Channel | Use it for |
| --- | --- |
| Stable · 1.10.0 | [Install from npm](../packages/integration.md#install-the-reserve-packages) and build a booking flow |
| Experimental · 1.10.0 | [Google Calendar and Outlook](../packages/integration.md#calendar-preview) |
| Experimental · 1.10.0 | [Payload 3 support](./payload.md) in the shared adapter |
| Stable · 1.10.0 | [Waitlists](../packages/waitlist/README.md) with timed offers and signed webhooks |
| Stable · 1.10.0 | [Recurring bookings](./recurrence.md) with PostgreSQL or Payload, including individual exceptions |

The [1.10.0 upgrade guide](../packages/integration.md#moving-to-1100) covers calendar retries, PostgreSQL transaction checks and Payload catalog conflicts.

## Build a booking flow

1. Run the [quick start](./getting-started.md) and try the [interactive examples](./examples.md).
2. Configure [resources and services](./configuration.md), then [plan a visit](../packages/integration.md#find-a-complete-plan).
3. [Hold capacity](./slot-holds.md) and [handle retries](./booking-commands.md).
4. Connect the [SDK](./rest-api.md) and [deliver committed events](../packages/integration.md#consume-committed-events).
5. Review [Metrics](../packages/integration.md#observe-decisions-and-deliveries) and the [production checklist](./production.md).

Moving an existing installation? Read the [upgrade notes](../packages/integration.md#moving-to-1100) or the [legacy migration guide](./legacy.md).
