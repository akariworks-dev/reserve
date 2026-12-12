import type { MigrateUpArgs } from '@payloadcms/db-mongodb'

/** Existing collections need index creation outside a multi-document transaction.
 * A retry reuses equivalent indexes. The first lock write sets services.bookingLock. */
export async function up({ payload }: MigrateUpArgs) {
  const { collection } = payload.db.collections.reservations
  await collection.createIndexes([
    { key: { resource: 1 } },
    { key: { startTime: 1 } },
    { key: { endTime: 1 } },
    { key: { 'items.resource': 1 } },
  ])
}

// Existing indexes may be owned by the host. Do not remove them or document fields.
export function down() {
  return Promise.resolve()
}
