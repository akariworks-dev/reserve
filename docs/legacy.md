# Legacy migration

The [archived plugin and manual](https://github.com/akariworks-dev/reserve/tree/legacy/payload3-v5) remain available for existing installations. The new adapter has a different schema and protocol.

1. Back up the source database and rehearse a restore. Create a separate destination. Map tenant IDs, authenticated owners, resource IDs, services and schedule exceptions. Preserve resource and service IDs in the export or map them consistently before conversion.
2. Drain holds and stop old writers for the final export. Export depth-zero reservations per tenant. Resolve custom statuses manually. Include all previously occupied resources, including pools.
3. Build an audited map keyed by string reservation ID. Each value contains a verified actor and lines in item order with service, resource, ISO startTime and endTime, guestCount, units and blockedStart and blockedEnd in epoch milliseconds. Recover original buffers from historical data. Stop on missing evidence.
4. Use the [conversion helper](../packages/examples/payload3-import.js) from this checkout. Preview batches of up to 500 against the provisioned catalog.

```js
import { importClaims } from '@akariworks/reserve'
import { payload3Claims } from './packages/examples/payload3-import.js'

const claims = payload3Claims(rows, snapshots)
const batch = { claims, pendingUntil: 'start', dryRun: true }
console.log(await importClaims(storage, batch))
```

5. Compare occupied intervals and counts by resource. Review the [apply and replay procedure](../packages/integration.md#import-historical-claims). Switch reads and writes together. Keep the backup and reconcile new writes before a rollback.

The helper excludes customer contact data, notes and tokens. Migrate those separately if needed. It does not infer owners, import active holds or translate custom workflows.
