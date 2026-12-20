---
"@akariworks/reserve": patch
---

Apply the same occupancy validation and expiry boundary to booking decisions, catalog capacity checks and historical imports. Reject invalid storage rows with `invalid_occupancy` before importing any claims. Use the planner's capacity check for overlapping imports.

Use the existing `Busy` type for `capacityConflicts` so callers can supply optional `expiresAt` directly.
