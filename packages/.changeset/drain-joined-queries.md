---
"@akariworks/reserve-postgres": patch
---

Wait for pending Reserve SQL before rolling back a host transaction that returns early. Reject unfinished joined reads as well as writes.
