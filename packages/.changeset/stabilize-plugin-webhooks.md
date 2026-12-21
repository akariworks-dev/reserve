---
"@akariworks/reserve-webhooks": patch
---

Record the HTTP result without waiting for response body cancellation. A stalled cleanup could allow another worker to send an accepted webhook again.
