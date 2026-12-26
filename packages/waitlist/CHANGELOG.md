# @akariworks/reserve-waitlist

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
