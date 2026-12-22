import type { BookingPlan } from '@akariworks/reserve-contracts'
import type { ReservationEvent, Service, Storage } from '@akariworks/reserve/storage'
import assert from 'node:assert/strict'
import { createAdmin } from '@akariworks/reserve/admin'
import { createReserve } from '@akariworks/reserve'
import { createReservationEngine } from '@akariworks/reserve/adapter'

/** Runs destructive fixture operations. Supply a fresh isolated scope. */
export async function verifyStorage(storage: Storage): Promise<void> {
  const admin = createAdmin(storage)
  await admin.catalog.apply({
    services: [{ id: 'consultation', durationType: 'fixed', duration: 30, requiredResources: ['room'] },
      { id: 'independent', durationType: 'fixed', duration: 30, requiredResources: [] }],
    resources: ['a', 'b', 'room'].map(id => ({
      id, quantity: 1, capacityMode: 'per-reservation',
      schedules: [{ scheduleType: 'manual', manualSlots: [
        { date: '2032-01-05', startTime: '09:00', endTime: '17:00' },
      ] }],
    })),
  })
  // Optional locking reads must agree with the normal scoped reader.
  await storage.transaction(async tx => {
    const resources = ['a', 'room']
    const services = ['consultation']
    const locked = await tx.lock(resources, services)
    if (locked === undefined) return
    assert.deepEqual(locked.resources, await tx.resources(resources))
    assert.deepEqual(locked.services, await tx.services(services))
  })
  const model = createReserve({
    storage: () => storage,
    definitions: [{ id: 'checkup', version: 1, steps: [
      { key: 'first', serviceId: 'consultation', resources: { anyOf: ['a', 'b'] } },
    ] }],
  })
  const manager = model.forAdmin({ scope: 'test', grants: { manageCatalog: true } })
  assert.deepEqual(await manager.catalog.check(), [])
  const replacement: Service = { id: 'consultation', durationType: 'fixed', duration: 30, requiredResources: ['new-room'] }
  assert.deepEqual(await manager.catalog.check({ services: [replacement], resources: [] }), [
    { severity: 'error', code: 'unknown_resource', resourceId: 'new-room' },
  ])
  assert.deepEqual(await manager.catalog.check(), [])
  const clock = () => Date.parse('2032-01-04T00:00Z')
  const options = { clock, actor: 'owner', storage }
  const api = createReservationEngine(options)
  const book = (resource: string) => ({
    key: resource, plan: { steps: [{
      id: 'visit', startTime: '2032-01-05T09:00Z', serviceId: 'consultation', resourceIds: [resource],
    }] },
  })
  const fault = createReservationEngine({
    ...options,
    storage: {
      ...storage,
      transaction: run => storage.transaction(tx => run({
        ...tx, enqueue: async event => { await tx.enqueue(event); throw Error('abort checkout') },
      })),
    },
  })
  await assert.rejects(fault.bookings.create(book('a')), /abort checkout/)
  assert.equal(await storage.transaction(tx => tx.command('owner', 'a')), undefined)
  const results = await Promise.allSettled(['a', 'b'].map(id => api.bookings.create(book(id))))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected')?.reason.code, 'slot_taken')
  const index = results.findIndex(r => r.status === 'fulfilled')
  const winner = results[index]
  assert.equal(winner.status, 'fulfilled')
  const receipt = winner.value
  assert.deepEqual(await api.bookings.create(book(index ? 'b' : 'a')), receipt)
  const saved = await storage.claim(receipt.id)
  assert.ok(saved)
  const occupied = () => storage.busy(['room'], clock(), Date.parse('2032-01-06T00:00Z'), clock())
  const before = await occupied()
  assert.equal(before.length, 1)
  await assert.rejects(storage.transaction(tx => tx.save({
    ...saved, revision: saved.revision + 2, status: 'cancelled', expiresAt: null,
  })), { code: 'stale_revision', status: 409 })
  assert.deepEqual(await storage.claim(receipt.id), saved)
  assert.deepEqual(await occupied(), before)
  const change = { id: receipt.id, revision: receipt.revision, key: 'cancel' }
  await api.bookings.cancel(change)
  await assert.rejects(api.bookings.cancel({ ...change, key: 'stale' }), { code: 'stale_revision' })
  assert.equal((await api.availability.evaluate({ plan: book('a').plan })).available, true)

  // Different actors, keys and resources. Only the beneficiary lock is shared.
  const scope = 'contract'
  const ids: string[] = []
  const reserve = createReserve({
    storage: () => storage, clock, constraints: { maxActivePerOwner: 1 },
    newId() { const value = globalThis.crypto.randomUUID(); ids.push(value); return value },
  })
  const inputs = ['a','b'].map(resource => {
    const {plan} = book(resource)
    plan.steps[0].serviceId = 'independent'
    return { key: 'independent-' + resource, plan }
  })
  const patient = reserve.forRequest({ scope, principal: 'patient' })
  const staff = reserve.forRequest({
    scope, principal: 'staff', owner: 'patient', grants: { actForOwner: true },
  })
  const race = await Promise.allSettled([patient.holds.create(inputs[0]), staff.holds.create(inputs[1])])
  assert.equal(race.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(race.find(row => row.status === 'rejected')?.reason.code, 'owner_limit')
  const successful = race.find(row => row.status === 'fulfilled')
  assert.ok(successful)
  const hold = successful.value
  assert.deepEqual(await patient.availability.evaluate({ plan: inputs[0].plan }), { available: false, reason: 'owner_limit' })
  const event = await storage.transaction(tx => tx.event(ids[1]))
  assert.ok(event)
  assert.equal(event.id, hold.id)
  const sent: string[] = []
  const worker = () => createReserve({
    storage: () => storage, clock,
    plugins: [{ name: 'notify', consumers: [
      { name: 'email', deliver(row) { sent.push(row.action) } },
      { name: 'crm', deliver() { if (sent.push('crm') === 2) throw Error('offline') } },
    ] }],
  })
  const dispatch = (event: ReservationEvent) => {
    const { dispatch } = worker().outbox
    assert.ok(dispatch)
    return dispatch({ scope, event })
  }
  await assert.rejects(dispatch({ ...event, action: 'forged' }), /offline/)
  await dispatch(event)
  await dispatch(event)
  assert.deepEqual(sent, ['hold','crm','crm'])
  const converted = await patient.holds.convert({ id: hold.id, revision: 1, key: 'buy' })
  await patient.bookings.cancel({id: hold.id, revision: converted.revision, key:'free'})
  assert.equal((await patient.availability.evaluate({ plan: inputs[0].plan })).available, true)

  await verifyOutbox(storage, scope, clock, inputs[0].plan)
}

// One worker can be unavailable across multiple revisions. Other consumers and
// claims keep moving, including when a new worker takes over after a restart.
async function verifyOutbox(storage: Storage, scope: string, clock: () => number, plan: BookingPlan) {
  let now = clock()
  const config = {storage: () => storage, clock: () => now}
  const outbox = ['mail', 'calendar']
  const context = {scope, principal:'queue-owner'}
  const writer = createReserve({...config, outbox}).forRequest(context)
  const sent: Record<string, number[]> = { mail: [], calendar: [] }
  const consumers = outbox.map(name => ({
    name, async deliver(event: ReservationEvent) {
      const current = await status(name)
      assert.equal(current.leased, 1)
      assert.equal(current.due, 0)
      sent[name].push(event.revision)
      if (name === 'calendar' && sent.calendar.length === 1) throw Error('offline')
    },
  }))
  const worker = () => createReserve({
    ...config, delivery:{retryMs:500,jitter:0}, plugins:[{name:'delivery',consumers}],
  })
  function poll({ outbox: { drainOutbox } }: ReturnType<typeof createReserve>) {
    assert.ok(drainOutbox)
    return drainOutbox({ scope })
  }
  const drain = () => poll(worker())
  // Monitor without registering any handlers. Reads must leave the queue untouched.
  const monitor = createReserve(config)
  const status = (consumer: string) => monitor.outbox.inspectOutbox({ scope, consumer })
  const idle = { dead:0, oldestFailureMs:0, pending: 0, blocked: 0, due: 0, leased: 0, retrying: 0, oldestDueMs: 0 }
  assert.deepEqual(await status('calendar'), idle)
  const empty = {delivered:0,skipped:0,failures:[]}
  assert.deepEqual(await drain(), empty)
  const input = {key:'queue-book',plan}
  const failed = createReserve({
    ...config, outbox, storage: () => ({
      ...storage,
      transaction: work => storage.transaction(tx => work({
        ...tx, setDelivery:async (key, state) => {
          await tx.setDelivery(key, state)
          throw Error('queue error')
        },
      })),
    }),
  }).forRequest(context)
  await assert.rejects(failed.bookings.create(input),/queue error/)
  assert.deepEqual(await drain(), empty)
  assert.equal(await storage.transaction(tx=>tx.command(context.principal,input.key)),undefined)
  // Two first attempts must converge on one receipt and one outbox revision.
  const [booking, retry] = await Promise.all([writer.bookings.create(input), writer.bookings.create(input)])
  assert.deepEqual(retry, booking)
  await writer.bookings.confirm({id:booking.id,revision:1,key:'confirm'})
  await writer.bookings.cancel({id:booking.id,revision:2,key:'cancel'})
  // The journal retains the original result across later edits. No new event
  // or allocation may appear, even though the slot is available again.
  assert.deepEqual(await writer.bookings.create(input), booking)
  await assert.rejects(writer.holds.create(input), { code: 'key_reused', status: 409 })
  assert.equal((await writer.bookings.get({ id: booking.id })).status, 'cancelled')
  assert.equal((await writer.availability.evaluate({ plan })).available, true)
  now += 20
  const ready = { ...idle, pending: 3, blocked: 2, due: 1, oldestDueMs: 20 }
  assert.deepEqual(await status('calendar'), ready)
  assert.deepEqual(await status('mail'), ready)
  assert.deepEqual(await status('other'), idle)
  const result = await drain()
  assert.equal(result.delivered,1)
  assert.equal(result.failures.length,1)
  assert.equal(result.failures[0].consumer,'calendar')
  assert.ok(result.failures[0].error instanceof Error)
  assert.match(result.failures[0].error.message, /offline/)
  assert.equal((await drain()).delivered,1)
  assert.equal((await drain()).delivered,1)
  assert.deepEqual(await drain(),empty)
  assert.deepEqual(sent,{mail:[1,2,3],calendar:[1]})
  assert.deepEqual(await status('calendar'), { ...idle, pending: 3, blocked: 2, retrying: 1 })
  assert.deepEqual(await status('mail'), idle)
  now += 500
  assert.deepEqual(await status('calendar'), { ...ready, oldestDueMs: 0, retrying: 1, oldestFailureMs:500 })
  for (let i=0; i<3; i++) assert.equal((await drain()).delivered,1)
  assert.deepEqual(await drain(),empty)
  assert.deepEqual(sent,{mail:[1,2,3],calendar:[1,1,2,3]})
  assert.deepEqual(await status('calendar'), idle)

  const consumer = 'offline'
  const queue = { scope, consumer }
  const api = createReserve({ ...config, outbox:[consumer] }).forRequest(context)
  const { id } = await api.bookings.create({ key:'stop', plan })
  const attempts: [number, string][] = []
  let offline = true
  const run = () => poll(createReserve({
    ...config, delivery:{maxAttempts:1}, plugins:[{name:'alerts',consumers:[{
      name:consumer, deliver(event, {deliveryId}) {
        attempts.push([event.revision,deliveryId])
        if (offline) throw Error('private-error')
      },
    }]}],
  }))
  assert.equal((await run()).failures.length,1)
  await api.bookings.cancel({id,revision:1,key:'cancel-stopped'})
  now += 1000
  assert.deepEqual(await run(),empty)
  assert.deepEqual(await status(consumer),{...idle,pending:2,blocked:1,dead:1,oldestFailureMs:1000})
  assert.deepEqual(await monitor.outbox.listDeadLetters({scope,consumer:'mail'}),[])
  const [letter] = await monitor.outbox.listDeadLetters(queue)
  assert.equal(letter.reason,'exhausted')
  assert.doesNotMatch(JSON.stringify(letter),/private-error/)
  const resume = () => monitor.outbox.resumeDelivery({scope,...letter})
  const race = await Promise.allSettled([resume(),resume()])
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(race.find(r=>r.status==='rejected')?.reason.code,'stale_dead_letter')
  assert.equal((await run()).failures.length,1)
  await assert.rejects(resume(),{code:'stale_dead_letter'})
  offline=false
  const [next] = await monitor.outbox.listDeadLetters(queue)
  await monitor.outbox.resumeDelivery({scope,...next})
  assert.equal((await run()).delivered,1)
  assert.equal((await run()).delivered,1)
  assert.deepEqual(attempts.map(([revision])=>revision),[1,1,1,2])
  assert.equal(new Set(attempts.slice(0,3).map(([,key])=>key)).size,1)
  assert.deepEqual(await status(consumer),idle)
}
