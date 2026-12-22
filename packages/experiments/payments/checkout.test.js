import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
import { adapters } from './adapters.js'
import { simulator } from './simulator.js'

const paid = {
  status: 'succeeded',
  amount_received: 5000,
  amount_capturable: 0,
  capture_method: 'automatic',
}
const ref = ({ id, revision }, key) => ({ id, revision, key })

async function fixture(make, overrides) {
  let now = clock()
  const storage = memoryStorage(catalog())
  const engine = (actor) => createReservationEngine({ storage, actor, clock: () => now })
  const api = engine('customer')
  const plan = visits([stage])
  const hold = await api.holds.create({ key: 'hold', plan })
  const sim = simulator(overrides)
  const service = make(sim)
  const convert = () => api.holds.convert(ref(hold, 'convert'))
  const replace = async () => {
    now = hold.expiresAt
    return engine('other').holds.create({ key: 'new', plan })
  }
  // One checkout per fixture. This is a test driver, not a durable job queue.
  async function settle() {
    const p = await service.read()
    const authorized = p.status === 'requires_capture'
    if (
      p.id !== 'pi_test' ||
      p.currency !== 'PLN' ||
      p.amount !== 5000 ||
      !(authorized ? p.available === 5000 : p.status === 'succeeded' && p.received === 5000)
    )
      return 'review'
    let booking
    try {
      booking = await convert()
    } catch (error) {
      if (error.code !== 'hold_mismatch') throw error
      if (authorized) return service.cancel('release')
      return service.refund(5000, 'late-refund')
    }
    const current = await api.bookings.get({ id: booking.id })
    if (current.status === 'cancelled')
      return authorized ? service.cancel('release') : service.refund(5000, 'cancel-refund')
    if (current.status !== 'pending' || current.revision !== booking.revision) return 'review'
    if (authorized && (await service.capture('capture')) !== 'succeeded') return 'review'
    const result = await service.read()
    if (
      result.id !== p.id ||
      result.status !== 'succeeded' ||
      result.received !== 5000 ||
      result.currency !== 'PLN'
    )
      return 'review'
    return (await api.bookings.confirm(ref(booking, 'confirm'))).status
  }
  return { api, sim, service, storage, hold, convert, replace, settle }
}

