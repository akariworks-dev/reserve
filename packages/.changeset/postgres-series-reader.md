---
"@akariworks/reserve-postgres": minor
"@akariworks/reserve-recurrence": patch
---

Allow the scoped reader returned by `withPostgresTransaction` to exclude a set of visit IDs in `busy`. Series moves now reuse the native reader for occupancy and expiry checks. Custom storage adapters retain the single-ID contract.
