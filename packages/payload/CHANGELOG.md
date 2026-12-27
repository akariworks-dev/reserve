# @akariworks/reserve-payload

## 2.0.0-rc.7

This is the first public candidate since RC.5. It includes the Payload read optimizations from 796b30c. Bounded queue reads skip a full count, journal lookups request fewer fields, and a locked waitlist update reuses the document ID and owner within the transaction. Existing collections need no migration for these changes.

### Minor Changes

- 08eb4eb: Add seriesInTransaction for trusted series creation and reading in a host-owned Payload transaction. Register the hidden journal with seriesCollection when using the server-only API without series routes. Existing plugin installations use the same journal and require no schema change.

### Patch Changes

- 12361cc: Reject identifiers containing lone UTF-16 surrogates before UTF-8 conversion can alias a different journal key or scope. Valid Unicode, including supplementary characters, retains the existing 128-code-unit limit. Read the PostgreSQL series actor and scope once so that member bookings and the series journal always use the same request identity. Pin the Payload Waitlist scope and principal at authorization for both queue and storage reads.
- Updated dependencies [12361cc]
- Updated dependencies [4f7b088]
- Updated dependencies [96d5c56]
  - @akariworks/reserve-contracts@2.0.0-rc.7
  - @akariworks/reserve-recurrence@2.0.0-rc.7
  - @akariworks/reserve@2.0.0-rc.7
  - @akariworks/reserve-waitlist@2.0.0-rc.7

## 2.0.0-rc.6

Internal comparison build only. Its changes ship in `2.0.0-rc.7`.

### Patch Changes

- 796b30c: Avoid counting an entire queue when fetching a bounded batch. Read fewer fields for command replay and waitlist operations on standard Payload collections. Reuse the locked waitlist document ID and owner for one update in the same transaction.

  The adapter keeps Payload's document versions and editing locks as configured by the host. No schema migration is required.
  - @akariworks/reserve-contracts@2.0.0-rc.6
  - @akariworks/reserve@2.0.0-rc.6
  - @akariworks/reserve-recurrence@2.0.0-rc.6
  - @akariworks/reserve-waitlist@2.0.0-rc.6

## 2.0.0-rc.5

### Patch Changes

- 6d3939b: Accept an optional readLocalOccupancy callback for additional capacity usage in Payload. Configure the same reader for bookings, series, waitlist matching and acceptance. Host block writers must lock the affected resources in the same transaction before checking conflicts and saving changes.
- ef71016: Match a waitlist window against complete alternative resource sets, such as a practitioner and either room. The earliest eligible start yields one offer for one set. Upgrade all readers and workers to handle both window.resourceIds and window.resourceSets before enabling the new field. Windows containing only singleton sets retain the equivalent resourceIds queue and replay keys.
- Updated dependencies [ef71016]
- Updated dependencies [3e7b045]
  - @akariworks/reserve-contracts@2.0.0-rc.5
  - @akariworks/reserve-waitlist@2.0.0-rc.5
  - @akariworks/reserve@2.0.0-rc.5
  - @akariworks/reserve-recurrence@2.0.0-rc.5

## 2.0.0-rc.4

### Patch Changes

- ee9d03d: Combine writes for standalone fixed bookings and holds. Add optional PostgreSQL checkout timings and experimental resource-time locking. Resource locking remains the default.

  Allow a server to accept a waitlist offer inside an existing Payload transaction with waitlistOwnerInTransaction. Authorize the owner in the host and roll back all writes on error.

- 69bc685: Respect Payload read hooks when locking the catalog and counting visits by owner. Reject replaced transaction sessions even if the ID stays the same.

  Fetch booking documents in one query for read-only series views on standard claims collections. No schema migration is required.

