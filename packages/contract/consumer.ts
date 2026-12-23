import { capacityConflicts } from '@akariworks/reserve/admin'
import { type ReserveObserver } from '@akariworks/reserve'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { createReserveMetrics } from '@akariworks/reserve/worker'
import { memoryStorage } from '@akariworks/reserve-testing'
const storage = memoryStorage({ resources: [], services: [] })
capacityConflicts([{ id: 'room', quantity: 1 }], [
  { resource: 'room', blockedStart: 10, blockedEnd: 20, units: 1, expiresAt: 5 },
], 5)
const observe: ReserveObserver = createReserveMetrics({
  createCounter() { return { add(count, labels) { void count; void labels } } },
  createHistogram() { return { record(ms, labels) { void ms; void labels } } },
})
const engine = createReservationEngine({ actor: 'user', storage, observe })
const slots = await engine.availability.search({
  serviceId: 'a', range: { from: '2032-01-01', to: '2032-01-02' },
  resources: { anyOf: ['b'] }, projection: 'slots',
})
slots[0]?.startTime.toUpperCase()

import { createReserveClient, type Receipt } from '@akariworks/reserve-sdk'
import * as browser from '@akariworks/reserve-sdk'
// @ts-expect-error the SDK only re-exports types from contracts
void browser.operations
const [day] = await createReserveClient().availability.search({
  serviceId: 'a', range: { from: '2032-01-01', to: '2032-01-02' },
  alternatives: [{ id: 'group', resources: ['b', 'c'] }], projection: 'summary',
})
day.slotCount.toFixed()
const check = await engine.availability.check({
  serviceId: 'a', startTime: '2032-01-01T10:00Z', resourceIds: ['b'], durationMinutes: 45,
})
if (check.available) check.endTime.toUpperCase()
createReserveClient().bookings.cancel({ id: 'b', key: 'cancel', revision: 1 })

import { effectiveStatus } from '@akariworks/reserve/storage'
import { type BookingStep } from '@akariworks/reserve-contracts'
const steps: BookingStep[] = [{
  id: 'one', serviceId: 'a', startTime: '2032-01-05T09:00Z',
  resourceIds: ['b', 'room'],
}]
const typed = createReservationEngine({
  actor: 'owner', storage, constraints: { rescheduleNoticeMinutes: 60 },
  policies: {
    booking: [bookingWindowPolicy({ minimumNoticeMinutes: 10 }), {
      code: 'units', allows: ({ allocations }) => allocations.every(line =>
        line.units > 0 && line.blockedStart < line.blockedEnd),
    }],
    transition: [{ code: 'nonempty', allows: ({ proposed }) => proposed.lines.length > 0 }],
  },
})
const held = await typed.holds.create({ plan: { steps }, key: 'hold' })
effectiveStatus(held, Date.now())
const sdk = createReserveClient()
const signal = new AbortController().signal
const [summary] = await sdk.availability.search({
  serviceId: 'a', range: { from: '2032-01-01', to: '2032-01-02' },
  resources: { anyOf: ['b'] }, projection: 'summary',
}, signal)
summary.slotCount.toFixed()
// @ts-expect-error a summary row has no bookable plan
void summary.plan
// @ts-expect-error previews cannot receive idempotency keys
await sdk.bookings.previewReschedule({ id: 'visit', revision: 1, startTime: '2032-01-05T10:00Z', key: 'preview' }, signal)
const visit: Receipt = await sdk.holds.convert({ id: held.id, revision: held.revision, key: 'buy' })
const move = { id: visit.id, revision: visit.revision, startTime: '2032-01-05T10:00Z' }
const preview = await sdk.bookings.previewReschedule(move)
preview.plan.steps[0]?.id.toUpperCase()
await sdk.bookings.reschedule({ ...move, key: 'move' })
// @ts-expect-error a move specifies one form
await typed.bookings.reschedule({ ...move, plan: { steps }, key: 'mixed' })
// @ts-expect-error flat stages are not part of a booking plan
await typed.bookings.create({ key: 'mixed', steps, stages: [] })

