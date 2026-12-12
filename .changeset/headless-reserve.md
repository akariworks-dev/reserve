---
'@wojtowicz-artur/reservation-engine': major
---

Remove bundled UI, calendar and component options, and the client and RSC exports. Use the framework-independent `@wojtowicz-artur/reservation-engine/api` entry point to connect an external UI. Regenerate the host import map after removing old component references.

Unify availability, schedule and capacity checks and batch reads across required resources. Hold conversion now requires a transaction and an active claim matching the booked resource, service, interval and guest count. Serialize participating SQLite commands within each adapter instance.

Add opt-in `bookingCommands` for retry-safe reservations and `slotHolds.includeRequiredResources` for atomic claims across the pools required by a service. Migrate the private commands collection and hold items schema before enabling the respective features. Moving a booking now locks both the old and new resources and checks for concurrent changes.

Plan each service stage and its required pools on create and reschedule. Composite reservations store the primary window in `items` alongside the other allocations. Read individual windows from the array. Clearing it restores required pools. When moving a package with independent stages, send the updated array explicitly. Existing documents require no backfill for this change.

Enable optional reservation revisions for conditional PATCH and cancellation, multi-stage holds for different service windows and a private transactional outbox for committed changes. Migrate each enabled schema and run a host dispatcher with idempotent consumers. Calendar reads now time out after five seconds by default. Configure `externalBusyPolicy` for mandatory sources and freshness checks.

Migrate the hidden `services.bookingLock` text field and reservation indexes before starting new writers. Reservations and holds check service rules under lock. Schedule changes lock affected resources. Move any reservation `beforeChange` logic that expected a final plan to a read-only callback. Custom reservation fields now require transactions. Late field changes to a validated plan cause a rollback.

Public offers exclude past starts and mismatched services when pairing is enforced. Send an explicit end for flexible holds. The calendar timeout covers all integration calls in one attempt. Add stay, rental, series and first-available helpers to the Fetch client entry point, plus optional OpenTelemetry instruments and outbox health inspection on the server.

Require an active transaction for reservation and hold writes and schedule changes. The plugin returns HTTP 503 with `transaction_required` if a write has no transaction. Configure a MongoDB replica set or SQLite `transactionOptions: {}` where applicable. Review the packaged `migrations` templates before upgrading existing databases.
