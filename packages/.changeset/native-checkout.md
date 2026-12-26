---
"@akariworks/reserve": patch
"@akariworks/reserve-postgres": patch
"@akariworks/reserve-payload": patch
---

Combine writes for standalone fixed bookings and holds. Add optional PostgreSQL checkout timings and experimental resource-time locking. Resource locking remains the default.

Allow a server to accept a waitlist offer inside an existing Payload transaction with waitlistOwnerInTransaction. Authorize the owner in the host and roll back all writes on error.
