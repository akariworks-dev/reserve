// Test-process-only preload. Keep production adapters and host queries unchanged on disk.
import assert from 'node:assert/strict'
import { Client } from 'pg'
import { bounded } from './bounded.mjs'
assert.equal(
  process.env.RESERVE_TEST_PG,
  'postgres://postgres:local@127.0.0.1:25432/reserve_contract',
)
const query = Client.prototype.query
const names = new Map()
Client.prototype.query = function (sql, args, cb) {
  if (
    typeof sql === 'string' &&
    Array.isArray(args) &&
    args.length &&
    sql.includes('reserve_core.')
  ) {
    const text = bounded(sql)
    if (!names.has(text)) names.set(text, 'trial_' + names.size)
    return query.call(this, { name: names.get(text), text, values: args }, cb)
  }
  return query.call(this, sql, args, cb)
}
