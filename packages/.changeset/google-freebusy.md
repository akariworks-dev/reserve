---
"@akariworks/reserve-calendar": patch
"@akariworks/reserve": patch
---

Report malformed Google FreeBusy error lists as calendar_unavailable and keep the last valid snapshot.

Generate standalone validators for engine settings, constraints and calendar responses at build time. Include configuration JSON Schemas for editors. Effect and Ajv are build dependencies only.

Share calendar pagination, retry and expiry checks between the memory and PostgreSQL stores. Reject clocks outside the JavaScript Date range during capacity checks and historical imports. Pass integer epoch milliseconds to capacityConflicts.
