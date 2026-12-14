# Documentation

## Standalone engine · 1.2.0

[Install Reserve from npm](../packages/integration.md#install-the-reserve-packages) for native PostgreSQL or the experimental Payload 4 adapter.

| Task | Guides |
| --- | --- |
| Try a booking | [Clinic demo](../packages/README.md#clinic-demo) · [Persistent clinic](../packages/README.md#clinic-with-postgresql) · [In-memory example](../packages/README.md#standalone-example) |
| Set up storage | [PostgreSQL](../packages/README.md#native-postgresql) · [Payload 4](../packages/README.md#payload-4-integration) · [Catalog](../packages/integration.md#synchronize-the-catalog) |
| Plan and book | [Checkout](../packages/integration.md#bind-checkout-and-policies) · [Multi-step plans](../packages/integration.md#find-a-complete-plan) · [Offerings](../packages/integration.md#define-an-offering-on-the-server) |
| Connect integrations | [Write a plugin](../packages/integration.md#write-a-plugin) · [Plugins](../packages/integration.md#register-plugins) · [Queued delivery](../packages/integration.md#poll-queued-deliveries) · [Recovery](../packages/integration.md#recover-stopped-deliveries) |
| Operate and upgrade | [Metrics](../packages/integration.md#observe-decisions-and-deliveries) · [Queue health](../packages/integration.md#inspect-queue-health) · [Migrations](../packages/integration.md#moving-to-120) |

## Payload 3 plugin · 5.0.0-rc.1

The downloadable plugin requires Payload `^3.86.0`. These guides use `payloadReserve()`.

| Task | Guides |
| --- | --- |
| Start | [Installation](./getting-started.md) · [UI adapters](./adapters.md) · [Examples](./examples.md) |
| Manage bookings | [Booking features](./booking-features.md) · [Holds](./slot-holds.md) · [Safe retries](./booking-commands.md) · [Policies](./policies.md) · [Status transitions](./status-machine.md) |
| Configure access | [Access control](./access-control.md) · [Staff schedules](./staff-scheduling.md) · [Multi-tenancy](./multi-tenancy.md) |
| Integrate | [External calendars](./external-busy.md) · [Time zones](./timezones.md) · [Translations](./i18n.md) |
| Look up an API | [Configuration](./configuration.md) · [REST API](./rest-api.md) · [Hooks](./hooks-api.md) · [Collections](./collections.md) |
| Run in production | [Concurrency](./concurrency.md) · [Delivery and recovery](./reliability.md) · [Advanced settings](./advanced.md) · [Migration templates](../migrations/README.md) |

## Contributors

[Architecture](./architecture/README.md) · [Benchmarks](../packages/benchmarks.md) · [Plugin development](./development.md) · [Plugin releases](./releases.md) · [Website](../website/README.md)
