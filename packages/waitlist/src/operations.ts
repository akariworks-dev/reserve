import { checkReplay } from '@akariworks/reserve/storage'
import type { Engine as BookingEngine } from '@akariworks/reserve-contracts'
import type { Receipt } from '@akariworks/reserve-contracts'
import type { Closed, EntryChange, Join, Offer, Waiting, WaitlistEntry } from '@akariworks/reserve-contracts/waitlist'
import type { Journal } from './adapter.js'
import type { OwnerQueue, QueueDiagnostic, Waitlist, WaitlistOptions } from './options.js'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { clockTime, ConfigurationError, createBookingFactory } from '@akariworks/reserve/adapter'
import { fields, id, requireThat, ReservationError } from '@akariworks/reserve-contracts'
import { validateBatchLimit, entryChange } from './inputs.js'
import { choiceOf, deadline, preference, queueId, selectPlan } from './preference.js'
import { delivery } from './delivery.js'
import { windowReads } from './windowReads.js'

export type EntryEvent = Parameters<Journal['enqueue']>[0]
export type NativeJournal = Omit<Journal, 'insert' | 'save' | 'enqueue' | 'page'> & {
  page(...args: Parameters<Journal['page']>): Promise<{ queue: string }[]>
  saveExpired(batch: { eventId: string; state: Closed<'expired'> }[]): Promise<void>
  tryNext: Journal['next']
  insert(event: EntryEvent, ...args: Parameters<Journal['insert']>): Promise<void>
  save(event: EntryEvent, ...args: Parameters<Journal['save']>): Promise<void>
}

type Transaction = Journal | NativeJournal
type Replay = { actor: string; key: string; intent: object }
// Command implementations work on entries. The outer command owns replay and recording.
type EntryMethods = 'read' | 'insert' | 'save' | 'next' | 'due'
type Entries = Pick<Journal, EntryMethods | 'enqueue'> | Pick<NativeJournal, EntryMethods | 'tryNext' | 'saveExpired'>
type Context = NonNullable<WaitlistOptions['context']>
type Operation = Parameters<Context>[1]
type Engine = (owner: string, operation: Operation, waiting?: Waiting) => { api: BookingEngine; timezone: string }
type Held = Receipt & { status: 'held'; expiresAt: number }

function checkHold(hold: Receipt | null | undefined, offer?: Offer): asserts hold is Held {
  if (hold?.status !== 'held' || !Number.isSafeInteger(hold.expiresAt) || (offer && hold.expiresAt !== offer.expiresAt))
    throw new Error('Inconsistent waitlist offer')
}

function eventFor(state: WaitlistEntry): EntryEvent {
  const { entryId, revision, status } = state
  return { eventId: randomUUID(), entryId, revision, status, expiresAt: state.status === 'offered' ? state.expiresAt : null }
}

type Run = <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>

export function bindQueue({ scope, ...config }: WaitlistOptions, transaction: Run): Waitlist {
  return compileQueue(config)(scope, transaction)
}

export function compileQueue(config: Omit<WaitlistOptions, 'scope'>) {
  for (const key of Object.keys(config)) {
    if (!['reserve', 'context', 'webhook'].includes(key)) throw new ConfigurationError('unknown_field', key)
  }
  const { reserve = {}, context = () => ({}), webhook } = config
  if (typeof context !== 'function') throw new ConfigurationError('invalid_input', 'context')
  const bind = createBookingFactory(reserve)
  const readClock = reserve.clock ?? Date.now
  const clock = () => clockTime(readClock())
  return (scope: string, transaction: Run) =>
    queue(id(scope), transaction, bind, context, clock, webhook)
}

