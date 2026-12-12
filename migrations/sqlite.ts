import { type MigrateUpArgs, sql } from '@payloadcms/db-sqlite'

/** SQLite lacks ADD COLUMN IF NOT EXISTS. Check inside the host migration transaction. */
export async function up({ db }: MigrateUpArgs) {
  const columns = await db.all<{ name: string }>(sql`PRAGMA table_info("services")`)
  if (!columns.some(({ name }) => name === 'booking_lock')) {
    await db.run(sql`ALTER TABLE "services" ADD COLUMN "booking_lock" text`)
  }
  await db.run(
    sql`CREATE INDEX IF NOT EXISTS "reservations_resource_idx" ON "reservations" ("resource_id")`,
  )
  await db.run(
    sql`CREATE INDEX IF NOT EXISTS "reservations_start_time_idx" ON "reservations" ("start_time")`,
  )
  await db.run(
    sql`CREATE INDEX IF NOT EXISTS "reservations_end_time_idx" ON "reservations" ("end_time")`,
  )
  await db.run(
    sql`CREATE INDEX IF NOT EXISTS "reservations_items_resource_idx" ON "reservations_items" ("resource_id")`,
  )
}

// Retain the additive changes on downgrade, including any pre-existing indexes.
export function down() {
  return Promise.resolve()
}
