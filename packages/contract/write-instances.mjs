import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { localDatabase, send, warmPool } from './pg-benchmark.mjs'
import assert from 'node:assert/strict'
import { Pool } from 'pg'
import { checkStored, extendedScenarios, installServices, prepareRequests, scenarios } from './same-day.mjs'

const modes = [
  ['resource-time'],
  Array(4).fill('resource'),
  ['resource', 'resource-time', 'resource', 'resource-time'],
  Array(4).fill('resource-time'),
]

// Rotate repeated rounds so all contenders for a slot do not land on the
// same process when the number of slots is a multiple of the pool count.
export function partition({ clients, slots }, count) {
  const groups = Array.from({ length: count }, () => [])
  for (let i = 0; i < clients; i++) {
    const shift = slots === 1 ? 0 : Math.floor(i / slots)
    groups[(i + shift) % count].push(i)
  }
  return groups
}

if (import.meta.main && process.send) {
  let pool, config, requests, indices, connects
  process.on('message', async message => {
    try {
      switch (message.op) {
        case 'open': {
          config = message.config
          pool = new Pool({ connectionString: localDatabase(), max: config.limit,
            idleTimeoutMillis: 0, connectionTimeoutMillis: 30000 })
          await warmPool(pool, config.limit)
          connects = 0
          pool.on('connect', () => connects++)
          break
        }
        case 'prepare': {
          const { scope, scenario, day, service, key } = message
          indices = message.indices
          requests = prepareRequests(pool, scope, config, scenario, day, service, key, indices)
          break
        }
        case 'go': {
          const results = await Promise.all(requests.map(async (call, i) => ({
            index: indices[i], ...await call(message.replay),
          })))
          assert.equal(connects, 0, 'Connection churn during a wave')
          return process.send({ results })
        }
        case 'close':
          await pool.end()
          break
        default: throw Error('Unknown worker operation')
      }
      process.send({ ok: true })
    } catch (error) {
      process.send({ error: error.stack ?? String(error) })
    }
  })
}

export async function compareInstances(db, scope, first, repeats, blocks) {
  const service = await installServices(db, scope, true)
  const workers = []
  let day = first
  try {
    for (let i = 0; i < 4; i++) workers.push(fork(new URL(import.meta.url), [], { execArgv: [] }))
    for (let pass = 1; pass <= repeats; pass++) {
      // Balanced four-pass order, with fresh pools before every variant.
      for (const pos of [0, 1, 3, 2]) {
        const locks = modes[(pos + pass - 1) % modes.length]
        const instances = locks.length
        const active = workers.slice(0, instances)
        const each = fn => Promise.all(active.map((child, i) => send(child, fn(i))))
        await each(i => ({ op: 'open', config: { limit: 32 / instances, locking: locks[i], combineReads: false } }))
        const waves = Array.from({ length: blocks }, (_, i) =>
          (pass + i) % 2 ? extendedScenarios : extendedScenarios.toReversed()).flat()
        for (const [j, scenario] of [scenarios[0], ...waves].entries()) {
          const groups = partition(scenario, instances)
          const key = randomUUID()
          const prepare = { op: 'prepare', scope, scenario, day, service, key }
          await each(i => ({ ...prepare, indices: groups[i] }))
          const start = performance.now()
          const replies = await each(() => ({ op: 'go' }))
          const elapsed = performance.now() - start
          const attempts = replies.flatMap((rows, worker) => rows.map(row => ({ worker, ...row })))
          await checkStored(db, scope, scenario, day, attempts)
          // Retry one successful key on another instance after the timer.
          const winner = attempts.find(a => a.id)
          const target = active[(winner.worker + 1) % instances]
          await send(target, { ...prepare, indices: [winner.index] })
          const [retry] = await send(target, { op: 'go', replay: true })
          assert.equal(retry.id, winner.id)
          if (j) console.log(JSON.stringify({ pass, block: Math.ceil(j / extendedScenarios.length),
            instances, limit: 32, locking: new Set(locks).size === 1 ? locks[0] : 'mixed',
            combineReads: false, ...scenario, day: new Date(day).toISOString(), elapsed, attempts },
          (_, v) => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v))
          day += 86400000
        }
        await each(() => ({ op: 'close' }))
      }
    }
  } finally {
    for (const worker of workers) worker.kill()
  }
}
