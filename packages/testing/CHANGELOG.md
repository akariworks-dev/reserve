# @akariworks/reserve-testing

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

- dfeebc7: Roll back earlier writes if the callback catches a failed storage operation, including conflicts detected after a successful SQL statement. Keep owner activity reads consistent with decorated owner claims. Reject NUL characters in Payload storage scopes before opening a session.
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

- fddd8be: Roll back the memory transaction when an outbox enqueue is still waiting for a hook at callback return.
- Updated dependencies [fddd8be]
  - @akariworks/reserve@1.9.1
  - @akariworks/reserve-contracts@1.9.1

## 1.9.0

### Patch Changes

- cfeff8f: Copy memory storage maps on first write. Polling and inspecting the outbox no longer clone the entire booking and delivery history.
- b70da18: Return only the five occupancy fields from memory, embedded Payload and proposed series allocations. Consumers that used undocumented visit details from `busy()` should read the claim instead.
- Updated dependencies [80ea63e]
- Updated dependencies [767553d]
  - @akariworks/reserve@1.9.0
  - @akariworks/reserve-contracts@1.9.0

## 1.8.1

### Patch Changes

- 2ea0678: Roll back native PostgreSQL transactions if a joined storage callback is still running when the host returns. Continue to await every operation inside the host callback. The memory adapter now rejects duplicate command keys and event IDs.
  - @akariworks/reserve-contracts@1.8.1
  - @akariworks/reserve@1.8.1

## 1.8.0

### Minor Changes

- Enforce revision checks and transaction lifetime in memory storage.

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

- Enforce transaction lifetimes in memory storage, including retained methods.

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

### Patch Changes

- Updated dependencies [445f1cb]
  - @akariworks/reserve@1.3.0
  - @akariworks/reserve-contracts@1.3.0

## 1.3.0-rc.6

### Patch Changes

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
