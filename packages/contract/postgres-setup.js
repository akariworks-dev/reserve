import { installPostgres, withPostgresTransaction } from '@akariworks/reserve-postgres'

// Concurrent CREATE SCHEMA IF NOT EXISTS can race on a fresh database.
// Serialize provisioning across test processes, never the tests themselves.
/** @param {import('pg').Pool} pool */
export async function installTestPostgres(pool) {
  await withPostgresTransaction(pool, async ({ client }) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('reserve_contract.setup', 0))")
    await installPostgres(client)
  })
}
