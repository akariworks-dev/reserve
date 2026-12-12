---
'payload-reserve': major
---

Remove bundled UI, calendar and component options, and the client and RSC exports. Use the framework-independent `payload-reserve/api` entry point to connect an external UI. Regenerate the host import map after removing old component references.

Unify availability, schedule and capacity checks and batch reads across required resources. Hold conversion now requires a transaction and an active claim matching the booked resource, service, interval and guest count. Serialize participating SQLite commands within each adapter instance.

Add opt-in `bookingCommands` for retry-safe reservations and `slotHolds.includeRequiredResources` for atomic claims across the pools required by a service. Migrate the private commands collection and hold items schema before enabling the respective features. Moving a booking now locks both the old and new resources and checks for concurrent changes.
