# Waitlist prototype for PostgreSQL

This server-side module runs from the Reserve source tree. It is not part of the 1.4.0 npm packages. The [design](../../docs/architecture/waitlist-1.5.md) describes the proposed scope for 1.5.

## Connect a host

Provision the native Reserve schema and catalog first. Run `installWaitlist(pool)` once during setup. Include `reserve_waitlist` in the same backup as `reserve_core` and any series data.

```js
import { createWaitlist, installWaitlist } from './waitlist/index.js'

await installWaitlist(pool)
const worker = createWaitlist({
  pool, scope: 'clinic',
  reserve: { rules: { holdMs: 300000 } },
})
const customer = worker.forOwner(ownerId, priority)
const { entryId } = await customer.join({ plan, key: joinKey })
```

Derive the owner, scope and integer priority on the server. Pass the same Reserve configuration as regular checkout. For per-owner settings supply a synchronous `context(owner)` that returns the current timezone, policies, offering and provider snapshots. Load external data before entering the transaction. Only expose the owner methods through authenticated host routes.

Use a concrete booking plan from the host, including consistent step IDs. The queue key covers the entire normalized plan. Higher priorities go first, then earlier join times, then entry IDs. Different plans competing for shared resources are separate queues. There is no priority guarantee across queues or against ordinary checkout.

## Offer and accept

After capacity changes, call `worker.match({ plan, key })` with the affected plan or run a periodic scan. The host schedules each pass. A pass attempts at most one offer per distinct plan. A later pass may fill additional places. Each offer commits separately.

```js
let after
do {
  const page = await worker.poll({ after, limit: 25 })
  for (const error of page.errors) console.warn(error.queue, error.code)
  after = page.after
} while (after)
```

A missing calendar or policy rejection leaves the first waiting entry in place. Other plans can proceed. Review persistent errors because they can block that queue. A scan expires up to the page limit of overdue offers and waiting entries whose first visit has started. The engine stops counting expired holds even before cleanup.

```js
const entry = await customer.get(entryId)
if (entry.status === 'offered' && Date.now() < entry.expiresAt) {
  // Run only after the owner accepts the displayed offer.
  const result = await customer.accept({ entryId, revision: entry.revision, key: acceptKey })
  console.log(result.booking.id, result.booking.status)
}
```

Persist each command and its key before sending it. Replay that exact command after an uncertain result. A successful replay returns the original receipt even after later changes. An empty or occupied match returns null without recording a command. Use a fresh key for a new attempt. The server checks the expiry at acceptance. A pending booking still follows the host's confirmation flow.

Use `decline` for an offer and `leave` for either a waiting entry or an active offer. Both take the same fields as `accept`. Decline, withdrawal and expiry close the entry. A new request joins at a new position.

Changes append an event to `reserve_waitlist.outbox` in the same transaction. The event ID can serve as a delivery identifier. Webhook delivery, flexible time preferences and waiting for an entire series are outside this prototype. Recheck the latest entry and expiry before notifying an owner.

## Verify

From `packages/`, run `npm run check` and then `node --test contract/waitlist.test.js` with `RESERVE_TEST_PG` pointing to a disposable local PostgreSQL database named `reserve_contract` on `127.0.0.1`.
