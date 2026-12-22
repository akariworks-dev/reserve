# @akariworks/reserve-calendar

**Experimental.** Import busy time and export confirmed steps with [Google Calendar](https://akariworks.dev/reserve/google/) and [Outlook](https://akariworks.dev/reserve/outlook/). Verify both operations on a test account before production use. Provider tests use simulated responses.

For the stable npm release, run

```sh
npm install @akariworks/reserve@1.10.0 @akariworks/reserve-calendar@1.10.0
```

For the 2.0 examples below, build the calendar and engine archives from the same checkout.

## Refresh outside checkout

```ts
import { createCalendarStore, type CalendarSource } from '@akariworks/reserve-calendar'
import { createReserve } from '@akariworks/reserve'
import { type Storage } from '@akariworks/reserve/storage'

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
    constraints: { requiredCalendars: [{ code: binding.code, maxAgeMs: binding.maxAgeMs }] },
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
  The in-memory store cancels pending retry timers on revocation or replacement.
  A provider call already in progress still needs its own timeout.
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
again before refreshing. The FreeBusy adapter itself only reads availability.

## Microsoft Graph and Outlook

Use the [getSchedule API](https://learn.microsoft.com/graph/api/calendar-getschedule?view=graph-rest-1.0)
with a delegated work or school account and the Calendars.ReadBasic permission.
The host manages sign-in, token renewal and the sync schedule. Personal accounts
and application-only tokens are outside this adapter's scope.

```ts
import { microsoftSchedule } from '@akariworks/reserve-calendar/microsoft'

export function outlook(accessToken: () => Promise<string>) {
  const account = { ...binding, code: 'outlook', bindingId: 'tenant-account-room-v1' }
  const source = microsoftSchedule({ binding: account, mailbox: 'room@example.org', accessToken })
  calendars.bind(account)
  return {
    account,
    sync: (from: number, to: number) => calendars.refresh(account, { from, to }, source),
    read: () => calendars.read(account),
  }
}
```

Use the shared PostgreSQL store above for multiple processes and await bind
and read. Declare the account code and maximum age in `constraints.requiredCalendars` and include each fresh snapshot
in providers. Assign a unique bindingId for the tenant, account and mailbox.
Rotate it whenever the mapping changes. Request less than 62 days including
buffers. After a schedule size error, reduce the planning horizon. Each
successful refresh replaces the entire window for that binding.

The adapter asks for UTC schedule items. Busy, tentative, out-of-office and
working-elsewhere events block the resource. Only explicit free items are
ignored. Invalid or partial results leave the last snapshot untouched.
HTTP 401, 403 and 404 remove the binding. After authorization is restored,
bind again and refresh. HTTP 429 and server errors use the store retry budget.
The schedule adapter never writes events or stores subjects, locations or tokens.

## Export confirmed steps

Use the optional outbox plugin to mirror one resource into a dedicated calendar.
Create one consumer per target with a stable unique name. The host supplies
the correct scoped storage and a server-side OAuth token with write access.
For Google use the Calendar events scope
`https://www.googleapis.com/auth/calendar.events`. For Outlook use delegated
`Calendars.ReadWrite` and the Graph calendar ID from the signed-in account,
not the mailbox address used for schedule queries.

```ts
import { createReserve } from '@akariworks/reserve'
import type { Storage } from '@akariworks/reserve/storage'
import { calendarExport } from '@akariworks/reserve-calendar/export'

export function withCalendar(storage: (scope: string) => Storage, accessToken: () => Promise<string>) {
  const name = 'mirror-room'
  const mirror = calendarExport({
    name, storage, binding, accessToken,
    provider: 'google', calendarId: 'primary',
  })
  return createReserve({
    storage, constraints: { requiredCalendars: [{ code: binding.code, maxAgeMs: binding.maxAgeMs }] },
    plugins: [mirror], outbox: [name],
    delivery: { leaseMs: 60000, retryMs: 5000 },
  })
}
```

Use the binding from the first example. Keep the existing availability refresh
and pass fresh providers on each request. For Outlook, set provider to
`microsoft` and use the destination calendar ID. Run
`await reserve.outbox.drainOutbox!({ scope: binding.scope })` from a scheduled worker.
Monitor failures and dead letters. Allow enough lease time for token renewal
and network requests. Rotate credentials in the host, never in the event data.

- Each confirmed step produces one private event titled Reserved. Its duration
  excludes buffers. Google transparency is transparent and Outlook showAs is free.
  Reserve controls capacity. The mirrors do not block other calendar users.
- The worker reads the latest booking, checks the entire remote listing and
  reconciles only events marked for that scope, calendar, binding and resource.
  Cancellation, reassignment or a move back to pending removes the old mirror.
  Temporary holds and newly created pending bookings produce no events.
- Use one writer per binding. Keep bindingId stable for the lifetime of the
  destination. Drain and reconcile the old calendar before changing the mapping.
  Existing bookings are not automatically backfilled.
- Deterministic Google IDs and Graph transaction IDs help absorb ambiguous
  retries. Conditional writes use the observed ETag. Competing edits, incomplete
  listings and duplicate markers can stop delivery. Inspect the destination
  before resuming a dead letter. Remote writes are not transactional across steps.
- Reserve owns the exported copies. Editing an event in a provider does not
  modify or cancel a booking in Reserve. Do not add guests or recurrence to
  a mirror. Inbound synchronization reads busy time only.

## Failure handling

The HTTP deadline includes waiting for the host token callback. Set a timeout in
your own OAuth client too. Reserve can stop waiting but cannot cancel that callback.
Imports require HTTP 200. Google busy intervals round outwards to milliseconds.
A late authorization failure cannot erase a newer successful refresh. Use
`revoke` to disconnect a binding explicitly. Temporary failures leave the last
complete snapshot usable only until its original expiry.

An HTTP 202 does not confirm an export. On retry the outbox consumer lists
the remote copies again before writing. Monitor failed deliveries and reauthorize
disconnected accounts before rebinding them.

↑ [Documentation index](https://akariworks.dev/reserve/) · [Calendar guide](https://akariworks.dev/reserve/calendar/) · [Integration](https://akariworks.dev/reserve/integration/) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/calendar) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
