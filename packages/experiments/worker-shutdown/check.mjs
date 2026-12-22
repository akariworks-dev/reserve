import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createWaitlist, installWaitlist } from '@akariworks/reserve-waitlist'
import { verifyWaitlistShutdown } from '../../contract/waitlist-shutdown.ts'
import { clock, stage, visits } from '../../contract/fixtures.ts'

// The isolated runner uses the original three schedulers from the audit branch.
const runner = new URL('../../../notes/worker-trial/experiments/effect/workers/', import.meta.url)
const { batch } = await import(new URL('batch.ts', runner))
const { native } = await import(new URL('native.ts', runner))
const { effect } = await import(new URL('effect.ts', runner))
const { owned } = await import(new URL('owned.ts', runner))
const connectionString = process.env.RESERVE_TEST_PG
const url = new URL(connectionString)
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.pathname, '/reserve_contract')
assert.equal(url.search, '')
assert.ok(['postgres:', 'postgresql:'].includes(url.protocol))

for (const [name, run] of [
  ['promise', batch.bind(null, native)],
  ['effect', batch.bind(null, effect)],
  ['owned', owned],
]) {
  const pool = new Pool({ connectionString, max: 2, statement_timeout: 5000 })
  try {
    await installWaitlist(pool)
    await verifyWaitlistShutdown(options => {
      const worker = createWaitlist({ ...options, pool })
      return {
        ...worker,
        drain: async ({ signal, ...args } = {}) => {
          const [report] = await run([stop => worker.drain({ ...args, signal: stop })], 1, signal)
          return report
        },
      }
    })
    await disconnect(pool, run)
    console.log(name, 'verified shutdown, HTTP 204, retry budget and lost acknowledgment')
  } finally {
    await pool.end()
  }
}

async function disconnect(pool, run) {
  let now = clock()
  const keys = []
  const failure = Error('connection lost before acknowledgment commit')
  const worker = createWaitlist({
    pool, scope: randomUUID(), reserve: { clock: () => now },
    webhook: {
      endpoint: 'https://receiver.test/events', secret: 'example-signing-key',
      async fetch(_, { headers }) {
        keys.push(new Headers(headers).get('idempotency-key'))
        if (keys.length === 1) {
          // Simulate a driver disconnect after UPDATE. The checkout must discard
          // this client and the server rolls back its open transaction.
          pool.once('acquire', client => {
            const query = client.query.bind(client)
            client.query = async (sql, ...args) => {
              const result = await query(sql, ...args)
              if (sql.includes('UPDATE reserve_waitlist.outbox SET token=NULL')) client.emit('error', failure)
              return result
            }
          })
        }
        return new Response(null, { status: 204 })
      },
    },
  })
  const owner = worker.forOwner('customer')
  const { entryId, revision } = await owner.join({ key: 'join', plan: visits([stage]) })
  await owner.leave({ entryId, revision, key: 'leave' })
  let queued = false
  await assert.rejects(run([
    signal => worker.drain({ signal }),
    async () => { queued = true },
  ], 1), e => e === failure)
  assert.equal(queued, false)
  now += 89_999
  assert.equal((await worker.drain()).delivered, 0)
  now++
  assert.equal((await worker.drain()).delivered, 2)
  assert.equal(keys.length, 3)
  assert.ok(keys[0])
  assert.equal(keys[0], keys[1])
  assert.notEqual(keys[0], keys[2])
}
