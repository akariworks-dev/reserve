---
'@akariworks/reserve-waitlist': patch
---

Cap offer webhook retries at the offer deadline so the next drain can skip the stale offer and deliver the expiry event in order.
