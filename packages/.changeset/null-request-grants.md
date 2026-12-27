---
"@akariworks/reserve": patch
---

Reject an explicit null grants value with a forbidden error before accessing booking storage. This also covers the trusted Waitlist context and Payload request authorization. Omit grants for self-service. Acting for a different owner requires actForOwner to be true.
