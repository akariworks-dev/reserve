# Recurring bookings

**Experimental · 1.4.0-rc.3.** The stable 1.3.0 npm packages do not include the series APIs. Use the same release candidate for every Reserve package. Keep the existing 13 [booking operations](./rest-api.md) for individual visits.

## Try the clinic

Run these commands from the repository root with Node 24.22.3 or later on the 24.x line.

```sh
npm run setup
npm run demo:clinic
```

Open `http://127.0.0.1:4300/?mode=series`. Choose **Seria wizyt**, select 2–12 visits every 1, 2 or 4 weeks and pick a first slot. The clinic checks the same doctor, office, technician and scanner for every visit. Open a second browser profile and book one of the proposed slots before submitting the first preview. The series fails as a whole.

Choose **Moje serie** to move one visit, then change the hour for the rest. The individual edit stays in place. The demo leaves visits pending and reserves capacity. Guest access expires after 30 minutes. Restart the in-memory server to clear demo bookings.

## Connect a server

For a native PostgreSQL host, install the release candidate with the PostgreSQL driver. Pin exact versions so a later candidate cannot change the installation.

```sh
npm install --save-exact @akariworks/reserve@1.4.0-rc.3 @akariworks/reserve-contracts@1.4.0-rc.3 @akariworks/reserve-sdk@1.4.0-rc.3 @akariworks/reserve-postgres@1.4.0-rc.3 @akariworks/reserve-recurrence@1.4.0-rc.3 pg@8
```

For local builds, run `npm run pack:local` from the repository root and install matching archives from `packages/dist`.

### Native PostgreSQL

Start with a [provisioned catalog](./postgres.md). Install the series tables once with the migration role. Mount the Fetch handler at `/api/reserve/series/*`. The host supplies the database pool and authorizes each operation.

```ts
import { createSeriesHandler, installSeries } from '@akariworks/reserve-recurrence'

await installSeries(pool)
export const handle = createSeriesHandler({
  async resolveContext(request, operation) {
    const session = await authorize(request, operation)
    if (!session) return null
    return {
      pool, scope: session.tenantId, actor: session.ownerId,
      timezone: 'Europe/Warsaw',
    }
  },
})
```

Resolve tenant, owner, offering definitions, policies and outbox consumers on the server. Apply the same rules as for single visits. If calendars supply busy times, cover every step and its buffers. Back up `reserve_core` and `reserve_series` in one snapshot with application data and delivery receipts.

### Payload 3 and 4

Install the matching [Payload adapter](./payload.md) (`@akariworks/reserve-payload@1.4.0-rc.3`) and recurrence package. Register the series plugin once in place of the standard plugin. Supply the existing booking authorizer and a separate series authorizer.

```ts
import { reservationSeriesPlugin } from '@akariworks/reserve-payload/series'

const reservations = reservationSeriesPlugin({
  layout: 'indexed',
  authorize: authorizeBooking,
  async authorizeSeries(req, operation, input) {
    const session = await checkSeriesAccess(req, operation, input)
    if (!session) return null
    return {
      scope: session.tenantId, principal: session.ownerId,
      timezone: 'Europe/Warsaw',
    }
  },
})
```

Add `reservations` to the Payload plugins. Migrate the hidden `reserve-series` collection (or its prefixed equivalent) and include it in backups with the other Reserve collections. Payload manages its own tables. Enable transactions on SQLite. Both embedded and indexed layouts support series.

## Preview and book

The example uses a catalog with a `visit` service and a `staff0` resource available on Mondays. The first step starts at 09:00 Warsaw time. The March clock change shifts the UTC start from 08:00 to 07:00. Excluding the second Monday leaves indices 0, 2 and 3.

```ts
import { createSeriesClient, type SeriesInput } from '@akariworks/reserve-sdk/series'

const series = createSeriesClient()
const input: SeriesInput = {
  rule: {
    first: '2032-03-22', time: '09:00', timeZone: 'Europe/Warsaw',
    frequency: 'weekly', interval: 1, count: 4, exclude: ['2032-03-29'],
  },
  plan: {
    steps: [{
      id: 'checkup', serviceId: 'visit', resourceIds: ['staff0'],
      startTime: '2032-03-22T08:00:00Z',
    }],
  },
}
const preview = await series.preview(input)
if (preview.available) {
  const { seriesId } = await series.create({ ...input, key: 'course-42' })
  const current = await series.get({ seriesId })
  console.log(current.occurrences)
} else {
  console.log(preview.occurrences.filter(visit => !visit.available))
}
```

A preview does not hold capacity. Creation rechecks every visit in one transaction. Persist a unique command key per user action and reuse it only to retry the same input.

Use `daily` or `weekly` with a positive integer interval. The engine allows up to 100 positions spanning at most 365 days. A nonexistent local time fails validation. For a repeated hour, `fold` defaults to `earlier` and also accepts `later`. The rule timezone controls recurrence. Resource schedules use the host timezone.

For automatic assignment, pass a versioned plan and the server-defined step key as `autoAssign`. By default each visit can use a different assignee. Set `sameAssignee: true` to require one person across all visits. If nobody qualifies, no visits are created.

## When a deadline passes during preview

If a proposed visit becomes too late while later dates are being checked, Reserve recalculates the preview once. The expired proposal no longer counts against the owner limit or occupies resources. If another start passes during that retry, the SDK returns a `past` error (HTTP 409) with the original occurrence index. Request a fresh preview before booking.

Bulk move previews recheck both the original and proposed starts. A visit can report `stale_revision` if either start has passed, or `notice_required` if the deadline for moving it has passed. Review the affected visits before submitting a new command.

## Identify a failed occurrence

If a local start falls in a daylight saving gap, the HTTP response uses status 400 and code `invalid_rule`. The SDK exposes the original zero-based `error.occurrence` for date-specific errors, including bulk moves. For example, if the second date is excluded and the third date has a missing hour, the index is 2. Display visit 3 to the patient. A rule-wide error such as an invalid count has no occurrence index.

## Edit a series

All eight operations use JSON POST under `/api/reserve/series/`. The method name is the path suffix. The server returns 201 for creation and 200 for other successful operations. The contracts are available from `@akariworks/reserve-contracts/series`.

| Method | Input and result |
| --- | --- |
| `preview` | Check a rule and plan and inspect conflicts by original index. |
| `create` | Submit the same input with a key and retain the series ID. |
| `get` | Read the current series revision, booking revisions and exceptions. |
| `changeOccurrence` | Supply both revisions, original index, key and action. For `reschedule`, include the new `startTime`. |
| `previewCancellation` | Review targets and skipped visits for a series ID and optional `fromIndex`. |
| `cancel` | Submit the cancellation preview command with a key. |
| `previewMove` | Supply a series ID, optional `fromIndex` and a shift in local time and optional days. |
| `reschedule` | Submit the move preview command with a key. |

For a move starting at the third original position, use index 2 even when the second date was excluded. Show the targets and skipped visits before accepting the change.

```ts
const move = await series.previewMove({
  seriesId, fromIndex: 2, shift: { time: '10:30' },
})
if (move.available && move.command.targets.length && await approve(move)) {
  await series.reschedule({ ...move.command, key: 'course-42-move-1' })
}
```

Here `seriesId` is the saved ID and `approve` is your confirmation UI. Omit `fromIndex` to consider the whole series. Bulk commands skip started, cancelled and expired visits and preserve individual exceptions. On `stale_revision`, reload the series and review a new preview before submitting a fresh command.
