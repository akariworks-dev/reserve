---
"@akariworks/reserve-contracts": patch
"@akariworks/reserve-waitlist": patch
"@akariworks/reserve-payload": patch
"@akariworks/reserve-sdk": patch
---

Allow one waitlist entry to cover up to 16 start ranges for a single service with one active offer. Upgrade all readers and workers before enabling additionalRanges. Existing single-window entries keep their queue and replay keys.

Opt in to per-queue poll diagnostics to distinguish missed heads, unavailable starts, capacity conflicts and reservation errors. Native PostgreSQL and Payload report the age of the acquired head.
