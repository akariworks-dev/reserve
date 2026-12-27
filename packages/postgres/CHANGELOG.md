# @akariworks/reserve-postgres

## 2.0.0-rc.7

### Patch Changes

- 12361cc: Reject identifiers containing lone UTF-16 surrogates before UTF-8 conversion can alias a different journal key or scope. Valid Unicode, including supplementary characters, retains the existing 128-code-unit limit. Read the PostgreSQL series actor and scope once so that member bookings and the series journal always use the same request identity. Pin the Payload Waitlist scope and principal at authorization for both queue and storage reads.
- Updated dependencies [4f7b088]
  - @akariworks/reserve@2.0.0-rc.7

## 2.0.0-rc.6

Internal comparison build only. Its changes ship in `2.0.0-rc.7`.

### Patch Changes

- @akariworks/reserve@2.0.0-rc.6

## 2.0.0-rc.5

### Patch Changes

- @akariworks/reserve@2.0.0-rc.5

## 2.0.0-rc.4

### Patch Changes

- ee9d03d: Combine writes for standalone fixed bookings and holds. Add optional PostgreSQL checkout timings and experimental resource-time locking. Resource locking remains the default.

  Allow a server to accept a waitlist offer inside an existing Payload transaction with waitlistOwnerInTransaction. Authorize the owner in the host and roll back all writes on error.

- 69bc685: Ship JSON Schemas for availability, booking, hold, waitlist and series requests, including reusable booking plans and start windows. Reject invalid waitlist commands before invoking custom handlers. Reject unknown worker options and null batch limits.

  Reject malformed series IDs and impossible preview ranges before opening storage. Skip earlier bookings when building a series suffix. Reject unknown fields on series reads, adapter previews and HTTP waitlist requests. Reject missing array elements in resource selections, historical imports and series exclusions. Validate rule fields consistently across series previews and creation. Report expired confirmation windows during preview. Apply minimum notice before enumerating slots, reuse owner activity under the PostgreSQL lock and read Payload waitlist queues in batches.

  Use the same catalog checks for common-assignee series and individual bookings. A concurrent change to the allocation plan now returns catalog_changed before writing any visits. Reuse owner activity within a native PostgreSQL series preview. Refresh occupancy and quota reads if the clock moves backwards during a decision. A second backwards step during the retry fails with invalid_clock.

  Reject series clock readings outside the JavaScript Date range before commit. Include the original occurrence index when a series move fails with past_start.

  Reject out-of-range clock readings and deadlines for waitlist entries, delivery leases, retries and pending bookings with invalid_clock.

  Operation and duration metrics now include a joined label. Connect createTransactionMetrics to onTransaction to track checkout outcomes separately. No schema migration is required for these changes.

  Return invalid_json for synchronously failing body readers on series and waitlist routes. Reject NUL characters in PostgreSQL storage scopes before opening a query.

- dfeebc7: Roll back earlier writes if the callback catches a failed storage operation, including conflicts detected after a successful SQL statement. Keep owner activity reads consistent with decorated owner claims. Reject NUL characters in Payload storage scopes before opening a session.
- Updated dependencies [fbc3cbb]
- Updated dependencies [69bc685]
- Updated dependencies [ee9d03d]
- Updated dependencies [69bc685]
- Updated dependencies [dfeebc7]
  - @akariworks/reserve@2.0.0-rc.4

## 2.0.0-rc.3

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.3

## 2.0.0-rc.2

### Patch Changes

- Skip occupied time ranges and infeasible plans earlier in availability searches. Reuse schedule calculations across resources and reduce reads for standard Payload collections.

  Before deploying the new native PostgreSQL reader, run installPostgres(pool) as the schema owner. Building the owner activity index can block writes. Keep the existing claims_owner index during the rollback window. See the quota migration instructions in packages/integration.md.

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.2

## 2.0.0-rc.1

### Patch Changes

- Updated dependencies [613f3e9]
  - @akariworks/reserve@2.0.0-rc.1

## 1.10.0

### Patch Changes

- 8a49a13: Discard clients after unconfirmed rollback and reject empty lock requests on expired transactions.
- Updated dependencies [8a49a13]
  - @akariworks/reserve@1.10.0

