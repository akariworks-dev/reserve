# Reserve architecture

Read the [2.0 architecture](./reserve-2.0.md) for transaction boundaries, storage contracts and migration gates.
The [host guide](../../packages/integration.md) covers implementation and the [benchmark guide](../../packages/benchmarks.md) covers verification.

## Release archive

Earlier design decisions and measurements refer to their original builds.

- [1.6–1.9 reviews, proposals and raw measurements](https://github.com/akariworks-dev/reserve/tree/c3292c49f55bd622a84f551c702ba935a34b6520/docs/architecture/)
- [Pre-2.0 API experiments](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/docs/architecture/api-core.md)
- [Benchmark reports](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/benchmarks.md)
- [Upgrade instructions through 1.10.0](https://github.com/akariworks-dev/reserve/blob/c3292c49f55bd622a84f551c702ba935a34b6520/packages/integration.md#moving-to-1100)

The following records are in Polish.

### Versions 1.0 through 1.5

- [1.5.0 release review](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/final-review-1.5.md) covers RC2 parity, the tag change, upgrades and restores.
- [Waitlists in 1.5](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/waitlist-1.5.md) describes queues, expiring offers and recurring bookings.
- [1.4.0 release review](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/final-review-1.4.md) covers compatibility with RC3 and 1.3.0, data recovery and lock measurements.
- [Recurring bookings in 1.4.0](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/recurrence-1.4.md) explains availability previews and atomic series creation in PostgreSQL.
- [Calendar audit for 1.3.0-rc.5](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/audit-1.3.md) records provider failure handling and concurrency tests.
- [Calendars in 1.3.0-rc.5](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/calendar-1.3.md) covers booking exports, Outlook, Google FreeBusy and storage in memory and PostgreSQL.
- [Standalone engine in 1.2.0](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/standalone.md) describes the booking model, module boundaries, locking, extensions and events. See the [integration guide](../../packages/integration.md) for API examples and migrations.
- [1.2.0 release review](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/final-review-1.2.md) compares archives with RC4 and covers the API freeze and backward compatibility.
- [Post-RC3 audit for 1.2.0](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/audit-1.2.md) covers automatic assignment, PostgreSQL locking costs and the local day boundary fix.
- [Final review before 1.0.0](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/final-review-1.0.md) covers the RC2 API freeze, five SDK versions and deployment requirements.
- [Pre-1.0.0 audit](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/audit-1.0.md) covers API compatibility, upgrade tests and deployment requirements.

### Earlier research

Measurements apply to the configurations described in each report.

- [Booking definitions in 0.7.0](https://github.com/akariworks-dev/reserve/blob/d0eed03781e44c040835f5c2cc957007df448ce4/docs/architecture/booking-definitions.md)
- [Legacy Payload 3 plugin research](https://github.com/akariworks-dev/reserve/tree/legacy/payload3-v5/docs/architecture)