function queue(
  scope: string,
  transaction: Run,
  bind: ReturnType<typeof createBookingFactory>,
  context: Context,
  clock: () => number,
  webhook: WaitlistOptions['webhook'],
): Waitlist {
  // Only callers with a stable key can retry a command. Polling still owns
  // a separate transaction for each offer and locks the current queue head.
  function command<T>(replay: Replay | null, work: (tx: Entries, engine: Engine) => Promise<T>): Promise<T> {
    if (replay) id(replay.key)
    return transaction(async tx => {
      const { store } = tx
      requireThat(store?.joined === true, 'joined_storage_required', 503)
      if (replay) {
        const { actor, key, intent } = replay
        const prior = checkReplay(await tx.replay(actor, key), row => isDeepStrictEqual(row.intent, intent))
        // The journal stores heterogeneous results. The exact action and intent select T.
        if (prior) return prior.receipt as T
      }
      function engine(owner: string, operation: Operation, waiting?: Waiting) {
        const request = context(owner, operation)
        requireThat(request && typeof request === 'object' && !('then' in request && request.then) &&
          !('scope' in request) && !('owner' in request), 'invalid_context')
        // Only the engine command uses the executor. The queue entry, quota
        // and replay namespace keep the same owner across a staff handoff.
        const { principal = owner, ...facts } = request
        // Custom journals and Payload may have per-read hooks.
        const storage = waiting?.window?.additionalRanges && !('enqueue' in tx) ? windowReads(store) : store
        const api = bind(() => storage, { ...facts, scope, owner, principal })
        return { api, timezone: facts.timezone ?? 'UTC' }
      }
      const result = await work(tx, engine)
      if (replay && result !== null) await tx.record(replay.actor, replay.key, replay.intent, result)
      return result
    })
  }

  async function save<T extends Exclude<WaitlistEntry, Waiting>>(tx: Entries, state: T,
    ...args: T extends Offer ? [Held] : []): Promise<T> {
    const event = eventFor(state)
    const hold = args[0] ?? null
    if ('enqueue' in tx) {
      await tx.save(state, hold)
      await tx.enqueue(event)
    } else await tx.save(event, state, hold)
    return state
  }

  function forOwner(owner: string, priority = 0): OwnerQueue {
    id(owner)
    requireThat(Number.isInteger(priority) && Math.abs(priority) <= 2147483647)
    async function read(tx: Pick<Journal, 'read'>, entryId: string, lock: boolean) {
      const row = await tx.read(owner, entryId, lock)
      requireThat(row, 'not_found', 404)
      return row
    }
    function transition(action: 'accept'): OwnerQueue['accept']
    function transition(action: 'decline'): OwnerQueue['decline']
    function transition(action: 'leave'): OwnerQueue['leave']
    function transition(action: 'accept' | 'decline' | 'leave') {
      return async (input: EntryChange) => {
        const { entryId, revision, key } = entryChange(input)
        return command({ actor: owner, key, intent: { action, entryId, revision } }, async (tx, engine) => {
          const { state, hold } = await read(tx, entryId, true)
          requireThat(state.revision === revision, 'stale_revision', 409)
          const next = { entryId, ...choiceOf(state), revision: revision + 1 }
          if (state.status === 'waiting' && action === 'leave')
            return save(tx, { ...next, status: 'withdrawn' })
          requireThat(state.status === 'offered', 'invalid_transition', 409)
          checkHold(hold, state)
          requireThat(clock() < hold.expiresAt, 'offer_expired', 409)
          const request = { id: hold.id, revision: hold.revision, key: randomUUID() }
          const { api } = engine(owner, action)
          if (action === 'accept') {
            const booking = await api.holds.convert(request)
            return save(tx, { entryId, plan: state.plan, revision: revision + 1, status: 'accepted', booking })
          }
          await api.holds.release(request)
          return save(tx, { ...next, status: action === 'leave' ? 'withdrawn' : 'declined' })
        })
      }
    }
    return {
      async join(input) {
        const choice = preference(input)
        return command({ actor: owner, key: input.key, intent: { action: 'join', ...choice } }, async tx => {
          const joined = clock()
          const due = deadline(choice)
          requireThat(due > joined, 'visit_started', 409)
          const state: Waiting = { entryId: randomUUID(), ...choice, revision: 1, status: 'waiting' }
          const event = eventFor(state)
          const queue = queueId(choice)
          if ('enqueue' in tx) {
            await tx.insert(state, owner, queue, priority, joined, due)
            await tx.enqueue(event)
          } else await tx.insert(event, state, owner, queue, priority, joined, due)
          return state
        })
      },
      async get(entryId) {
        id(entryId)
        return transaction(async tx => (await read(tx, entryId, false)).state)
      },
      accept: transition('accept'),
      decline: transition('decline'),
      leave: transition('leave'),
    }
  }

  async function match(input: Join) {
    const choice = preference(input)
    return matchEntry(queueId(choice), { actor: '', key: input.key, intent: { action: 'match', ...choice } })
  }

  async function matchEntry(queue: string, replay: Replay | null, diagnostic?: QueueDiagnostic): Promise<Offer | null> {
    try {
      return await command(replay, async (tx, engine) => {
        const now = clock()
        const row = !replay && 'tryNext' in tx && typeof tx.tryNext === 'function'
          ? await tx.tryNext(queue, now)
          : await tx.next(queue, now)
        if (!row) return null
        if (diagnostic && row.joinedAt !== undefined && Number.isSafeInteger(row.joinedAt))
          diagnostic.headAgeMs = Math.max(0, now - row.joinedAt)
        const { api, timezone } = engine(row.owner, 'match', row.state)
        const plan = await selectPlan(row.state, api, timezone, clock())
        if (!plan) {
          if (diagnostic) diagnostic.outcome = 'no_start'
          return null
        }
        const hold = await api.holds.create({ plan, key: randomUUID() })
        checkHold(hold)
        return save(tx, { entryId: row.state.entryId, plan, status: 'offered',
          revision: row.state.revision + 1, expiresAt: hold.expiresAt }, hold)
      })
    } catch (error) {
      // A failed engine command aborts the joined transaction. Retry only after rollback.
      if (error instanceof ReservationError && error.code === 'slot_taken') {
        if (diagnostic) diagnostic.outcome = 'slot_taken'
        return null
      }
      throw error
    }
  }

  async function expire(input: Parameters<Waitlist['expire']>[0]) {
    fields(input, ['key', 'limit'])
    const { limit = 50 } = input
    validateBatchLimit(limit)
    return command({ actor: '', key: input.key, intent: { action: 'expire', limit } }, tx => expireDue(tx, limit))
  }

  async function expireDue(tx: Entries, limit: number) {
    const expired = (await tx.due(clock(), limit)).map(({ state }): Closed<'expired'> => ({
      entryId: state.entryId, ...choiceOf(state), revision: state.revision + 1, status: 'expired',
    }))
    if (expired.length > 1 && 'saveExpired' in tx) {
      await tx.saveExpired(expired.map(state => ({ state, eventId: randomUUID() })))
    } else {
      for (const state of expired) await save(tx, state)
    }
    return expired
  }

  async function poll(input: Parameters<Waitlist['poll']>[0] = {}) {
    fields(input, ['after', 'limit', 'diagnostics'])
    requireThat(input.diagnostics === undefined || typeof input.diagnostics === 'boolean')
    const diagnostics: QueueDiagnostic[] | undefined = input.diagnostics ? [] : undefined
    const { after = '', limit = 25 } = input
    requireThat(typeof after === 'string' && (after === '' || /^[a-f0-9]{64}$/.test(after)))
    validateBatchLimit(limit)
    const expired = await transaction(tx => expireDue(tx, limit))
    const rows = await transaction(tx => tx.page(after, clock(), limit))
    const offers = []
    const errors = []
    for (const { queue } of rows) {
      // A missed head may have changed, expired or been locked since paging.
      const detail: QueueDiagnostic | undefined = diagnostics && { queue, outcome: 'deferred' }
      try {
        const offer = await matchEntry(queue, null, detail)
        if (offer) {
          if (detail) detail.outcome = 'offered'
          offers.push(offer)
        }
      } catch (error) {
        if (!(error instanceof ReservationError)) throw error
        if (detail) {
          detail.outcome = 'error'
          detail.code = error.code
        }
        errors.push({ queue, code: error.code })
      }
      if (detail) diagnostics?.push(detail)
    }
    return { expired, offers, errors, ...(diagnostics && { diagnostics }), after: rows.length === limit ? rows[limit - 1].queue : null }
  }

  return { forOwner, match, expire, poll, drain: delivery(transaction, scope, clock, webhook) }
}
