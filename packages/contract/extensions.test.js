import assert from 'node:assert/strict'
import test from 'node:test'
import { ConfigurationError, createReserve } from '@akariworks/reserve'
import { createReserveFactory } from '@akariworks/reserve/adapter'
import { definePlugin, PermanentDeliveryError } from '@akariworks/reserve/extensions'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './fixtures.js'

const identity = { scope: 'clinic', principal: 'customer' }
const policy = { code: 'window', allows: () => true }
const hold = { key: 'hold', plan: visits([stage]) }

test('failed or asynchronous cutoffs roll back and report the policy without leaking a rejection', async () => {
  for (const holdUntil of [
    () => {
      throw Error('failed')
    },
    async () => clock() + 1,
    async () => {
      throw Error('rejected')
    },
    () => NaN,
    () => clock(),
  ]) {
    const store = memoryStorage(catalog())
    const observations = []
    const reserve = createReserve({
      clock,
      storage: () => store,
      observe: (event) => observations.push(event),
      plugins: [{ name: 'clinic', policies: { booking: [{ ...policy, holdUntil }] } }],
    })
    await assert.rejects(reserve.forRequest(identity).holds.create(hold), {
      code: 'invalid_hold_cutoff',
      status: 503,
    })
    assert.equal(store.inspect().claims.size, 0)
    assert.equal(store.inspect().events.length, 0)
    assert.equal(observations[0].reason, 'policy_failure')
    assert.equal(observations[0].policy, 'window')
    const retry = createReserve({
      clock,
      storage: () => store,
      policies: { booking: [{ ...policy, holdUntil: () => clock() + 5 }] },
    })
    assert.equal((await retry.forRequest(identity).holds.create(hold)).expiresAt, clock() + 5)
  }
})

test('configuration errors preserve plugin, list and field positions before binding storage', () => {
  for (const [plugin, field, code = 'unknown_field'] of [
    [{ polices: [] }, 'polices'],
    [{ policies: { booking: [policy, { ...policy, holdUntill() {} }] } }, 'policies.booking[1].holdUntill'],
    [{ policies: { booking: [null] } }, 'policies.booking[0]', 'invalid_input'],
    [{ policies: { booking: [policy, policy] } }, 'policies.booking[1].code', 'non_unique_policy_code'],
    [{ policies: { transition: [{ ...policy, action: ['cancel'] }] } }, 'policies.transition[0].action'],
    [
      { policies: { transition: [{ ...policy, actions: ['cancel', 'create'] }] } },
      'policies.transition[0].actions[1]',
      'invalid_transition_action',
    ],
    [{ consumers: [{ name: 'crm', deliver() {}, retrys: 3 }] }, 'consumers[0].retrys'],
    [
      { constraints: { requiredCalendars: [{ code: 'crm', maxAge: 5 }] } },
      'constraints.requiredCalendars[0].maxAge',
    ],
  ]) {
    assert.throws(
      () => createReserveFactory({ plugins: [{ name: 'other' }, { name: 'test', ...plugin }] }),
      (error) =>
        error instanceof ConfigurationError &&
        error.code === code &&
        error.path === 'plugins[1].' + field,
    )
  }
  const policies = { booking: [{ ...policy, holdUntill() {} }] }
  assert.throws(() => createReserveFactory({ policies }), { path: 'policies.booking[0].holdUntill' })
  const reserve = createReserve({ storage: () => memoryStorage(catalog()) })
  assert.throws(() => reserve.forRequest({ ...identity, policies }), {
    path: 'policies.booking[0].holdUntill',
  })
})

test('definePlugin validates a single declaration and the host checks the merged registry', () => {
  assert.throws(
    () => definePlugin({ name: 'clinic', policies: { booking: [{ ...policy, holdUntill() {} }] } }),
    {
      code: 'unknown_field',
      path: 'plugins[0].policies.booking[0].holdUntill',
    },
  )
  const one = definePlugin({ name: 'one', policies: { booking: [policy] } })
  const two = definePlugin({ name: 'two', policies: { transition: [policy] } })
  assert.throws(() => createReserveFactory({ plugins: [one, two] }), {
    code: 'invalid_transition_policy',
    path: 'plugins[1].policies.transition[0].code',
  })
  const consumer = {
    name: 'crm',
    deliver() {
      throw new PermanentDeliveryError()
    },
  }
  assert.throws(
    () =>
      createReserveFactory({
        plugins: [
          { ...one, consumers: [consumer] },
          { name: 'other', consumers: [consumer] },
        ],
      }),
    { code: 'invalid_consumer', path: 'plugins[1].consumers[0].name' },
  )
})

test('transition policies only receive the reservation snapshot and never adapter metadata', async () => {
  const store = memoryStorage(catalog())
  const storage = () => ({
    ...store,
    transaction: (run) =>
      store.transaction((tx) =>
        run({
          ...tx,
          async claim(id) {
            const claim = await tx.claim(id)
            if (!claim) return
            claim.adapterPrivate = 'internal'
            claim.lines[0].adapterPrivate = 'internal'
            claim.lines[0].startMs = claim.lines[0].endMs = -1
            claim.plan.steps[0].adapterPrivate = 'internal'
            return claim
          },
        }),
      ),
  })
  let checked = false
  const plugin = definePlugin({
    name: 'clinic',
    policies: {
      transition: [
        {
          code: 'cancel',
          actions: ['cancel'],
          allows({ claim, proposed }) {
            for (const item of [claim, claim.lines[0], claim.plan.steps[0], proposed.lines[0]]) {
              assert.equal('adapterPrivate' in item, false)
            }
            for (const line of [claim.lines[0], proposed.lines[0]]) {
              assert.equal(line.startMs, Date.parse(line.startTime))
              assert.equal(line.endMs, Date.parse(line.endTime))
            }
            assert.equal(claim.actor, identity.principal)
            assert.equal(claim.plan.steps[0].resourceIds[0], stage.resource)
            assert.equal(proposed.status, 'cancelled')
            checked = true
            return true
          },
        },
      ],
    },
  })
  const { bookings } = createReserve({ clock, storage, plugins: [plugin] }).forRequest(identity)
  const { id, revision } = await bookings.create(hold)
  await bookings.cancel({ key: 'cancel', id, revision })
  assert.equal(checked, true)
})
