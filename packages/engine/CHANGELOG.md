# @akariworks/reserve

## 2.0.0-rc.7

Upgrade directly from `2.0.0-rc.5` to `2.0.0-rc.7` on the `next` channel. RC.6 was an internal comparison build. Keep all installed Reserve packages on the same candidate version.

### Patch Changes

- 4f7b088: Reject an explicit null grants value with a forbidden error before accessing booking storage. This also covers the trusted Waitlist context and Payload request authorization. Omit grants for self-service. Acting for a different owner requires actForOwner to be true.
- Updated dependencies [12361cc]
  - @akariworks/reserve-contracts@2.0.0-rc.7

## 2.0.0-rc.6

Internal comparison build only. Its changes ship in `2.0.0-rc.7`.

### Patch Changes

- @akariworks/reserve-contracts@2.0.0-rc.6

## 2.0.0-rc.5

### Patch Changes

- Updated dependencies [ef71016]
  - @akariworks/reserve-contracts@2.0.0-rc.5

## 2.0.0-rc.4

### Patch Changes

- fbc3cbb: Preserve completed delivery outcomes during shutdown and surface journal failures even when polling is cancelled. Calendar adapters and webhooks discard unused response bodies without delaying acknowledgment.
- 69bc685: Report malformed Google FreeBusy error lists as calendar_unavailable and keep the last valid snapshot.

  Generate standalone validators for engine settings, constraints and calendar responses at build time. Include configuration JSON Schemas for editors. Effect and Ajv are build dependencies only.

  Share calendar pagination, retry and expiry checks between the memory and PostgreSQL stores. Reject clocks outside the JavaScript Date range during capacity checks and historical imports. Pass integer epoch milliseconds to capacityConflicts.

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
- Updated dependencies [69bc685]
- Updated dependencies [f838914]
  - @akariworks/reserve-contracts@2.0.0-rc.4

## 2.0.0-rc.3

### Patch Changes

- Use the millisecond-based planner in the booking demo and fix the planning guide links. This candidate includes the availability, Payload and PostgreSQL updates from the rc.2 source tag.

  When upgrading from rc.1, run installPostgres(pool) as the schema owner before deploying the new native PostgreSQL reader. Allow a maintenance window for the owner activity index and keep claims_owner during rollback.

  - @akariworks/reserve-contracts@2.0.0-rc.3

## 2.0.0-rc.2

### Patch Changes

- Skip occupied time ranges and infeasible plans earlier in availability searches. Reuse schedule calculations across resources and reduce reads for standard Payload collections.

  Before deploying the new native PostgreSQL reader, run installPostgres(pool) as the schema owner. Building the owner activity index can block writes. Keep the existing claims_owner index during the rollback window. See the quota migration instructions in packages/integration.md.

  - @akariworks/reserve-contracts@2.0.0-rc.2

## 2.0.0-rc.1

### Major Changes

- 613f3e9: Upgrade all Reserve packages together. The engine and recurrence require Node 26.13.1 or later with native Temporal. Bind requests through createReserve and import administration, adapter, worker, storage and extension APIs from their documented subpaths.

  Move configuration into settings, constraints and policies. Replace the standalone booking window package with bookingWindowPolicy from @akariworks/reserve/extensions. Import driver-free series previews from @akariworks/reserve-recurrence/preview.

  PostgreSQL series writes batch delivery queue locks and read queue heads after locking. Custom writers that implement appendDeliveries must handle a single consumer as well as multiple consumers. Review the migration guide and rehearse replay, delivery and rollback before switching writers.

### Patch Changes

- @akariworks/reserve-contracts@2.0.0-rc.1

## 1.10.0

### Patch Changes

- 8a49a13: Separate command execution from request validation while keeping joined validation failures inside the host transaction.
  - @akariworks/reserve-contracts@1.10.0

## 1.9.2

### Patch Changes

- @akariworks/reserve-contracts@1.9.2

## 1.9.1

### Patch Changes

- fddd8be: Validate generated claim and event IDs before commit. An invalid ID rolls back the command so callers can retry with the same key.
- Updated dependencies [fddd8be]
  - @akariworks/reserve-contracts@1.9.1

## 1.9.0

### Patch Changes

- 80ea63e: Apply the same occupancy validation and expiry boundary to booking decisions, catalog capacity checks and historical imports. Reject invalid storage rows with `invalid_occupancy` before importing any claims. Use the planner's capacity check for overlapping imports.

  Use the existing `Busy` type for `capacityConflicts` so callers can supply optional `expiresAt` directly.

- 767553d: Resolve schedule exceptions once per resource and day. Simplify end-time calculation for search, planning and checkout while preserving flexible duration limits and local calendar boundaries.
  - @akariworks/reserve-contracts@1.9.0

## 1.8.1

### Patch Changes

- @akariworks/reserve-contracts@1.8.1

## 1.8.0

### Minor Changes

- Add an optional deliveryWithEvent storage read for polling under the delivery lock. Existing adapters continue to use separate reads.

### Patch Changes

- @akariworks/reserve-contracts@1.8.0

## 1.7.0

### Minor Changes

- Bind a request or catalog administration to an active host transaction with `reserve.inTransaction(tx)`. Reuse occupancy data across planning steps and reduce allocation work for synchronous observers. Existing factories and HTTP operations remain supported.

