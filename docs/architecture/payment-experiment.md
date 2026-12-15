# Reserve 1.6 payment integration comparison

December 15, 2026. Reserve 1.5.0 (`383c125`), macOS arm64, Node 26.14.0,
npm 12.2.3. See the [code and reproduction guide](../../packages/experiments/payments/README.md).

## First integration decision

Use the official Stripe SDK as the reference for the sample application. Keep
Reserve commands provider-independent. Hosts with a payment service can connect
it directly. Defer a separate Payments project and reconsider extracting the
coordinator after testing a second integration and durable recovery.

Revisit PayFanout when a second provider is required. In this example it adds
another SDK version and limits explicit method selection in Poland. Defer Prism
for Stripe until we can demonstrate stable provider keys and post-crash lookup.

## Test setup

Three real libraries called a local Stripe HTTP simulator. Booking scenarios used
the Reserve engine and its in-memory adapter. Dependencies and the
[lockfile](../../packages/experiments/payments/package-lock.json) belong to the
private experiment. The npm audit for this directory reported zero known
vulnerabilities on the test date. This was a limited dependency check.

| Observation | Stripe 23.3.0 | PayFanout Stripe 3.0.2, core 4.5.0 and Stripe 22.6.2 | Prism 0.8.0 Stripe connector |
| --- | --- | --- | --- |
| HTTP idempotency key on creation, capture, release and refund | Present | Present | Absent in tested requests |
| Objects after retrying creation following a lost response | 1 | 1 | 2 |
| Total after retrying a PLN 10 refund following a lost response | PLN 10 | PLN 10 | PLN 20 |
| Two SDK clients using the same PLN 10 refund key | PLN 10 | PLN 10 | PLN 20 |
| Lookup after a lost capture response | One capture | One capture | One capture |
| Valid signature vs modified body | Distinguished | Distinguished | Distinguished through `sourceVerified` |
| Explicit `blik` and `p24` selection | Parameters sent | Rejected before HTTP | Untested |

The **50 tests** included 16 per library and two method comparisons. Ten consecutive
runs agreed. Three Prism cases intentionally reproduce duplicates. Two method tests
expect PayFanout to reject the request. Another 23 Reserve tests passed in the
`architecture`, `checkout`, `execution` and `boundaries` contract suites.

### Interpreting refunds

The simulator captured 5000 minor units, refunded 1000 and dropped the response.
The retry used the same business reference. The simulator replayed a result only
when both the `Idempotency-Key` header and parameters matched. Without the header,
the balance allowed another refund. A full refund would have hidden this difference.