## 1.9.2

### Patch Changes

- f6d3918: Wait for pending Reserve SQL before rolling back a host transaction that returns early. Reject unfinished joined reads as well as writes.
  - @akariworks/reserve@1.9.2

## 1.9.1

### Patch Changes

- fddd8be: Expire writers when their callback ends. Reject unfinished SQL and bulk outbox writes, drain pending queries and roll back the checkout.
- Updated dependencies [fddd8be]
  - @akariworks/reserve@1.9.1

## 1.9.0

### Minor Changes

- 1d7fba0: Allow the scoped reader returned by `withPostgresTransaction` to exclude a set of visit IDs in `busy`. Series moves now reuse the native reader for occupancy and expiry checks. Custom storage adapters retain the single-ID contract.

### Patch Changes

- Updated dependencies [80ea63e]
- Updated dependencies [767553d]
  - @akariworks/reserve@1.9.0

## 1.8.1

### Patch Changes

- 2ea0678: Roll back native PostgreSQL transactions if a joined storage callback is still running when the host returns. Continue to await every operation inside the host callback. The memory adapter now rejects duplicate command keys and event IDs.
  - @akariworks/reserve@1.8.1

## 1.8.0

### Minor Changes

- Read the delivery state and event in one statement after the advisory lock. Accept a checked-out pg client for schema installation.

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.8.0

## 1.7.0

### Patch Changes

- Batch PostgreSQL outbox writes, reuse catalog reads during series previews and preserve queue priority under contention. Reduce Payload allocation reads and writes while respecting collection hooks. Existing databases remain compatible.
- Updated dependencies
  - @akariworks/reserve@1.7.0

## 1.6.0

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.6.0

## 1.6.0-rc.1

### Patch Changes

- Prevent a joined transaction from committing earlier changes after a failed Reserve command, including failures before the first SQL statement.

- Updated dependencies [35fa866]
  - @akariworks/reserve@1.6.0-rc.1

## 1.5.0

### Patch Changes

- @akariworks/reserve@1.5.0

## 1.5.0-rc.2

### Patch Changes

- @akariworks/reserve@1.5.0-rc.2

## 1.5.0-rc.1

### Patch Changes

- @akariworks/reserve@1.5.0-rc.1

## 1.4.0

### Patch Changes

- Updated dependencies [1d3ab71]
  - @akariworks/reserve@1.4.0

## 1.4.0-rc.3

### Patch Changes

- @akariworks/reserve@1.4.0-rc.3

## 1.4.0-rc.2

### Patch Changes

- @akariworks/reserve@1.4.0-rc.2

## 1.4.0-rc.1

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.4.0-rc.1

## 1.3.0

### Patch Changes

- Updated dependencies [445f1cb]
  - @akariworks/reserve@1.3.0

## 1.3.0-rc.6

### Patch Changes

- @akariworks/reserve@1.3.0-rc.6

## 1.3.0-rc.5

### Patch Changes

- @akariworks/reserve@1.3.0-rc.5

## 1.3.0-rc.4

### Patch Changes

- @akariworks/reserve@1.3.0-rc.4

## 1.3.0-rc.3

### Patch Changes

- @akariworks/reserve@1.3.0-rc.3

## 1.3.0-rc.2

### Patch Changes

- @akariworks/reserve@1.3.0-rc.2

## 1.3.0-rc.1

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.3.0-rc.1

## 1.2.0

### Patch Changes

- Lock resources and services in one catalog statement during checkout. Read occupancy separately after waiting for all locks.
- Updated dependencies
  - @akariworks/reserve@1.2.0

## 1.2.0-rc.4

### Patch Changes

- Lock resources and services in one catalog statement during checkout. Read occupancy separately after waiting for all locks.
- Updated dependencies
  - @akariworks/reserve@1.2.0-rc.4

## 1.2.0-rc.3

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.2.0-rc.3

## 1.2.0-rc.2

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.2.0-rc.2

## 1.2.0-rc.1

### Patch Changes

- Updated dependencies [60a1168]
- Updated dependencies
  - @akariworks/reserve@1.2.0-rc.1