import { createReserve } from '@akariworks/reserve'
import { createReserveFactory } from '@akariworks/reserve/adapter'
const reserve = createReserve({ storage: () => storage, policies: {
  booking: [
    { code: 'small_group', allows: ({ steps }) => steps.every(s => s.guestCount <= 6) },
  ],
} })
const session = reserve.forRequest({ scope: 'org', principal: 'customer' })
const plan = slots[0].plan
await session.availability.evaluate({ plan })
await sdk.availability.evaluate({ plan })
await sdk.bookings.get({ id: visit.id })
declare const canEditCatalog: boolean
// @ts-expect-error the host must verify its permission before binding the admin API
reserve.forAdmin({ scope: 'org', grants: { manageCatalog: canEditCatalog } })
if (canEditCatalog) {
  const admin = reserve.forAdmin({ scope: 'org', grants: { manageCatalog: canEditCatalog } })
  await admin.catalog.apply({ services: [], resources: [] })
}

import { Pool } from 'pg'
import { createPostgresStorage, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { verifyStorage } from '@akariworks/reserve-testing'
import { createEventDispatcher } from '@akariworks/reserve/worker'
import type { ClaimState, Storage } from '@akariworks/reserve/storage'
// @ts-expect-error a hold must expire
const indefiniteHold: ClaimState = { status: 'held', expiresAt: null }
// @ts-expect-error confirmation clears the pending deadline
const expiringConfirmation: ClaimState = { status: 'confirmed', expiresAt: 50 }
void indefiniteHold
void expiringConfirmation
const pool = new Pool()
const postgres: Storage = createPostgresStorage(pool, { scope: 'contract' })
await verifyStorage(postgres)
const bind = createReserveFactory({ settings: { slotStepMinutes: 15 } })
// @ts-expect-error a preselected store cannot resolve the host's scope
bind(postgres)
const host: import('@akariworks/reserve').Host = reserve
// @ts-expect-error a storage-bound adapter cannot join a second transaction
const nestedHost: typeof host = bind(() => postgres)
// @ts-expect-error a preselected store cannot resolve the host's scope
reserve.inTransaction(postgres)
function bindCheckout(storage: (scope: string) => import('@akariworks/reserve/storage').BookingStorage) {
  return reserve.inTransaction({ storage }).forRequest({ scope: 'contract', principal: 'customer' })
}
await withPostgresTransaction(pool, async tx => {
  const scoped = tx.storage('contract')
  const read: Parameters<typeof scoped.busy> = [['staff'], 0, 100, 0, 'single']
  await scoped.busy(...read)
  await scoped.busy(['staff'], 0, 100, 0, new Set(['one', 'two']))
  // @ts-expect-error ordinary storage only promises single-visit exclusion
  await postgres.busy(['staff'], 0, 100, 0, new Set(['one', 'two']))
  const joined = reserve.inTransaction(tx)
  const bound: typeof session = joined.forRequest({ scope: 'contract', principal: 'customer' })
  const receipt: Receipt = await bound.bookings.create({ key: 'checkout', plan })
  // @ts-expect-error delivery requires independent storage
  joined.outbox
  // @ts-expect-error a joined request cannot switch to another transaction
  joined.inTransaction(tx)
  // @ts-expect-error even a granted administrator cannot use checkout for catalog writes
  joined.forAdmin({ scope: 'contract', grants: { manageCatalog: true } })
  // @ts-expect-error checkout cannot import historical records
  joined.importClaims
  return receipt
})
await withPostgresTransaction(pool, async ({ storage }) => {
  const api = bind(storage).forRequest({ scope: 'contract', principal: 'customer' })
  await api.bookings.create({ plan, key: 'checkout' })
  return storage('contract').claim('id')
})
createEventDispatcher([{ name: 'email', deliver(event, { deliveryId }) {
  console.log(event.principal, deliveryId)
} }])

import { webhooks } from '@akariworks/reserve-webhooks'
createReserve({ storage: () => storage, policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 20 })] },
plugins: [
  webhooks({ endpoint: 'https://example.test/events', secret: 'example-integration-key' }),
] })
const plans = await sdk.availability.findPlans({
  range: { from: '2032-01-05', to: '2032-01-06' }, limit: 5,
  steps: [
    { id: 'a', serviceId: 'visit', resources: { anyOf: ['staff1', 'staff2'] } },
    { id: 'b', serviceId: 'scan', after: 'a', maxGapMinutes: 20, resources: { allOf: ['staff3'] } },
  ],
})
await session.holds.create({ plan: plans[0].plan, key: 'combo' })

