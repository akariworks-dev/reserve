# Stripe adapter comparison and Reserve checkout coordinator

This private experiment sits outside the npm workspaces. See the
[results and decision](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/docs/architecture/payment-experiment.md).
On a clean checkout, run `npm ci --prefix packages` first. With Reserve dependencies
installed, run these commands from the repository root.

```sh
npm run build
npm ci --prefix packages/experiments/payments --ignore-scripts --no-audit --no-fund
npm test --prefix packages/experiments/payments
```

Tested on macOS arm64 with Node 26.14.0. Prism requires a supported native platform
and about 550 MiB for its directory. Use the included lockfile. Do not configure
provider credentials.

- The [simulator](./simulator.js) accepts a fixed set of operations. It records
  effects before simulating a lost response. Tests have isolated state. Cached
  keys persist until explicitly cleared. The simulator covers a subset of Stripe errors.
- The [adapters](./adapters.js) run real SDK code with a substitute transport
  through `createFetchHttpClient` and Prism's internal `_intercept` test hook.
  The Prism hook affects the entire test process. Check the hook and response
  format before running a new version.
- The [scenarios](./checkout.test.js) use Reserve's test clock and catalog.
  Payment creation has its own test. Booking tests start with an existing payment.
  The `settle` test driver handles one attempt and one account without a durable journal.

**A passing test labeled DUPLICATE reproduced means the test reproduced an unwanted
effect.** After a dependency update, check headers and effect counts before changing
expectations. Never copy those deliberate retries into application code.

## Durable PostgreSQL coordinator

The [coordinator](./coordinator.js) is a private example for hosts that store
bookings and checkout attempts in the same database. The [tests](./postgres.js)
use separate [Node processes](./worker.js), Reserve's native adapter and a Stripe
client connected to the parent process's simulator.

After installing dependencies, create an empty disposable `reserve_contract`
database on `127.0.0.1`. The suite installs the `reserve_core`, `reserve_waitlist`
and `reserve_checkout` schemas and writes to random scopes. For local port 5432,
run this command from the repository root.

```sh
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract npm run test:pg --prefix packages/experiments/payments
```

Never use an application database. The interruption test sends SIGKILL only to
its own child process. The experiment's default `npm test` excludes PostgreSQL tests.

### Host contract

- `installCheckout(pool)` creates the tables. Configure `checkout` for one scope.
  `reserve(owner, storage)` must use the supplied transactional store. When
  omitted, use a store for the same scope. Apply identical rules and permissions.
- `begin(terms)` takes trusted server data for an existing payment and a hold or
  offer. It stores owner, IDs, revision, amount in minor units, currency, price
  version and `retryUntil` in UTC epoch milliseconds. Identical calls return the
  same UUID. Changed terms for a hold or reuse of a payment on the same account
  cause a conflict. Each hold supports one attempt over its lifetime.
- `provider(account, payment)` selects the account and existing payment.
  `read()` must reliably bind the payment to its scope and hold or waitlist entry.
  The example uses metadata and adapter configuration. `capture(amount,key)`,
  `cancel(key)` and `refund(amount,key)` require provider idempotency. Only a
  definitive refusal can return `declined`. Transport errors leave the outcome unknown.
- Schedule `runOne()` in the host. Each invocation handles one step. `idle` means
  no work is available. `stale` indicates a late result. Most test delays are zero.

### Persistence and limits

| Phase | Check or action | Result |
| --- | --- | --- |
| `verify` | Verify payment and convert the hold | Store `collect` and the revision in the conversion transaction |
| `collect` | Read the booking and provider state, capture if needed | Confirm only after verifying the captured amount |
| `compensate` | Read current state after losing the slot | Release authorization or refund in full |
| `review` | Mismatch, exhausted retries or policy conflict | Stop automatic calls |

Each claim records its generation and `started` in history. A missing result may
mean a crash after execution. Once the lease expires, the next worker reads provider
state. Operation keys use the UUID and action so they survive process changes.
History retains late results with `applied=false`. Taking over a job cannot stop a
request already sent to the provider.

The prototype uses a 30-second lease, a one-second delay and up to six executions
per phase. Set a conservative retry deadline allowing for clock skew and transport
latency. Before a financial write the coordinator checks PostgreSQL time and requires
the retry window to cover the full lease. Production adapters also need bounded
request timeouts and internal retries.

The example covers a single visit. It excludes payment initiation and a staff
review interface. Guard all public command paths against bypassing the coordinator.

### Deposits and refunds after confirmation

