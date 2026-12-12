# Concurrent Bookings

What stops two people booking the same slot at the same moment, and what each database adapter needs.

Two simultaneous bookers for the same slot are only kept from double-booking each other because a `beforeChange` hook (`acquireBookingLock`) writes each claimed resource's hidden `bookingLock` field inside the booking's own transaction — the database, not the plugin, is what forces the losers to wait or abort. **Before this existed, nothing prevented a double-booking at all:** measured on MongoDB, 10 simultaneous creates for one `quantity: 1` slot produced 10 confirmed reservations, and 8 simultaneous creates against a `quantity: 3` resource produced 8.

Because the lock only works *inside* a transaction, **a database that gives Payload no transaction gives no protection, silently.** A standalone (non-replica-set) MongoDB skips transactions entirely; SQLite needs `transactionOptions` set on the adapter (see further down) or it never gets one either. The plugin's boot diagnostic (`supportsTransactions`) probes this at startup and warns if it fails:

```
payload-reserve: this database does not support transactions, so concurrent bookings for the same slot can double-book. MongoDB needs a replica set (even single-node) for transaction support. Postgres supports transactions by default. SQLite requires transactionOptions to be set on the adapter, or it silently runs without them.
```

**MongoDB aborts conflicting transactions immediately.** The default is eight attempts on the Mongoose adapter and five on other adapters. Delays use exponential backoff with jitter capped at 250 ms per sleep. Under sustained contention a caller can still exhaust the budget. PostgreSQL normally queues conflicting writers and may require a retry after a serialization failure or deadlock. `retryOnWriteConflict` re-runs the whole write on a fresh transaction when the failure is a recognized transient conflict (structured signals only — MongoDB's `errorLabels`/code, Postgres's SQLSTATE, SQLite's `code` prefix — never message text). MongoDB's loser aborts immediately rather than waiting, so without retry a `quantity: 3` resource recovers only 1 of 3 under a burst. Postgres's loser *blocks* until the winner commits and then proceeds through the normal conflict check on the merits, so retry never fires there at all — measured 3 of 3 recovered with no retry needed. `/api/reserve/book`, `/api/reserve/cancel`, and `/api/reserve/hold` all wrap their write in `retryOnWriteConflict`; a conflict that survives every attempt maps to a clean HTTP **409**, not a raw 500. Measured directly (burst of 8 concurrent creates against a `quantity: 3` resource; `dev/concurrency.int.spec.ts`, `dev/holds.int.spec.ts`):

A reschedule locks the union of the previous and proposed resources in stable order. After waiting for locks, the plugin checks the stored customer, booking windows and status against the document Payload originally read. If another operation changed this state, the write fails with 409. Reload and re-evaluate the change. This guard protects concurrent writes during server execution. It does not detect a stale browser form submitted after a different transaction has already committed.

| Adapter | Serializes? | Loser behavior | Capacity with no retry (of 3) | Retry recovers full capacity? |
|---|---|---|---|---|
| MongoDB (replica set) | Yes | Aborts (`WriteConflict`, code 112, `errorLabels: ['TransientTransactionError']`) | 1 of 3 | Yes at moderate contention — recovers the other 2 (3 of 3 for a burst of 8). **Not a guarantee under extreme contention:** the retry budget is finite (5 attempts), and a measured 40-way burst against a `quantity: 5` resource granted only 3, with the other 37 receiving clean `409`s. Capacity is never *exceeded*; it can still be *under-filled* when the burst is large relative to the budget. |
| Postgres 18.4 | Yes | Blocks, then proceeds; rejected bookings surface as a clean `ValidationError` (400) | 3 of 3 | Not needed — retry never fires |
| SQLite with `transactionOptions` | One writer per SQLite database | A second concurrent BEGIN can fail immediately | 1 of 3 | 3 of 3 through the in-process command queue |

**`transactionOptions` must be set on `sqliteAdapter(...)`, or SQLite silently double-books.** `@payloadcms/db-sqlite` wires up a real `beginTransaction` only when the adapter is given a truthy `transactionOptions`; without it, `beginTransaction` is a hard-coded no-op that always resolves `null`, so the plugin's booking lock never runs inside a transaction and serializes nothing. Measured with the adapter's bare default config (`sqliteAdapter({ client, push: true })`, no `transactionOptions`): every concurrency-sensitive assertion failed with complete, silent over-booking — 10 of 10 concurrent bookings for one slot persisted (expected 1), a `quantity: 3` resource accepted all 8 of a burst of 8, and 8 of 8 concurrent slot-hold attempts were all granted the same slot (expected 1) — no error, no rejected request, just extra rows. Postgres enables transactions by default and only needs `transactionOptions: false` to turn them *off*; SQLite has the inverse default. The plugin's boot diagnostic (`supportsTransactions`) detects a misconfigured adapter either way and warns at startup.

For SQLite, the plugin queues booking, hold, release and cancellation commands on each adapter instance before opening a transaction. The database still enforces the resource lock. The queue releases the next command on both success and failure. This avoids relying on the error text from Drizzle, which can discard the SQLite error code at BEGIN.

A direct `payload.create`, a different instance or a separate process can still contend with this queue. Use PostgreSQL or a MongoDB replica set for concurrent multi-process workloads. A caller that owns a transaction is responsible for retrying the entire transaction.

---

↑ [Back to README](../README.md)

## Catalog changes during checkout

The writer expands requirements, locks both old and proposed resources in ID order, then locks services in ID order. It compares current scheduling fields with the plan input. A concurrent change can trigger a transaction retry or a conflict. An obsolete set of requirements cannot silently become the final allocation. This can serialize bookings for different resources sharing one service. Measure throughput for popular services in your own workload.

Schedule creation, movement and deletion through Payload also write the affected resource locks. Booking and hold checks read schedules under those locks. Keep all participating writes in transactions. Direct database changes bypass these hooks. A hold reserves capacity under the checked rules. An administrator may still change the rules after commit and prevent later conversion.
