# Reserve changelog

## 1.10.0

- Cancel pending in-memory calendar retries when a binding is revoked or replaced.
- Discard PostgreSQL connections after unconfirmed rollback and reject empty lock requests on expired transactions.
- Report duplicate Payload catalog identities as `catalog_changed` (409) and preserve the original validation error as the cause.

[Upgrade all eleven packages together](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-1100). The database schema, public exports and all 26 HTTP operations are unchanged.

## 1.9.2

- Wait for pending PostgreSQL operations before rollback when a host callback returns early. Include joined reads in the check.
- Recheck the original Payload session before each Local API write, including successive allocation inserts and deletes.

[Upgrade all eleven packages together](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-192). The database schema, public exports and all 26 HTTP operations are unchanged.

## 1.9.1

- Reject unfinished PostgreSQL and Payload operations and protect joined waitlist queries after the host releases the connection. Roll back unfinished memory enqueues.
- Check the Payload session again before a callback starts when its transaction ID was pending.
- Validate generated claim and event IDs consistently. Failed writes leave the command key available for retry.
- Record webhook outcomes without waiting for response cleanup. Preserve calendar HTTP outcomes when cleanup fails and keep transient waitlist delivery failures retryable.
- Use the earliest valid visit start for series moves and cancellations.

[Upgrade all eleven packages together](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-191). The database schema, public exports and all 26 HTTP operations are unchanged.

## 1.9.0

- Reuse the native PostgreSQL occupancy reader for series moves and count each allocation once in previews.
- Validate active occupancy consistently during planning, catalog checks and imports.
- Reject Payload session switches during request handling and roll back the original Reserve transaction.
- Copy memory storage maps on first write to avoid cloning booking history during outbox reads.

[Upgrade all eleven packages together](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-190). Review custom occupancy readers and transaction mocks. The database schema and all 26 HTTP operations are unchanged.

## 1.8.1

- Roll back native PostgreSQL transactions when the host returns with a joined storage callback still running. Continue to await every operation.
- Reject duplicate command keys and event IDs in the memory adapter.

[Upgrade all eleven packages together](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-181). The schema and public API are unchanged.

## 1.8.0

- Save one PostgreSQL round trip per successful polled delivery by reading the job and event together after the delivery lock.
- Preserve the original transaction for Payload journals and series edits. Check waitlist holds before conversion or release.
- Preserve the original abort reason when the SDK is interrupted while reading an HTTP error response.
- Generate runtime package declarations from TypeScript and accept a checked-out PostgreSQL client for schema installation.

[Upgrade the packages together](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-180). The experimental Payload adapter now requires 3.97.0 or 4.0.0-beta.15 with the matching database adapter. The schema and 26 HTTP operations are unchanged.

## 1.7.0

- Bind a request or catalog administration to an active host transaction with [`reserve.inTransaction(tx)`](./packages/integration.md#bind-an-existing-transaction).
- Reuse occupancy data across planning steps and catalog reads across series previews. Reduce promise allocations for synchronous observers.
- Batch PostgreSQL outbox writes for multiple consumers. Fresh installations use a smaller due index for blocked backlogs.
- Reduce Payload allocation reads and writes while preserving hooks. Save waitlist changes and their events in one PostgreSQL statement.

[Upgrade the packages together](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-170). Existing databases require no migration. The 26 HTTP operations are unchanged.

## 1.6.0

- Set a server-side [confirmation deadline](./packages/integration.md#limit-the-time-to-confirm-a-booking) with `pendingMs`. An expired pending booking releases capacity and owner quota. A move cannot extend an active deadline while the rule is enabled.
- Use [transactional waitlist acceptance](./packages/waitlist/README.md#accept-an-offer-in-the-host-transaction) to save a booking, its receipt, events and host data together on native PostgreSQL.
- Share configuration and planning across bookings and series. Series move previews use read-only storage. A move that crosses the confirmation deadline rolls back.
- Protect joined PostgreSQL transactions after failed commands and reject stale transaction handles in Payload and memory storage. Waitlist polling can progress on independent queues while preserving priority.

Upgrade the Reserve packages you use together, including workers. [Deploy every writer](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-160) before enabling `pendingMs`. No schema migration is required. The 26 HTTP operations are unchanged.

## 1.5.0

- Add [waitlists](./packages/waitlist/README.md) with priority ordering, flexible start windows and time-limited offers on PostgreSQL and Payload.
- Join, inspect, accept, decline or leave through the HTTP API and SDK. Concurrent accept requests can convert a hold only once.
- Schedule matching after a cancellation or a series change. Deliver signed notifications with ordered retries that respect offer expiry.

## 1.5.0-rc.2

- Limit webhook retry delays to the remaining offer lifetime. Once the offer expires, the next drain can skip the stale notification and deliver the expiry event in order.

## 1.5.0-rc.1

- Join a [waitlist](./packages/waitlist/README.md) for a specific visit or a range of start times.
- Make timed offers using native PostgreSQL or Payload 3 and 4. Accept, decline or withdraw with revision checks.
- Use the five optional HTTP and SDK operations and deliver signed webhook notifications.

## 1.4.0

- Preview and book daily or weekly [recurring visits](./docs/recurrence.md) with native PostgreSQL or Payload 3 and 4.
- Move or cancel a visit or a range while preserving exceptions and original indices.
- Use eight optional HTTP and SDK operations alongside the existing single-visit API.

## 1.4.0-rc.3

- Recalculate series availability when an earlier visit expires during preview.
- Recheck start times and notice periods before returning a bulk move preview.

## 1.4.0-rc.2

- Report the original visit index when a local time is missing, including after date exclusions and during bulk moves.
- Reject UTC starts beyond year 9999 in previews and reuse one timezone formatter per move.
- Identify the affected visit in the clinic when a slot is taken after preview.

## 1.4.0-rc.1

- Preview and book [recurring visits](./docs/recurrence.md) with native PostgreSQL or Payload 3 and 4.
- Change one visit or a range while preserving exceptions and original indices.
- Try the clinic series flow and the eight optional HTTP and SDK operations.

## 1.3.0

Reserve 1.3.0 adds two experimental integrations. Import busy intervals and mirror confirmed bookings with Google Calendar and Outlook, or use the shared Payload adapter with Payload 3.86 and 4 beta. Calendar tests use simulated provider responses. Verify live accounts before production use.

## 1.3.0-rc.6

- Support Payload 3.86 alongside Payload 4 beta in the shared SQL adapter.
- Add an audited import example and separate Payload contract jobs.
- Move the original plugin to the [legacy archive](https://github.com/akariworks-dev/reserve/tree/legacy/payload3-v5).

See the [engine release history](./website/src/content/docs/changelog.mdx) and [package changes](./packages/engine/CHANGELOG.md).
