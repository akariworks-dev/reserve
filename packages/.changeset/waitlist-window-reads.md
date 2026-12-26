---
"@akariworks/reserve-waitlist": patch
---

Reuse native PostgreSQL catalog, owner and matching occupancy reads within one multi-window waitlist attempt. Keep the final hold check on the original locked writer.
