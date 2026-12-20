# Reserve 1.6.0-rc.1 readiness review

For the updated candidate, see [RC1 after Foundations](./rc-1.6-foundations.md).

This review covers [PR #22](https://github.com/akariworks-dev/reserve/pull/22)
through `629e277` and the follow-up fix below. The candidate is unpublished.
The 1.5.0 baseline and the original candidate come from the
[archive rehearsal](./rc-1.6-rehearsal.md).

## Finding and fix

**High impact for hosts that catch validation errors.** The original
`waitlistOwnerInTransaction` entered the joined transaction only when the
adapter started journal work. The public `accept` method validates input
earlier. A host could accept an offer, catch an invalid second request and
commit the first acceptance despite the documented rollback guarantee.

The [regression test](../../packages/contract/waitlist.test.js) first failed
because the outer transaction unexpectedly committed. The
[helper](../../packages/waitlist/src/index.ts) now wraps each complete `get` and
`accept` call in the joined storage transaction. No extra SQL transaction or
savepoint is needed. A zero revision, an empty key and an unexpected owner
field all abort the earlier acceptance even when caught. Each check verifies
the original offer and the absence of an acceptance event. Host configuration
and construction of the helper still precede these method calls. Await all
operations inside the callback and let setup errors propagate.

## API and integration review

- The opt-in timeout affects pending bookings. A one-millisecond window after
  conversion can expire before the original hold would have expired.
  Confirmation fails at equality and capacity becomes available immediately.
  Existing bookings with no deadline retain it until moved. A move under the
  new rule sets a deadline. Changing to a longer window on a subsequent move
  cannot extend that deadline. See the [boundary tests](../../packages/contract/pending.test.js).
- The public change is limited to the optional rule and the owner-scoped
  PostgreSQL helper. The helper exposes only `get` and `accept`. Route definitions,
  schemas, provider dependencies and public payment operations are unchanged.
  The [upgrade procedure](../../packages/integration.md#moving-to-the-16-preview)
  covers the risk of older writers dropping a deadline on reschedule.
- Host-side payments stay outside the npm workspaces. The prototype assumes
  trusted server data, durable host decisions, a single coordinated refund
  writer and provider-specific retry guarantees. It cannot certify a live
  merchant account or recover missing external evidence. Review the
  [experiment limits](./payment-experiment.md) before adapting it.

## Waitlist contention

We ran the same default [benchmark](../../packages/contract/waitlist-benchmark.js)
from separate archive installations in order 1.5, RC1, RC1, 1.5. All runs used
Node 26.14.0 on macOS arm64, one local PostgreSQL 16.16 container and isolated
scopes. Each run covered two preferences, 1, 8 and 16 clients, two warm-ups
and 21 measured races per combination. All 552 races including warm-ups passed.

The table reports two separate p95 measurements in milliseconds at 16 clients.
Each value covers 336 calls including unsuccessful contenders. Acceptance here
uses the ordinary owner API, which is common to both releases.

| Operation | 1.5.0 runs 1 and 2 | Original RC1 runs 1 and 2 |
| --- | --- | --- |
| Exact match | 35.52 / 55.02 | 36.71 / 47.53 |
| Exact acceptance | 11.95 / 15.55 | 13.13 / 13.57 |
| Window match | 27.11 / 34.17 | 31.42 / 36.68 |
| Window acceptance | 10.89 / 13.40 | 13.43 / 15.39 |

Window acceptance was slower in both RC samples. The shared database accumulated
fixtures and the baseline itself varied across runs. These measurements warrant
a repeat on isolated production-like hardware before setting a latency target.
They do not establish the cause or predict production throughput.

## Joined acceptance after the fix

The [reproduction instructions](../../packages/benchmarks.md#waitlist-contention-on-postgresql)
cover the new `--joined` mode. It calls the helper inside the host transaction
and checks a 120-second deadline on every winning receipt. A 120-round source
run passed. We then installed all 11 local archives in a clean consumer with
pg 8.20.0. Over 600 rounds per combination the consumer completed 3,600
measured races plus 12 warm-ups in 187.54 seconds. All races produced one
offer, one claim and one acceptance event. Concurrent replays returned the
winning receipt. The 120,000 measured calls include joins, matches,
acceptances and replays.

| 16 clients, joined acceptance | p50 ms | p95 ms | p95 ms in a short repeat |
| --- | ---: | ---: | ---: |
| Exact match | 18.98 | 100.04 | 27.21 |
| Exact acceptance | 9.09 | 36.36 | 10.39 |
| Window match | 17.13 | 106.38 | 22.17 |
| Window acceptance | 8.10 | 35.05 | 9.01 |

The long run had 9,600 samples per row. A 21-round repeat on the populated
database had 336 per row. In subsequent default-mode runs, window acceptance
p95 was 10.64 ms for 1.5.0 and 10.01 ms for patched RC1. The earlier order
reversed. We did not isolate the source of the latency spikes. This is a
short local contention test with a fixed business clock, one Node process
and a 16-connection pool. It cannot establish multi-hour stability or network
latency. See [all per-run percentiles](./contention-1.6.csv).

## Verification and release decision

- The main suite passed 354 tests with PostgreSQL, including Payload 4.
  The archive check passed 34 tests. An independent installation passed
  31 pending and waitlist tests. These suites overlap.
- The private example passed 53 local tests, 42 coordinator tests and
  10 restore checks. The provider was simulated. Some passing adapter
  comparisons deliberately reproduce undesirable behavior.
- All 11 archive checksums verified. Only the waitlist archive changed from
  rehearsal. Its corrected SHA-256 is
  `317321b34ac8c1dc682f3edbfa723474764e05c92c10652f4068886a15925224`.
  Discard earlier rehearsal archives when evaluating the fix.

Keep the correction in the unpublished RC1. Never replace a published tarball.
Review CI on the corrected commit before scheduling a release. Use RC2 if
changes become necessary after RC1 publication. Before stable promotion,
repeat the contention test on representative hosts with database and
event-loop timings, exercise real host transaction boundaries, and verify
the rollout and rollback procedure with staging data.
