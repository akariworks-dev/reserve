import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { catalog, connectionString, context, visit } from './visit.ts'

const pool = new Pool({ connectionString })
try {
  await installPostgres(pool)
  const reserve = createReserve({ storage: scope => createPostgresStorage(pool, { scope, locking: 'resource-day' }) })
  await reserve.forAdmin({ scope: context.scope, grants: { manageCatalog: true } }).catalog.apply(catalog)
  console.log(await visit(reserve.forRequest(context)))
} finally {
  await pool.end()
}
