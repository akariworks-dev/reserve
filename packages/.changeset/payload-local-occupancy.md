---
"@akariworks/reserve-payload": patch
---

Accept an optional readLocalOccupancy callback for additional capacity usage in Payload. Configure the same reader for bookings, series, waitlist matching and acceptance. Host block writers must lock the affected resources in the same transaction before checking conflicts and saving changes.
