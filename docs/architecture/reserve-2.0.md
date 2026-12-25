# Reserve 2.0 target architecture

This is the design for the research branch. The implementation gates
below track completed changes. The released 1.x API remains
unchanged. A 2.0 change may remove a public interface or require an
offline migration. The acceptance criteria are correct business behavior,
a data migration path and a demonstrable simplification or measured gain.
Running old and new writers together and automatic downgrade are outside
the target.

## 1. Reservation state and capacity

A claim represents one hold or booking through its revisions. It owns
the beneficiary, selected plan, bindings and allocated lines. A proposed
line describes a visit and its buffered interval. An allocation adds the
units consumed on a specific resource. Multiple simultaneous allocations
on the same resource count independently.

| Persisted status | Deadline | Include in capacity index | Allowed next operations |
| --- | --- | --- | --- |
| held | required | yes | convert, release |
| pending | optional | yes | confirm, reschedule, cancel |
| confirmed | none | yes | reschedule, cancel |
| released, cancelled | none | no | none |

Authorization, expiry, notice and policies further restrict these operations.
At a deadline the occupancy ends immediately, even when the row remains.
Intervals include their start and exclude their end. Cleanup can occupy
capacity beyond the visit. Owner quotas use the visit boundary. Evaluate
expiry again after lock waits. An expired hold cannot convert. Moving an
expired pending visit requires explicit policy permission.

**Implemented.** [ClaimState and Allocation](../../packages/engine/src/domain/claim.ts)
belong to the domain. The command writer projects a receipt after deciding
the next claim. Consequently a response field cannot silently become stored
state. The memory, native and Payload adapters share the decision to index
a claim. PostgreSQL still derives rows from the saved body in a single
revision-guarded statement. An invalid status and deadline pair fails with
`invalid_claim_state`. Custom writers must clear the deadline on terminal
states and confirmation. No layout conversion accompanies this change.

## 2. Transaction ownership

Keep one relational transaction per atomic business change. Separate
standalone execution from operations joined to a host transaction.
The owner starts and closes the transaction and reports committed,
rolled back, unknown or not started. A joined operation yields a provisional
result. It cannot commit, close the session, spawn a worker or retry by
itself. Pass the session explicitly through a callback. Reject work after
its lifetime and unawaited operations at callback exit.

Use the scoped PostgreSQL interface as the target host entry point.
Retire unrestricted client access from that entry point. Keep raw SQL
limited to trusted host code. Payload reports only what its host exposes.
After a lost commit response, recover using the original command identity.
Retry a deadlock only at the outer boundary when the entire callback is
safe to repeat. External calls stay outside this callback.

## 3. Journal, events and current state

Keep three distinct records. The current claim answers reads. A command
journal entry answers a retry with its original receipt, including after
later edits. An immutable event describes a committed change for delivery.
Historical imports and clock-based expiry make event replay insufficient
to rebuild current state.

Serialize the scope, principal and key before reading the journal. Normalize
the beneficiary, action, revision, plan and assignment choices into the
intent. Reject a different intent under the same key. Authorize before
returning a receipt. Preserve series-level atomic replay. A waitlist scan
with no match remains repeatable. Version the intent encoding before
changing it and migrate outstanding retry records explicitly.

## 4. Concurrency

Keep PostgreSQL READ COMMITTED and the shared resource lock protocol.
Acquire command identity, optional owner quota, sorted resource union,
sorted services and finally sorted delivery queues. Include old, proposed
and eligible candidate resources. Re-read state and occupancy in a fresh
statement after waiting. Check the expected revision on replacement.
A revision alone cannot protect the last unit from two distinct inserts.

Keep resource-day locks opt-in for independent fixed creation. Joined
and multi-command operations retain resource locks. The [day lock
experiment](../../packages/experiments/lock-days/README.md) reproduced a
deadlock with unrestricted use. Require a safe order across whole workflows
before widening this optimization. SQLite remains a serialized writer.

## 5. Domain and application

The application resolves identity and scope, opens the session, loads
facts and persists changes. The domain receives explicit facts, policies
and a decision instant. Search, preview and write share capacity and
transition rules. Only a locked write reserves resources. Keep native
Temporal for civil dates, zones and recurrence. Use epoch milliseconds
for comparisons and canonical ISO strings at the transport boundary.

A booking write follows this sequence. Validate and authorize, acquire the
journal identity, replay or discover locks, reload facts, decide, replace
the claim and allocations, record the receipt, append the event and enqueue
deliveries. A failure at any persistence step aborts all steps.

