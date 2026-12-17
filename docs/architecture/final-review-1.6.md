# Reserve 1.6.0 pre-publication review

The local rehearsal promoted the source of the published 1.6.0-rc.1
(tag reserve-v1.6.0-rc.1, commit 9e011a3) with Changesets. No 1.7 research
code was included. All eleven packages moved together. The release site
and npm examples now target 1.6.0. Publishing and post-publication checks
remain separate steps.

## Evidence

| Check | Result |
| --- | --- |
| Node 24.22.3, clean stable install, PostgreSQL 16.16 | 382 passed, zero skipped |
| PostgreSQL 17 adapter, series, waitlist and Payload 4 subset | 122 passed |
| Payload 3.86.0 SQLite and PostgreSQL 17 | 21 and 31 passed |
| Native backup and restore on PostgreSQL 17 | Passed including clinic, series and waitlist |
| Final archive consumer tests with npm 12.2.3 | 36 passed |
| Offline installation of all final archives | 27 entry points loaded, 108 runtime exports |
| SHA-256 manifest and comparison to npm RC1 | 11 archives verified, 90 JavaScript and 72 declaration files byte-identical |
| Package documentation and Astro checks | Passed |
| Standalone and mounted site builds | 987 and 993 local links checked |
| Playwright in Chrome | 12 passed |
| Stable publication dry run | All 11 eligible, none uploaded |

The suites overlap. The full database runs preceded the final documentation
edits. Packing, archive comparison, installation, site checks and the dry run
used the updated documentation. No runtime or schema changes were needed.

## Upgrade and rollback

Both previous installations came from npm archives verified against their
registry integrity values. Each upgrade used a fresh PostgreSQL 17 database.

| Previous release | Preserved exports | Entry points | Routes | Planner comparisons | Replays | Rollback replay | Deliveries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.5.0 | 105 | 27 | 26 | 480 | 8 | 1 | 9 |
| 1.6.0-rc.1 | 108 | 27 | 26 | 480 | 8 | 1 | 9 |

Both previous SDKs exercised 13 core operations, eight cross-client replays
and a missing resource response on SQLite and PostgreSQL. The 1.5.0 path
also covered existing bookings and a timed booking across rollback. Follow
the [upgrade sequence](../../packages/integration.md#moving-to-160) and
update every writer before enabling pendingMs.

## Operational scope

The published RC1 also passed 480 paced waitlist windows on one Oracle VM
with 952,320 measured calls and zero discrepancies in the final SQL checks.
Eleven windows included calls over 500 ms. The longest join took 2.43 seconds,
mostly in COMMIT. This run does not establish a production latency bound or
multi-instance capacity.

Before publication, verify CI and the release tag on the selected commit.
After publication, verify registry integrity and install all packages by
version from npm. See the [release procedure](../../packages/RELEASING.md).
