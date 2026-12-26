---
"@akariworks/reserve": patch
"@akariworks/reserve-postgres": patch
"@akariworks/reserve-payload": patch
"@akariworks/reserve-testing": patch
---

Roll back earlier writes if the callback catches a failed storage operation, including conflicts detected after a successful SQL statement. Keep owner activity reads consistent with decorated owner claims. Reject NUL characters in Payload storage scopes before opening a session.
