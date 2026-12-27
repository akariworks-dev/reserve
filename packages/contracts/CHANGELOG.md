# @akariworks/reserve-contracts

## 2.0.0-rc.7

### Patch Changes

- 12361cc: Reject identifiers containing lone UTF-16 surrogates before UTF-8 conversion can alias a different journal key or scope. Valid Unicode, including supplementary characters, retains the existing 128-code-unit limit. Read the PostgreSQL series actor and scope once so that member bookings and the series journal always use the same request identity. Pin the Payload Waitlist scope and principal at authorization for both queue and storage reads.

## 2.0.0-rc.6

Internal comparison build only. Its changes ship in `2.0.0-rc.7`.

- Align the package version with the Reserve workspace.

## 2.0.0-rc.5

### Patch Changes

- ef71016: Match a waitlist window against complete alternative resource sets, such as a practitioner and either room. The earliest eligible start yields one offer for one set. Upgrade all readers and workers to handle both window.resourceIds and window.resourceSets before enabling the new field. Windows containing only singleton sets retain the equivalent resourceIds queue and replay keys.

## 2.0.0-rc.4

### Patch Changes

- 69bc685: Ship JSON Schemas for availability, booking, hold, waitlist and series requests, including reusable booking plans and start windows. Reject invalid waitlist commands before invoking custom handlers. Reject unknown worker options and null batch limits.

  Reject malformed series IDs and impossible preview ranges before opening storage. Skip earlier bookings when building a series suffix. Reject unknown fields on series reads, adapter previews and HTTP waitlist requests. Reject missing array elements in resource selections, historical imports and series exclusions. Validate rule fields consistently across series previews and creation. Report expired confirmation windows during preview. Apply minimum notice before enumerating slots, reuse owner activity under the PostgreSQL lock and read Payload waitlist queues in batches.

  Use the same catalog checks for common-assignee series and individual bookings. A concurrent change to the allocation plan now returns catalog_changed before writing any visits. Reuse owner activity within a native PostgreSQL series preview. Refresh occupancy and quota reads if the clock moves backwards during a decision. A second backwards step during the retry fails with invalid_clock.

  Reject series clock readings outside the JavaScript Date range before commit. Include the original occurrence index when a series move fails with past_start.

  Reject out-of-range clock readings and deadlines for waitlist entries, delivery leases, retries and pending bookings with invalid_clock.

  Operation and duration metrics now include a joined label. Connect createTransactionMetrics to onTransaction to track checkout outcomes separately. No schema migration is required for these changes.

  Return invalid_json for synchronously failing body readers on series and waitlist routes. Reject NUL characters in PostgreSQL storage scopes before opening a query.

- f838914: Allow one waitlist entry to cover up to 16 start ranges for a single service with one active offer. Upgrade all readers and workers before enabling additionalRanges. Existing single-window entries keep their queue and replay keys.

  Opt in to per-queue poll diagnostics to distinguish missed heads, unavailable starts, capacity conflicts and reservation errors. Native PostgreSQL and Payload report the age of the acquired head.

## 2.0.0-rc.3

- Align the package version with the Reserve workspace.

## 2.0.0-rc.2

- Align the package version with the Reserve workspace.

## 2.0.0-rc.1

- Align the package version with the Reserve workspace.

## 1.10.0

- Align the package version with the Reserve workspace.

## 1.9.2

- Align the package version with the Reserve workspace.

## 1.9.1

- Align the package version with the Reserve workspace.

## 1.9.0

- Align the package version with the Reserve workspace.

## 1.8.1

- Align the package version with the Reserve workspace.

## 1.8.0

- Align the package version with the Reserve workspace.

## 1.7.0

- Align the package version with the Reserve workspace.

## 1.6.0

- Align the package version with the Reserve workspace.

## 1.6.0-rc.1

- Align the package version with the Reserve workspace.

## 1.5.0

### Minor Changes

- d17879a: Add waitlists with timed offers, flexible start windows, signed webhook delivery, Payload integration and optional HTTP and SDK operations.

## 1.5.0-rc.2

- Align the package version with the Reserve workspace.

## 1.5.0-rc.1

### Minor Changes

- d17879a: Add experimental waitlists with timed offers, flexible start windows, signed webhook delivery, Payload integration and optional HTTP and SDK operations.

## 1.4.0

### Minor Changes

- 1d3ab71: Add recurring bookings with PostgreSQL transactions, versioned assignment, single and batch edits, and optional series HTTP and SDK entry points.

  Add an opt-in series plugin for Payload 3 and 4 with transactional SQLite and PostgreSQL storage.

## 1.4.0-rc.3

- Align the package version with the Reserve workspace.

## 1.4.0-rc.2

- Align the package version with the Reserve workspace.

## 1.4.0-rc.1

### Minor Changes

- Add experimental recurring bookings with PostgreSQL transactions, versioned assignment, single and batch edits, and optional series HTTP and SDK entry points.

  Add an opt-in series plugin for Payload 3 and 4 with transactional SQLite and PostgreSQL storage.

## 1.3.0

- Align contracts with Reserve 1.3.0. The HTTP contract is unchanged from RC6.

## 1.3.0-rc.6

- Align the protocol package with the shared Payload adapter release. No HTTP contract changes.

## 1.3.0-rc.5

- Align the package version with the calendar audit candidate.

## 1.3.0-rc.4

- Align the package version with the calendar export candidate.

## 1.3.0-rc.3

- Align the package version with the Microsoft Graph candidate.

## 1.3.0-rc.2

- Align the package version with the PostgreSQL and Google calendar candidate.

## 1.3.0-rc.1

- Align the package version with the calendar release candidate. No API changes.

## 1.2.0

### Minor Changes

- Support `projection: 'starts'` when requesting complete plans.
- Accept an optional `autoAssign` step key when creating a booking or hold.

## 1.2.0-rc.4

Version aligned with the engine. The public contract is unchanged from RC3.

## 1.2.0-rc.3

Version aligned with the engine. Request fields and receipts remain compatible with RC2.

## 1.2.0-rc.2

### Minor Changes

- Allow bookings and holds to delegate one offering step to daily round-robin or least-loaded assignment under transaction locks.

## 1.2.0-rc.1

### Minor Changes

- Offer distinct start instants for complete plans and qualify resource selections before expanding the time grid.
