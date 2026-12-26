---
"@akariworks/reserve-payload": patch
---

Respect Payload read hooks when locking the catalog and counting visits by owner. Reject replaced transaction sessions even if the ID stays the same.

Fetch booking documents in one query for read-only series views on standard claims collections. No schema migration is required.
