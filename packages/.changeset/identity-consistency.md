---
"@akariworks/reserve-contracts": patch
"@akariworks/reserve-postgres": patch
"@akariworks/reserve-payload": patch
"@akariworks/reserve-recurrence": patch
---

Reject identifiers containing lone UTF-16 surrogates before UTF-8 conversion can alias a different journal key or scope. Valid Unicode, including supplementary characters, retains the existing 128-code-unit limit. Read the PostgreSQL series actor and scope once so that member bookings and the series journal always use the same request identity. Pin the Payload Waitlist scope and principal at authorization for both queue and storage reads.
