# @akariworks/reserve-recurrence

## 2.0.0-rc.7

### Patch Changes

- 12361cc: Reject identifiers containing lone UTF-16 surrogates before UTF-8 conversion can alias a different journal key or scope. Valid Unicode, including supplementary characters, retains the existing 128-code-unit limit. Read the PostgreSQL series actor and scope once so that member bookings and the series journal always use the same request identity. Pin the Payload Waitlist scope and principal at authorization for both queue and storage reads.
- Updated dependencies [12361cc]
- Updated dependencies [4f7b088]
  - @akariworks/reserve-contracts@2.0.0-rc.7
  - @akariworks/reserve-postgres@2.0.0-rc.7
  - @akariworks/reserve@2.0.0-rc.7

## 2.0.0-rc.6

Internal comparison build only. Its changes ship in `2.0.0-rc.7`.

### Patch Changes

- @akariworks/reserve-contracts@2.0.0-rc.6
- @akariworks/reserve@2.0.0-rc.6
- @akariworks/reserve-postgres@2.0.0-rc.6

## 2.0.0-rc.5

### Patch Changes

- Updated dependencies [ef71016]
  - @akariworks/reserve-contracts@2.0.0-rc.5
  - @akariworks/reserve@2.0.0-rc.5
  - @akariworks/reserve-postgres@2.0.0-rc.5

## 2.0.0-rc.4

### Patch Changes

- 69bc685: Ship JSON Schemas for availability, booking, hold, waitlist and series requests, including reusable booking plans and start windows. Reject invalid waitlist commands before invoking custom handlers. Reject unknown worker options and null batch limits.

  Reject malformed series IDs and impossible preview ranges before opening storage. Skip earlier bookings when building a series suffix. Reject unknown fields on series reads, adapter previews and HTTP waitlist requests. Reject missing array elements in resource selections, historical imports and series exclusions. Validate rule fields consistently across series previews and creation. Report expired confirmation windows during preview. Apply minimum notice before enumerating slots, reuse owner activity under the PostgreSQL lock and read Payload waitlist queues in batches.

  Use the same catalog checks for common-assignee series and individual bookings. A concurrent change to the allocation plan now returns catalog_changed before writing any visits. Reuse owner activity within a native PostgreSQL series preview. Refresh occupancy and quota reads if the clock moves backwards during a decision. A second backwards step during the retry fails with invalid_clock.

  Reject series clock readings outside the JavaScript Date range before commit. Include the original occurrence index when a series move fails with past_start.

  Reject out-of-range clock readings and deadlines for waitlist entries, delivery leases, retries and pending bookings with invalid_clock.

  Operation and duration metrics now include a joined label. Connect createTransactionMetrics to onTransaction to track checkout outcomes separately. No schema migration is required for these changes.

  Return invalid_json for synchronously failing body readers on series and waitlist routes. Reject NUL characters in PostgreSQL storage scopes before opening a query.

- Updated dependencies [fbc3cbb]
- Updated dependencies [69bc685]
- Updated dependencies [ee9d03d]
- Updated dependencies [69bc685]
- Updated dependencies [dfeebc7]
- Updated dependencies [f838914]
  - @akariworks/reserve@2.0.0-rc.4
  - @akariworks/reserve-postgres@2.0.0-rc.4
  - @akariworks/reserve-contracts@2.0.0-rc.4

## 2.0.0-rc.3

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.3
  - @akariworks/reserve-postgres@2.0.0-rc.3
  - @akariworks/reserve-contracts@2.0.0-rc.3

## 2.0.0-rc.2

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.2
  - @akariworks/reserve-postgres@2.0.0-rc.2
  - @akariworks/reserve-contracts@2.0.0-rc.2

## 2.0.0-rc.1

### Patch Changes

- Updated dependencies [613f3e9]
  - @akariworks/reserve@2.0.0-rc.1
  - @akariworks/reserve-postgres@2.0.0-rc.1
  - @akariworks/reserve-contracts@2.0.0-rc.1

## 1.10.0

### Patch Changes

- Updated dependencies [8a49a13]
- Updated dependencies [8a49a13]
  - @akariworks/reserve@1.10.0
  - @akariworks/reserve-postgres@1.10.0
  - @akariworks/reserve-contracts@1.10.0

## 1.9.2

### Patch Changes

- Updated dependencies [f6d3918]
  - @akariworks/reserve-postgres@1.9.2
  - @akariworks/reserve-contracts@1.9.2
  - @akariworks/reserve@1.9.2

## 1.9.1

### Patch Changes

- fddd8be: Use the earliest valid visit start consistently for series moves and cancellations. Share field validation with the series contract.
- Updated dependencies [fddd8be]
  - @akariworks/reserve@1.9.1
  - @akariworks/reserve-postgres@1.9.1
  - @akariworks/reserve-contracts@1.9.1

## 1.9.0

### Patch Changes

- b70da18: Return only the five occupancy fields from memory, embedded Payload and proposed series allocations. Consumers that used undocumented visit details from `busy()` should read the claim instead.
- 1d7fba0: Allow the scoped reader returned by `withPostgresTransaction` to exclude a set of visit IDs in `busy`. Series moves now reuse the native reader for occupancy and expiry checks. Custom storage adapters retain the single-ID contract.
- add6fb5: Share proposed occupancy between the series creation and move preview implementations. Count each allocation once when a resource ID occurs more than once in a lookup.
- Updated dependencies [80ea63e]
- Updated dependencies [767553d]
- Updated dependencies [1d7fba0]
  - @akariworks/reserve@1.9.0
  - @akariworks/reserve-postgres@1.9.0
  - @akariworks/reserve-contracts@1.9.0