Pass a server-side quote to `begin`. Here the visit costs PLN 200, the customer
pays PLN 50 and a late cancellation refunds 25% of the payment. Amounts use
minor units. The `terms` variable contains the checkout data described above.

```js
const attempt = await worker.begin({
  ...terms,
  currency: 'PLN',
  policy: { total: 20000, deposit: 5000, version: 'v1', noticeMinutes: 1440, lateRefundBps: 2500 },
})
// After runOne confirms the booking, handle the owner's cancellation request.
await worker.cancelPurchase({ attempt, owner: terms.owner, key: 'cancel-1', retryUntil })
// Run in a separate scheduled job.
await worker.runRefund()
```

Omitting `deposit` means full prepayment. An explicit `amount` must match the
amount due now. Attempts without `policy` retain their previous behavior and
lack these operations. If the booking revision changes, the host must resolve
the new terms before cancellation.

Reserve checks cancellation permissions. The host compares the event time with
the start of the earliest step. At the exact threshold it refunds the full payment.
Below the threshold it applies basis points and rounds down to the smallest currency
unit. It records even a zero refund decision. Failed bookings still receive full
compensation regardless of policy.

Before cancellation, an authorized server may call
`worker.requestRefund({ attempt, owner, key, amount, retryUntil })`.
The host controls permissions and must coordinate all refund issuers. Earlier
requests reduce the amount due at cancellation. Subsequent adjustments after
cancellation require a separate decision.

Set a separate `retryUntil` in Unix milliseconds for each request within the
provider's idempotency guarantees. Preserve it when retrying the same key.
Schedule `runRefund` periodically. A `review` blocks subsequent refunds for that
payment. After a restore, every attempt with an entry in `reserve_checkout.refunds`
requires manual reconciliation, even when the provider shows no refund yet.

### Reconciling refunds

Rerun `installCheckout(pool)` after schema changes. The post-confirmation refund
adapter implements `listCredits()` across all pages and `issueCredit(amount, operation)`.
Both use records shaped as `{ id, payment, amount, currency, status, operation? }`.
Use uppercase currency codes. The Stripe example adds the operation ID to metadata.
Restrict write access to this metadata.

Before submitting a request, `runRefund` compares the inventory with the journal.
After a lost response, one matching refund with the operation ID can settle the
request even after key expiry. Missing evidence after expiry blocks further writes.
Listing and issuing refunds are separate provider calls. Pause other refund channels
during reconciliation.

1. Call `worker.inspectCredits(attempt)` for a confirmed purchase. The result
   includes local entries and `unmatched`. A value of `null` indicates inconsistent
   or unresolved evidence. An empty list means no additional refunds. A fetch
   failure aborts the operation.
2. Check the case records. Authorize the staff member and obtain their ID from
   the session. This example links the oldest unresolved request in `review`
   to an existing refund.

```js
await worker.resolveCredit({
  attempt, credit, providerId: 're_0', amount: 1200,
  reviewer: staff.id, reason: 'Support case 42',
})
```

3. Omit `credit` only when importing an independent refund before cancellation
   with no open requests. Import reduces the remaining balance. The mapping,
   decision and reason in `reserve_checkout.credit_decisions` commit together.
   Reusing a reference causes a conflict. Check the saved decision after a lost
   response before making another one.

For a split refund, replace `providerId` with `providerIds: ['re_0', 're_1']`.
Supply the local request ID in `credit` and its full amount in `amount`.
Each reference must be unique. The host stores and compares individual amounts
on later checks. It rejects incomplete matches and reused references.
This command never transfers funds.

### Manual reconciliation after restore

