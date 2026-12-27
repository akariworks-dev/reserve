# @akariworks/reserve-sdk

## 2.0.0-rc.7

### Patch Changes

- Updated dependencies [12361cc]
  - @akariworks/reserve-contracts@2.0.0-rc.7

## 2.0.0-rc.6

Internal comparison build only. Its changes ship in `2.0.0-rc.7`.

### Patch Changes

- @akariworks/reserve-contracts@2.0.0-rc.6

## 2.0.0-rc.5

### Patch Changes

- ef71016: Match a waitlist window against complete alternative resource sets, such as a practitioner and either room. The earliest eligible start yields one offer for one set. Upgrade all readers and workers to handle both window.resourceIds and window.resourceSets before enabling the new field. Windows containing only singleton sets retain the equivalent resourceIds queue and replay keys.
- Updated dependencies [ef71016]
  - @akariworks/reserve-contracts@2.0.0-rc.5

## 2.0.0-rc.4

### Patch Changes

- f838914: Allow one waitlist entry to cover up to 16 start ranges for a single service with one active offer. Upgrade all readers and workers before enabling additionalRanges. Existing single-window entries keep their queue and replay keys.

  Opt in to per-queue poll diagnostics to distinguish missed heads, unavailable starts, capacity conflicts and reservation errors. Native PostgreSQL and Payload report the age of the acquired head.

- Updated dependencies [69bc685]
- Updated dependencies [f838914]
  - @akariworks/reserve-contracts@2.0.0-rc.4

## 2.0.0-rc.3

### Patch Changes

- @akariworks/reserve-contracts@2.0.0-rc.3

## 2.0.0-rc.2

### Patch Changes

- @akariworks/reserve-contracts@2.0.0-rc.2

## 2.0.0-rc.1

### Patch Changes

- @akariworks/reserve-contracts@2.0.0-rc.1

## 1.10.0

### Patch Changes

- @akariworks/reserve-contracts@1.10.0

## 1.9.2

### Patch Changes

- @akariworks/reserve-contracts@1.9.2

## 1.9.1

### Patch Changes

- @akariworks/reserve-contracts@1.9.1

## 1.9.0

### Patch Changes

- @akariworks/reserve-contracts@1.9.0

## 1.8.1

### Patch Changes

- @akariworks/reserve-contracts@1.8.1

## 1.8.0

### Minor Changes

- Preserve the abort reason when cancellation interrupts an HTTP error body. Generate browser client declarations from TypeScript.

### Patch Changes

- @akariworks/reserve-contracts@1.8.0

## 1.7.0

### Patch Changes

- @akariworks/reserve-contracts@1.7.0

## 1.6.0

### Patch Changes

- @akariworks/reserve-contracts@1.6.0

## 1.6.0-rc.1

### Patch Changes

- @akariworks/reserve-contracts@1.6.0-rc.1

## 1.5.0

### Minor Changes

- d17879a: Add waitlists with timed offers, flexible start windows, signed webhook delivery, Payload integration and optional HTTP and SDK operations.

### Patch Changes

- Updated dependencies [d17879a]
  - @akariworks/reserve-contracts@1.5.0

## 1.5.0-rc.2

### Patch Changes

- @akariworks/reserve-contracts@1.5.0-rc.2

## 1.5.0-rc.1

### Minor Changes

- d17879a: Add experimental waitlists with timed offers, flexible start windows, signed webhook delivery, Payload integration and optional HTTP and SDK operations.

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

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.1

## 1.2.0

### Patch Changes

- Updated dependencies
  - @akariworks/reserve-contracts@1.2.0

## 1.2.0-rc.4

### Patch Changes

- @akariworks/reserve-contracts@1.2.0-rc.4

## 1.2.0-rc.3

### Patch Changes

- @akariworks/reserve-contracts@1.2.0-rc.3

## 1.2.0-rc.2

### Patch Changes

- Updated dependencies
  - @akariworks/reserve-contracts@1.2.0-rc.2

## 1.2.0-rc.1

### Patch Changes

- Updated dependencies
  - @akariworks/reserve-contracts@1.2.0-rc.1
