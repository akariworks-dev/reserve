import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'

export const now = () => Number(process.hrtime.bigint()) / 1e6
export const trace = new AsyncLocalStorage()

function phase(sql, values) {
  if (/pg_advisory_xact_lock/i.test(sql))
    return String(values?.[0]).endsWith(',"waitlist","journal"]') ? 'journal' : 'key'
  if (/\bfor update\b/i.test(sql)) return 'resource'
  if (/\bfor share\b/i.test(sql)) return 'service'
  const verb = sql.trimStart().split(/\s+/, 1)[0].toLowerCase()
  if (['begin', 'commit', 'rollback'].includes(verb)) return verb
  return /^(insert|update|delete)/i.test(sql) ? 'write' : 'read'
}

// Only benchmark workers use this instrumentation. Every operation must acquire
// exactly one client. Queries carry a synthetic ID, never a business identifier.
export function instrument(pool) {
  const leases = new WeakMap()
  const released = new WeakMap()
  pool.on('release', (_, client) => {
    const row = leases.get(client)
    if (!row) return
    const ended = now()
    released.set(client, ended)
    row.lease = ended - row.acquired
    leases.delete(client)
  })
  const wrapped = new WeakSet()
  function wrap(client) {
    if (wrapped.has(client)) return
    wrapped.add(client)
    const query = client.query
    client.query = function (...args) {
      const row = leases.get(client)
      if (!row) return query.apply(this, args)
      const config = args[0]
      const text = typeof config === 'string' ? config : config.text
      assert(!config.name, 'Do not tag a cached prepared statement')
      const stage = phase(text, Array.isArray(args[1]) ? args[1] : config.values)
      const tagged = '/*pilot:' + row.id + ':' + stage + '*/ ' + text
      args[0] = typeof config === 'string' ? tagged : { ...config, text: tagged }
      const mark = now()
      function record() {
        const finish = now()
        const duration = finish - mark
        row.sql++
        row.calls[stage] = (row.calls[stage] ?? 0) + 1
        row.ms[stage] = (row.ms[stage] ?? 0) + duration
        row.spans.push([mark, finish])
      }
      const last = args.length - 1
      const callback = args[last]
      if (typeof callback === 'function') {
        args[last] = function (...result) {
          record()
          return callback.apply(this, result)
        }
        return query.apply(this, args)
      }
      return query.apply(this, args).finally(record)
    }
  }
  const connect = pool.connect.bind(pool)
  pool.connect = function (callback) {
    const row = trace.getStore()
    if (!row) return connect(callback)
    const mark = now()
    // pg-pool grants an idle session on the next tick. Earlier callers may
    // have reserved all idle sessions without changing idleCount yet.
    row.saturated = pool.waitingCount >= pool.idleCount && pool.totalCount === pool.options.max
    function checkout(client) {
      assert(!leases.has(client) && row.pool === undefined)
      row.acquired = now()
      wrap(client)
      row.pool = row.acquired - mark
      row.untilRelease = Math.max(0, (released.get(client) ?? mark) - mark)
      row.dispatch = row.pool - row.untilRelease
      row.pid = client.processID
      leases.set(client, row)
      return client
    }
    return callback
      ? connect((err, client, release) => {
          if (!err) checkout(client)
          callback(err, client, release)
        })
      : connect().then(checkout)
  }
}

export async function measure(row, work, started, arrival) {
  const admitted = now()
  Object.assign(row, { sql: 0, calls: {}, ms: {}, spans: [], reads: 0, blocks: 0 })
  const result = await trace.run(row, work)
  const finish = now()
  row.elapsed = finish - started
  row.queue = admitted - arrival
  row.total = finish - arrival
  row.active = finish - admitted
  assert(row.lease >= 0 && row.pool >= 0 && Number.isInteger(row.pid))
  assert.equal(row.calls.begin, 1)
  assert.equal((row.calls.commit ?? 0) + (row.calls.rollback ?? 0), 1)
  // Multiple query promises on one connection may overlap. Only count the
  // union of spans as SQL time. The residual includes JS and scheduling.
  let edge = admitted
  row.covered = 0
  for (const [low, high] of row.spans.sort((a, b) => a[0] - b[0])) {
    row.covered += Math.max(0, high - Math.max(edge, low))
    edge = Math.max(edge, high)
  }
  row.outside = row.active - row.pool - row.covered
  assert(row.outside >= -0.01)
  delete row.acquired
  delete row.spans
  return result
}
