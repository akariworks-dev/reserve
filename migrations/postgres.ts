import { type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/** Default Payload table names. Keep the host's schema and migration transaction. */
export async function up({ db, payload }: MigrateUpArgs) {
  const schema = sql.identifier(payload.db.schemaName || 'public')
  await db.execute(
    sql`ALTER TABLE ${schema}."services" ADD COLUMN IF NOT EXISTS "booking_lock" varchar`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "reservations_resource_idx" ON ${schema}."reservations" ("resource_id")`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "reservations_start_time_idx" ON ${schema}."reservations" ("start_time")`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "reservations_end_time_idx" ON ${schema}."reservations" ("end_time")`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "reservations_items_resource_idx" ON ${schema}."reservations_items" ("resource_id")`,
  )
}

// Older writers can use the expanded schema. The resource indexes may predate this migration.
export function down() {
  return Promise.resolve()
}
