import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { createReserveFactory } from '@akariworks/reserve'
import { fields, id, requireThat, ReservationError } from '@akariworks/reserve-contracts'
import { choiceOf, deadline, preference, queueId, selectPlan } from './preference.js'
import { delivery } from './delivery.js'

function writeTogether(tx, method, event, ...args) {
  return tx[method](event, ...args)
}

export function bindQueue({ scope, reserve = {}, context = () => ({}), webhook }, transaction, write = writeTogether) {
  id(scope)
  const bind = createReserveFactory(reserve)
  const readClock = reserve.clock ?? Date.now
  function clock(offset = 0) {
    const now = readClock()
    requireThat(Number.isSafeInteger(now) && Number.isSafeInteger(now + offset), 'invalid_clock')
    return now + offset
  }
  function command(actor, key, intent, work) {
    id(key)
    return transaction(async tx => {
      const prior = await tx.replay(actor, key)
      if (prior) {
        requireThat(isDeepStrictEqual(prior.intent, intent), 'key_reused', 409)
        return prior.receipt
      }
      function engine(owner) {
        const request = context(owner)
        requireThat(request && typeof request === 'object' && !request.then, 'invalid_context')
        const api = bind(() => tx.store).forRequest({ ...request, scope, owner, principal: owner })
        return { api, timezone: request.timezone ?? 'UTC' }
      }
      const result = await work(tx, engine)
      if (result !== null) await tx.record(actor, key, intent, result)
      return result
    })
  }

  async function persist(tx, method, state, ...args) {
    const { entryId, revision, status, expiresAt = null } = state
    const event = { eventId: randomUUID(), entryId, revision, status, expiresAt }
    await write(tx, method, event, state, ...args)
    return state
  }

  function save(tx, state, hold = null) {
    return persist(tx, 'save', state, hold)
  }

  function forOwner(owner, priority = 0) {
    id(owner)
    requireThat(Number.isInteger(priority) && Math.abs(priority) <= 2147483647)
    async function read(tx, entryId, lock) {
      const row = await tx.read(owner, id(entryId), lock)
      requireThat(row, 'not_found', 404)
      return row
    }
    const transition = action => async input => {
      fields(input, ['entryId', 'revision', 'key'])
      const { entryId, revision, key } = input
      id(entryId)
      requireThat(Number.isSafeInteger(revision) && revision > 0)
      return command(owner, key, { action, entryId, revision }, async (tx, engine) => {
        const { state, hold } = await read(tx, entryId, true)
        requireThat(state.revision === revision, 'stale_revision', 409)
        const next = { entryId, ...choiceOf(state), revision: revision + 1 }
        if (state.status === 'waiting' && action === 'leave')
          return save(tx, { ...next, status: 'withdrawn' })
        requireThat(state.status === 'offered', 'invalid_transition', 409)
        if (hold?.status !== 'held' || !Number.isSafeInteger(hold.expiresAt) || hold.expiresAt !== state.expiresAt)
          throw new Error('Inconsistent waitlist offer')
        requireThat(clock() < hold.expiresAt, 'offer_expired', 409)
        const request = { id: hold.id, revision: hold.revision, key: randomUUID() }
        const { api } = engine(owner)
        if (action === 'accept') {
          const booking = await api.holds.convert(request)
          return save(tx, { ...next, status: 'accepted', booking })
        }
        await api.holds.release(request)
        return save(tx, { ...next, status: action === 'leave' ? 'withdrawn' : 'declined' })
      })
    }
    return {
      async join(input) {
        const choice = preference(input)
        return command(owner, input.key, { action: 'join', ...choice }, async tx => {
          const joined = clock()
          const due = deadline(choice)
          requireThat(due > joined, 'visit_started', 409)
          const state = { entryId: randomUUID(), ...choice, revision: 1, status: 'waiting' }
          return persist(tx, 'insert', state, owner, queueId(choice), priority, joined, due)
        })
      },
      get: entryId => transaction(async tx => (await read(tx, entryId, false)).state),
      accept: transition('accept'),
      decline: transition('decline'),
      leave: transition('leave'),
    }
  }

  async function matchEntry(input, polling) {
    const choice = preference(input)
    try {
      return await command('', input.key, { action: 'match', ...choice }, async (tx, engine) => {
        const queue = queueId(choice)
        const row = polling && tx.tryNext ? await tx.tryNext(queue, clock()) : await tx.next(queue, clock())
        if (!row) return null
        const { api, timezone } = engine(row.owner)
        const plan = await selectPlan(row.state, api, timezone, clock())
        if (!plan) return null
        const hold = await api.holds.create({ plan, key: randomUUID() })
        return save(tx, { entryId: row.state.entryId, plan, status: 'offered',
          revision: row.state.revision + 1, expiresAt: hold.expiresAt }, hold)
      })
    } catch (error) {
      // A failed engine command aborts the joined transaction. Retry only after rollback.
      if (error instanceof ReservationError && error.code === 'slot_taken') return null
      throw error
    }
  }

  async function expire(input) {
    fields(input, ['key', 'limit'])
    const limit = input.limit ?? 50
    requireThat(Number.isInteger(limit) && limit >= 1 && limit <= 100)
    return command('', input.key, { action: 'expire', limit }, tx => expireDue(tx, limit))
  }

  async function expireDue(tx, limit) {
    const expired = []
    for (const { state } of await tx.due(clock(), limit)) {
      expired.push(await save(tx, { entryId: state.entryId, ...choiceOf(state),
        revision: state.revision + 1, status: 'expired' }))
    }
    return expired
  }

  async function poll({ after = '', limit = 25 } = {}) {
    requireThat(typeof after === 'string' && (after === '' || /^[a-f0-9]{64}$/.test(after)))
    requireThat(Number.isInteger(limit) && limit >= 1 && limit <= 100)
    const expired = await transaction(tx => expireDue(tx, limit))
    const rows = await transaction(tx => tx.page(after, clock(), limit))
    const offers = []
    const errors = []
    for (const { queue, state } of rows) {
      try {
        const offer = await matchEntry({ key: randomUUID(), ...choiceOf(state) }, true)
        if (offer) offers.push(offer)
      } catch (error) {
        if (!(error instanceof ReservationError)) throw error
        errors.push({ queue, code: error.code })
      }
    }
    return { expired, offers, errors, after: rows.length === limit ? rows.at(-1).queue : null }
  }

  return { forOwner, match: input => matchEntry(input, false), expire, poll, drain: delivery(transaction, scope, clock, webhook) }
}
