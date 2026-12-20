---
"@akariworks/reserve-payload": patch
---

Keep rollback bound to the transaction opened by Reserve if a Payload hook clears or replaces the request transaction ID. Leave the replacement transaction untouched.

Bind booking, series and waitlist routes to the host session present at handler entry. Reject a session switch during JSON parsing or authorization with `transaction_lost`.
