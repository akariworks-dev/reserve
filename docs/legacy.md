# Legacy migration

The [archived plugin and manual](https://github.com/akariworks-dev/reserve/tree/legacy/payload3-v5) remain available for existing installations. The new adapter has a different schema and protocol.

1. Back up the source database and rehearse a restore. Create a separate destination. Map tenant IDs, authenticated owners, resource IDs, services and schedule exceptions. Preserve resource and service IDs in the export or map them consistently before conversion.
2. Drain holds and stop old writers for the final export. Export depth-zero reservations per tenant. Resolve custom statuses manually. Include all previously occupied resources, including pools.
3. Build an audited map keyed by string reservation ID. Each value contains a verified actor and lines in item order with service, resource, ISO startTime and endTime, guestCount, units and blockedStart and blockedEnd in epoch milliseconds. Recover original buffers from historical data. Stop on missing evidence.
4. Run the [conversion helper](../packages/examples/payload3-import.js) from this built checkout. Use the same configured Reserve host as the destination application. Verify migration rights for the destination scope on the server before passing the grant. Keep each tenant's rows and audited map separate. Pass the complete export for one tenant. The helper converts it in memory and rejects duplicate IDs before opening storage. Supply ISO timestamps with an explicit UTC offset or `Z` in both the export and the audit. The host supplies the clock, pending cutoff and effective owner quota.

## Migrate more than 500 reservations

The example assumes a script one directory below `packages/`. Use an independently committing host. Each call processes up to 500 records at a time in source order.

```ts
import { importPayload3Export } from '../examples/payload3-import.js'

async function previewMigration(input: Omit<Parameters<typeof importPayload3Export>[1], 'dryRun'>) {
  return importPayload3Export(reserve, { ...input, dryRun: true })
}
```

1. **Preview.** Supply the verified `scope`, `grants: { importClaims: true }`, `rows` and `snapshots`. The default preview takes no write locks. Check that `planned + unchanged` equals the export size. Two batches can both pass preview even when their combined bookings exceed capacity or the owner quota. No preview writes data for the next batch to see.
2. **Rehearse.** Restore the destination to an isolated database with the same catalog, existing claims and host configuration. Disable external side effects. Run `importPayload3Export(rehearsal, { ...input, dryRun: false })` there and reconcile occupied intervals by resource. This exercises the combined demand. Repeat the rehearsal from a fresh copy if the source changes.
3. **Apply.** With other writers stopped, run `importPayload3Export(reserve, { ...input, dryRun: false })` against the destination. Each batch rechecks quota and capacity under locks and commits independently. The first failure stops the loop. Earlier commits remain in place.
4. **Resume.** After a timeout or lost response, rerun the entire unchanged export in the same order. The importer skips identical revision-one records. Never skip a batch based only on the last response. Stop on `import_mismatch` and reconcile the changed record or revision. For `owner_limit` or `import_conflict`, reconcile the source and destination before retrying. Repeating an unresolved conflict will fail again.
5. **Verify.** Replay before enabling other writers. Expect zero insertions and one unchanged record per input. Review the [import semantics](../packages/integration.md#import-historical-claims). Switch reads and writes together. Keep the backup and reconcile new writes before a rollback.

The helper excludes customer contact data, notes and tokens. Migrate those separately if needed. It does not infer owners, import active holds or translate custom workflows.