- 69bc685: Ship JSON Schemas for availability, booking, hold, waitlist and series requests, including reusable booking plans and start windows. Reject invalid waitlist commands before invoking custom handlers. Reject unknown worker options and null batch limits.

  Reject malformed series IDs and impossible preview ranges before opening storage. Skip earlier bookings when building a series suffix. Reject unknown fields on series reads, adapter previews and HTTP waitlist requests. Reject missing array elements in resource selections, historical imports and series exclusions. Validate rule fields consistently across series previews and creation. Report expired confirmation windows during preview. Apply minimum notice before enumerating slots, reuse owner activity under the PostgreSQL lock and read Payload waitlist queues in batches.

  Use the same catalog checks for common-assignee series and individual bookings. A concurrent change to the allocation plan now returns catalog_changed before writing any visits. Reuse owner activity within a native PostgreSQL series preview. Refresh occupancy and quota reads if the clock moves backwards during a decision. A second backwards step during the retry fails with invalid_clock.

  Reject series clock readings outside the JavaScript Date range before commit. Include the original occurrence index when a series move fails with past_start.

  Reject out-of-range clock readings and deadlines for waitlist entries, delivery leases, retries and pending bookings with invalid_clock.

  Operation and duration metrics now include a joined label. Connect createTransactionMetrics to onTransaction to track checkout outcomes separately. No schema migration is required for these changes.

  Return invalid_json for synchronously failing body readers on series and waitlist routes. Reject NUL characters in PostgreSQL storage scopes before opening a query.

- dfeebc7: Roll back earlier writes if the callback catches a failed storage operation, including conflicts detected after a successful SQL statement. Keep owner activity reads consistent with decorated owner claims. Reject NUL characters in Payload storage scopes before opening a session.
- f838914: Allow one waitlist entry to cover up to 16 start ranges for a single service with one active offer. Upgrade all readers and workers before enabling additionalRanges. Existing single-window entries keep their queue and replay keys.

  Opt in to per-queue poll diagnostics to distinguish missed heads, unavailable starts, capacity conflicts and reservation errors. Native PostgreSQL and Payload report the age of the acquired head.

- Updated dependencies [fbc3cbb]
- Updated dependencies [69bc685]
- Updated dependencies [ee9d03d]
- Updated dependencies [69bc685]
- Updated dependencies [dfeebc7]
- Updated dependencies [69bc685]
- Updated dependencies [f838914]
  - @akariworks/reserve@2.0.0-rc.4
  - @akariworks/reserve-contracts@2.0.0-rc.4
  - @akariworks/reserve-recurrence@2.0.0-rc.4
  - @akariworks/reserve-waitlist@2.0.0-rc.4

## 2.0.0-rc.3

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.3
  - @akariworks/reserve-recurrence@2.0.0-rc.3
  - @akariworks/reserve-waitlist@2.0.0-rc.3
  - @akariworks/reserve-contracts@2.0.0-rc.3

## 2.0.0-rc.2

### Patch Changes

- Skip occupied time ranges and infeasible plans earlier in availability searches. Reuse schedule calculations across resources and reduce reads for standard Payload collections.

  Before deploying the new native PostgreSQL reader, run installPostgres(pool) as the schema owner. Building the owner activity index can block writes. Keep the existing claims_owner index during the rollback window. See the quota migration instructions in packages/integration.md.

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.2
  - @akariworks/reserve-recurrence@2.0.0-rc.2
  - @akariworks/reserve-waitlist@2.0.0-rc.2
  - @akariworks/reserve-contracts@2.0.0-rc.2

## 2.0.0-rc.1

### Patch Changes

- Updated dependencies [613f3e9]
  - @akariworks/reserve@2.0.0-rc.1
  - @akariworks/reserve-recurrence@2.0.0-rc.1
  - @akariworks/reserve-waitlist@2.0.0-rc.1
  - @akariworks/reserve-contracts@2.0.0-rc.1

## 1.10.0

### Patch Changes

- 8a49a13: Report duplicate service and resource identities as catalog_changed (409) and preserve the original Payload validation error as the cause.
- Updated dependencies [8a49a13]
  - @akariworks/reserve@1.10.0
  - @akariworks/reserve-recurrence@1.10.0
  - @akariworks/reserve-waitlist@1.10.0
  - @akariworks/reserve-contracts@1.10.0

## 1.9.2

### Patch Changes

