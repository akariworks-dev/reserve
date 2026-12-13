# Reservation updates and delivery

The host can enable revisions and an outbox independently. Both require transactions on the reservation write path. Both are off by default.

```ts
import { payloadReserve } from '@wojtowicz-artur/reservation-engine'

payloadReserve({
  outbox: {},
  reservationVersioning: 'optional',
  slotHolds: { enabled: true, multiStage: true },
})
```

## Editing from an external adapter

Start with `optional` to accept old writers while checking every supplied condition. The server assigns revision 1 on creation and increments the number on every update, including notes, rescheduling and cancellation. An older document without a revision has expected revision 0. A body field named `revision` cannot set the new value.

```ts
import { createReserveApi, type Reservation } from '@wojtowicz-artur/reservation-engine/api'

const api = createReserveApi({ reservationsSlug: 'reservations' })

export async function saveNote(opened: Reservation, notes: string) {
  return api.update(opened.id, opened.revision ?? 0, { notes })
}
```

Keep the revision from the form's original read. Replace the local document with the result on success. On HTTP 409, reload and let the user reconcile edits. Retrying with a newly fetched revision without reconciling changes defeats the check.

- `api.update` sends PATCH to the standard Payload collection route. The host controls its access rules. Set `reservationsSlug` when using a custom slug.
- `api.cancel({ reservationId, revision, token })` uses the cancellation endpoint. Keep a guest's cancellation token private.
- Both send a single strong decimal tag such as `If-Match: "3"`. Allow this header for cross-origin clients. Local API writers use `context: { expectedRevision: 3 }`. The header takes precedence.
- Switch to `required` once **all** writers, including admin tools, guest cancellation flows and jobs, supply the condition. Missing conditions then return 428. Wildcards, lists, weak tags and invalid numbers return 400. Checks apply to updates. Deletions require separate access controls.
- A [booking receipt](./booking-commands.md) retains the original revision upon replay. Read the current reservation before opening a new edit form.

## Delivering committed changes

Enabling `outbox` creates a private collection called `reservation-outbox`. The plugin stores one event per reservation create or update in the same transaction. An outbox failure rolls back the booking and any hold consumption. A receipt replay does not repeat the write. Deletes and writes with `context.skipReservationHooks` produce no events. Only trusted maintenance code should use that bypass.

Each event contains `eventId`, `occurredAt`, `reservationId`, `status` and `type`. Updates include `previousStatus`. Versioned writes include `revision`. Types are `reservation.created`, `reservation.statusChanged` and `reservation.updated`. Guest data, notes and tokens stay out of the event. In multi-tenant applications the dispatcher is a privileged system job. Resolve routing from trusted host data and check tenant scope before forwarding events.

Run a bounded batch from a host job or a scheduled process. The plugin starts no background process. For a custom collection pass the same `slug` to `outbox` and to the dispatcher.

```ts
import type { Payload } from 'payload'
import { dispatchReservationEvents } from '@wojtowicz-artur/reservation-engine'

export function deliverBatch(payload: Payload, endpoint: URL, signal: AbortSignal) {
  return dispatchReservationEvents(payload, {
    signal,
    async deliver(event, { signal }) {
      const response = await fetch(endpoint, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': event.eventId,
        },
        body: JSON.stringify(event),
      })
      if (response.status === 422) return 'discard' // permanent rejection by this receiver
      if (!response.ok) throw new Error('Delivery failed')
    },
  })
}
```

Use a trusted destination with authentication. Move external effects out of the existing [lifecycle hooks](./hooks-api.md) before turning on this job. Those hooks still run before commit, so keeping both senders can duplicate a payment or notification.

**Deduplicate by event ID at the receiver.** Delivery is at least once. A process can crash between a successful send and its acknowledgement. An expired lease can be claimed by another worker. A stale owner cannot change that worker's result. The network operation runs outside the database transaction. Respect the supplied abort signal because already-started remote work can outlive a timeout.

