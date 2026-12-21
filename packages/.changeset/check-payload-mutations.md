---
"@akariworks/reserve-payload": patch
---

Check the original Payload session before each Local API mutation so a hook cannot redirect a subsequent write to a different transaction.
