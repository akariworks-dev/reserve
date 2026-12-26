---
"@akariworks/reserve": patch
---

Use the millisecond-based planner in the booking demo and fix the planning guide links. This candidate includes the availability, Payload and PostgreSQL updates from the rc.2 source tag.

When upgrading from rc.1, run installPostgres(pool) as the schema owner before deploying the new native PostgreSQL reader. Allow a maintenance window for the owner activity index and keep claims_owner during rollback.
