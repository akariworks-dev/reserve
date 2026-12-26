# @akariworks/reserve-payload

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
