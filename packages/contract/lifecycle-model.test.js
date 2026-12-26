import test from 'node:test'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './fixtures.ts'

const hour = 3600000
const start = Date.parse(stage.startTime)
const at = slot => new Date(start + slot * hour).toISOString()
const plan = slot => visits([{ ...stage, startTime: at(slot) }])
const slots = [0, 1, 2, 3]
const runs = Number(process.env.RESERVE_MODEL_RUNS ?? 12)
assert(Number.isSafeInteger(runs) && runs > 0)

test('seeded reservation histories agree with an independent hourly occupancy model', async t => {
  const covered = new Set()
  for (let seed = 1; seed <= runs; seed++) {
    let state = seed, now = clock(), fail = false
    const pick = n => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return Math.floor(state / 2 ** 32 * n)
    }
    const clinics = ['east', 'west'].map(scope => ({
      scope, model: new Map(),
      store: memoryStorage({ ...catalog(), beforeEnqueue() { if (fail) throw Error('injected failure') } }),
    }))
    const reserve = createReserve({
      clock: () => now, settings: { slotStepMinutes: 60, holdMs: 60000 },
      storage: scope => clinics.find(c => c.scope === scope).store,
    })
    for (const c of clinics) c.api = reserve.forRequest({ scope: c.scope, principal: 'alice', timezone: 'UTC' })
    for (let step = 0; step < 32; step++) {
      const { api, model, store } = clinics[pick(2)]
      const slot = pick(slots.length)
      const current = model.get(slot)
      const key = String(step)
      const command = { key, plan: plan(slot) }
      const ref = current && { key, id: current.id, revision: current.revision }
      const action = !current ? ['hold', 'book', 'rollback'][pick(3)]
        : current.status === 'held' ? ['convert', 'expire', 'release'][pick(3)]
        : ['cancel', 'move', 'conflict', current.status === 'pending' ? 'confirm' : 'cancel'][pick(4)]
      covered.add(action)
      try {
        if (action === 'expire') {
          now += 60000
          for (const c of clinics) for (const [i, row] of c.model)
            if (row.status === 'held') c.model.delete(i)
          await assert.rejects(api.holds.convert({ ...command, ...ref }), { code: 'hold_mismatch' })
        } else if (action === 'conflict' || action === 'rollback') {
          const before = store.inspect()
          fail = action === 'rollback'
          await assert.rejects(api.bookings.create(command), fail ? /injected failure/ : { code: 'slot_taken' })
          fail = false
          assert.deepEqual(store.inspect(), before)
        } else if (action === 'cancel' || action === 'release') {
          if (action === 'cancel') await api.bookings.cancel(ref)
          else await api.holds.release(ref)
          model.delete(slot)
        } else {
          const target = action === 'move' ? (slot + 1) % slots.length : slot
          const run = {
            move: () => api.bookings.reschedule({ ...ref, startTime: at(target) }),
            convert: () => api.holds.convert({ ...command, ...ref }),
            confirm: () => api.bookings.confirm(ref),
            hold: () => api.holds.create(command),
            book: () => api.bookings.create(command),
          }[action]
          if (target !== slot && model.has(target)) {
            await assert.rejects(run(), { code: 'slot_taken' })
          } else {
            const receipt = await run()
            const status = action === 'hold' ? 'held' : action === 'confirm' ? 'confirmed'
              : action === 'move' ? current.status : 'pending'
            assert.equal(receipt.status, status)
            const saved = store.inspect()
            assert.deepEqual(await run(), receipt)
            assert.deepEqual(store.inspect(), saved)
            model.delete(slot)
            model.set(target, receipt)
          }
        }
        const offers = await api.availability.search({ ...query, resources: { allOf: ['staff1'] } })
        const free = Array.from({ length: 8 }, (_, i) => i).filter(i => !model.has(i))
        assert.deepEqual(offers.map(o => o.startTime), free.map(at))
        for (const c of clinics) {
          const rows = await c.store.busy(['staff0', 'pool'], start, start + 8 * hour, now)
          const expected = [...c.model.keys()].flatMap(i => ['staff0', 'pool'].map(resource =>
            [resource, start + i * hour, start + (i + 1) * hour, 1]))
          assert.deepEqual(rows.map(r => [r.resource, r.blockedStart, r.blockedEnd, r.units]).sort(), expected.sort())
        }
      } catch (error) {
        t.diagnostic(JSON.stringify({ seed, step, slot, action }))
        throw error
      }
    }
  }
  if (runs >= 12) assert.deepEqual(covered, new Set([
    'hold', 'book', 'rollback', 'convert', 'expire', 'release', 'cancel', 'move', 'conflict', 'confirm',
  ]))
  t.diagnostic(JSON.stringify({ runs, actions: [...covered] }))
})

test('two consecutive visits match direct enumeration of free hours', async () => {
  // Compute expected starts without calling search, evaluate or any capacity helper.
  for (const mask of [0, 1, 0x55, 0x81, 0x3c, 0xff]) {
    const store = memoryStorage(catalog())
    const api = createReserve({ storage: () => store, clock, settings: { slotStepMinutes: 60 } })
      .forRequest({ scope: 'east', principal: 'alice', timezone: 'UTC' })
    const expected = []
    for (let i = 0; i < 8; i++) {
      if (mask & (1 << i)) await api.bookings.create({ key: String(i), plan: plan(i) })
      if (i < 7 && !(mask & (3 << i))) expected.push([at(i), at(i + 1)])
    }
    const step = { serviceId: 'visit', resources: { allOf: ['staff1'] } }
    const offers = await api.availability.findPlans({ range: query.range, limit: 10,
      steps: [{ ...step, id: 'a' }, { ...step, id: 'b', maxGapMinutes: 0 }] })
    assert.deepEqual(offers.map(o => o.plan.steps.map(s => s.startTime)), expected)
  }
})
