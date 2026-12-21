---
"@akariworks/reserve": patch
---

Validate generated claim and event IDs before commit. An invalid ID rolls back the command so callers can retry with the same key.
