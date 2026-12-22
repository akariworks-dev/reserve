# Reserve architecture

- [Reserve 2.0 target architecture](./reserve-2.0.md) covers the domain model, transaction ownership, adapters and migration gates.

- [Reserve 1.9 audit and roadmap](./roadmap-1.9.md) records the 1.8 baseline, failure tests and compatibility decisions.
- [Reserve 1.8 engineering roadmap](./roadmap-1.8.md) covers the 1.7 baseline, JavaScript inventory and verification order.
- [Reserve 1.7 roadmap and planner audit](./planner-1.7.md) records the release baseline, capacity measurements and follow-up checks.
- [Architecture review before wider adoption](./foundations.md) covers transaction ownership, adapter contracts and proposed refactors.
- [Public API review](./public-api.md) inventories all entry points, shared exports and compatibility candidates.
- [Host API and Core experiments](./api-core.md) evaluates a narrower server API and four optional libraries.
- [Integrated 2.0 trial](../../packages/experiments/api-v2/README.md) compares private archives, host migration and adapter compatibility.

Use the [integration guide](../../packages/integration.md) for current setup instructions. The first rehearsal and early readiness review document earlier builds.

## Reserve 1.6

- [Oracle Cloud RC1 soak](./oracle-rc1.md) covers eight hours of waitlist contention, worker memory and WAL activity.
- [1.6.0 pre-publication review](./final-review-1.6.md) records the stable build, upgrade and rollback checks.
- [RC1 after Foundations](./rc-1.6-foundations.md) covers the new archive builds, compatibility, rollback and release decision.
- [RC1 readiness review](./readiness-1.6.md) covers transaction rollback, contention and remaining deployment risks.
- [Local RC1 rehearsal](./rc-1.6-rehearsal.md) covers npm archives, compatibility with 1.5.0 and rollback.
- [Payment experiments](./payment-experiment.md) compare Stripe, PayFanout and Prism and report recovery tests.
- [Library survey](./ecosystem.md) reviews payment integrations and related tools.
- [Domain boundaries](./domain-boundaries.md) explains which decisions belong to Reserve and which belong to the host.
- [External workflows](./external-workflows.md) covers permissions, retries and recovery.
- [Payment design](./payments-1.6.md) covers deposits, two payment flows and cancellations.

## Release archive

The links below point to the original Polish records at a fixed revision.
They describe older releases. Use the [2.0 architecture](./reserve-2.0.md)
and [integration guide](../../packages/integration.md) for current behavior.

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
