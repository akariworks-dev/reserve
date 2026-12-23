# Worker shutdown on the 2.0 branch

Keep Promise and AbortSignal at the library boundary. A host that already
uses Effect can run the same drains if interruption also waits for each
Promise to settle. The native scheduler uses bounded lanes, signals
peers on a failed poll and joins them with Promise.allSettled. The two
Effect schedulers either mask interruption around active tasks or attach
an interruption finalizer that waits for the poll. All three preserve
the first poll failure independently of the reason a peer receives.

The original audit checks on Node 26.14.0 with Effect 4.2.1 passed in
memory and on PostgreSQL 16 and 19. They cover peer failure, late abort,
null and undefined rejections, receiver errors, lease recovery and
webhook shutdown. The additional waitlist cases below passed on both
servers for all three schedulers.

| Scenario | Required outcome |
| --- | --- |
| Aborted before polling | No delivery |
| Abort during fetch, then HTTP 204 | Wait for the response, acknowledge once, leave the successor for later |
| Abort during fetch, no response | Release the lease and retry the same ID. The next 503 incurs the first one-second delay |
| Driver error after acknowledgment UPDATE, before COMMIT | Reject with the driver error, stop admission and retry the original ID at lease expiry before sending its successor |

The last test injects a driver error event. PostgreSQL discards the open
transaction when the client disconnects. HTTP responses are simulated.
These checks measure correctness only. An uncooperative handler can still
block shutdown. No scheduler can guarantee exactly-once remote delivery.

## Reproduce locally

The comparison needs the private research commit 24a5a8e. From the
repository root with built packages, prepare a fresh ignored directory.
Keep the dependency and historical schedulers outside the npm workspaces.

```sh
set -e
mkdir -p notes
mkdir notes/worker-trial
git archive 24a5a8e packages/experiments/effect/workers packages/experiments/effect/promise.ts |
  tar -xf - --strip-components 1 -C notes/worker-trial
(
  cd notes/worker-trial
  printf '{"name":"reserve-worker-trial","type":"module","private":true}\n' > package.json
  npm install --ignore-scripts --no-audit --no-fund --save-exact effect@4.2.1
  ln -s ../../packages/contract contract
  ln -s ../../../packages/node_modules/@akariworks node_modules/@akariworks
  ln -s ../../../packages/node_modules/pg node_modules/pg
  node experiments/effect/workers/run.ts --memory --verify
)
```

Set RESERVE_TEST_PG to an isolated local reserve_contract database on
127.0.0.1. Run these commands from the repository root for each server.
Dispose of the database afterwards.

```sh
node notes/worker-trial/experiments/effect/workers/run.ts --verify
node packages/experiments/worker-shutdown/check.mjs
```
