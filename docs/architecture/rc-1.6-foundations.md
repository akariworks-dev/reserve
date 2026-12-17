# Reserve 1.6.0-rc.1 after Foundations

On December 17, 2026, the release branch advanced from `b4c3805` to
`826015d` without rewriting either branch. This report covers that code
and the accompanying release notes. The [first rehearsal](./rc-1.6-rehearsal.md)
and [earlier review](./readiness-1.6.md) describe pre-refactor builds.

## Candidate verification

| Environment or check | Result |
| --- | --- |
| Clean Node 24.22.3 installation, PostgreSQL 17, Payload 4.0.0-beta.14 | 382 passed, no skips |
| Node 26.14.0, PostgreSQL 16.16, Payload 4.0.0-beta.14 | 382 passed, no skips |
| Payload 3.86.0 on PostgreSQL 17 and SQLite | 31 and 21 passed |
| Payload 4.0.0-beta.14 on SQLite | 21 passed |
| PostgreSQL 17 logical backup and restore | Waitlist, series, clinic checkout, receipts, capacity and delivery recovered |
| Local archive tests on Node 24 and 26 with npm 12.2.3 | 36 passed on each, 11 matching SHA-256 hashes |
| Separate installation of all candidate archives on PostgreSQL 17 | 107 passed across deadlines, recurrence and waitlists |
| Documentation | 988 local links on 44 pages, 12 browser tests passed |
| npm staging and direct publication simulations | 11 packages for next in both dry runs |

The suites overlap. The SHA-256 of the local SHA256SUMS file was
`ef084dfb602612f261bab98f0361289696bdfe93f535fb44748a80b01102fcb5`.
The release workflow builds its own archives on main. Verify those artifacts
again before relying on the published versions.

## Upgrade and rollback

All 11 local 1.5.0 archives matched the SHA-512 integrity values from npm.
Two independent installations used pg 8.20.0. The [upgrade check](../../packages/contract/upgrade.js)
on PostgreSQL 16.16 retained 27 entry points and all 105 prior runtime
exports with their kinds. The three additions are `waitlistOwnerInTransaction`
and two version-matched series helpers, `createMovePreview` and
`prepareSeriesRequest`. The latter two live under `@akariworks/reserve/series-support`.
The 26 operation names, paths and success codes matched. All 480 planner
comparisons agreed, including 272 nonempty results.

Eight commands replayed after upgrade, one replayed after rollback and
nine deliveries completed. Existing pending bookings kept their deadlines.
The older adapter read a new timed booking, rejected late confirmation
and released capacity at expiry. The [HTTP rehearsal](../../packages/contract/upgrade-http.js)
with the 1.5.0 SDK covered 13 core operations, eight cross-client replays
and a missing booking on both SQLite and PostgreSQL 17.

## Release decision

- Update all writers and workers together before enabling `pendingMs`.
  Follow the [rollout and rollback procedure](../../packages/integration.md#moving-to-the-16-preview).
  No schema change is required.
- The [paired contention run](./foundations.md#paired-contention-over-65-minutes)
  found no integrity discrepancies. The cause of intermittent latency spikes
  remains open. The remote smoke test does not establish overnight stability.
- At verification, npm latest was 1.5.0 and next was 1.5.0-rc.2 for all
  eleven packages. The candidate version was available. No tag or upload
  is part of this rehearsal.
- Merging [PR #22](https://github.com/akariworks-dev/reserve/pull/22) into
  main enables the automatic prerelease and npm next publication after
  successful checks. Wait for a release decision. Recheck the installed
  packages from npm before considering a stable release.
