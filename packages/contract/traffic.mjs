import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { clock, stage, visits } from './fixtures.ts'
import { localDatabase, send, warmPool } from './pg-benchmark.mjs'
import { admission, counters, pilotCases } from './traffic-pilot.mjs'

const scope = 'load'
const day = 86400000
const iso = ms => new Date(ms).toISOString()
export const mix = { search: 55, check: 15, book: 10, hold: 8, confirm: 5, reschedule: 4, cancel: 3 }

// Each block consumes twelve distinct receipts from the previous wave.
// Ten new bookings and two confirmations supply the next wave.
export function jobs(blocks) {
  const block = Object.entries(mix).flatMap(([op, count]) =>
    Array.from({ length: count }, (_, index) => ({ op, index })))
  return Array.from({ length: blocks * 100 }, (_, i) =>
    ({ ...block[i * 37 % 100], block: Math.floor(i / 100) }))
}

async function worker(pool, { offset, id, processes, clients, limit, cap }) {
  await warmPool(pool, limit)
  let connects = 0
  pool.on('connect', () => connects++)
  let metrics
  const storage = createPostgresStorage(pool, { scope, locking: 'resource-time',
    combineReads: false, combineWrites: true, prepared: false,
    onCheckout({ waitMs, heldMs, commitMs }) {
      metrics.wait.push(waitMs)
      metrics.held.push(heldMs)
      metrics.commit.push(commitMs)
    } })
  const api = createReserve({ storage: () => storage, clock, settings: { slotStepMinutes: 60 } })
    .forRequest({ scope, principal: 'customer-' + id, timezone: 'UTC' })
  const blocks = 16 / processes
  const queue = jobs(blocks)
  const concurrency = Math.floor(clients / processes) + Number(id < clients % processes)
  const admit = cap ? admission(cap / processes) : null
  const prefix = randomUUID()
  let previous, wave = 0
  return async () => {
    metrics = { wait: [], held: [], commit: [], admission: [], writes: [], reads: [] }
    const next = Array.from({ length: blocks }, () => [])
    const date = Date.parse(stage.startTime) + (offset + wave) * day
    const range = { from: iso(date).slice(0, 10), to: iso(date + day).slice(0, 10) }
    const startTime = iso(date)
    const resource = (block, i) => 'staff' + ((wave * 289 + (block * processes + id) * 18 + i) % 1000)
    const create = (op, key, block, i) => {
      const plan = visits([{ service: 'other', resource: resource(block, i), startTime }])
      return op === 'hold' ? api.holds.create({ key, plan }) : api.bookings.create({ key, plan })
    }
    if (!previous) {
      previous = await Promise.all(next.map((_, b) => Promise.all(Array.from({ length: 12 },
        (_, i) => create('book', prefix + '-seed-' + b + '-' + i, b, i)))))
      wave++
      return
    }
    async function execute({ op, block, index }) {
      const key = [prefix, wave, block, op, index].join('-')
      const staff = resource(block, index % 18)
      if (op === 'search') {
        const rows = await api.availability.search({ range, serviceId: 'other',
          resources: { allOf: [staff] }, projection: 'summary' })
        assert.equal(rows.length, 1)
        assert([7, 8].includes(rows[0].slotCount))
      } else if (op === 'check') {
        const result = await api.availability.check({ serviceId: 'other', resourceIds: [staff], startTime })
        assert.equal(typeof result.available, 'boolean')
      } else if (op === 'book' || op === 'hold') {
        const receipt = await create(op, key, block, index + (op === 'hold' ? 10 : 0))
        assert(receipt.id)
        if (op === 'book') next[block][index] = receipt
      } else {
        const pos = { confirm: 0, reschedule: 5, cancel: 9 }[op] + index
        const { id, revision } = previous[block][pos]
        const input = { key, id, revision }
        if (op === 'reschedule') input.startTime = iso(date - day + 3600000)
        const receipt = await api.bookings[op](input)
        assert.equal(receipt.id, id)
        assert.equal(receipt.revision, revision + 1)
        if (op === 'confirm' && index < 2) next[block][10 + index] = receipt
      }
    }
    const pending = queue.values()
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (const job of pending) {
        const start = performance.now()
        if (admit) {
          await admit(() => {
            metrics.admission.push(performance.now() - start)
            return execute(job)
          })
        } else {
          metrics.admission.push(0)
          await execute(job)
        }
        const duration = performance.now() - start
        const category = job.op === 'search' || job.op === 'check' ? 'reads' : 'writes'
        metrics[category].push(duration)
        metrics[job.op] ??= []
        metrics[job.op].push(duration)
      }
    }))
    assert.equal(connects, 0)
    assert.equal(metrics.wait.length, blocks * 30)
    previous = next
    wave++
    return metrics
  }
}

