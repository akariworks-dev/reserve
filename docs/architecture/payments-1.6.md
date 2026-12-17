# Payments, deposits and cancellations in Reserve 1.6

The [three-library prototype](./payment-experiment.md) uses the Stripe SDK directly
as the reference implementation for the host.

Reserve 1.5.0 does not collect payments. The proposed first use case covers one
visit, one currency and one amount calculated by the host. Full prepayment and
a deposit differ in the amount due now. The host decides how to collect the balance.

## Recommended release scope

Two public additions support workflows such as permission checks and staff approval.
The optional `pendingMs` rule limits the time available for confirmation.
`waitlistOwnerInTransaction` lets the host record its decision and accept an offer
in one PostgreSQL transaction.

The [host example](../../packages/experiments/payments/README.md) remains a private
npm project. Each host controls prices, refund policies, provider references and staff
decisions. The proposal keeps the existing 11 packages and HTTP routes. There is no
planned `reserve-payments` package in this release. A live provider integration still
needs tests for metadata, pagination, retry windows and read consistency.

## Example

A visit costs PLN 200. The host sets a PLN 50 deposit and stores the amount in minor
units (5000), the currency, the price list version and the cancellation terms. The
customer receives a checkout attempt ID and offer deadline. Later price changes
leave the authorized amount unchanged.

If authorization arrives after the hold expires, release it. Another customer may
already have accepted the slot.

## Responsibilities

- The engine checks ownership, revision, [hold validity](../../packages/engine/src/lifecycle.ts)
  and availability. It stores no card data.
- The host records the terms, attempt ID, booking reference and operation journal.
  It calculates prices on the server and controls refund permissions.
- The provider adapter verifies notifications and checks transaction status.
  A browser redirect back to the application cannot prove payment.

## Integration contract

The [survey](./ecosystem.md) led to a host-side prototype. Both flows follow the
same [domain boundaries](./domain-boundaries.md) and [recovery rules](./external-workflows.md).
Select a flow before starting an attempt based on the provider, account and payment
method. Reject unsupported combinations before charging. The browser uses a
provider-hosted form or a provider token.

| Adapter operation | Expected result |
| --- | --- |
| Start an attempt | Provider ID, any required customer action and status |
| Read or reconcile | Evidence of status and amount, or an explicit unknown outcome |
| Capture or release | Applies only to a separate authorization identified by its reference |
| Refund | Refund ID, amount and status, including pending |
| Verify notification | Verified event with account, event ID and operation reference |

Give every mutation a durable key. Reusing the key with a different payload is a
conflict. Distinguish pending, successful, definitively declined and unknown outcomes.
Store booking status separately. If the first response is lost, the provider ID may
be missing. Use the key or host reference within the adapter's guarantees. Otherwise
reconcile or request manual review. Keep the same provider while the attempt is
unresolved. For example, [Stripe API v1](https://docs.stripe.com/api/idempotent_requests)
may prune keys after 24 hours. Retry limits still apply after a database restore.

## Flow A — separate authorization and capture

Only [some payment methods](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method)
support this flow. Authorization and resource holds expire independently.

1. Record the attempt and operation keys. Create a hold or reuse the waitlist offer's
   hold. Avoid a second hold for the same visit.
2. Authorize outside the database transaction. If the response is lost, query the
   provider using the saved ID. Do not create another payment.
3. Verify the provider account, scope, attempt ID, amount and currency. Deduplicate
   events by account and event ID. Ignore stale events that would reverse a confirmed state.
4. Call `holds.convert` for an active hold or `accept` for a waitlist offer.
   On an uncertain result, replay the same command with the same key. Release
   authorization for a failed conversion only after verifying the failure.
5. Save the conversion receipt and capture job in one local transaction. If the
   engine committed before the host crashed, recover the result from the command
   receipt. Retry with the same key within the provider's guarantees. Release
   database locks before contacting the provider.
6. Confirm the `pending` booking after capture. If confirmation becomes impossible,
   request a refund. On definitive capture refusal, cancel the pending visit subject
   to policy. Read current state on revision conflicts and escalate unresolved cases.

## Flow B — payment without separate capture

Examples include [BLIK](https://docs.stripe.com/payments/blik) and
[Przelewy24](https://docs.stripe.com/payments/p24) through Stripe. Hosts can disable
these methods if they cannot accept the risk of refunding a lost slot.

1. Record the attempt and hold as in flow A. Initiate a one-time payment. A pending
   result gives no permission to confirm the visit or extend the hold.
2. Verify payment and its link to the attempt. Convert the hold or accept the offer
   using a durable key. Do not issue another capture.
3. Replay an uncertain conversion before deciding on a refund. On success, check the
   current state and confirm the correct booking.
4. If the slot is definitively lost, the proposed policy refunds the full captured
   amount, even for a nonrefundable deposit. No customer cancellation fee applies
   to a booking that never materialized. Track the refund until confirmed or
   resolved. Do not create a replacement hold.

## Cancellation

The [cancellation window](../../packages/engine/src/constraints.ts) determines whether
the customer may cancel. The terms saved at purchase determine the refund. For
example, a host may refund the full deposit with at least 24 hours remaining and
retain it below that threshold. Compare actual instants.

Release a verified unused authorization. If capture is in progress, log the
cancellation request and resolve capture first. Completed and reserved refunds
together must stay within the captured amount. Check the limit and record the
request atomically. A timeout alone cannot free the reserved amount.

## Tests before the first RC

| Scenario | Expected result |
| --- | --- |
| Immediate payment arrives after another customer accepts the slot | One full refund, new booking unchanged |
| Duplicate and late events with different IDs | No state regression or duplicate effects |
| Two refunds of 3000 against a capture of 5000 minor units | At most one accepted request |
| First response lost and provider key expired | Reconciliation or manual review without a new payment |
| Two processes handle the same authorization | One booking and one capture |
| Authorization at the exact expiry instant | No new conversion, authorization released |
| Response lost after conversion or capture | Recovery returns the same result without another charge |
| Cancellation during capture | One release or refund after determining the outcome |
| Cancellation just before, at and after the threshold | Saved policy applies across daylight saving transitions |
| Incorrect amount, currency or provider account | No conversion, case flagged for review |
| Backup restored after capture | Reconciliation with the provider before resuming jobs |

Staff approval, repricing after rescheduling and series payments remain outside
this prototype. See the [experiment report](./payment-experiment.md) for results.
