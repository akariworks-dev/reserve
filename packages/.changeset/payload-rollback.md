---
"@akariworks/reserve-payload": patch
---

Keep rollback bound to the transaction opened by Reserve if a Payload hook clears or replaces the request transaction ID. Leave the replacement transaction untouched.
