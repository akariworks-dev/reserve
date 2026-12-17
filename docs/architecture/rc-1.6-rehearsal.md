# Reserve 1.6.0-rc.1 local rehearsal

For the updated candidate, see [RC1 after Foundations](./rc-1.6-foundations.md).

On December 15, 2026, we ran Changesets from 1.5.0 to 1.6.0-rc.1 in a separate
source copy. The rehearsal left the main working directory's versions unchanged.
It created no Git tag or npm release.

## Public scope

- The optional [confirmation window](../../packages/integration.md#limit-the-time-to-confirm-a-booking)
  applies to pending bookings.
- [Transactional offer acceptance](../../packages/waitlist/README.md#accept-an-offer-in-the-host-transaction)
  adds the `waitlistOwnerInTransaction` export to the waitlist package.
- The 11 packages, export paths and PostgreSQL schemas stay the same.
  The [payment experiment](./payment-experiment.md) is outside the archives.

## Comparison with 1.5.0

For all 11 baseline archives we verified SHA-256 against the checksum file and
SHA-512 against npm metadata. Both independent archive installations used local
test dependencies including Payload and pg.

| Check | Result |
| --- | --- |
| [PostgreSQL 16.16 upgrade](../../packages/contract/upgrade.js) | 27 entry points, 105 existing exports retained with their runtime types |
| Operation names, paths and success codes | 13 core, 8 series and 5 waitlist routes |
| Planner comparison | 480 matching results, including 272 nonempty results |
| Command history and outbox | 8 replays, one replay after rollback to 1.5.0 and 9 deliveries |
| [1.5.0 SDK with new handlers](../../packages/contract/upgrade-http.js) on SQLite | 13 HTTP operations, 8 cross-client replays and a 404 response |

Enabling the rule left an existing booking unchanged. After rollback, a booking
created by the RC still occupied its slot one millisecond before expiry. At the
deadline, the older adapter replayed the original receipt, reported the current
status as expired, rejected confirmation and released capacity. The
[upgrade guide](../../packages/integration.md#moving-to-the-16-preview)
covers rescheduling limitations on older workers.

## Archives and tests

Node 24.22.3 and 26.14.0 with npm 12.2.3 each passed 351 tests on separate
databases. An earlier run reused the Payload database and hit an `identity`
conflict while inserting the same fixtures. Use a fresh database for each run.

In both environments `npm run pack:local` compiled TypeScript consumers and ran
32 tests against the archives. All 11 SHA-256 checksums matched across Node
versions. A separate RC installation passed 70 tests for confirmation windows,
series and waitlists. These suites overlap.

The archive file list matched 1.5.0. Apart from manifests, changes affected
three JavaScript files, five declarations and the waitlist README.
`npm run stage:rc -- --dry-run` covered 11 packages for `next`. The next steps
at the time of rehearsal were to prepare the release commit and
[verify its archives and CI](../../packages/RELEASING.md#start-a-new-candidate-cycle).