import type { BookingDefinition } from '@akariworks/reserve'
import type { CatalogIssue } from '@akariworks/reserve/admin'
const definition: BookingDefinition = {
  id: 'checkup', version: 1,
  steps: [
    {key:'consultation',serviceId:'a',resources:{anyOf:['staff1', 'staff3']},assignment:'best-fit'},
    {key:'scan',serviceId:'b',resources:{allOf:['staff2']},after:'consultation',maxGapMinutes:15},
  ],
  requiredCalendars: [{code:'rooms',maxAgeMs:30000}],
}
const configured = createReserve({
  storage: () => storage, definitions:[definition], constraints:{maxActivePerOwner:3},
  outbox: ['crm'], delivery:{leaseMs:15000,retryMs:1000,maxRetryMs:60000,maxAttempts:5,jitter:0.2},
})
// @ts-expect-error catalog management does not grant historical writes
await configured.importClaims({ scope: 'org', grants: { manageCatalog: true }, claims: [] })
// @ts-expect-error only the host configuration sets the quota
await configured.importClaims({ scope: 'org', grants: { importClaims: true }, claims: [], maxActivePerOwner: 5 })
const issues: CatalogIssue[] = await configured.forAdmin({
  scope:'clinic', grants:{manageCatalog:true},
}).catalog.check()
for (const issue of issues) {
  if (issue.severity === 'warning') issue.definition.version.toFixed()
  if (issue.code === 'flexible_duration_conflict') issue.minimum.toFixed()
}
const checkup = configured.forRequest({
  scope:'clinic', principal:'patient', offering:'checkup',
  providers:[{code:'rooms',version:'2',maxAgeMs:10000,asOf:Date.now(),coverage:'complete',intervals:[]}],
})
const [{plan: chosen}] = await checkup.availability.findPlans({range:{from:'2032-01-05',to:'2032-01-06'}})
chosen.definition?.version.toFixed()
await sdk.holds.create({plan:chosen,key:'checkup'})
const delegated = await sdk.holds.create({ plan: chosen, key: 'any', autoAssign: 'consultation' })
const conversion = { id: delegated.id, revision: delegated.revision, key: 'convert' }
await sdk.holds.convert(conversion)
// @ts-expect-error a conversion keeps the held person
await sdk.holds.convert({ ...conversion, autoAssign: 'consultation' })
// @ts-expect-error a client delegates a step, never a strategy
await sdk.bookings.create({ plan: chosen, key: 'client', assignment: 'best-fit' })
// @ts-expect-error consent names one server step
await sdk.bookings.create({ plan: chosen, key: 'all', autoAssign: true })

const notifications = createReserve({
  observe(event) {
    if (event.kind === 'operation') event.operation.toUpperCase()
    // @ts-expect-error observations carry no principal
    void event.principal
    observe(event)
  },
  storage: () => storage,
  plugins: [{ name: 'notifications', consumers: [{
    name: 'crm', async deliver(event, {deliveryId}) { console.log(event.eventId, deliveryId) },
  }] }],
})
// @ts-expect-error worker methods are grouped under outbox
notifications.drainOutbox
// @ts-expect-error browser clients cannot manage deliveries
sdk.outbox
const worker: import('@akariworks/reserve/worker').ReserveOutbox = notifications.outbox
// @ts-expect-error a worker cannot issue reservations
worker.forRequest
if (worker.drainOutbox) {
  const report = await worker.drainOutbox({scope:'clinic',limit:10})
  report.delivered.toFixed()
  report.failures[0]?.consumer.toUpperCase()
}
// @ts-expect-error outbox polling is never a browser operation
await sdk.drainOutbox({scope:'clinic'})

const health = await notifications.outbox.inspectOutbox({scope:'clinic',consumer:'crm'})
health.oldestDueMs.toFixed()
// @ts-expect-error queue health is a server operation
await sdk.inspectOutbox({scope:'clinic',consumer:'crm'})