for (const [name, make] of Object.entries(adapters)) {
  const scenario = (title, fn) => test(name + ' / ' + title, fn)

  scenario('lost conversion receipt replays even at expiry', async () => {
    const f = await fixture(make)
    const booking = await f.convert()
    await assert.rejects(f.replace(), { code: 'slot_taken' })
    assert.deepEqual(await f.convert(), booking)
    assert.equal(await f.settle(), 'confirmed')
    assert.equal(f.sim.writes.length, 1)
    assert.equal(f.storage.inspect().events.filter((e) => e.action === 'convert').length, 1)
  })

  scenario('two simultaneous conversions replay one Reserve result', async () => {
    const f = await fixture(make)
    const [a, b] = await Promise.all([f.convert(), f.convert()])
    assert.deepEqual(a, b)
    assert.equal(f.storage.inspect().events.filter((e) => e.action === 'convert').length, 1)
  })

  scenario('response lost after capture, restart by reading the provider', async () => {
    const f = await fixture(make)
    f.sim.loseNext('capture')
    await assert.rejects(f.settle())
    assert.equal(f.sim.intent.amount_received, 5000)
    assert.equal((await f.storage.claim(f.hold.id)).status, 'pending')
    assert.equal(await f.settle(), 'confirmed')
    assert.equal(f.sim.writes.length, 1)
    assert.equal(f.sim.writes[0].key, name === 'prism' ? null : 'capture')
  })

  scenario('booking cancelled during uncertain capture, refund on recovery', async () => {
    const f = await fixture(make)
    f.sim.loseNext('capture')
    await assert.rejects(f.settle())
    const booking = await f.convert()
    await f.api.bookings.cancel(ref(booking, 'cancel'))
    assert.equal(await f.settle(), 'succeeded')
    assert.deepEqual(
      f.sim.refunds.map((r) => r.amount),
      [5000],
    )
    assert.equal((await f.storage.claim(booking.id)).status, 'cancelled')
  })

  for (const [reason, data] of Object.entries({
    insufficient: { amount_capturable: 4000 },
    amount: { amount: 5011, amount_capturable: 5011 },
    currency: { currency: 'eur' },
    partial: { ...paid, amount_received: 4200 },
    pending: { status: 'processing', amount_capturable: 0 },
  }))
    scenario('stop before conversion: ' + reason, async () => {
      const f = await fixture(make, data)
      assert.equal(await f.settle(), 'review')
      assert.equal((await f.storage.claim(f.hold.id)).status, 'held')
      assert.equal(f.sim.writes.length, 0)
    })

  scenario('immediate payment never captured twice', async () => {
    const f = await fixture(make, paid)
    assert.equal(await f.settle(), 'confirmed')
    assert.equal(f.sim.writes.length, 0)
  })

  for (const immediate of [false, true])
    scenario('expiry with new owner: ' + (immediate ? 'refund' : 'void'), async () => {
      const f = await fixture(make, immediate ? paid : {})
      const next = await f.replace()
      assert.equal(await f.settle(), immediate ? 'succeeded' : 'canceled')
      assert.equal(f.sim.writes.length, 1)
      assert.equal(
        f.sim.writes[0].key,
        name === 'prism' ? null : immediate ? 'late-refund' : 'release',
      )
      assert.deepEqual(
        f.sim.refunds.map((r) => r.amount),
        immediate ? [5000] : [],
      )
      assert.equal((await f.storage.claim(next.id)).status, 'held')
    })

  // Characterization of an intentionally unsafe retry. A passing test for Prism
  // documents the duplicate, not compliance with the Reserve requirement.
  scenario(
    'lost partial refund response: ' + (name === 'prism' ? 'DUPLICATE reproduced' : 'one refund'),
    async () => {
      const f = await fixture(make, paid)
      f.sim.loseNext('refunds')
      await assert.rejects(f.service.refund(1000, 'partial'))
      assert.equal(f.sim.refunds.length, 1)
      assert.equal(await f.service.refund(1000, 'partial'), 'succeeded')
      assert.deepEqual(
        f.sim.writes.map((w) => w.key),
        name === 'prism' ? [null, null] : ['partial', 'partial'],
      )
      assert.deepEqual(
        f.sim.refunds.map((r) => r.amount),
        name === 'prism' ? [1000, 1000] : [1000],
      )
    },
  )

  scenario(
    'two workers refund with one key: ' +
      (name === 'prism' ? 'DUPLICATE reproduced' : 'one refund'),
    async () => {
      const sim = simulator(paid)
      const workers = [make(sim), make(sim)]
      const results = await Promise.all(workers.map((worker) => worker.refund(1000, 'same')))
      assert.deepEqual(results, ['succeeded', 'succeeded'])
      assert.equal(sim.writes.length, 2)
      assert.equal(sim.refunds.length, name === 'prism' ? 2 : 1)
    },
  )

  scenario(
    'lost creation response: ' + (name === 'prism' ? 'DUPLICATE reproduced' : 'one intent'),
    async () => {
      const sim = simulator()
      const adapter = make(sim)
      sim.loseNext('payment_intents')
      await assert.rejects(adapter.start('purchase'))
      assert.equal(sim.created.length, 1)
      const result = await adapter.start('purchase')
      assert.equal(result, sim.created.at(-1).id)
      assert.equal(sim.created.length, name === 'prism' ? 2 : 1)
      assert.equal(sim.created[0].capture_method, 'manual')
      assert.deepEqual(
        sim.writes.map((w) => w.key),
        name === 'prism' ? [null, null] : ['purchase', 'purchase'],
      )
    },
  )

  scenario('signed webhook, tampering and replay', async () => {
    const f = await fixture(make, paid)
    const body = JSON.stringify({
      id: 'evt_test',
      object: 'event',
      type: 'payment_intent.succeeded',
      created: 1800000000,
      livemode: false,
      data: { object: f.sim.intent },
    })
    const t = Math.floor(Date.now() / 1000)
    const signature =
      't=' +
      t +
      ',v1=' +
      createHmac('sha256', 'whsec_local')
        .update(t + '.' + body)
        .digest('hex')
    await assert.rejects(f.service.verify(body + ' ', signature))
    const events = await Promise.all([
      f.service.verify(body, signature),
      f.service.verify(body, signature),
    ])
    assert.deepEqual(events, ['evt_test', 'evt_test'])
    for (const _ of new Set(events)) assert.equal(await f.settle(), 'confirmed')
    assert.equal(f.storage.inspect().events.filter((e) => e.action === 'confirm').length, 1)
  })
}

for (const method of ['blik', 'p24']) {
  test('explicit method selection: ' + method, async () => {
    const sim = simulator()
    await assert.rejects(
      adapters.fanout(sim).start('attempt', method),
      /does not support payment method type/,
    )
    assert.equal(sim.writes.length, 0)
    await adapters.stripe(sim).start('attempt', method)
    assert.equal(sim.writes[0].params.get('payment_method_types[0]'), method)
    assert.equal(sim.writes[0].params.get('capture_method'), 'automatic')
  })
}
