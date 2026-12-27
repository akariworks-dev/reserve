# @akariworks/reserve-calendar

## 2.0.0-rc.7

### Patch Changes

- Updated dependencies [12361cc]
- Updated dependencies [4f7b088]
  - @akariworks/reserve-contracts@2.0.0-rc.7
  - @akariworks/reserve@2.0.0-rc.7

## 2.0.0-rc.6

Internal comparison build only. Its changes ship in `2.0.0-rc.7`.

### Patch Changes

- @akariworks/reserve-contracts@2.0.0-rc.6
- @akariworks/reserve@2.0.0-rc.6

## 2.0.0-rc.5

### Patch Changes

- Updated dependencies [ef71016]
  - @akariworks/reserve-contracts@2.0.0-rc.5
  - @akariworks/reserve@2.0.0-rc.5

## 2.0.0-rc.4

### Patch Changes

- fbc3cbb: Preserve completed delivery outcomes during shutdown and surface journal failures even when polling is cancelled. Calendar adapters and webhooks discard unused response bodies without delaying acknowledgment.
- 69bc685: Report malformed Google FreeBusy error lists as calendar_unavailable and keep the last valid snapshot.

  Generate standalone validators for engine settings, constraints and calendar responses at build time. Include configuration JSON Schemas for editors. Effect and Ajv are build dependencies only.

  Share calendar pagination, retry and expiry checks between the memory and PostgreSQL stores. Reject clocks outside the JavaScript Date range during capacity checks and historical imports. Pass integer epoch milliseconds to capacityConflicts.

- Updated dependencies [fbc3cbb]
- Updated dependencies [69bc685]
- Updated dependencies [ee9d03d]
- Updated dependencies [69bc685]
- Updated dependencies [dfeebc7]
- Updated dependencies [f838914]
  - @akariworks/reserve@2.0.0-rc.4
  - @akariworks/reserve-contracts@2.0.0-rc.4

## 2.0.0-rc.3

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.3
  - @akariworks/reserve-contracts@2.0.0-rc.3

## 2.0.0-rc.2

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@2.0.0-rc.2
  - @akariworks/reserve-contracts@2.0.0-rc.2

## 2.0.0-rc.1

### Patch Changes

- Updated dependencies [613f3e9]
  - @akariworks/reserve@2.0.0-rc.1
  - @akariworks/reserve-contracts@2.0.0-rc.1

## 1.10.0

### Minor Changes

- 8a49a13: Wake pending in-memory calendar retries as soon as a binding is revoked or replaced. Providers still own timeouts for requests already in progress.

### Patch Changes

- Updated dependencies [8a49a13]
  - @akariworks/reserve@1.10.0
  - @akariworks/reserve-contracts@1.10.0

## 1.9.2

### Patch Changes

- @akariworks/reserve-contracts@1.9.2
- @akariworks/reserve@1.9.2

## 1.9.1

### Patch Changes

- fddd8be: Preserve the provider HTTP result when discarding a response body fails.
- Updated dependencies [fddd8be]
  - @akariworks/reserve@1.9.1
  - @akariworks/reserve-contracts@1.9.1

## 1.9.0

### Patch Changes

- Updated dependencies [80ea63e]
- Updated dependencies [767553d]
  - @akariworks/reserve@1.9.0
  - @akariworks/reserve-contracts@1.9.0

## 1.8.1

### Patch Changes

- @akariworks/reserve-contracts@1.8.1
- @akariworks/reserve@1.8.1

## 1.8.0

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.8.0
  - @akariworks/reserve-contracts@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.7.0
  - @akariworks/reserve-contracts@1.7.0

## 1.6.0

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.6.0
  - @akariworks/reserve-contracts@1.6.0

## 1.6.0-rc.1

### Patch Changes

- Load the export integration without pulling in the engine root.

