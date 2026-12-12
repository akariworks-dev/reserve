# Effect delivery pilot

This project implements the public `DeliveryRunner` contract for [reservation events](../../docs/reliability.md). It targets Node 22.19+ and TypeScript 5.9 with Effect 4.2.1. The published plugin and the Fetch adapter keep their original runtime requirements.

From the repository root with the usual development dependencies installed, run the following commands.

```sh
pnpm --dir examples/effect-worker install --frozen-lockfile --ignore-scripts
pnpm --dir examples/effect-worker test
pnpm --dir examples/effect-worker measure
RESERVE_EFFECT_PILOT=1 SQLITE=1 pnpm test:int run dev/reliability.int.spec.ts
```

The first tests compare both runners on successful delivery, permanent rejection, transient failure, timeout, cancellation in flight and cancellation before starting. The SQLite run injects the compiled Effect runner into the persistent worker and exercises claims, retries, recovery, ordering and terminal failures.

To use the runner in a host worker, copy `runner.mts`, change its type-only import to `@wojtowicz-artur/reservation-engine`, and install the pinned Effect version in that project. Pass the compiled runner alongside the delivery function.

```ts
import type { Payload } from 'payload'
import { dispatchReservationEvents, type DispatchOptions } from '@wojtowicz-artur/reservation-engine'
import { deliverWithEffect } from './runner.mjs'

export function runBatch(payload: Payload, deliver: DispatchOptions['deliver'], signal: AbortSignal) {
  return dispatchReservationEvents(payload, { deliver, runner: deliverWithEffect, signal })
}
```

The worker persists attempts and schedules retries. Adding an in-memory retry loop would hide attempts and could exceed the lease. The runner handles one cancellable attempt. An interruption reschedules the event. An unexpected defect leaves the lease recoverable.

## Decision

Keep Promise as the default. Both runners passed the same functional checks. The isolated minified Node 22 bundles measured 536 bytes for Promise and 41,237 bytes for Effect with esbuild 0.28.1. With gzip they measured 317 and 14,303 bytes. These figures apply only to the standalone runner entry points. The packed consumer check excludes this example and verifies that the plugin has no Effect dependency.

The measurement script also reports the median cost of five batches of 2,000 no-op calls after warmup. Timing varied across runs on the shared machine. These measurements do not establish end-to-end throughput. Hosts already using Effect can choose its cancellation and timeout behavior without changing the domain, database or browser client.
