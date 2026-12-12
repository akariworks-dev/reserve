---
'payload-reserve': major
---

Remove bundled UI, calendar and component options, and the client and RSC exports. Use the framework-independent `payload-reserve/api` entry point to connect an external UI. Regenerate the host import map after removing old component references.

Unify availability, schedule and capacity checks and batch reads across required resources. Hold conversion now requires a transaction and an active claim matching the booked resource, service, interval and guest count. Serialize participating SQLite commands within each adapter instance.

Add opt-in `bookingCommands` for retry-safe reservations and `slotHolds.includeRequiredResources` for atomic claims across the pools required by a service. Migrate the private commands collection and hold items schema before enabling the respective features. Moving a booking now locks both the old and new resources and checks for concurrent changes.

Plan each service stage and its required pools on create and reschedule. Composite reservations store the primary window in `items` alongside the other allocations. Read individual windows from the array. Clearing it restores required pools. When moving a package with independent stages, send the updated array explicitly. Existing documents require no backfill for this change.