## 1.8.1

### Patch Changes

- Updated dependencies [2ea0678]
  - @akariworks/reserve-postgres@1.8.1
  - @akariworks/reserve-contracts@1.8.1
  - @akariworks/reserve@1.8.1

## 1.8.0

### Minor Changes

- Preserve storage methods and host transactions across series changes. Compare normalized move targets during replay.

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @akariworks/reserve@1.8.0
  - @akariworks/reserve-postgres@1.8.0
  - @akariworks/reserve-contracts@1.8.0

## 1.7.0

### Patch Changes

- Batch PostgreSQL outbox writes, reuse catalog reads during series previews and preserve queue priority under contention. Reduce Payload allocation reads and writes while respecting collection hooks. Existing databases remain compatible.
- Updated dependencies
- Updated dependencies
  - @akariworks/reserve-postgres@1.7.0
  - @akariworks/reserve@1.7.0
  - @akariworks/reserve-contracts@1.7.0

## 1.6.0

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.6.0
  - @akariworks/reserve-postgres@1.6.0
  - @akariworks/reserve-contracts@1.6.0

## 1.6.0-rc.1

### Patch Changes

- Use read-only storage for move previews and share series execution across adapters. Roll back single-occurrence moves that cross the confirmation deadline. Remove the runtime dependency on reserve-testing.

- Updated dependencies [35fa866]
  - @akariworks/reserve@1.6.0-rc.1
  - @akariworks/reserve-postgres@1.6.0-rc.1
  - @akariworks/reserve-contracts@1.6.0-rc.1

## 1.5.0

### Patch Changes

- Updated dependencies [d17879a]
  - @akariworks/reserve-contracts@1.5.0
  - @akariworks/reserve@1.5.0
  - @akariworks/reserve-testing@1.5.0
  - @akariworks/reserve-postgres@1.5.0

## 1.5.0-rc.2

### Patch Changes

- @akariworks/reserve-contracts@1.5.0-rc.2
- @akariworks/reserve@1.5.0-rc.2
- @akariworks/reserve-postgres@1.5.0-rc.2
- @akariworks/reserve-testing@1.5.0-rc.2

## 1.5.0-rc.1

### Patch Changes

- Updated dependencies [d17879a]
  - @akariworks/reserve-contracts@1.5.0-rc.1
  - @akariworks/reserve@1.5.0-rc.1
  - @akariworks/reserve-testing@1.5.0-rc.1
  - @akariworks/reserve-postgres@1.5.0-rc.1

## 1.4.0

### Minor Changes

- 1d3ab71: Add recurring bookings with PostgreSQL transactions, versioned assignment, single and batch edits, and optional series HTTP and SDK entry points.

  Add an opt-in series plugin for Payload 3 and 4 with transactional SQLite and PostgreSQL storage.

### Patch Changes

- 13a800b: Report the original occurrence index when a local time does not exist during a clock change, including moves of a subset of a series. Reject dates outside the four-digit UTC year range before booking. Reuse the timezone formatter across batch moves.
- a342b19: Recheck visit start times before returning a series preview. Recalculate availability once if a proposed visit has already elapsed, so it cannot consume quota or block later visits. Report missed source, destination and notice deadlines in bulk move previews.
- Updated dependencies [1d3ab71]
  - @akariworks/reserve@1.4.0
  - @akariworks/reserve-contracts@1.4.0
  - @akariworks/reserve-postgres@1.4.0
  - @akariworks/reserve-testing@1.4.0

## 1.4.0-rc.3

### Patch Changes

- a342b19: Recheck visit start times before returning a series preview. Recalculate availability once if a proposed visit has already elapsed, so it cannot consume quota or block later visits. Report missed source, destination and notice deadlines in bulk move previews.
  - @akariworks/reserve-contracts@1.4.0-rc.3
  - @akariworks/reserve@1.4.0-rc.3
  - @akariworks/reserve-postgres@1.4.0-rc.3
  - @akariworks/reserve-testing@1.4.0-rc.3

## 1.4.0-rc.2

### Patch Changes

- Report the original occurrence index when a local time does not exist during a clock change, including moves of a subset of a series. Reject dates outside the four-digit UTC year range before booking. Reuse the timezone formatter across batch moves.
  - @akariworks/reserve-contracts@1.4.0-rc.2
  - @akariworks/reserve@1.4.0-rc.2
  - @akariworks/reserve-postgres@1.4.0-rc.2
  - @akariworks/reserve-testing@1.4.0-rc.2

## 1.4.0-rc.1

### Minor Changes

- Add experimental recurring bookings with PostgreSQL transactions, versioned assignment, single and batch edits, and optional series HTTP and SDK entry points.

  Add an opt-in series plugin for Payload 3 and 4 with transactional SQLite and PostgreSQL storage.

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.4.0-rc.1
  - @akariworks/reserve-contracts@1.4.0-rc.1
  - @akariworks/reserve-postgres@1.4.0-rc.1
  - @akariworks/reserve-testing@1.4.0-rc.1

## 1.3.0

- Workspace baseline only. This package was not published with 1.3.0.
