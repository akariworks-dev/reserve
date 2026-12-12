# Status Machine

The status machine controls the full lifecycle of a reservation — which statuses exist, which transitions are allowed, which statuses block a time slot, and which are terminal.

## Default Status Flow

```
pending ---> confirmed ---> completed
        \               \-> cancelled
         \               \-> no-show
          \-> cancelled
```

| Status | Meaning | Blocks slot | Terminal |
|--------|---------|-------------|----------|
| `pending` | Created, awaiting confirmation | Yes | No |
| `confirmed` | Confirmed and time slot committed | Yes | No |
| `completed` | Service was delivered | No | Yes |
| `cancelled` | Cancelled before the appointment | No | Yes |
| `no-show` | Customer did not show up | No | Yes |

**Terminal statuses** cannot transition to anything. Once a reservation is terminal, it is permanently closed.

**Blocking statuses** control which statuses count as occupying the time slot for conflict detection. By default both `pending` and `confirmed` block the slot.

## Custom Status Machine

Override any or all properties via the `statusMachine` option. Unset keys fall back to defaults.

```typescript
payloadReserve({
  statusMachine: {
    statuses: ['requested', 'booked', 'done', 'voided'],
    defaultStatus: 'requested',
    // Decouple confirm/cancel logic from the literal status names.
    // A custom vocabulary MUST set these (see below).
    confirmStatus: 'booked',
    cancelStatus: 'voided',
    terminalStatuses: ['done', 'voided'],
    blockingStatuses: ['requested', 'booked'],
    transitions: {
      requested: ['booked', 'voided'],
      booked: ['done', 'voided'],
      done: [],
      voided: [],
    },
  },
})
```

- The `statuses` array drives the select field options in the admin UI
- The `transitions` map controls which updates `validateStatusTransition` allows
- The `blockingStatuses` array determines which statuses occupy the slot in conflict detection
- The `confirmStatus` (default `'confirmed'`) and `cancelStatus` (default `'cancelled'`) decouple the confirm/cancel logic from the literal status names. They drive the `beforeBookingConfirm`/`afterBookingConfirm`/`beforeBookingCancel`/`afterBookingCancel` plugin hooks, the cancellation notice-period rule, and the `cancellationReason` admin field condition
- The resolved status machine is stored in `config.admin.custom.reservationStatusMachine` for admin component access

> **A custom status vocabulary MUST set `confirmStatus` and `cancelStatus`.** They default to `'confirmed'` and `'cancelled'` — if your statuses don't include those literals, the confirm/cancel hooks, the cancellation notice period, and the `cancellationReason` field condition silently won't fire. The example above sets `confirmStatus: 'booked'` and `cancelStatus: 'voided'`.

The full `StatusMachineConfig` type:

```typescript
type StatusMachineConfig = {
  blockingStatuses: string[]   // statuses that occupy a resource slot
  cancelStatus: string         // status treated as "cancelled" (default 'cancelled')
  confirmStatus: string        // status treated as "confirmed" (default 'confirmed')
  defaultStatus: string        // status assigned on create
  statuses: string[]           // all valid status values
  terminalStatuses: string[]   // statuses from which no transition is allowed
  transitions: Record<string, string[]>  // allowed next statuses per current status
}
```

**Config validation:** The status machine is validated at plugin initialization (skipped when the plugin is `disabled`). Invalid configs throw an error at startup rather than causing silent runtime failures. The checks are:

- `defaultStatus` must be in `statuses` (and must not be terminal — a reservation is born in `defaultStatus`)
- `blockingStatuses` and `terminalStatuses` must reference only known statuses
- transition keys and targets must point to existing statuses
- a terminal status must have no outgoing transitions
- `confirmStatus` and `cancelStatus` must be in `statuses`

## Business Logic Hooks

Reservation writes run the following checks in order.

1. `limitPublicItems` caps the submitted array at `maxPublicItems` for public callers. The default is 10.
2. The host's `beforeBookingCreate` hooks can transform new reservations. Custom reservation `beforeChange` hooks run next. The public size limit is checked again.
3. `enforceCustomerOwnership` pins a signed-in customer's reservation to their own ID.
4. `checkIdempotency` rejects a previously used legacy `idempotencyKey` on create.
5. `validateGuestBooking` checks for a customer or guest contact details and generates a cancellation token for a new guest reservation.
6. `prepareReservationPlan` computes service windows and required resources for every stage. It calls `acquireBookingLock` for old and proposed resources and checks for concurrent edits. It locks and verifies service rules before validating the booking policy, including schedules. See [concurrent bookings](./concurrency.md).
7. `validateConflicts` converts any supplied hold and checks every allocation against blocking statuses, buffers and capacity. A failed transactional write restores the hold.
8. `validateCancellation` enforces the notice period against the stored start. Customers cannot reschedule inside that window or cancel after the start. Staff are exempt.
9. `validateStatusTransition` enforces the state machine and fires `beforeBookingConfirm` or `beforeBookingCancel`. New bookings start in `defaultStatus`. Staff may choose a reachable status, as may programmatic callers with `context.allowConfirmedOnCreate`. A signed-in customer may only transition to `cancelStatus`.

For customized fields, the plugin captures the validated plan and checks the stored result in `afterChange`. The optional outbox records the event before the following callbacks.

- **`createPluginHooksAfterCreate`** — on create, fires the `afterBookingCreate` plugin hooks
- **`onStatusChange`** — on update, detects status changes and fires `afterStatusChange`, `afterBookingConfirm` and `afterBookingCancel` (each wrapped in try-catch — errors are logged, not thrown)

## Escape Hatch

Built-in reservation hooks — both `beforeChange` and `afterChange` (including `onStatusChange`) — check `context.skipReservationHooks` and exit immediately when truthy. Use this for data migrations, seeding, and programmatic administrative operations where you want to handle side-effects (emails, payments) manually:

```typescript
await payload.create({
  collection: 'reservations',
  data: {
    service: serviceId,
    resource: resourceId,
    customer: customerId,
    startTime: '2025-06-15T10:00:00.000Z',
    status: 'completed', // bypasses status transition check
  },
  context: { skipReservationHooks: true },
  overrideAccess: true,
})
```

This is especially important for programmatic bulk updates. If you update a reservation's status with `skipReservationHooks: true`, the `afterBookingCancel` / `afterBookingConfirm` / `afterStatusChange` callbacks are **not** fired — preventing double-sends when you handle the notification yourself:

```typescript
// Cancel a stale reservation manually — no double email
await req.payload.update({
  collection: 'reservations',
  id: reservation.id,
  data: { status: 'cancelled' },
  context: { skipReservationHooks: true },
  req,
  overrideAccess: true,
})
// Now send your own cancellation email
await sendCancellationEmail(reservation)
```

---

← [Collections](./collections.md) | → [Booking Features](./booking-features.md) | ↑ [Back to README](../README.md)