### Availability and planning

Within `packages/engine/src`, `ranges.ts` prepares the common grid and
snapshot. For fixed services, `domain/fixedAvailability.ts` distinguishes a
mandatory pool conflict from a rejection specific to one alternative.
Only `searchSummary.ts` reuses that conflict across alternatives, for one
local day in one query. A policy veto always leaves other alternatives open.
Fixed UTC services with a grid step of at most five minutes use one bit per
minute to mark starts already counted or blocked by the pool. The count
includes only accepted starts. Other grids and instants outside the mask
use exact epoch keys so a repeated local hour retains both instants.

`planner.ts` resolves the catalog and request. `planningWindows.ts` intersects
inclusive start bounds from the request and offering. `candidateIndex.ts`
streams the first step and keeps later candidates for backtracking.
`planJoin.ts` passes one window per step in expansion order to `decision.ts`.
An empty intersection can retry the deeper of its two parents. A rejected
combination must leave every earlier choice available for reconsideration.

Each indexed candidate passes individual checks first. For plans of three
or more steps, `domain/partialCapacity.ts` tracks buffered demand per resource
along the current path. Only an overlapping addition requires rechecking
that resource. A failed addition rolls back the entire step, and leaving a
branch pops its allocations. Complete plans always pass through the full
evaluator, including policies. Work accounting charges the whole prefix.

Occupancy uses half-open intervals. `domain/capacity.ts` combines simultaneous
arrivals and departures. `domain/capacityIndex.ts` starts with direct scans,
then indexes complete blocks and builds a tree for repeated wide queries.
The index belongs to the snapshot. See the [benchmark guide](../../packages/benchmarks.md)
for workloads and the tests in `packages/contract/planning-equivalence.test.ts`
for comparison against exhaustive exact checks.

## 6. Adapter boundaries

