# @akariworks/reserve-recurrence

**Stable · 1.4.0.** Install matching versions of the engine, contracts, SDK and adapters. See the [recurring bookings guide](https://akariworks.dev/reserve/recurrence/).

```sh
npm install --save-exact @akariworks/reserve@1.4.0 @akariworks/reserve-recurrence@1.4.0 @akariworks/reserve-postgres@1.4.0 pg@8
```

## Payload

For Payload 3 or 4, use `reservationSeriesPlugin` from `@akariworks/reserve-payload/series` with matching package versions. It exposes the same eight operations and stores series in the CMS database. The `@akariworks/reserve-recurrence/adapter` entry point supplies the shared operations for transactional adapters. Each adapter must bind the journal and booking store to one transaction and serialize competing writes before checking for retries.

## Native PostgreSQL server

Use a PostgreSQL pool with the Reserve catalog already installed. Run `installSeries(pool)` once during provisioning. Mount the returned Fetch handler under `/api/reserve/series/*`.

```js
import { createSeriesHandler, installSeries } from '@akariworks/reserve-recurrence'

await installSeries(pool)
export const handle = createSeriesHandler({
  async resolveContext(request, operation) {
    const session = await authorize(request, operation)
    if (!session) return null
    return { pool, scope: session.tenantId, actor: session.ownerId, timezone: 'Europe/Warsaw' }
  },
})
```

The host supplies `pool` and `authorize`. Check permissions, request size, quotas and CSRF in the host. Populate trusted offering definitions, rules, calendar snapshots and outbox consumers exactly as for single visits. The resolver runs before JSON parsing. Use a request clone if authorization needs to inspect the body. A null result denies access. Never copy caller-supplied scope, actor or policies into this context.

Back up and restore `reserve_series` and `reserve_core` in the same PostgreSQL
snapshot. The series tables hold creation receipts, edit history and replay
keys. The core tables hold the visits, allocations and pending deliveries.
Include application data and consumer deduplication records in your recovery
plan. Verify outstanding deliveries before enabling workers against real services.

## Client

```js
import { createSeriesClient } from '@akariworks/reserve-sdk/series'

const series = createSeriesClient()
const input = {
  rule: { first: '2032-03-21', time: '09:00', timeZone: 'Europe/Warsaw', frequency: 'weekly', count: 3 },
  plan: { steps: [{ id: 'checkup', serviceId: 'visit', resourceIds: ['staff0'], startTime: '2032-03-21T08:00Z' }] },
}
const preview = await series.preview(input)
if (preview.available) {
  const { seriesId } = await series.create({ ...input, key: 'course-42' })
  const current = await series.get({ seriesId })
  console.log(current.occurrences)
}
```

All endpoints accept POST with JSON. The default prefix is `/api/reserve/series/`. Use the same prefix before `/reserve` in server `basePath` and client `baseURL`. The client accepts an optional AbortSignal as the second argument. Reuse a command key only for retries of the identical operation.

| Method and path suffix | Purpose |
| --- | --- |
| preview | Check dates and resources without reserving them |
| create | Book the whole series atomically |
| get | Read live visits and revisions |
| changeOccurrence | Cancel or move one visit using its original index and both revisions |
| previewCancellation | List eligible visits and skipped exceptions |
| cancel | Submit the cancellation preview command with a key |
| previewMove | Check a shift in local days and wall time |
| reschedule | Submit the move preview command with a key |

The default range starts at index zero. Set `fromIndex` for a suffix. Pass the entire preview command plus a fresh key. On `stale_revision`, preview again. Individual changes survive bulk moves and cancellations. To delegate one step use a versioned plan and the server step key as `autoAssign`. Set `sameAssignee: true` to require one person across all visits.

Rules support daily and weekly intervals, up to 100 positions in a span of 365 days. Excluded local dates retain their indices. A missing wall time fails validation. For a date-specific `invalid_rule` error, the SDK exposes the original zero-based `error.occurrence`, including for moves of a subset of visits. A repeated hour defaults to the earlier instant unless `fold` is `later`. The rule timezone governs recurrence and the host timezone governs resource schedules. Provide full calendar coverage for every visit and its buffers.

[Documentation](https://akariworks.dev/reserve/) · [Recurring bookings (preview)](https://github.com/akariworks-dev/reserve/blob/main/docs/recurrence.md) · [Source](https://github.com/akariworks-dev/reserve/tree/main/packages/recurrence) · [MIT license](https://github.com/akariworks-dev/reserve/blob/main/LICENSE)