After a [database restore](#postgresql-restore-rehearsal), inspect the
`reserve_checkout.reconciliations` record. This command applies only to a transition
from `confirmed` to `review` with reason `refund_journal`. Use the generation from
that record. Pause other refund channels and booking changes until review is complete.

```js
await worker.reconcilePurchase({
  attempt, generation, reviewer: staff.id, reason: 'Incident 17 review',
  proof, // Current evidence from the independent host journal
  links: [
    { credit: firstCredit, providerIds: ['re_0', 're_1'] },
    { credit: secondCredit, providerIds: ['re_2'] },
  ],
})
```

Include `attempt`, `scope`, `owner`, `account`, `payment`, `phase: 'confirmed'`,
`approved: true`, `bookingId`, current booking `status` and `revision` in `proof`.
Include all requests in `credits` as `{ id, amount, cancellation }`. The backup
alone cannot supply this proof. Include only unresolved requests in `links`.
Each needs full coverage in the current provider inventory. Missing evidence,
booking changes beyond the supported cancellation or additional refunds keep
the purchase blocked.

On success check for `journal_verified`. The purchase returns to `confirmed`.
The booking retains its status, including cancellation. The coordinator issues
no further payouts. Other `review` reasons and old settlements without references
require separate investigation.

### Waitlist checkout

Install the schema with `installWaitlist(pool)`. Supply the queue configuration as
`waitlist: { reserve, context }` to the coordinator. Pass exactly one target to `begin`.

| Target | ID and revision | Payment metadata |
| --- | --- | --- |
| Hold | `hold` and hold revision | `scope`, `hold` |
| Offer | `entryId` and offer revision | `scope`, `entryId` |

The host determines IDs and prices on the server. Waitlist checkout calls `accept`
on the existing offer and saves the booking ID in `booking_id` in the same transaction.
After a decline, withdrawal or expiry, the coordinator releases authorization or
refunds the captured amount. Acceptance through another path triggers `review`.
Block such paths for offers that require payment.

### Stripe test-mode notifications

Pass the original request bytes, signature header and endpoint configuration to
[receiveStripeEvent](./inbox.js).

```js
await receiveStripeEvent({ pool, account, scope, secret }, rawBody, stripeSignature)
```

Read the secret and account from server configuration. If an event lacks `account`,
the endpoint must identify exactly one account. The function supports selected
test-mode PaymentIntent events. Acknowledge delivery after `stored`, `duplicate`
or `ignored`. Identity conflicts and storage failures throw exceptions.

Deduplicate by account and event ID. The database retains IDs, type, receipt time
and execution reference. It stores neither webhook payloads nor signatures.
Claiming a task associates notifications with the attempt generation. A crash
leaves the lease available for recovery after expiry. Another event leaves an
active lease intact.

Continue calling `runOne()` after delivery. Each worker reads current payment
state. The inbox leaves completed and `review` cases closed. Early events wait
for attempt creation. Monitor unmatched and late entries and define a retention
policy. The example exposes no public HTTP endpoint.

## PostgreSQL restore rehearsal

The [rehearsal](./restore.js) runs `pg_dump` and `pg_restore` against two
randomly named temporary databases. The test role needs permission to create
databases. The script drops only databases created by its own run. It never
contacts a real payment provider.

Install dependencies and set `RESERVE_TEST_PG` as for `test:pg`. From the
repository root, run the following command.

```sh
npm run test:restore --prefix packages/experiments/payments
```

By default the script finds PostgreSQL tools on PATH. With Docker, set
`RESERVE_PG_CONTAINER` to the local PostgreSQL container name. Tools inside
the container use port 5432 unless you set `RESERVE_PG_CONTAINER_PORT`.
The URL in `RESERVE_TEST_PG` uses the host port.

### When to resume checkout

1. Isolate the target database. Stop previous workers and other processes writing
   bookings or payments. The example's gate covers only the checkout coordinator.
   It cannot stop an old application instance, in-flight requests or direct Reserve calls.
2. Take a consistent backup of `reserve_core`, `reserve_waitlist`,
   `reserve_checkout` and the remaining application data. In logical dumps,
   **keep the activation table and exclude its row** with
   `--exclude-table-data=reserve_checkout.activation`. The database name and OID
   check is an additional safeguard that cannot detect every restore. Physical
   backups and point-in-time recovery are outside this rehearsal.
3. After restore, verify that the activation table is empty. In this state `begin`
   throws and `runOne` returns `idle`. Rerunning `installCheckout` leaves the
   restored table inactive. An older installation with attempts and no activation
   table requires reconciliation on upgrade.
4. Pass [reconcileCheckout(pool, loadSnapshot)](./recovery.js) a loader for the
   complete payment inventory across all scopes, including operations after the
   backup. Each payment needs all refunds, their IDs, amounts in minor units,
   uppercase currency codes and statuses. Supply a separate list of host decisions
   from an independent source. Neither restored rows nor proof of payment alone
   can authorize resumption.
5. Finish external reads before opening the transaction. Fetch failures, incomplete
   inventories, duplicates and unmatched payments abort reconciliation for the
   entire database. Resolve missing data and retry. Unresolved payments or missing
   matching host decisions lead to `review`. Decisions, lease invalidation and
   activation commit together. Check the report and `reserve_checkout.reconciliations`
   before restarting the scheduler.
6. Restore notifications from backup and request redelivery of missing events with
   fresh signatures. The inbox rejects duplicates. A balance alone cannot recover
   lost notifications.

This small-installation prototype loads the inventory into memory and locks every
attempt during local writes. The test simulates the provider inventory and an
independent host journal in memory. Production use requires durable independent
decisions, complete provider pagination and a procedure for stopping old instances.
