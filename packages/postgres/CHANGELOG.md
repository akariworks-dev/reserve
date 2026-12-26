# @akariworks/reserve-postgres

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
