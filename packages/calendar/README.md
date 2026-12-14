# @akariworks/reserve-calendar

Import busy time into Reserve 1.3.0-rc.2 from a server-side adapter. Use the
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
External events can change after refresh.

## PostgreSQL and Google Calendar

Use a dedicated database role for installation and pass an autocommit pg Pool.
Install once before workers start. This creates the reserve_calendar schema and
its snapshots table. Runtime workers need schema usage, table read/write and
access to the identity sequence. Keep credentials outside this table.

```ts
import type { Pool } from 'pg'
import { googleFreeBusy } from '@akariworks/reserve-calendar/google'
import { createPostgresCalendarStore, installCalendarStore } from '@akariworks/reserve-calendar/postgres'

export async function connect(pool: Pool, accessToken: () => Promise<string>) {
  await installCalendarStore(pool)
  const shared = createPostgresCalendarStore(pool)
  await shared.bind(binding)
  const google = googleFreeBusy({ binding, calendarId: 'primary', accessToken })
  return {
    sync: (from: number, to: number) => shared.refresh(binding, { from, to }, google),
    read: () => shared.read(binding),
  }
}
```

Use the binding defined above. Run setup with trusted configuration, then call
sync from a scheduled task. Await read before creating each Reserve request.
PostgreSQL orders refresh attempts before network I/O and conditionally replaces
the snapshot after a successful response. Rebinding or revoking invalidates
earlier attempts. All workers must use synchronized clocks.

The host obtains and renews the Google OAuth token. Request the
`https://www.googleapis.com/auth/calendar.freebusy` scope for the user's own
calendar. Use an account-specific bindingId and rotate it when the account or
calendar changes. The adapter sends one read-only [FreeBusy query](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query)
with a 10-second default timeout. Network errors propagate to the scheduler.
Quota and server responses use the retry budget. HTTP 401, non-quota 403, 404
and calendar notFound invalidate the binding. Restore authorization and bind
again before refreshing. No OAuth login UI or event writes are included.
