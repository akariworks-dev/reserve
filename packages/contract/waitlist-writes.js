// Alternate full waitlist commands on one connection in a disposable database.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client, Pool } from 'pg'
import { createAdmin } from '@akariworks/reserve/admin'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { catalog, clock, stage, visits } from './fixtures.ts'

const url = new URL(process.env.RESERVE_TEST_PG)
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.pathname, '/reserve_contract')
assert.equal(url.search, '')
let calls = 0
class CountingClient extends Client {
  query(...args) {
    calls++
    return super.query(...args)
  }
}
const pool = new Pool({ connectionString: url.href, max: 1, Client: CountingClient })
const variants = [['current', createWaitlist]]
if (process.argv[2]) variants.unshift(['baseline', (await import(process.argv[2])).createWaitlist])
const plan = visits([stage])
const rounds = 80
const samples = new Map()
try {
  await installPostgres(pool)
  await installWaitlist(pool)
  console.log(process.version, (await pool.query('SHOW server_version')).rows[0].server_version)
  for (let i = -8; i < rounds; i++) {
    for (const [name, create] of variants) {
      const scope = randomUUID()
      await createAdmin(createPostgresStorage(pool, { scope })).catalog.apply(catalog())
      const queue = create({ pool, scope, reserve: { clock } })
      const owner = queue.forOwner('customer')
      async function measure(action, run) {
        const before = calls
        const start = performance.now()
        const result = await run()
        const label = name + ',' + action
        if (!samples.has(label)) samples.set(label, [])
        if (i >= 0) samples.get(label).push({ calls: calls - before, ms: performance.now() - start })
        assert.deepEqual(await run(), result)
        return result
      }
      const entry = await measure('join', () => owner.join({ key: 'join', plan }))
      const offer = await measure('match', () => queue.match({ key: 'match', plan }))
      assert.equal(offer.entryId, entry.entryId)
      const accepted = await measure('accept', () => owner.accept({
        key: 'accept', entryId: entry.entryId, revision: offer.revision,
      }))
      const { rows } = await pool.query(`SELECT entry_id, revision, status, expires_at
        FROM reserve_waitlist.outbox WHERE scope=$1 ORDER BY revision`, [scope])
      assert.deepEqual(rows, [entry, offer, accepted].map(state => ({
        entry_id: entry.entryId, revision: state.revision, status: state.status,
        expires_at: state.expiresAt == null ? null : String(state.expiresAt),
      })))
    }
    variants.reverse()
  }
  console.log('variant,action,calls,p50_ms,p95_ms')
  for (const [label, rows] of samples) {
    assert.equal(new Set(rows.map(r => r.calls)).size, 1)
    rows.sort((a, b) => a.ms - b.ms)
    const q = p => rows[Math.ceil(p * rounds) - 1].ms.toFixed(2)
    console.log([label, rows[0].calls, q(.5), q(.95)].join(','))
  }
} finally {
  await pool.end()
}
