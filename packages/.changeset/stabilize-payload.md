---
"@akariworks/reserve-payload": patch
---

Recheck the request after resolving a pending transaction ID. Reject switched sessions before invoking host code and drain unfinished writes before returning control.