**Implemented for bookings.** `BookingWriter` extends the reader and
command journal. Full transactions extend this smaller interface.
Booking writes can enqueue jobs and acquire owner and queue locks.
They cannot request delivery locks, acknowledge a job or edit the
catalog through this interface. The [request factory](../../packages/integration.md#request-only-adapters-on-the-20-branch)
is used by Payload routes and waitlist operations. The series move
adapter delegates only the booking methods, including optional batch
append with the original session receiver.

Replace the wide transaction interface incrementally with interfaces
owned by the operations that consume them. Start with booking writes,
catalog changes, command replay and delivery leases. One adapter session
supplies all required capabilities. Separate interfaces must never imply
separate checkouts. Keep SQL batching inside adapters and require read
access to earlier writes in the same series. Keep a waitlist offer and
its hold atomic. Test memory, PostgreSQL and both Payload layouts with
the same behavioral suite.

## 7. Host API and extensions

Use a compiled host with separate request, administration and worker
entry points. Bind scope, principal, beneficiary and grants once per
request. The transport validates untrusted input. Server definitions
choose eligible resources. Plugins register deterministic policies and
delivery handlers separately. Never let a synchronous policy perform
network I/O or receive a database handle. Keep browser SDK and contracts
free of engine and database dependencies. The [checkout pilot](../../packages/experiments/api-v2/README.md#host-example)
takes only the host's transaction binding and a pool. The application
writes orders through the scope. Its joined Reserve interface exposes
only `forRequest`. The trusted host still controls identity and grants.
Historical writes use a separate `reserve.importClaims` grant on the host.
The importer reuses the compiled clock, pending cutoff and effective owner
limit. Catalog administrators and joined checkout callers receive no import
capability. Standalone migration tools own their configuration.
Plugins execute trusted code in process. Freezing inputs cannot prevent
I/O through a closure.

### Host settings and shared rules

**Implemented.** Only the host supplies `settings` for the grid, flexible
duration and lifecycle. Hosts and plugins share `RuleSet`, containing
`constraints` and `policies`. Merge owner limits by minimum, notice periods
by maximum and calendar ages by minimum per code. The resulting limit
determines whether the writer acquires an owner lock. Request policies
cannot change that choice. Definitions retain their versioned requirements.

Validate configuration before adapter projection. Reject misplaced flat
settings and constraints on requests while preserving unrelated identity
metadata. Native series contexts carry the writer configuration and transport.
Payload booking and series routes share a compiled host. Bind a new series
request and journal transaction for each operation. Resolve its policies,
calendar facts and offering after checking replay. Keep the final batch
deadline check in recurrence. Use the same earliest start and inclusive
notice calculation as the single booking writer.
Waitlist adapters compile the nested `reserve` options once per factory
and bind scope and journal per request. Owner locks and live quota reads
remain in the booking writer, including series creation and queue offers.

Both `policies.booking` and `policies.transition` contain named synchronous
predicates. Evaluate each family in host, plugin and request order. Keep
selection pruning and exclusive hold cutoffs specific to booking policies.
Transition policies inspect the current claim and proposed change.
Both contexts carry the decision instant (`nowMs`) and request zone
(`timeZone`). Expose visit instants as `startMs` and `endMs` on resolved
steps and allocations alongside ISO fields. Keep buffers separate. Derive
previous times from stored ISO lines and reuse inspected times for advisory
moves. Preserve the normalized intent in `claim.plan`. Convert to native
Temporal only for civil predicates. Keep computed fields out of storage
and wire formats.
Plugins also register asynchronous consumers separately. See the
[2.0 configuration migration](../../packages/integration.md#migrate-configuration-to-20).

## 8. Background operations

Pass `reserve.outbox` to a trusted worker. It exposes queue inspection
and recovery. Hosts with registered consumers also expose polling and
manual dispatch on this object. All five operations require independent
storage. The writer's `outbox` option still selects delivery recipients.

Use bounded Promise workers and AbortSignal. Acquire a lease, deliver
outside the transaction, acknowledge under the token and release the
next revision for that consumer and booking. A stale token fences the
acknowledgment. Receivers deduplicate by delivery ID. Preserve blocked,
leased, retriable and stopped jobs with their events. Keep acknowledgment
and command retention windows separate. Hosts provide deadlines, worker
coverage and reassignment. Monitor oldest due age and blocked successors.
See [shutdown](../../packages/experiments/worker-shutdown/README.md) and
[uneven receiver latency](../../packages/experiments/outbox/README.md).

## Implementation and migration gates

1. **Done on the branch.** Separate persisted state from the receipt.
   Test invalid writes, release, deadline equality and occupancy rollback.
2. **Done on the branch.** Define booking write capabilities independently of Transaction.
   Prove with a minimal adapter that booking execution needs no catalog
   mutation or delivery polling. Inject failures after save, receipt,
   event and queue writes. Verify all five persisted effects including
   allocations roll back. Test joined rollback and unknown commit outcomes.
3. **Done on the branch.** Enforce [session ownership](../../packages/integration.md#session-ownership-in-series-and-waitlist-adapters)
   in native and Payload journals. Check late access to cached claims and
   buffered writes, caught errors, incomplete commands, expiry during
   checkout and a series competing with an offer for the last shared unit.
   Custom adapters must still guarantee session identity.
4. **Host API implemented in the engine.** The checkout pilot covers replay,
   concurrent submissions, order conflicts, policy inputs and worker
   delivery. The SDK installs with contracts alone. The joined interface needs
   only BookingStorage. Separate admin provisioning shares the session
   when required. See [migration guidance](../../packages/integration.md#bind-an-existing-transaction).
   The [host root and specialized imports](../../packages/integration.md#choose-an-entry-point)
   are implemented in the workspace. The root exposes three runtime
   names and eight types. The pilot loads these exports without import
   rewrites or database drivers. New series previews use
   [a separate entry point](../../packages/recurrence/README.md#series-previews-on-the-20-branch).
   Its install includes four Reserve packages and no external modules.
   Native PostgreSQL hosts provide the driver and its TypeScript declarations.
   Booking Window is an opt-in policy under `reserve/extensions`.
   The public factory validates options before the domain policy checks
   every proposed start. The policy supplies an exclusive hold cutoff. The engine
   owns expiry and transactions. The ten-package release set drops the
   standalone plugin because it shared the engine release cycle and had
   no independent dependencies. See [migration](../../packages/integration.md#register-plugins).
5. Before deployment, inventory stored states and deadlines, active
   allocations, journal intents, outstanding offers, event IDs and leases.
   Stop writers and drains, back up and rehearse restore, migrate on a copy
   and reconcile per-scope identities, revisions and occupancy. Quarantine
   ambiguous data for review. Resume only after replay and delivery checks.
   If a migration is irreversible, recovery uses the backup with writes
   fenced until reconciliation. No version bump or release is implied.
