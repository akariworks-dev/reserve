---
"@akariworks/reserve-waitlist": patch
---

Skip unreachable waitlist command receipts during polling and validate the current queue head under lock. Keep replay for caller-supplied keys.

Use indexed queue seeks and a single atomic expiry batch on native PostgreSQL. No schema migration is required.