Prism received `merchantRequestId` and `merchantRefundId`. We found the refund ID
in metadata but no idempotency header. The same applied to `tokenAuthorize` with
`merchantTransactionId`. These observations describe local requests and simulator
behavior. They do not establish that Stripe charged anyone twice. See Stripe's
[API idempotency](https://docs.stripe.com/api/idempotent_requests) and
[partial refunds](https://docs.stripe.com/api/refunds/create) documentation.

### Interface differences

- Stripe and PayFanout created sessions without confirming a card. Prism used
  `tokenAuthorize` with a dummy token and `confirm=true`. We compared keys and
  object counts. The trial excluded 3DS.
- Given a request for 5000 minor units (PLN 50) and a response for 5011 euro
  cents, Prism's `amount` echoed the request. We used `authorizedMoney` and
  `capturedMoney`. For 5000 authorized and 4000 available for capture, we read
  `amount_capturable` from `typedConnectorResponse`. This depends on Stripe's format.
- [PayFanout](https://unpkg.com/@payfanout/adapter-stripe-server@3.0.2/src/adapter.ts)
  accepts an injected SDK client. We disabled SDK retries on both Stripe paths to
  observe every request. Explicit BLIK and P24 rejection came from the adapter
  mapping. Sending parameters directly cannot establish account eligibility.
- Prism uses FFI. Its npm manifest lists Apache-2.0 while the archived README badge
  says MIT. Check bundled native library licenses before redistribution.

## Implications for Reserve

Reserve 1.5 replayed conversion receipts after expiry and handled concurrent calls
to the same command. When a new owner held the slot, the host released authorization
or refunded the full payment. After a lost capture response, the host checked status
before confirming the visit or refunding a cancellation. Incorrect amounts or
currencies, partial capture, insufficient capturable funds and processing payments
blocked conversion.

These results support keeping financial state in the host. Initial concurrency tests
covered one command or two SDK clients in a single process. Event deduplication
used an in-memory set. This phase excluded process crashes, PostgreSQL, waitlists,
restores, provider accounts and real payment methods.

The next checks were [durability and permissions](./external-workflows.md) across
two processes using PostgreSQL, followed by [checkout scenarios](./payments-1.6.md)
in a provider sandbox. Include expired keys, cancellation between read and
confirmation, waitlist acceptance and separate merchant accounts. Keep retries
within provider guarantees whenever an outcome is uncertain.

## Phase 2 — durable coordinator

The host-side [PostgreSQL prototype](../../packages/experiments/payments/README.md#durable-postgresql-coordinator)
uses Reserve 1.5.0's `withPostgresTransaction` and `storage(scope)`. A shared
database allows the booking, receipt, event and next checkout phase to commit
together. Provider calls run outside that transaction.

All 16 scenarios passed in four runs on PostgreSQL 16.16. Another 33 tests passed
across `postgres`, `postgres-transaction`, `checkout` and `execution`, along with
the 50 library comparisons.

| Scenario | Observation |
| --- | --- |
| 16 concurrent submissions | One UUID. Changed terms or a reused payment caused a conflict. |
| SIGKILL after capture before receiving the response | After lease expiry a new process confirmed without another capture. |
| Late result after forced takeover | History retained the result. The confirmed visit stayed unchanged. |
| Failure after conversion before phase persistence | Conversion, event and receipt rolled back. Retry completed conversion. |
| Cancellation after uncertain capture, followed by lost refund response | Two requests with the same key, one simulated refund |
| Cancellation raced confirmation | Revision conflict, fresh read and refund |
| Capture declined while cancellation was blocked | `review` with `notice_required`. Booking remained `pending`. |

Without an expiry deadline, the host must monitor `review` and resolve conflicts.
Tests used real workers and PostgreSQL with a simulated provider. They excluded
database crashes and workers running on separate machines.

## Phase 3 — pending booking expiry

The [confirmation window](./external-workflows.md#decision-for-16) resolved the
cancellation conflict in PostgreSQL tests. With capture declined and a 120-second
window, the coordinator released authorization. The slot stayed occupied until
the final millisecond. At expiry a new owner obtained a hold and confirmation
of the original visit failed.

In a second test, the slot expired after a lost capture response and passed to
another customer. A new process reconciled with the simulator and requested one
refund. A separate waitlist test covered rematching after the booking created by
acceptance expired. Phase 4 tested payments with `accept`.

## Phase 4 — waitlist checkout and webhooks

The [coordinator](../../packages/experiments/payments/coordinator.js) stores the
offer's `entryId` and revision. After verifying payment, it uses
[waitlistOwnerInTransaction](../../packages/waitlist/README.md#accept-an-offer-in-the-host-transaction).
The `accept` result supplies the booking ID. One transaction covers acceptance,
conversion of the existing hold, receipts, events and the next phase. Provider
code stays in the host.

The [Stripe inbox](../../packages/experiments/payments/inbox.js) accepts signed
test-mode PaymentIntent events. A worker checks provider state after taking a
lease. Receiving a notification alone leaves the booking unchanged.

| Scenario | Observed result |
| --- | --- |
| Two workers accept one paid offer | One booking, one capture and one acceptance event |
| Host failure after acceptance before commit | Entry still offered, no acceptance event, retry possible |
| Withdrawal or expiry | Release or refund without disturbing the next offer |
| Acceptance through an independent path | Manual review without automatic refund |
| 16 deliveries of the same event | One record and 15 duplicates |
| Event before checkout or during a lease | Next worker associated it with the correct attempt |
| Stale message after confirmation | No state regression or extra capture |

The PostgreSQL run covered 351 repository tests and 29 coordinator tests.
Separately, 19 Payload 3 tests on SQLite and 50 library comparisons passed.
Messages were signed locally. Live HTTP delivery, restore reconciliation, inbox
retention and sandbox testing remained open at this stage.

## Phase 5 — restore after capture

The [restore rehearsal](../../packages/experiments/payments/restore.js) loaded
a logical PostgreSQL 16.16 dump into a separate database. Between dump and restore
the simulator processed captures, refunds and releases. We cleared cached results
for the paid offer and refund cases and counted outbound writes to distinguish
recovery from resubmission.

[Reconciliation](../../packages/experiments/payments/recovery.js) compared attempts
with payment state, refund history and independent host decisions across all
restored scopes. Two concurrent runs produced one activation and one decision per purchase.

| Case | Result |
| --- | --- |
| Provider unavailable, incomplete refund list or unmatched payment | Checkout remained disabled with no partial decision writes |
| Paid waitlist offer past retry deadline | Existing booking confirmed without another capture |
| Full refund after dump | Refund ID and amount recovered without resubmission |
| Partial refund, changed currency, revision mismatch or withdrawn approval | Manual review without charging |
| Authorization past retry deadline | No capture, manual review |
| Current authorization with host approval | One capture using the original key, then confirmation |
| Pre-dump webhook and redelivery after restore | Duplicate recognized, missing event accepted with a fresh signature |

Three consecutive runs passed seven subtests and the parent test each. Separately,
29 coordinator tests and 50 comparisons passed. We used real PostgreSQL tools,
a local payment simulator and a simulated host decision log.

The [logical backup procedure](../../packages/experiments/payments/README.md#postgresql-restore-rehearsal)
requires stopping the old instance and excluding activation rows. It cannot
detect every restore, handle physical backups or reconstruct history without
external evidence.

## Phase 6 — deposits and cancellation after confirmation

The [policy](../../packages/experiments/payments/policy.js) and
[refund journal](../../packages/experiments/payments/refunds.js) belong to the
private example. Checkout stores the rule version, price, deposit, threshold and
refund percentage. Cancellation and the refund decision commit together before
the provider receives a request.

- Against 5000 minor units, only one of two concurrent requests for 3000 succeeded.
  The amount stayed reserved after the response was lost. The retry reused the key.
- Late cancellation of a waitlist booking entitled the customer to 1250. A pending
  credit of 500 reduced the new request to 750.
- Tests covered both daylight saving transitions just before, at and one millisecond
  after the cutoff. Failure after cancellation rolled back the booking change.
- A restored refund journal required manual reconciliation. An absent provider
  refund alone gave no permission to resubmit.

All 53 local tests, 36 PostgreSQL coordinator tests and nine restore checks including
the parent passed. The [example](../../packages/experiments/payments/README.md#deposits-and-refunds-after-confirmation)
assumed a simulated provider and a single refund issuer. The next steps were
provider references, external refund reconciliation and manual decisions.

## Phase 7 — refunds outside the application

The [reconciliation module](../../packages/experiments/payments/credit-audit.js)
compared stored references with the complete refund inventory for one payment.
After a lost response it identified a completed operation without another write,
even after clearing the simulator's idempotency keys.

Two external credits of 1200 each on separate pages reduced the available balance
from 5000 to 2600. Concurrent attempts to link one reference recorded one decision.
Incomplete history, currency mismatch or missing evidence after key expiry stopped
automatic settlement.

All 53 local tests, 41 PostgreSQL tests and nine restore checks passed using a
local simulator. The [host procedure](../../packages/experiments/payments/README.md#reconciling-refunds)
covers confirmed purchases. Split refunds and purchase-level decisions after a
restore remained for phase 8.

## Phase 8 — split refunds and post-restore review

Two references for 1000 and 2000 settled a request for 3000. One of 16 concurrent
decisions committed. Cancellation left 2000 refundable from the original 5000.
Moving one minor unit between parts was detected even though the total stayed unchanged.

After a PostgreSQL restore, two requests matched three refunds. Missing coverage,
a stale revision, a reused reference and incomplete mapping kept the purchase in
`review`. A forced audit failure rolled back both changes. One of two concurrent
attempts to close the case succeeded. The coordinator sent no further refund.

All 351 repository tests and 53 local experiment tests passed. Three consecutive
runs passed 42 PostgreSQL tests and ten restore checks each, including the parent.
Both the provider and independent host journal were simulated.

The [manual procedure](../../packages/experiments/payments/README.md#manual-reconciliation-after-restore)
covers previously confirmed purchases with a refund journal. The
[recommended 1.6 scope](./payments-1.6.md#recommended-release-scope)
keeps settlement in the host.
