---
"@akariworks/reserve-postgres": patch
---

Expire writers when their callback ends. Reject unfinished SQL and bulk outbox writes, drain pending queries and roll back the checkout.
