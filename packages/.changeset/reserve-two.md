---
"@akariworks/reserve": major
---

Upgrade all Reserve packages together. The engine and recurrence require Node 26.13.1 or later with native Temporal. Bind requests through createReserve and import administration, adapter, worker, storage and extension APIs from their documented subpaths.

Move configuration into settings, constraints and policies. Replace the standalone booking window package with bookingWindowPolicy from @akariworks/reserve/extensions. Import driver-free series previews from @akariworks/reserve-recurrence/preview.

PostgreSQL series writes batch delivery queue locks and read queue heads after locking. Custom writers that implement appendDeliveries must handle a single consumer as well as multiple consumers. Review the migration guide and rehearse replay, delivery and rollback before switching writers.
