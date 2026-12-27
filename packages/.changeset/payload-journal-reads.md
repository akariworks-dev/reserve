---
"@akariworks/reserve-payload": patch
---

Avoid counting an entire queue when fetching a bounded batch. Read fewer fields for command replay and waitlist operations on standard Payload collections. Reuse the locked waitlist document ID and owner for one update in the same transaction.

The adapter keeps Payload's document versions and editing locks as configured by the host. No schema migration is required.