- Updated dependencies [35fa866]
  - @akariworks/reserve@1.6.0-rc.1
  - @akariworks/reserve-contracts@1.6.0-rc.1

## 1.5.0

### Patch Changes

- Updated dependencies [d17879a]
  - @akariworks/reserve-contracts@1.5.0
  - @akariworks/reserve@1.5.0

## 1.5.0-rc.2

### Patch Changes

- @akariworks/reserve-contracts@1.5.0-rc.2
- @akariworks/reserve@1.5.0-rc.2

## 1.5.0-rc.1

### Patch Changes

- Updated dependencies [d17879a]
  - @akariworks/reserve-contracts@1.5.0-rc.1
  - @akariworks/reserve@1.5.0-rc.1

## 1.4.0

### Patch Changes

- Updated dependencies [1d3ab71]
  - @akariworks/reserve@1.4.0
  - @akariworks/reserve-contracts@1.4.0

## 1.4.0-rc.3

### Patch Changes

- @akariworks/reserve-contracts@1.4.0-rc.3
- @akariworks/reserve@1.4.0-rc.3

## 1.4.0-rc.2

### Patch Changes

- @akariworks/reserve-contracts@1.4.0-rc.2
- @akariworks/reserve@1.4.0-rc.2

## 1.4.0-rc.1

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.4.0-rc.1
  - @akariworks/reserve-contracts@1.4.0-rc.1

## 1.3.0

### Minor Changes

- 53f898b: Mirror confirmed booking steps to private, non-blocking Google Calendar or Outlook events using the Reserve outbox. Reconcile moves, resource changes and cancellations on delivery.
- 445f1cb: Import busy intervals with the optional calendar package. Refresh scoped snapshots outside checkout and require fresh coverage with the existing engine API.
- b435266: Persist calendar snapshots across workers in PostgreSQL and import Google Calendar FreeBusy with a host-provided OAuth token.
- df423d3: Read Outlook availability through Microsoft Graph getSchedule. Keep busy, tentative, out-of-office and working-elsewhere intervals without retaining event details.

### Patch Changes

- e48d655: Protect newer snapshots from late revocations, reject partial Google results, bound OAuth waits and retry unconfirmed exports. Reduce copying costs for in-memory reads.
- Updated dependencies [445f1cb]
  - @akariworks/reserve@1.3.0
  - @akariworks/reserve-contracts@1.3.0

## 1.3.0-rc.6

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.6
- @akariworks/reserve@1.3.0-rc.6

## 1.3.0-rc.5

### Patch Changes

- Protect newer snapshots from late revocations, reject partial Google results, bound OAuth waits and retry unconfirmed exports. Reduce copying costs for in-memory reads.
  - @akariworks/reserve-contracts@1.3.0-rc.5
  - @akariworks/reserve@1.3.0-rc.5

## 1.3.0-rc.4

### Minor Changes

- Mirror confirmed booking steps to private, non-blocking Google Calendar or Outlook events using the Reserve outbox. Reconcile moves, resource changes and cancellations on delivery.

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.4
- @akariworks/reserve@1.3.0-rc.4

## 1.3.0-rc.3

### Minor Changes

- Read Outlook availability through Microsoft Graph getSchedule. Keep busy, tentative, out-of-office and working-elsewhere intervals without retaining event details.

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.3
- @akariworks/reserve@1.3.0-rc.3

## 1.3.0-rc.2

### Minor Changes

- Persist calendar snapshots across workers in PostgreSQL and import Google Calendar FreeBusy with a host-provided OAuth token.

### Patch Changes

- @akariworks/reserve-contracts@1.3.0-rc.2
- @akariworks/reserve@1.3.0-rc.2

## 1.3.0-rc.1

### Minor Changes

- Import busy intervals with the optional calendar package. Refresh scoped snapshots outside checkout and require fresh coverage with the existing engine API.

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.3.0-rc.1
  - @akariworks/reserve-contracts@1.3.0-rc.1
