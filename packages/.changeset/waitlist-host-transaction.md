---
"@akariworks/reserve-waitlist": minor
---

Add `waitlistOwnerInTransaction` to read and accept an offer in a host's
existing Reserve PostgreSQL transaction. Host writes, booking conversion,
command receipts and outgoing events commit or roll back together.
