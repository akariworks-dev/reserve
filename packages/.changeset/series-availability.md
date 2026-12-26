---
"@akariworks/reserve": patch
"@akariworks/reserve-contracts": patch
"@akariworks/reserve-postgres": patch
"@akariworks/reserve-recurrence": patch
"@akariworks/reserve-waitlist": patch
"@akariworks/reserve-payload": patch
---

Validate rule fields consistently across series previews and creation. Report expired confirmation windows during preview. Apply minimum notice before enumerating slots, reuse owner activity under the PostgreSQL lock and read Payload waitlist queues in batches.

Use the same catalog checks for common-assignee series and individual bookings. A concurrent change to the allocation plan now returns catalog_changed before writing any visits. Refresh cached occupancy and quota reads when the clock moves backwards.

Operation and duration metrics now include a joined label. Connect createTransactionMetrics to onTransaction to track checkout outcomes separately. No schema migration is required for these changes.
