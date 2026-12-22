# Persisted bookings across Reserve adapter versions

Run from packages with dependencies installed in both packages and
compat/payload3. The Git tag reserve-v1.10.0 must be available locally.
Build the candidate before testing. The runner compiles the baseline
from the tag, then starts a fresh process for each phase. Both releases
use the same Node runtime, CMS installation, secret and database.

```sh
npm run build
unset RESERVE_TEST_PG
node experiments/payload-upgrade/run.mjs 3
node experiments/payload-upgrade/run.mjs 4
```

The default is a temporary SQLite file. To test PostgreSQL, supply a
different empty disposable database for each run. The runner leaves
the PostgreSQL fixtures in place. For example, with local containers
mapped to ports 5416 and 5419, run

```sh
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5416/reserve_contract node experiments/payload-upgrade/run.mjs 3
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5419/reserve_contract node experiments/payload-upgrade/run.mjs 4
```

Each phase exercises both embedded and indexed layouts in separate
scopes. Only the first phase enables Payload schema push. JSON files
outside the database hold the expected receipts and receiver log.

1. Reserve 1.10 creates and confirms a booking. The second revision
   waits behind the first.
2. The candidate replays both commands, checks allocations, delivers
   revision one, cancels and rebooks the released slot.
3. Reserve 1.10 replays all four commands. It reads the replacement
   allocations and delivers the remaining three events.
4. The candidate verifies replay again and finds an empty queue.

The checks reject changed intent under the same key and verify unique
delivery IDs and revision order per booking. They cover sequential
adapter replacement with a fixed CMS version. Concurrent mixed writers,
series, waitlists, CMS upgrades and layout conversion need separate tests.
