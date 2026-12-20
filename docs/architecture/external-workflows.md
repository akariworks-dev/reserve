# Confirming a booking through an external system

The baseline is Reserve 1.5.0. For staff approval or a paid deposit, the host verifies
the prerequisite. Reserve checks whether the booking can still change when the command runs.

## Existing behavior

- The [lifecycle](../../packages/engine/src/lifecycle.ts) distinguishes `held`,
  `pending` and `confirmed`. Conversion requires `expiresAt > now`. With
  `pendingUntil: 'start'` the deadline is the start of the visit. In 1.5, `nextState`
  sets `expiresAt: null` for pending bookings in `'end'` mode. Neither setting
  specifies a payment window.
- [Transition policies](../../packages/engine/src/extensions.ts) receive the previous
  and proposed states and the current time. The [engine](../../packages/engine/src/commands.ts)
  checks them after its basic constraints. A synchronous policy can deny a change.
  It cannot query a provider asynchronously or override the cancellation window.
- [Command execution](../../packages/engine/src/execution.ts) checks for an earlier
  result before evaluating the command again. It saves the booking, receipt and event
  in one transaction. The [waitlist command](../../packages/waitlist/src/operations.ts)
  stores its own receipt. Retry the public `accept` call with the same key, owner,
  entry ID and revision. The command generates the internal conversion key.

## Who can confirm

Route approval through a trusted server process. A customer cannot grant approval
through a request parameter. Check direct creation, conversion, rescheduling, series
operations and offer acceptance. Disable unsupported paths for protected offers.
In Payload, check [authorize](../../packages/payload/src/index.ts),
[authorizeWaitlist](../../packages/payload/src/waitlist.ts) and
[authorizeSeries](../../packages/payload/src/series.ts) separately. Apply the same
restrictions to direct application API calls.

Approval covers a specific scope, owner, plan and revision. Reassess the terms after
a move. A receipt proves that a command ran. The booking may have changed since then.

## Minimum host journal

1. Record the attempt, scope, owner, target and revision, terms, deadline and intended
   step with a stable key. Allow only one active attempt per hold or offer, even
   when clients supply different keys.
2. Claim work in a short transaction with a lease deadline and generation number.
   Close it before issuing the command or calling an external service.
3. Save the result and next task atomically if the generation is still current.
   A late worker must preserve evidence of external effects for reconciliation
   without overwriting a newer decision.
4. After a crash, replay the command with the same scope, identity, key and payload.
   Follow the external service's own retry contract. Keep unknown outcomes under
   reconciliation. Once evidence sources are exhausted, escalate for manual review
   without charging again.

## Tests before extending the API

| Scenario | Expected result |
| --- | --- |
| Staff approval without payment dependencies | Ordinary bookings behave as in 1.5. Customers cannot confirm protected visits. |
| Two processes with different client keys | One active attempt, one conversion and at most one capture |
| Lost `accept` response just before expiry | Replay returns the original receipt without occupying the slot again |
| Approval revoked or revision changed mid-operation | No confirmation of a stale plan |
| Capture declined while cancellation is blocked | Explicit conflict, alert and manual review with the restriction intact |
| Worker crashes after conversion | Occupancy remains visible. Recovery settles the attempt or escalates it. |

## Decision for 1.6

The optional [confirmation window](../../packages/integration.md#limit-the-time-to-confirm-a-booking)
lets the host set `pendingMs: 120000`. A booking created at 10:00 expires at 10:02,
including one created through a waitlist offer. Confirmation at 10:02 is too late.
Reads reflect expiry without an extra write. The host still controls permissions,
reruns waitlist matching and checks payment results.

After a declined capture, the coordinator tries to cancel the pending booking.
If the cancellation window prevents this, the coordinator may release authorization
provided the booking is still pending at the same revision and has an expiry time.
The slot stays occupied until expiry. Without a deadline the coordinator escalates
for manual review. There is no special permission to bypass cancellation rules.

[Payment scenarios](./payments-1.6.md) supplement these tests.
