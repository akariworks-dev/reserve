# @akariworks/reserve-waitlist

## 2.0.0-rc.7

### Patch Changes

- 96d5c56: Attribute new engine holds, conversions and releases to a verified executor returned by the trusted Waitlist context callback. A distinct principal needs an explicit actForOwner grant. The owner, quota, queue order, replay keys, HTTP inputs and webhook format stay the same. One-argument callbacks still work. Remove any unsupported scope or owner fields from callback results.
- Updated dependencies [12361cc]
- Updated dependencies [4f7b088]
  - @akariworks/reserve-contracts@2.0.0-rc.7
  - @akariworks/reserve-postgres@2.0.0-rc.7
  - @akariworks/reserve@2.0.0-rc.7
  - @akariworks/reserve-webhooks@2.0.0-rc.7

## 2.0.0-rc.6

Internal comparison build only. Its changes ship in `2.0.0-rc.7`.

### Patch Changes

- @akariworks/reserve-contracts@2.0.0-rc.6
- @akariworks/reserve@2.0.0-rc.6
- @akariworks/reserve-postgres@2.0.0-rc.6
- @akariworks/reserve-webhooks@2.0.0-rc.6

## 2.0.0-rc.5

### Patch Changes

- ef71016: Match a waitlist window against complete alternative resource sets, such as a practitioner and either room. The earliest eligible start yields one offer for one set. Upgrade all readers and workers to handle both window.resourceIds and window.resourceSets before enabling the new field. Windows containing only singleton sets retain the equivalent resourceIds queue and replay keys.
- 3e7b045: Reuse native PostgreSQL catalog, owner and matching occupancy reads within one multi-window waitlist attempt. Keep the final hold check on the original locked writer.
- Updated dependencies [ef71016]
  - @akariworks/reserve-contracts@2.0.0-rc.5
  - @akariworks/reserve@2.0.0-rc.5
  - @akariworks/reserve-webhooks@2.0.0-rc.5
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

- 69bc685: Skip unreachable waitlist command receipts during polling and validate the current queue head under lock. Keep replay for caller-supplied keys.

  Use indexed queue seeks and a single atomic expiry batch on native PostgreSQL. No schema migration is required.

- f838914: Allow one waitlist entry to cover up to 16 start ranges for a single service with one active offer. Upgrade all readers and workers before enabling additionalRanges. Existing single-window entries keep their queue and replay keys.

  Opt in to per-queue poll diagnostics to distinguish missed heads, unavailable starts, capacity conflicts and reservation errors. Native PostgreSQL and Payload report the age of the acquired head.

- Updated dependencies [fbc3cbb]
- Updated dependencies [69bc685]
- Updated dependencies [ee9d03d]
- Updated dependencies [69bc685]
- Updated dependencies [dfeebc7]
- Updated dependencies [f838914]
  - @akariworks/reserve@2.0.0-rc.4
  - @akariworks/reserve-webhooks@2.0.0-rc.4
  - @akariworks/reserve-postgres@2.0.0-rc.4
  - @akariworks/reserve-contracts@2.0.0-rc.4

## 2.0.0-rc.3

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.3
  - @akariworks/reserve-webhooks@2.0.0-rc.3
  - @akariworks/reserve-postgres@2.0.0-rc.3
  - @akariworks/reserve-contracts@2.0.0-rc.3

## 2.0.0-rc.2

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.2
  - @akariworks/reserve-postgres@2.0.0-rc.2
  - @akariworks/reserve-webhooks@2.0.0-rc.2
  - @akariworks/reserve-contracts@2.0.0-rc.2

## 2.0.0-rc.1

### Patch Changes

- Updated dependencies [613f3e9]
  - @akariworks/reserve@2.0.0-rc.1
  - @akariworks/reserve-webhooks@2.0.0-rc.1
  - @akariworks/reserve-postgres@2.0.0-rc.1
  - @akariworks/reserve-contracts@2.0.0-rc.1

## 1.10.0

### Patch Changes

- Updated dependencies [8a49a13]
- Updated dependencies [8a49a13]
  - @akariworks/reserve@1.10.0
  - @akariworks/reserve-postgres@1.10.0
  - @akariworks/reserve-webhooks@1.10.0
  - @akariworks/reserve-contracts@1.10.0

## 1.9.2

### Patch Changes

- Updated dependencies [f6d3918]
  - @akariworks/reserve-postgres@1.9.2
  - @akariworks/reserve-contracts@1.9.2
  - @akariworks/reserve@1.9.2
  - @akariworks/reserve-webhooks@1.9.2

## 1.9.1

### Patch Changes

