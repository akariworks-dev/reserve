import type { DeliveryWriter, LeaseWriter } from './capabilities.js'
import type {
  DrainOptions,
  EventConsumer,
  OutboxReport,
  ReservationEvent,
  ReserveOptions,
  Storage,
  Transaction,
} from './types.js'
import { registerConsumers, type Handlers } from './plugins.js'
import { configurationFields } from './configuration.js'
import { id, requireThat } from '@akariworks/reserve-contracts'
import { retryPolicy, isPermanentDeliveryError } from './retry.js'
import { observeDelivery } from './observability.js'
import { acknowledge, deliveryKey, independentStorage } from './outbox.js'

type WorkerOptions = Pick<ReserveOptions, 'storage' | 'clock' | 'delivery' | 'observe'>
type Dispatch = { scope: string; event: ReservationEvent; signal?: AbortSignal }

async function dispatchAll(
  names: Iterable<string>,
  signal: AbortSignal | undefined,
  send: (name: string) => Promise<unknown>,
) {
  const errors: unknown[] = []
  for (const name of names) {
    signal?.throwIfAborted()
    try {
      await send(name)
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, 'Delivery failed')
}

// Hosts with their own delivery journal can still use the stateless dispatcher.
export function createEventDispatcher(consumers: readonly EventConsumer[], worker?: WorkerOptions) {
  const handlers = registerConsumers(consumers)
  requireThat(handlers.size > 0, 'invalid_consumers')
  if (worker) {
    const bind = compileDelivery(handlers, worker)
    requireThat(bind, 'invalid_consumers')
    return bind(worker.storage).dispatch
  }
  return async function dispatch({ scope, event, signal }: Dispatch) {
    id(scope)
    const eventId = id(event.eventId)
    const snapshot = Object.freeze({ ...event })
    await dispatchAll(handlers.keys(), signal, async (name) =>
      handlers.get(name)!(snapshot, {
        scope,
        signal,
        deliveryId: deliveryKey(scope, eventId, name),
      }),
    )
  }
}

function deliverySettings({ delivery = {}, clock = Date.now, observe }: Omit<WorkerOptions, 'storage'>) {
  configurationFields(delivery, 'delivery', [
    'leaseMs',
    'retryMs',
    'maxRetryMs',
    'maxAttempts',
    'jitter',
  ])
  const { leaseMs = 30000, retryMs = 0 } = delivery
  requireThat(
    Number.isSafeInteger(leaseMs) && leaseMs > 0 && Number.isSafeInteger(retryMs) && retryMs >= 0,
    'invalid_delivery',
  )
  const retry = retryPolicy(delivery)
  return { clock, observe, retry, leaseMs, retryMs }
}

export function compileDelivery(handlers: Handlers, options: Omit<WorkerOptions, 'storage'>) {
  const settings = deliverySettings(options)
  if (handlers.size === 0) return
  return (open: WorkerOptions['storage']) => createDeliveryWorker(open, handlers, settings)
}

function createDeliveryWorker(
  open: WorkerOptions['storage'],
  handlers: Handlers,
  { clock, observe, retry, leaseMs, retryMs }: ReturnType<typeof deliverySettings>,
) {
  function time(offset = 0) {
    const now = clock() + offset
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    return now
  }

  const attempt = observeDelivery(observe, send)

  async function send(
    store: Storage,
    scope: string,
    eventId: string,
    name: string,
    signal: AbortSignal | undefined,
    polling: boolean,
  ) {
    const key = deliveryKey(scope, eventId, name)
    const token = globalThis.crypto.randomUUID()
    const event = await store.transaction(async (tx: LeaseWriter) => {
      await tx.lockKey('delivery', key)
      const pair = polling && tx.deliveryWithEvent ? await tx.deliveryWithEvent(key, eventId) : undefined
      const state = pair ? pair.state : await tx.delivery(key)
      if (state?.status === 'delivered') return
      if (polling && state?.status === 'dead') return
      requireThat(state?.status !== 'dead', 'delivery_stopped', 409)
      const job = state?.job
      // A poll returns candidates only. A second worker may have acquired the
      // lease or deferred this consumer since the batch was read.
      if (polling) {
        requireThat(job, 'inconsistent_outbox', 503)
        if (job.dueAt === null || job.dueAt > time()) return
      }
      requireThat(job?.dueAt !== null, 'prior_delivery_pending', 409)
      const row = pair ? pair.event : await tx.event(eventId)
      requireThat(row && row.eventId === eventId, 'event_not_found', 404)
      if (job)
        requireThat(
          job.claimId === row.id &&
            job.revision === row.revision &&
            job.eventId === eventId &&
            job.consumer === name,
          'inconsistent_outbox',
          503,
        )
      const now = time()
      requireThat(state?.status !== 'leased' || state.until <= now, 'delivery_in_progress', 409)
      requireThat(state?.status !== 'retry' || state.after <= now, 'retry_later', 409)
      const until = now + leaseMs
      requireThat(Number.isSafeInteger(until), 'invalid_clock')
      await tx.setDelivery(key, {
        status: 'leased',
        token,
        until,
        ...(job && { job: { ...job, dueAt: until } }),
      })
      return row
    })
    if (!event) return false
    async function finish(success: boolean, permanent = false) {
      await store.transaction(async (tx: DeliveryWriter) => {
        await tx.lockKey('delivery', key)
        const state = await tx.delivery(key)
        requireThat(state?.status === 'leased' && state.token === token, 'delivery_lease_lost', 409)
        const { job } = state
        if (success) return acknowledge(tx, scope, key, time(), job)
        if (job && !signal?.aborted) return tx.setDelivery(key, retry(job, time(), permanent))
        const after = time(retryMs)
        await tx.setDelivery(key, {
          status: 'retry',
          after,
          ...(job && { job: { ...job, dueAt: after } }),
        })
      })
    }
    // Never call external code with a DB transaction open.
    try {
      signal?.throwIfAborted()
      await handlers.get(name)!(Object.freeze({ ...event }), { scope, signal, deliveryId: key })
    } catch (error) {
      await finish(false, isPermanentDeliveryError(error))
      throw error
    }
    await finish(true)
    return true
  }

  async function dispatch({ scope, event, signal }: Dispatch) {
    const eventId = id(event.eventId)
    const store = independentStorage(open(id(scope)))
    await dispatchAll(handlers.keys(), signal, (name) =>
      attempt(store, scope, eventId, name, signal, false),
    )
  }

  // Bounded polling. Never replay the entire events table on a new installation.
  async function drainOutbox({ scope, limit = 25, signal }: DrainOptions): Promise<OutboxReport> {
    requireThat(Number.isSafeInteger(limit) && limit > 0 && limit <= 100, 'invalid_limit')
    signal?.throwIfAborted()
    const store = independentStorage(open(id(scope)))
    const jobs = await store.transaction((tx: Pick<Transaction, 'dueDeliveries'>) =>
      tx.dueDeliveries([...handlers.keys()], time(), limit),
    )
    const result: OutboxReport = { delivered: 0, skipped: 0, failures: [] }
    for (const { eventId, consumer } of jobs) {
      signal?.throwIfAborted()
      try {
        if (await attempt(store, scope, eventId, consumer, signal, true)) result.delivered++
        else result.skipped++
      } catch (error) {
        signal?.throwIfAborted()
        result.failures.push({ eventId, consumer, error })
      }
    }
    // A handler may have completed successfully while cancellation was requested.
    // Keep its acknowledgment, but report cancellation even for the last item.
    signal?.throwIfAborted()
    return result
  }
  return { dispatch, drainOutbox }
}
