# Limiting Waitlist matches before checkout

Use the [dispatcher](./dispatch.ts) in a server that already receives
durable jobs for individual `worker.match` calls. It is an optional host
example for Reserve 2.0 RC.5. It changes neither the queue nor the database
locks. A worker still searches the complete preference stored at join time.

```ts
import { matchDispatcher, MatchBacklogFull } from './dispatch.ts'

// Create once for this worker and scope. Budget connections across all scopes,
// replicas, checkout requests and other users of the same PostgreSQL pool.
const dispatch = matchDispatcher(scope, worker, { concurrency: 2, maxOutstanding: 16 })

async function deliver(job) {
  try {
    return await dispatch(job.command, job.exclusivePractitioner)
  } catch (error) {
    if (error instanceof MatchBacklogFull) return job.retryLater()
    throw error
  }
}
```

Pass validated plain command data with a stable key. Set the optional
practitioner ID from the trusted catalog only for a person with capacity one.
The host in this example offers starts on whole minutes. It recognizes an
existing window like `[09:00, 09:01)` when the person is required in every
resource set, or is the sole choice in `resourceIds`. Never narrow an existing
window just to obtain a key. Longer windows, additional ranges, interchangeable
people and fixed plans use only the concurrency limit. Omit the practitioner
if these assumptions do not hold.

The dispatcher starts one command per recognized slot and admits other
slots while capacity remains. The bound includes active and waiting commands.
On overflow it rejects before calling the worker. Keep the job in durable
storage and retry with backoff. Each call receives its own result, even if a
previous delivery returned an offer. Replays can return an old receipt after
a decline. Verify current state before contacting anyone.

## Across processes

The limit applies to one dispatcher. For intense competition on a known
slot, the host may use `slotKey(scope, command, practitioner)` as a partition
key for its existing job queue. A defined key groups the same scope,
practitioner and UTC instant. Distribute unclassified work independently.
Using the key as a job ID or command key would lose distinct deliveries.
Keep queue keys private. Routing can overload one worker, especially when
most slots are independent. Compare the time to the first relevant offer
and to drain the whole batch. A low pool wait alone can hide a long host queue.

Native PostgreSQL serializes the head of each preference. For independent
times prefer the existing distribution of jobs. Enable slot routing only
after measuring real contention. Neither arrangement establishes priority
across different preferences. Regular bookings, other processes, conflicting
intervals and local blocks still require the normal transactional checks.

## Payload

The Payload adapter also locks its Waitlist journal across the entire scope.
Start with one consumer per scope and keep room for foreground writes. For
example, reuse the same trusted options as checkout, including the collection
prefix, layout and local occupancy reader.

```ts
import { createPayloadWaitlist } from '@akariworks/reserve-payload/waitlist'

const queue = createPayloadWaitlist(payload, { ...options, scope })
const match = matchDispatcher(scope, queue, { concurrency: 1, maxOutstanding: 16 })
const offer = await match(job.command)
```

In this setup use the scope to route deliveries. One consumer per replica
can still leave several connections waiting for the journal lock. Different
scopes can proceed in parallel within the shared pool budget. Track the age
of waiting jobs as well as checkout latency. Serializing background work can
slow down the last jobs of a burst.

## Polling

The dispatcher wraps direct matches only. For `poll()`, start with one
paginated scan per scope. The native worker
already processes a page sequentially. Concurrent scans can revisit the
same queues even when the head lock is skipped. Complete pagination, then
start the next pass from the beginning. Keep the normal expiry and delivery
jobs running. See the [multi-process comparison](../../benchmarks.md#waitlist-dispatch-and-duplicate-scans).
