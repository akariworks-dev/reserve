// Run standalone. Promise accounting is separate from the timing loop.
import assert from 'node:assert/strict'
import { createHook } from 'node:async_hooks'
import { createReserve, type ReserveObserver } from '@akariworks/reserve'
import { createReserveMetrics } from '@akariworks/reserve/worker'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './fixtures.ts'

const context = { scope: 'clinic', principal: 'customer' }
const modes = ['off', 'sync', 'metrics'] as const
const batch = 12
type Mode = typeof modes[number]
type Operation = 'search' | 'findPlans' | 'drain'

async function prepare(operation: Operation, mode: Mode) {
  let observations = 0, points = 0, reads = 0, delivered = 0
  const record = () => { points++ }
  const metrics = createReserveMetrics({
    createCounter: () => ({ add: record }),
    createHistogram: () => ({ record }),
  })
  const observe: ReserveObserver | undefined = mode === 'off' ? undefined : event => {
    observations++
    if (mode === 'metrics') metrics(event)
  }
  const seed = catalog()
  const plan = visits([stage])
  const input = {
    range: query.range, limit: 1,
    steps: [{ id: 'one', serviceId: 'visit', resources: query.resources },
      { id: 'two', serviceId: 'other', resources: query.resources, maxGapMinutes: 30 }],
  }
  const store = memoryStorage({ ...seed, onRead: () => { reads++ } })
  const api = createReserve({ storage: () => store, clock, observe }).forRequest(context)
  // One fresh job per drain keeps the copy-on-write store size constant.
  const workers: ReturnType<typeof createReserve>[] = []
  if (operation === 'drain') {
    for (let i = 0; i < batch; i++) {
      const storage = memoryStorage(seed)
      const config = { storage: () => storage, clock }
      await createReserve({ ...config, outbox: ['mail'] }).forRequest(context)
        .bookings.create({ key: 'create', plan })
      workers.push(createReserve({ ...config, observe, plugins: [{
        name: 'probe', consumers: [{ name: 'mail', deliver() { delivered++ } }],
      }] }))
    }
  }
  const search = { ...query, projection: 'first' as const }
  const run = operation === 'search' ? () => api.availability.search(search)
    : operation === 'findPlans' ? () => api.availability.findPlans(input)
    : (i: number) => workers[i].outbox.drainOutbox!({ scope: context.scope })
  return {
    run,
    verify(results: unknown[]) {
      assert.equal(observations, mode === 'off' ? 0 : batch)
      const perCall = { search: 4, findPlans: 5, drain: 2 }[operation]
      assert.equal(points, mode === 'metrics' ? batch * perCall : 0)
      assert.equal(delivered, operation === 'drain' ? batch : 0)
      for (const result of results) {
        if (operation === 'drain') assert.deepEqual(result, { delivered: 1, skipped: 0, failures: [] })
        else assert(Array.isArray(result) && result.length === 1 && result[0].startTime === stage.startTime)
      }
      return reads
    },
  }
}

const samples = []
const operations = ['search', 'findPlans', 'drain'] as const
for (const operation of operations) {
  let reference: unknown
  let expectedReads: number | undefined
  for (let round = -6; round < 30; round++) {
    for (let i = 0; i < modes.length; i++) {
      const mode = modes[(round + 6 + i) % modes.length]
      const { run, verify } = await prepare(operation, mode)
      const results = []
      const start = performance.now()
      for (let j = 0; j < batch; j++) results.push(await run(j))
      const us = (performance.now() - start) * 1000 / batch
      const reads = verify(results)
      expectedReads ??= reads
      assert.equal(reads, expectedReads)
      reference ??= results[0]
      for (const result of results) assert.deepEqual(result, reference)
      if (round >= 0) samples.push({ operation, mode, round, us, reads })
    }
  }
}

// Enabling async hooks can affect later timers. Probe only after all timed work.
console.log('operation,mode,round,us_per_call,promises_per_call,reads_per_call')
for (const operation of operations) {
  for (const mode of modes) {
    const { run, verify } = await prepare(operation, mode)
    const results = []
    let count = 0
    const hook = createHook({ init(_, type) { if (type === 'PROMISE') count++ } })
    hook.enable()
    try {
      for (let j = 0; j < batch; j++) results.push(await run(j))
    } finally {
      hook.disable()
    }
    verify(results)
    for (const row of samples) {
      if (row.operation !== operation || row.mode !== mode) continue
      console.log([operation, mode, row.round, row.us.toFixed(3), count / batch,
        operation === 'drain' ? '' : row.reads / batch].join(','))
    }
  }
}
