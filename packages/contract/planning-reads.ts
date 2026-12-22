// Isolated, serial benchmark. Keep instrumentation outside the shipped adapters.
import assert from 'node:assert/strict'
import type { Socket } from 'node:net'
import { types, type Pool, type QueryArrayConfig } from 'pg'
import type { Payload } from 'payload'
import type { Storage } from '@akariworks/reserve/storage'

const samples = 40
const warmups = 4
function summary(values: number[]) {
  assert.equal(values.length, samples)
  values.sort((a, b) => a - b)
  const q = (p: number) => +values[Math.ceil(p * samples) - 1].toFixed(3)
  return { p50: q(.5), p95: q(.95) }
}

// Each boundary must enclose exactly one call to the next layer.
function timed<T extends Function>(fn: T, record: (ms: number, args: unknown[]) => void) {
  return new Proxy(fn, {
    async apply(target, receiver, args) {
      const start = performance.now()
      const result = await Reflect.apply(target, receiver, args)
      record(performance.now() - start, args)
      return result
    },
  })
}

export async function profileReads(
  payload: Payload, read: () => ReturnType<Storage['busy']>, layout: string, count: number,
) {
  const db = payload.db
  const pool = (db as typeof db & { pool: Pool }).pool
  const localFind = payload.find, dbFind = db.find, query = pool.query
  const total = [], driver = [], database = [], local = [], mapping = []
  const calls: { layer: string; ms: number }[] = []
  let statement: QueryArrayConfig | undefined
  const expected = await read()
  assert.equal(expected.length, count)
  try {
    payload.find = timed(localFind, ms => calls.push({ layer: 'local', ms }))
    db.find = timed(dbFind, ms => calls.push({ layer: 'db', ms }))
    pool.query = timed(query, (ms, [config, values]) => {
      calls.push({ layer: 'pg', ms })
      const sql = config as QueryArrayConfig
      assert.equal(sql.rowMode, 'array')
      assert.match(sql.text, /^\s*select\b/i)
      assert(Array.isArray(values))
      // pg can attach a completion callback to the original config.
      statement = { text: sql.text, rowMode: sql.rowMode, types: sql.types, values }
    })
    for (let i = -warmups; i < samples; i++) {
      calls.length = 0
      const start = performance.now()
      const result = await read()
      const ms = performance.now() - start
      assert.deepEqual(calls.map(c => c.layer), ['pg', 'db', 'local'])
      assert.deepEqual(result, expected)
      if (i < 0) continue
      const [pg, dbCall, api] = calls
      total.push(ms)
      driver.push(pg.ms)
      database.push(dbCall.ms - pg.ms)
      local.push(api.ms - dbCall.ms)
      mapping.push(ms - api.ms)
    }
  } finally {
    payload.find = localFind
    db.find = dbFind
    pool.query = query
  }
  assert(statement)
  const replay = await profileSQL(pool, statement, count)
  console.log('RESERVE_READS', JSON.stringify({
    layout, count, samples, busyMs: summary(total), poolMs: summary(driver),
    databaseOutsidePoolMs: summary(database), localOutsideDatabaseMs: summary(local),
    reserveOutsideLocalMs: summary(mapping), ...replay,
  }))
}

// Replay the captured read separately. EXPLAIN never sends result rows.
// Text mode still includes protocol parsing, UTF-8 conversion and row creation.
async function profileSQL(pool: Pool, sql: QueryArrayConfig, count: number) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN READ ONLY')
    const version = +(await client.query('SHOW server_version_num')).rows[0].server_version_num
    const explain = async (option = '') => {
      const prefix = 'EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON' + option + ') '
      const { rows } = await client.query<{ 'QUERY PLAN': {
        Plan: { 'Actual Rows': number }; 'Planning Time': number; 'Execution Time': number
      }[] }>(prefix + sql.text, sql.values)
      const [plan] = rows[0]['QUERY PLAN']
      assert.equal(plan.Plan['Actual Rows'], count)
      return plan
    }
    const raw = { ...sql, types: { getTypeParser: () => (value: string) => value } } as QueryArrayConfig
    const reference = await client.query(sql)
    assert.equal(reference.rows.length, count)
    const parsers = reference.fields.map(f => (sql.types ?? types).getTypeParser(f.dataTypeID, 'text'))
    const planning = [], execution = [], serialized = [], text = [], decode = []
    const connection: unknown = Reflect.get(client, 'connection')
    const socket = (connection as { stream: Socket }).stream
    const firstChunk = [], receive = []
    let bytes = 0, wireBytes = 0
    for (let i = -warmups; i < samples; i++) {
      const plan = await explain()
      if (version >= 170000) {
        const output = await explain(', SERIALIZE TEXT')
        if (i >= 0) serialized.push(output['Execution Time'])
      }
      const before = socket.bytesRead
      let first = 0, last = 0
      function arrival() {
        last = performance.now()
        first ||= last
      }
      socket.prependListener('data', arrival)
      const start = performance.now()
      const result = await client.query<(string | null)[]>(raw).finally(() => socket.off('data', arrival))
      const fetched = performance.now()
      assert(first >= start && last <= fetched)
      const received = socket.bytesRead - before
      if (i === 0) wireBytes = received
      if (i > 0) assert.equal(received, wireBytes)
      const parseStart = performance.now()
      const parsed = result.rows.map(row => row.map((field, j) => field === null ? null : parsers[j](field)))
      const done = performance.now()
      assert.deepEqual(parsed, reference.rows)
      if (i === 0) {
        for (const row of result.rows) for (const field of row) if (field !== null) bytes += Buffer.byteLength(field)
      }
      if (i < 0) continue
      planning.push(plan['Planning Time'])
      execution.push(plan['Execution Time'])
      text.push(fetched - start)
      firstChunk.push(first - start)
      receive.push(last - first)
      decode.push(done - parseStart)
    }
    return {
      version, fieldBytes: bytes, wireBytes,
      executeWithOutputMs: serialized.length ? summary(serialized) : null,
      firstChunkMs: summary(firstChunk), receiveSpanMs: summary(receive),
      planMs: summary(planning), executeMs: summary(execution),
      textFetchMs: summary(text), parseFieldsMs: summary(decode),
    }
  } finally {
    try { await client.query('ROLLBACK') } finally { client.release() }
  }
}
