import assert from 'node:assert/strict'
import { query } from './fixtures.js'

export const ref = ({ id, revision }) => ({ id, revision })

// Exercise the same checkout through a local engine or an installed SDK.
export async function exerciseOperations(run) {
  const [offer] = await run('availability.search', { ...query, projection: 'first' })
  const { plan } = offer
  const { id, ...step } = plan.steps[0]
  assert.equal((await run('availability.check', step)).available, true)
  assert.deepEqual(await run('availability.evaluate', { plan }), { available: true })
  const plans = await run('availability.findPlans', {
    range: query.range,
    limit: 1,
    steps: [{ id, serviceId: step.serviceId, resources: query.resources }],
  })
  assert.deepEqual(plans[0].plan, plan)
  const hold = await run('holds.create', { key: 'first', plan }, 'hold')
  await run('holds.release', { ...ref(hold), key: 'release' }, 'release')
  const second = await run('holds.create', { key: 'second', plan }, 'hold')
  const purchase = await run('holds.convert', { ...ref(second), key: 'buy' }, 'convert')
  const booking = await run('bookings.confirm', { ...ref(purchase), key: 'confirm' }, 'confirm')
  const move = { ...ref(booking), startTime: '2032-01-05T11:00Z' }
  const preview = await run('bookings.previewReschedule', move)
  const moved = await run('bookings.reschedule', { ...move, key: 'move' }, 'reschedule')
  const view = await run('bookings.get', { id: moved.id })
  assert.deepEqual(view, { ...moved, ...preview })
  await run('bookings.cancel', { ...ref(moved), key: 'cancel' }, 'cancel')
  await run('bookings.create', { key: 'create', plan }, 'create')
}
