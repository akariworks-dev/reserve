# @akariworks/reserve-calendar

Import busy time into Reserve 1.3.0-rc.1 from a server-side adapter. Use the
matching contracts, engine and calendar archives. The stable npm release 1.2.0
does not include this package.

## Refresh outside checkout

```ts
import { createCalendarStore, type CalendarSource } from '@akariworks/reserve-calendar'
import { createReserve, requireCalendar, type Storage } from '@akariworks/reserve'

const binding = {
  scope: 'clinic', code: 'room', bindingId: 'room-v1',
  resource: 'pool', maxAgeMs: 60_000,
}
const calendars = createCalendarStore()
calendars.bind(binding)

// Call from a scheduled job. The adapter supplies the complete busy list.
export function refresh(source: CalendarSource, from: number, to: number) {
  return calendars.refresh(binding, { from, to }, source)
}

export function checkout(storage: Storage, principal: string) {
  const reserve = createReserve({
    storage: () => storage,
    plugins: [requireCalendar(binding)],
  })
  const snapshot = calendars.read(binding)
  return reserve.forRequest({
    scope: binding.scope, principal, providers: snapshot ? [snapshot] : [],
  })
}
```

Derive the scope and principal from authenticated server state. Configure required
codes independently of successful reads. Create a fresh request for search and
again for checkout. When data is missing, Reserve rejects availability decisions
with `calendar_unavailable` (503). Existing requests retain their captured data.
An external busy interval blocks the full resource quantity.

## Adapter contract

- Return the binding's scope and bindingId, a nonempty version shared by all
  pages, exact coverage and a busy array of half-open { start, end } ranges in
  Unix milliseconds. Include buffers in the requested window. Expand recurring
  events, exceptions and local all-day boundaries in the adapter.
- Return complete: false with a new cursor for each intermediate page and
  complete: true without a cursor for the last page. The default limit is 100
  pages. Use an empty array only after a successful read.
- Return { retryAfterMs } on a transient error. The store retries the same page
  twice by default within the freshness budget. Set a network timeout in the
  adapter. Thrown errors propagate and preserve the original expiry.
- Return { revoked: true } or call revoke(binding) to invalidate access. Rotate
  bindingId and bind the replacement when a calendar, account or mapping changes.
- refresh resolves true on publication and false after revocation or supersession.
  A partial import never replaces the previous snapshot. For a complete batch
  from an existing sync job, use toSnapshot(binding, batch) with its original asOf.

The store keeps one rolling window per scope and code in one process. It starts
empty on restart. Use distinct codes for multiple sources on one resource.
Multi-process hosts need shared coordination and persistence. External events
can change after refresh. No provider credentials or remote writes are handled here.
