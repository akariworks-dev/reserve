# Booking policies

Two hours’ notice to arrange eight chairs? Fair enough. Set `minimumNoticeMinutes` to `120`. At 08:31 the 10:30 slot is already off the table, even if someone saved the link yesterday.

Here’s a 30-day booking window with two hours’ notice and a limit of two people for private lessons. The rules run synchronously on the server. Leave out `bookingPolicies` to skip these checks.

```ts
import {
  type BookingPolicy,
  bookingWindow,
  payloadReserve,
} from '@wojtowicz-artur/reservation-engine'

const privateLesson: BookingPolicy = {
  code: 'private_lesson_group_size',
  allows: ({ allocations }) => allocations.every(
    item => item.service !== 'private-lesson' || item.guestCount <= 2,
  ),
}

const plugin = payloadReserve({
  bookingPolicies: [
    bookingWindow({ minimumNoticeMinutes: 120, maximumAdvanceMinutes: 30 * 1440 }),
    privateLesson,
  ],
})
```

Replace `private-lesson` with the service ID in your catalog. The built-in window checks every start against elapsed minutes from the current instant. Both bounds are inclusive. Its code is `booking_window`. For a local calendar rule, use `Intl.DateTimeFormat` with the supplied `timeZone`.

## Contract

- Provide a unique code matching `^[a-z][a-z0-9_]{0,63}$`. It is returned to clients, so avoid customer data or internal identifiers in the code.
- `allows` receives a frozen copy of `{ allocations, nowMs, timeZone }`. IDs are strings, times are UTC ISO strings and each item includes its own `guestCount`. The clock is shared by all candidates in an offer request. A write evaluates the latest rules on its own clock.
- Every service stage and required pool is an allocation. Summing guest counts across pools overcounts the party. A standard single-resource hold still checks the service requirements against the policy, even when it only claims the primary resource.
- Return a boolean. The first `false` rejects the plan. A synchronous exception or non-boolean result fails closed. Keep callbacks deterministic, quick and free of I/O or side effects. An availability request can call them many times and the database can retry a write.
- Policies apply to all callers, including staff and ordinary Local API writes. They cannot grant access, alter the validated plan or bypass capacity checks. Use Payload access rules for authorization. The trusted migration context `skipReservationHooks` bypasses reservation hooks.

## When the decision is made

| Operation | Behavior |
| --- | --- |
| `GET /reserve/slots` and `GET /reserve/availability` | Check each available candidate with its resources. If policies remove every otherwise available start the empty reason is `policy_denied`. Flexible offers evaluate the minimum duration. |
| Hold, booking, conversion, rescheduling | Check the requested duration and full plan inside the write transaction. A later rule change may prevent conversion. A rejected write leaves the original booking or active hold intact. |
| Notes, confirmation or cancellation without a new allocation | Existing bookings can still be managed after rules change. |
| `bookOnce` | An unsuccessful command leaves no claim. Successful replays return the original receipt after authorization. |

For a custom server integration using the lower-level `getAvailableSlots` helper, pass the same `bookingPolicies` explicitly. `checkAvailability` checks capacity only. The HTTP endpoints apply configured policies automatically.

The HTTP booking and hold routes return 422 with `{ "error": "policy_denied", "policy": "booking_window", "retryable": false }` for a veto. Map the policy code to localized guidance. A broken policy returns 503 with `policy_unavailable` and no internal exception details. Payload collection writes use Payload's error envelope. See [SDK integration](./adapters.md).
