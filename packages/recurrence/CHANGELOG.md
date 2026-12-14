# @akariworks/reserve-recurrence

## 1.4.0-rc.2

### Patch Changes

- Report the original occurrence index when a local time does not exist during a clock change, including moves of a subset of a series. Reject dates outside the four-digit UTC year range before booking. Reuse the timezone formatter across batch moves.
  - @akariworks/reserve-contracts@1.4.0-rc.2
  - @akariworks/reserve@1.4.0-rc.2
  - @akariworks/reserve-postgres@1.4.0-rc.2
  - @akariworks/reserve-testing@1.4.0-rc.2

## 1.4.0-rc.1

### Minor Changes

- Add experimental recurring bookings with PostgreSQL transactions, versioned assignment, single and batch edits, and optional series HTTP and SDK entry points.

  Add an opt-in series plugin for Payload 3 and 4 with transactional SQLite and PostgreSQL storage.

### Patch Changes

- Updated dependencies
  - @akariworks/reserve@1.4.0-rc.1
  - @akariworks/reserve-contracts@1.4.0-rc.1
  - @akariworks/reserve-postgres@1.4.0-rc.1
  - @akariworks/reserve-testing@1.4.0-rc.1

## 1.3.0

- Workspace baseline only. This package was not published with 1.3.0.