### Patch Changes

- @akariworks/reserve-contracts@1.7.0

## 1.6.0

### Minor Changes

- Add an optional server-side `pendingMs` confirmation window. The timeout starts
  when a booking enters pending status, including hold conversions and waitlist
  acceptance. Moving an active pending booking cannot extend its deadline while
  the rule is enabled. Existing configurations retain their previous behavior.

### Patch Changes

- @akariworks/reserve-contracts@1.6.0

## 1.6.0-rc.1

### Minor Changes

- 35fa866: Add an optional server-side `pendingMs` confirmation window. The timeout starts
  when a booking enters pending status, including hold conversions and waitlist
  acceptance. Moving an active pending booking cannot extend its deadline while
  the rule is enabled. Existing configurations retain their previous behavior.

### Patch Changes

- Compile host configuration once per factory and share buffered availability checks. Add `prepareSeriesRequest` and `createMovePreview` to the version-matched series support entry point. Deploy all writers before enabling `pendingMs`.

- @akariworks/reserve-contracts@1.6.0-rc.1

## 1.5.0

### Patch Changes

- Updated dependencies [d17879a]
  - @akariworks/reserve-contracts@1.5.0

## 1.5.0-rc.2

### Patch Changes

- @akariworks/reserve-contracts@1.5.0-rc.2

## 1.5.0-rc.1

### Patch Changes

- Updated dependencies [d17879a]
  - @akariworks/reserve-contracts@1.5.0-rc.1

## 1.4.0

### Minor Changes

- 1d3ab71: Add recurring bookings with PostgreSQL transactions, versioned assignment, single and batch edits, and optional series HTTP and SDK entry points.

  Add an opt-in series plugin for Payload 3 and 4 with transactional SQLite and PostgreSQL storage.

### Patch Changes

- Updated dependencies [1d3ab71]
  - @akariworks/reserve-contracts@1.4.0

## 1.4.0-rc.3

### Patch Changes

- @akariworks/reserve-contracts@1.4.0-rc.3

## 1.4.0-rc.2

### Patch Changes

- @akariworks/reserve-contracts@1.4.0-rc.2

## 1.4.0-rc.1

### Minor Changes

- Add experimental recurring bookings with PostgreSQL transactions, versioned assignment, single and batch edits, and optional series HTTP and SDK entry points.

  Add an opt-in series plugin for Payload 3 and 4 with transactional SQLite and PostgreSQL storage.

### Patch Changes

- Updated dependencies
  - @akariworks/reserve-contracts@1.4.0-rc.1

## 1.3.0

### Minor Changes

- 445f1cb: Import busy intervals with the optional calendar package. Refresh scoped snapshots outside checkout and require fresh coverage with the existing engine API.

### Patch Changes

- @akariworks/reserve-contracts@1.3.0

## 1.3.0-rc.6

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.6

## 1.3.0-rc.5

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.5

## 1.3.0-rc.4

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.4

## 1.3.0-rc.3

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.3

## 1.3.0-rc.2

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.2

## 1.3.0-rc.1

### Minor Changes

- Import busy intervals with the optional calendar package. Refresh scoped snapshots outside checkout and require fresh coverage with the existing engine API.

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.1

## 1.2.0

### Minor Changes

- Add opt-in best-fit assignment for individual performers. Prefer fewer minutes in short gaps and use occupied time and adjacency to break ties.
- Offer distinct start instants for complete plans and qualify resource selections before expanding the time grid.
- Allow bookings and holds to delegate one offering step to daily round-robin or least-loaded assignment under transaction locks.

### Patch Changes

- Move the standalone engine and its companion packages to the `@akariworks` scope.
- Reuse unchanged steps during automatic assignment and build capacity profiles only for occupied resources in the buffered plan window. Keep the whole local day for ranking.
- Keep the final hour before a skipped midnight in availability checks and out of the next day's assignment totals. Avoid opening shifts on a different local date.
- Updated dependencies
  - @akariworks/reserve-contracts@1.2.0

## 1.2.0-rc.4

### Patch Changes

- Reuse unchanged steps during automatic assignment and build capacity profiles only for occupied resources in the buffered plan window. Keep the whole local day for ranking.
- Keep the final hour before a skipped midnight in availability checks and out of the next day's assignment totals. Avoid opening shifts on a different local date.
- Updated dependencies
  - @akariworks/reserve-contracts@1.2.0-rc.4

## 1.2.0-rc.3

### Minor Changes

- Add opt-in best-fit assignment for individual performers. Prefer fewer minutes in short gaps and use occupied time and adjacency to break ties.

### Patch Changes

- @akariworks/reserve-contracts@1.2.0-rc.3

## 1.2.0-rc.2

### Minor Changes

- Allow bookings and holds to delegate one offering step to daily round-robin or least-loaded assignment under transaction locks.

### Patch Changes

- Updated dependencies
  - @akariworks/reserve-contracts@1.2.0-rc.2

## 1.2.0-rc.1

### Minor Changes

- Offer distinct start instants for complete plans and qualify resource selections before expanding the time grid.

### Patch Changes

- 60a1168: Publish the standalone reservation engine and its seven companion packages under the AKARI Works scope.
- Updated dependencies
  - @akariworks/reserve-contracts@1.2.0-rc.1