- f6d3918: Check the original Payload session before each Local API mutation so a hook cannot redirect a subsequent write to a different transaction.
  - @akariworks/reserve-recurrence@1.9.2
  - @akariworks/reserve-waitlist@1.9.2
  - @akariworks/reserve-contracts@1.9.2
  - @akariworks/reserve@1.9.2

## 1.9.1

### Patch Changes

- fddd8be: Recheck the request after resolving a pending transaction ID. Reject switched sessions before invoking host code and drain unfinished writes before returning control.
- Updated dependencies [fddd8be]
  - @akariworks/reserve@1.9.1
  - @akariworks/reserve-recurrence@1.9.1
  - @akariworks/reserve-waitlist@1.9.1
  - @akariworks/reserve-contracts@1.9.1

## 1.9.0

### Patch Changes

- b70da18: Return only the five occupancy fields from memory, embedded Payload and proposed series allocations. Consumers that used undocumented visit details from `busy()` should read the claim instead.
- 67cf86b: Keep rollback bound to the transaction opened by Reserve if a Payload hook clears or replaces the request transaction ID. Leave the replacement transaction untouched.

  Bind booking, series and waitlist routes to the host session present at handler entry. Reject a session switch during JSON parsing or authorization with `transaction_lost`.

- Updated dependencies [b70da18]
- Updated dependencies [80ea63e]
- Updated dependencies [767553d]
- Updated dependencies [1d7fba0]
- Updated dependencies [add6fb5]
  - @akariworks/reserve-recurrence@1.9.0
  - @akariworks/reserve@1.9.0
  - @akariworks/reserve-waitlist@1.9.0
  - @akariworks/reserve-contracts@1.9.0

## 1.8.1

### Patch Changes

- @akariworks/reserve-recurrence@1.8.1
- @akariworks/reserve-waitlist@1.8.1
- @akariworks/reserve-contracts@1.8.1
- @akariworks/reserve@1.8.1

## 1.8.0

### Minor Changes

- Support Payload 3.97.0 and 4.0.0-beta.15 with matching SQL adapters. Pin journal operations to the original transaction and reject unreadable JSON before writes.

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @akariworks/reserve@1.8.0
  - @akariworks/reserve-recurrence@1.8.0
  - @akariworks/reserve-waitlist@1.8.0
  - @akariworks/reserve-contracts@1.8.0

## 1.7.0

### Patch Changes

- Batch PostgreSQL outbox writes, reuse catalog reads during series previews and preserve queue priority under contention. Reduce Payload allocation reads and writes while respecting collection hooks. Existing databases remain compatible.
- Updated dependencies
- Updated dependencies
  - @akariworks/reserve-recurrence@1.7.0
  - @akariworks/reserve-waitlist@1.7.0
  - @akariworks/reserve@1.7.0
  - @akariworks/reserve-contracts@1.7.0

## 1.6.0

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @akariworks/reserve@1.6.0
  - @akariworks/reserve-waitlist@1.6.0
  - @akariworks/reserve-recurrence@1.6.0
  - @akariworks/reserve-contracts@1.6.0

## 1.6.0-rc.1

### Patch Changes

- Reject operations through transaction handles retained after the callback returns.

- Updated dependencies [35fa866]
  - @akariworks/reserve@1.6.0-rc.1
  - @akariworks/reserve-waitlist@1.6.0-rc.1
  - @akariworks/reserve-recurrence@1.6.0-rc.1
  - @akariworks/reserve-contracts@1.6.0-rc.1

## 1.5.0

### Minor Changes

- d17879a: Add waitlists with timed offers, flexible start windows, signed webhook delivery, Payload integration and optional HTTP and SDK operations.

### Patch Changes

- Updated dependencies [e8125a2]
- Updated dependencies [d17879a]
  - @akariworks/reserve-waitlist@1.5.0
  - @akariworks/reserve-contracts@1.5.0
  - @akariworks/reserve@1.5.0
  - @akariworks/reserve-recurrence@1.5.0

## 1.5.0-rc.2

### Patch Changes

- Updated dependencies [93f8e15]
  - @akariworks/reserve-waitlist@1.5.0-rc.2
  - @akariworks/reserve-contracts@1.5.0-rc.2
  - @akariworks/reserve@1.5.0-rc.2
  - @akariworks/reserve-recurrence@1.5.0-rc.2