- fddd8be: Reject late access to a joined PostgreSQL session. Preserve retries when a thrown proxy supplies a missing permanent error marker.
- Updated dependencies [fddd8be]
  - @akariworks/reserve@1.9.1
  - @akariworks/reserve-webhooks@1.9.1
  - @akariworks/reserve-postgres@1.9.1
  - @akariworks/reserve-contracts@1.9.1

## 1.9.0

### Patch Changes

- Updated dependencies [80ea63e]
- Updated dependencies [767553d]
- Updated dependencies [1d7fba0]
  - @akariworks/reserve@1.9.0
  - @akariworks/reserve-postgres@1.9.0
  - @akariworks/reserve-webhooks@1.9.0
  - @akariworks/reserve-contracts@1.9.0

## 1.8.1

### Patch Changes

- Updated dependencies [2ea0678]
  - @akariworks/reserve-postgres@1.8.1
  - @akariworks/reserve-contracts@1.8.1
  - @akariworks/reserve@1.8.1
  - @akariworks/reserve-webhooks@1.8.1

## 1.8.0

### Minor Changes

- Check the stored hold and receipt before offering, converting or releasing a waitlist entry.

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @akariworks/reserve@1.8.0
  - @akariworks/reserve-postgres@1.8.0
  - @akariworks/reserve-webhooks@1.8.0
  - @akariworks/reserve-contracts@1.8.0

## 1.7.0

### Patch Changes

- Batch PostgreSQL outbox writes, reuse catalog reads during series previews and preserve queue priority under contention. Reduce Payload allocation reads and writes while respecting collection hooks. Existing databases remain compatible.
- Updated dependencies
- Updated dependencies
  - @akariworks/reserve-postgres@1.7.0
  - @akariworks/reserve@1.7.0
  - @akariworks/reserve-webhooks@1.7.0
  - @akariworks/reserve-contracts@1.7.0

## 1.6.0

### Minor Changes

- Add `waitlistOwnerInTransaction` to read and accept an offer in a host's
  existing Reserve PostgreSQL transaction. Host writes, booking conversion,
  command receipts and outgoing events commit or roll back together.

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.6.0
  - @akariworks/reserve-webhooks@1.6.0
  - @akariworks/reserve-postgres@1.6.0
  - @akariworks/reserve-contracts@1.6.0

## 1.6.0-rc.1

### Minor Changes

- 35fa866: Add `waitlistOwnerInTransaction` to read and accept an offer in a host's
  existing Reserve PostgreSQL transaction. Host writes, booking conversion,
  command receipts and outgoing events commit or roll back together.

### Patch Changes

- Let PostgreSQL polling skip blocked queues without bypassing the highest-priority entry. Claim webhook delivery leases in one statement.

- Updated dependencies [35fa866]
  - @akariworks/reserve@1.6.0-rc.1
  - @akariworks/reserve-webhooks@1.6.0-rc.1
  - @akariworks/reserve-postgres@1.6.0-rc.1
  - @akariworks/reserve-contracts@1.6.0-rc.1

## 1.5.0

### Minor Changes

- d17879a: Add waitlists with timed offers, flexible start windows, signed webhook delivery, Payload integration and optional HTTP and SDK operations.

### Patch Changes

- e8125a2: Cap offer webhook retries at the offer deadline so the next drain can skip the stale offer and deliver the expiry event in order.
- Updated dependencies [d17879a]
  - @akariworks/reserve-contracts@1.5.0
  - @akariworks/reserve-webhooks@1.5.0
  - @akariworks/reserve@1.5.0
  - @akariworks/reserve-postgres@1.5.0

## 1.5.0-rc.2

### Patch Changes

- 93f8e15: Cap offer webhook retries at the offer deadline so the next drain can skip the stale offer and deliver the expiry event in order.
  - @akariworks/reserve-contracts@1.5.0-rc.2
  - @akariworks/reserve@1.5.0-rc.2
  - @akariworks/reserve-postgres@1.5.0-rc.2
  - @akariworks/reserve-webhooks@1.5.0-rc.2

## 1.5.0-rc.1

### Minor Changes

- d17879a: Add experimental waitlists with timed offers, flexible start windows, signed webhook delivery, Payload integration and optional HTTP and SDK operations.

### Patch Changes

- Updated dependencies [d17879a]
  - @akariworks/reserve-contracts@1.5.0-rc.1
  - @akariworks/reserve-webhooks@1.5.0-rc.1
  - @akariworks/reserve@1.5.0-rc.1
  - @akariworks/reserve-postgres@1.5.0-rc.1

## 1.4.0

- Workspace baseline only. This package was not published with 1.4.0.
