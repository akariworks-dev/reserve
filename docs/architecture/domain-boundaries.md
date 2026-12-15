# Reserve domain boundaries

In the 1.6 proposal, Reserve decides who can occupy a resource, when and for how long.
The host application defines the commercial terms of the booking.

| Decision | Owner | What Reserve receives |
| --- | --- | --- |
| Availability, assignment, conflicts, series and waitlists | Reserve | Plan, resources, scope and time |
| Hold validity and allowed booking changes | Reserve | ID, revision, command and authorization context |
| Who may issue commands in the application | Host | Server-established identity |
| Price, deposit, discount and refund amount | Host or commerce system | The resulting booking command |
| Authorization, capture and refund status | Provider and host payment integration | No card data, amounts or provider keys |
| Linking a purchase to a booking and recovering from failures | Host coordinator | Commands with stable keys and state queries |
| Delivering events to a host endpoint | Reserve webhook extension | Outbox event |
| Customer messages, invoices and CRM | Host systems | No templates, invoices or customer profiles |

## Example

A customer cancels 12 hours before a visit. Reserve checks the cancellation window.
Once the cancellation succeeds, the host calculates the refund from the terms saved
at purchase. The provider confirms the refund. If the provider declines, the host
investigates the payment. Automatically reinstating the booking could take a slot
already offered to someone else.

## When to change the engine

1. Does the rule affect occupancy or an allowed booking transition?
2. Can we describe it independently of the provider, currency and sales model?
3. Does a test show that existing commands, host permissions and transition policies
   cannot preserve consistency?

A shorter pending window also helps when staff must approve a booking. A separate
`paid` status would conflate payment and occupancy. A partial refund leaves the slot unchanged.

## Dependencies

The coordinator can share the host process and database. It depends on public Reserve
commands and a payment adapter. The engine, contracts, SDK and storage adapters remain
usable without payments. The example should run without Payload.
`@akariworks/reserve-payments` is a working name pending evidence of reuse.
See the [library survey](./ecosystem.md) for alternatives.