## 1.5.0-rc.1

### Minor Changes

- d17879a: Add experimental waitlists with timed offers, flexible start windows, signed webhook delivery, Payload integration and optional HTTP and SDK operations.

### Patch Changes

- Updated dependencies [d17879a]
  - @akariworks/reserve-waitlist@1.5.0-rc.1
  - @akariworks/reserve-contracts@1.5.0-rc.1
  - @akariworks/reserve@1.5.0-rc.1
  - @akariworks/reserve-recurrence@1.5.0-rc.1

## 1.4.0

### Minor Changes

- 1d3ab71: Add recurring bookings with PostgreSQL transactions, versioned assignment, single and batch edits, and optional series HTTP and SDK entry points.

  Add an opt-in series plugin for Payload 3 and 4 with transactional SQLite and PostgreSQL storage.

### Patch Changes

- Updated dependencies [1d3ab71]
- Updated dependencies [13a800b]
- Updated dependencies [a342b19]
  - @akariworks/reserve-recurrence@1.4.0
  - @akariworks/reserve@1.4.0
  - @akariworks/reserve-contracts@1.4.0

## 1.4.0-rc.3

### Patch Changes

- Updated dependencies [a342b19]
  - @akariworks/reserve-recurrence@1.4.0-rc.3
  - @akariworks/reserve-contracts@1.4.0-rc.3
  - @akariworks/reserve@1.4.0-rc.3

## 1.4.0-rc.2

### Patch Changes

- Updated dependencies
  - @akariworks/reserve-recurrence@1.4.0-rc.2
  - @akariworks/reserve-contracts@1.4.0-rc.2
  - @akariworks/reserve@1.4.0-rc.2

## 1.4.0-rc.1

### Minor Changes

- Add experimental recurring bookings with PostgreSQL transactions, versioned assignment, single and batch edits, and optional series HTTP and SDK entry points.

  Add an opt-in series plugin for Payload 3 and 4 with transactional SQLite and PostgreSQL storage.

### Patch Changes

- Updated dependencies
  - @akariworks/reserve-recurrence@1.4.0-rc.1
  - @akariworks/reserve@1.4.0-rc.1
  - @akariworks/reserve-contracts@1.4.0-rc.1

## 1.3.0

### Patch Changes

- 777d17b: Support local requests on Payload 3.86 and Payload 4 beta. Share the booking window calculation with the playground.
- Updated dependencies [445f1cb]
  - @akariworks/reserve@1.3.0
  - @akariworks/reserve-contracts@1.3.0

## 1.3.0-rc.6

### Patch Changes

- 777d17b: Support local requests on Payload 3.86 and Payload 4 beta. Share the booking window calculation with the playground.
  - @akariworks/reserve-contracts@1.3.0-rc.6
  - @akariworks/reserve@1.3.0-rc.6

## 1.3.0-rc.5

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.5
- @akariworks/reserve@1.3.0-rc.5

## 1.3.0-rc.4

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.4
- @akariworks/reserve@1.3.0-rc.4

## 1.3.0-rc.3

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.3
- @akariworks/reserve@1.3.0-rc.3

## 1.3.0-rc.2

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.2
- @akariworks/reserve@1.3.0-rc.2

## 1.3.0-rc.1

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.3.0-rc.1
  - @akariworks/reserve-contracts@1.3.0-rc.1

## 1.2.0

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.2.0
  - @akariworks/reserve-contracts@1.2.0

## 1.2.0-rc.4

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.2.0-rc.4
  - @akariworks/reserve-contracts@1.2.0-rc.4

## 1.2.0-rc.3

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.2.0-rc.3
  - @akariworks/reserve-contracts@1.2.0-rc.3

## 1.2.0-rc.2

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.2.0-rc.2
  - @akariworks/reserve-contracts@1.2.0-rc.2

## 1.2.0-rc.1

### Patch Changes

- Updated dependencies [60a1168]
- Updated dependencies
  - @akariworks/reserve@1.2.0-rc.1
  - @akariworks/reserve-contracts@1.2.0-rc.1