if (import.meta.main && process.send) {
  let pool, run
  process.on('message', async config => {
    try {
      if (!run) {
        pool = new Pool({ connectionString: localDatabase(), max: config.limit,
          idleTimeoutMillis: 0, connectionTimeoutMillis: 60000 })
        run = await worker(pool, config)
        await run()
      }
      process.send({ results: await run() })
    } catch (error) {
      process.send({ error: error.stack ?? String(error) })
    }
  })
}

export function stats(samples) {
  assert(samples.length && samples.every(Number.isFinite))
  samples.sort((a, b) => a - b)
  const percent = p => +samples[Math.ceil(samples.length * p / 100) - 1].toFixed(3)
  return { n: samples.length, p50: percent(50), p95: percent(95), p99: percent(99), max: percent(100) }
}

async function scenario(offset, clients, processes, connections, seconds, cap = 0, observer) {
  const children = []
  try {
    for (let id = 0; id < processes; id++) children.push(fork(new URL(import.meta.url), [], { execArgv: [] }))
    await Promise.all(children.map((child, id) => send(child,
      { offset, id, processes, clients, cap, limit: connections / processes })))
    let before = observer && await counters(observer)
    let wave = 0, elapsed = 0
    do {
      const start = performance.now()
      const results = await Promise.all(children.map(child => send(child, {})))
      const ms = performance.now() - start
      elapsed += ms
      const samples = Object.fromEntries(Object.keys(results[0]).map(k => [k, results.flatMap(r => r[k])]))
      samples.all = Object.keys(mix).flatMap(k => samples[k])
      assert.equal(samples.all.length, 1600)
      const latency = Object.fromEntries(Object.entries(samples).map(([k, values]) => [k, stats(values)]))
      const after = observer && await counters(observer)
      console.log(JSON.stringify({ offset, clients, processes, connections, seconds, cap, wave: ++wave, ms,
        before, after,
        ops: Math.round(1600000 / ms), latency }))
      before = after
    } while (seconds ? elapsed < seconds * 1000 : wave < 3)
    return offset + wave + 2
  } finally {
    for (const child of children) child.kill()
  }
}

if (import.meta.main && !process.send) {
  const [mode, base] = process.argv.slice(2)
  assert(Number.isSafeInteger(+base) && +base >= 0)
  if (mode === 'soak') await scenario(+base, 100, 4, 32, 900)
  else if (mode === 'pilot') {
    const observer = new Pool({ connectionString: localDatabase(), max: 1 })
    try {
      let offset = +base
      for (const { clients, processes, seconds, cap } of pilotCases())
        offset = await scenario(offset, clients, processes, 32, seconds, cap, observer)
    } finally {
      await observer.end()
    }
  } else {
    assert.equal(mode, 'matrix')
    const cases = [[100,4,32], [250,4,32], [500,4,32], [1000,4,32],
      [100,1,32], [100,2,32], [100,8,32], [100,4,16], [100,4,64]]
    for (const [i, args] of cases.entries()) await scenario(+base + i * 5, ...args, 0)
  }
}