| Setting | Default | Meaning |
| --- | --- | --- |
| `limit` | 25 | Maximum candidates per batch, up to 1000 |
| `leaseMs` | 30000 | Time before another worker can recover a claim |
| `timeoutMs` | 10000 | Per-attempt timeout, shorter than the lease |
| `maxAttempts` | 8 | A failure at this attempt count moves the event to `dead` |
| `retryDelayMs` | 1000 | Initial delay, doubled on each retry up to one hour |

A successful return acknowledges delivery. A rejection or timeout schedules a retry. Returning `'discard'` marks a permanent failure immediately. Aborting a batch reschedules an interrupted attempt and stops taking new work. With versioning enabled, pending or leased earlier revisions of a reservation defer later revisions. A terminal failure allows later revisions to proceed. Without versioning, assume no order. Even with ordered claims, handle duplicates and late arrivals.

Monitor the returned `delivered`, `retried`, `dead` and `lost` counters. A lost claim indicates that the lease changed before acknowledgement. Alert on queue age and dead records. Keep receiver deduplication records through the entire replay window. Inspect and reconcile failed records before manual replay. The host owns retention and deletion of terminal rows.

## Rollout

Before deploying **any** new writer, generate and review your Payload migration with the [adapter templates](../migrations/README.md). Add the nullable hidden text field `bookingLock` to services. Preserve the existing resource lock and ensure reservation indexes on `resource`, `startTime`, `endTime` and `items.resource`. Review generated names with your own slugs and adapter. Verify MongoDB indexes on existing collections. No lock value needs backfilling. Upgrade all writers together to avoid mixing locking protocols. Roll back the application before removing additive schema changes.

1. Check for slug and field collisions. For each enabled option review the host schema changes, including the outbox unique event ID and lookup indexes, the optional reservation revision, and [multi-stage hold fields](./slot-holds.md). Regenerate Payload types.
2. On SQL, generate a migration with `payload migrate:create`, review and test it against a copy, then apply it with `payload migrate` before using the features. On MongoDB verify indexes and replica-set transactions. Drain holds before changing their format. Update all writers together.
3. Enable optional checks, exercise stale edits and rollback, then start the job and monitor delivery. Validate the [calendar policy](./external-busy.md) against the freshness of the host's data. Require revisions only when all writers support them.
4. To roll back, stop intake and drain live holds and outstanding events first. Reconcile dead records and keep the expanded schema until old and new processes no longer need it. Never silently drop pending events.

The [Effect worker pilot](../examples/effect-worker/README.md) implements the optional `runner` interface in a separate project.

## OpenTelemetry and worker health

Use the application's OpenTelemetry provider. Initialize it before creating the plugin. The host chooses sampling, exporters and propagation. Supply the same instrumentation to the dispatcher in its own process.

```ts
import { metrics, trace } from '@opentelemetry/api'
import {
  createReserveTelemetry, dispatchReservationEvents,
  inspectReservationQueue, payloadReserve,
} from '@wojtowicz-artur/reservation-engine'

const telemetry = createReserveTelemetry({
  meter: metrics.getMeter('reservations'),
  tracer: trace.getTracer('reservations'),
})
const plugin = payloadReserve({ telemetry, outbox: {} })

// In the worker, with the host's Payload instance and delivery callback
await dispatchReservationEvents(payload, { deliver, telemetry })
const { dead, due, leased, oldestDueMs } = await inspectReservationQueue(payload)
```

`reserve.operations` counts operations and `reserve.duration` records milliseconds by operation and status. `reserve.outbox.events` counts delivered, retried, lost and dead events by outcome. The plugin uses static route names and emits no reservation IDs, customer data or tokens as labels. Instrumentation errors during a request do not change its result.

Poll `inspectReservationQueue(payload, slug?)` from a trusted process with the outbox enabled. The helper uses privileged reads. Supply the configured slug if changed. Due work includes expired leases. Active leases are counted separately. The independent reads can differ slightly during writes. Alert on dead records, sustained overdue work and a rise in 503 responses. Set thresholds from the host's delivery and checkout targets.

↑ [Documentation index](./README.md)
