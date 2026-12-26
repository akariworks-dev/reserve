import { readFileSync } from 'node:fs'
import { Pool, Client } from 'pg'
import mysql from 'mysql2/promise'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { installMysql, mysqlStorage } from './mysql.mjs'

// Dedicated benchmark pools with fixed local targets. No application credentials.
const target = { host: '127.0.0.1', database: 'reserve_contract', password: 'local' }
export function myPool() {
  return mysql.createPool({
    ...target,
    user: 'reserve',
    port: 23306,
    serverPublicKey: readFileSync(process.env.MYSQL_PUBLIC_KEY || 'mysql-public.pem', 'utf8'),
    connectionLimit: 12,
    charset: 'utf8mb4',
  })
}

// Only parameterized Reserve statements. Never name arbitrary host SQL or DDL.
const names = new Map()
class Prepared extends Client {
  query(text, values, callback) {
    if (
      typeof text === 'string' &&
      Array.isArray(values) &&
      values.length &&
      text.includes('reserve_core.')
    ) {
      if (!names.has(text)) names.set(text, 'reserve_' + names.size)
      return super.query({ name: names.get(text), text, values }, callback)
    }
    return super.query(text, values, callback)
  }
}
export function pgPool(prepared = false) {
  return new Pool({
    ...target,
    user: 'postgres',
    port: 25432,
    max: 12,
    Client: prepared ? Prepared : Client,
  })
}
export async function connect() {
  const pg = pgPool(),
    prepared = pgPool(true),
    my = myPool()
  try {
    await installPostgres(pg)
    await installMysql(my)
    const info = {
      node: process.version,
      pg: (
        await pg.query(
          "SELECT version(),current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync",
        )
      ).rows[0],
      mysql: (
        await my.query(
          'SELECT version() AS version, @@innodb_flush_log_at_trx_commit AS flush_log, @@sync_binlog AS sync_binlog, @@log_bin AS binlog',
        )
      )[0][0],
    }
    return {
      info,
      close,
      pg,
      my,
      prepared,
      stores: {
        pg: (scope) => createPostgresStorage(pg, { scope }),
        prepared: (scope) => createPostgresStorage(prepared, { scope }),
        days: (scope) => createPostgresStorage(pg, { scope, locking: 'resource-day' }),
        combined: (scope) => createPostgresStorage(prepared, { scope, locking: 'resource-day' }),
        mysql: (scope) => mysqlStorage(my, scope),
        mysqlDays: (scope) => mysqlStorage(my, scope, true),
      },
    }
  } catch (error) {
    await close()
    throw error
  }
  async function close() {
    await Promise.all([pg.end(), prepared.end(), my.end()])
  }
}
