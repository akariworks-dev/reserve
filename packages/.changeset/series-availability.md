---
"@akariworks/reserve": patch
"@akariworks/reserve-contracts": patch
"@akariworks/reserve-postgres": patch
"@akariworks/reserve-recurrence": patch
"@akariworks/reserve-waitlist": patch
"@akariworks/reserve-payload": patch
---

Ship JSON Schemas for availability, booking, hold, waitlist and series requests, including reusable booking plans and start windows. Reject invalid waitlist commands before invoking custom handlers. Reject unknown worker options and null batch limits.

Reject malformed series IDs and impossible preview ranges before opening storage. Skip earlier bookings when building a series suffix. Reject unknown fields on series reads, adapter previews and HTTP waitlist requests. Reject missing array elements in resource selections, historical imports and series exclusions. Validate rule fields consistently across series previews and creation. Report expired confirmation windows during preview. Apply minimum notice before enumerating slots, reuse owner activity under the PostgreSQL lock and read Payload waitlist queues in batches.

Use the same catalog checks for common-assignee series and individual bookings. A concurrent change to the allocation plan now returns catalog_changed before writing any visits. Reuse owner activity within a native PostgreSQL series preview. Refresh occupancy and quota reads if the clock moves backwards during a decision. A second backwards step during the retry fails with invalid_clock.

Reject series clock readings outside the JavaScript Date range before commit. Include the original occurrence index when a series move fails with past_start.

Reject out-of-range clock readings and deadlines for waitlist entries, delivery leases, retries and pending bookings with invalid_clock.

Operation and duration metrics now include a joined label. Connect createTransactionMetrics to onTransaction to track checkout outcomes separately. No schema migration is required for these changes.

Return invalid_json for synchronously failing body readers on series and waitlist routes. Reject NUL characters in PostgreSQL storage scopes before opening a query.
