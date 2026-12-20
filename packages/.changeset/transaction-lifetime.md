---
"@akariworks/reserve-postgres": patch
"@akariworks/reserve-testing": patch
---

Roll back native PostgreSQL transactions if a joined storage callback is still running when the host returns. Continue to await every operation inside the host callback. The memory adapter now rejects duplicate command keys and event IDs.