const [letter] = await notifications.outbox.listDeadLetters({scope:'clinic',consumer:'crm'})
if (letter) await notifications.outbox.resumeDelivery({scope:'clinic',...letter})
health.dead.toFixed()
health.oldestFailureMs.toFixed()
// @ts-expect-error recovery requires a token for the current stop
await notifications.outbox.resumeDelivery({scope:'clinic',consumer:'crm',eventId:'id'})
// @ts-expect-error recovery is never a browser operation
await sdk.listDeadLetters({scope:'clinic',consumer:'crm'})

import {
  bookingWindowPolicy, definePlugin, PermanentDeliveryError, type BookingContext, type TransitionContext,
  type DeliveryContext, type ReservePlugin,
} from '@akariworks/reserve/extensions'

const extension: ReservePlugin = definePlugin({
  name: 'external',
  policies: {
    booking: [{
      code: 'small',
      allows(context) {
        const current: BookingContext = context
        const end: string = current.steps[0].endTime
        const elapsed: number = current.steps[0].endMs - current.allocations[0].startMs
        // @ts-expect-error policy steps are read only
        current.steps[0].resourceIds.push('room')
        return current.steps.every(step => step.guestCount <= 6)
      },
      holdUntil: first => first - 60000,
    }],
    transition: [{
      code: 'move',
      actions: ['reschedule'],
      allows(context) {
        const change: TransitionContext = context
        const zone: string = change.timeZone
        const delta: number = change.proposed.lines[0].endMs - change.claim.lines[0].startMs
        // @ts-expect-error stored intent has no computed times
        change.claim.plan?.steps[0].startMs
        // @ts-expect-error no transaction is available to the policy
        change.transaction.lock()
        // @ts-expect-error mutation of proposed allocations is unsupported
        change.proposed.lines[0].units++
        // @ts-expect-error the old plan is read only too
        change.claim.plan?.steps.pop()
        return change.claim.lines.length === change.proposed.lines.length
      },
    }],
  },
  consumers: [{
    name: 'external',
    deliver(event, context) {
      const delivery: DeliveryContext = context
      if (!delivery.deliveryId || !event.eventId) throw new PermanentDeliveryError()
    },
  }],
})
createReserve({ storage: () => storage, plugins: [extension] })
definePlugin({ name: 'bad', policies: {
  booking: [{
    code: 'bad',
    // @ts-expect-error the cutoff is synchronous
    holdUntil: async () => 1,
    allows: () => true,
  }],
} })

import type { LockedCatalog, Transaction } from '@akariworks/reserve/storage'
// Existing adapters can still perform only the lock.
const legacyLock: Transaction['lock'] = async (): Promise<void> => {}
const readAndLock: Transaction['lock'] = async (resources, services): Promise<LockedCatalog> => ({
  resources: new Map(resources.map(id => [id, { id, quantity: 1, capacityMode: 'per-reservation', schedules: [] }])),
  services: new Map(services.map(id => [id, { id, duration: 60, durationType: 'fixed', requiredResources: [] }])),
})
void legacyLock
void readAndLock

import type { Settings } from '@akariworks/reserve'
import type { RuleSet, PolicySet, TransitionPolicy } from '@akariworks/reserve/extensions'
const settings: Settings = { pendingUntil: 'start' }
const confirm: TransitionPolicy = { code: 'confirm', actions: ['confirm'], allows: () => true }
const policies: PolicySet = { transition: [confirm] }
const shared: RuleSet = { constraints: { maxActivePerOwner: 2 }, policies }
createReserve({ storage: () => storage, settings, ...shared })
definePlugin({ name: 'clinic', ...shared })
// @ts-expect-error a request cannot change the owner locking protocol
reserve.forRequest({ scope: 's', principal: 'p', constraints: {} })
// @ts-expect-error all transition vetoes need a diagnostic code
definePlugin({ name: 'anonymous', policies: { transition: [() => true] } })
// @ts-expect-error grid configuration belongs to the host
definePlugin({ name: 'grid', settings })
// @ts-expect-error a factory expects a settings group
createReserveFactory(settings)
// @ts-expect-error the direct adapter groups timeouts under settings
createReservationEngine({ storage, actor: 'buyer', pendingMs: 1000 })
// @ts-expect-error host constraints belong under constraints
createReserve({ storage: () => storage, maxActivePerOwner: 2 })
// @ts-expect-error a host groups policies by family
createReserve({ storage: () => storage, policies: [bookingWindowPolicy({})] })
