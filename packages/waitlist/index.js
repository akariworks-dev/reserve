import { createHash, randomUUID } from 'node:crypto'
import { createReserveFactory, fields, id, normalizePlan, requireThat, ReservationError } from '@akariworks/reserve'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'

export async function installWaitlist(pool) {
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS reserve_waitlist;
    CREATE TABLE IF NOT EXISTS reserve_waitlist.entries (
      scope text NOT NULL, entry_id text NOT NULL, owner_id text NOT NULL,
      queue text NOT NULL, priority integer NOT NULL, joined_at bigint NOT NULL,
      state jsonb NOT NULL, hold jsonb, due_at bigint,
      PRIMARY KEY (scope, entry_id)
    );
    CREATE INDEX IF NOT EXISTS waiting_order ON reserve_waitlist.entries
      (scope, queue, priority DESC, joined_at, entry_id) WHERE state->>'status'='waiting';
    CREATE INDEX IF NOT EXISTS due_entries ON reserve_waitlist.entries
      (scope, due_at, entry_id) WHERE due_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS reserve_waitlist.commands (
      scope text NOT NULL, actor text NOT NULL, command_key text NOT NULL,
      intent jsonb NOT NULL, receipt jsonb NOT NULL,
      PRIMARY KEY (scope, actor, command_key)
    );
    CREATE TABLE IF NOT EXISTS reserve_waitlist.outbox (
      event_id uuid PRIMARY KEY, scope text NOT NULL, entry_id text NOT NULL,
      revision integer NOT NULL, status text NOT NULL, expires_at bigint,
      UNIQUE (scope, entry_id, revision),
      FOREIGN KEY (scope, entry_id) REFERENCES reserve_waitlist.entries
    )`)
}

function queue(plan) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex')
}

function change(input) {
  fields(input, ['entryId', 'revision', 'key'])
  requireThat(Number.isSafeInteger(input.revision) && input.revision > 0)
  return { entryId: id(input.entryId), revision: input.revision }
}

// The host supplies identity and policy. Never expose the worker interface to customers.
export function createWaitlist({ pool, scope, reserve = {}, context = () => ({}) }) {
  id(scope)
  const bind = createReserveFactory(reserve)
  const clock = reserve.clock ?? Date.now
  function command(actor, key, intent, work) {
    id(key)
    return withPostgresTransaction(pool, async ({ client, storage }) => {
      const store = storage(scope)
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [JSON.stringify(['reserve_waitlist.commands', scope, actor, key])])
      const params = [scope, actor, key, intent]
      const { rows: [prior] } = await client.query(`
        SELECT intent=$4::jsonb AS matches, receipt FROM reserve_waitlist.commands
        WHERE scope=$1 AND actor=$2 AND command_key=$3`, params)
      if (prior) {
        requireThat(prior.matches, 'key_reused', 409)
        return prior.receipt
      }
      function holds(owner) {
        const request = context(owner)
        requireThat(request && typeof request === 'object' && !request.then, 'invalid_context')
        return bind(() => store).forRequest({
          ...request, scope, owner, principal: owner,
        }).holds
      }
      const result = await work(client, holds)
      if (result === null) return null
      await client.query(`
        INSERT INTO reserve_waitlist.commands (scope, actor, command_key, intent, receipt)
        VALUES ($1,$2,$3,$4,$5)`, [...params, JSON.stringify(result)])
      return result
    })
  }

  async function save(client, state, hold = null) {
    const { entryId } = state
    await client.query(`
      UPDATE reserve_waitlist.entries SET state=$3, hold=$4, due_at=$5
      WHERE scope=$1 AND entry_id=$2`, [scope, entryId, state, hold, hold?.expiresAt ?? null])
    return enqueue(client, state, hold)
  }

  async function enqueue(client, state, hold) {
    const { entryId, revision, status } = state
    await client.query(`
      INSERT INTO reserve_waitlist.outbox (event_id, scope, entry_id, revision, status, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6)`, [randomUUID(), scope, entryId, revision, status, hold?.expiresAt ?? null])
    return state
  }

  function forOwner(owner, priority = 0) {
    id(owner)
    requireThat(Number.isInteger(priority) && Math.abs(priority) <= 2147483647)
    async function read(db, entryId, lock) {
      const { rows: [row] } = await db.query(`
        SELECT state, hold FROM reserve_waitlist.entries
        WHERE scope=$1 AND owner_id=$2 AND entry_id=$3` + (lock ? ' FOR UPDATE' : ''),
      [scope, owner, id(entryId)])
      requireThat(row, 'not_found', 404)
      return row
    }
    const transition = action => async input => {
      const { entryId, revision } = change(input)
      return command(owner, input.key, { action, entryId, revision }, async (client, holds) => {
        const { state, hold } = await read(client, entryId, true)
        requireThat(state.revision === revision, 'stale_revision', 409)
        const next = { entryId, plan: state.plan, revision: revision + 1 }
        if (state.status === 'waiting' && action === 'leave')
          return save(client, { ...next, status: 'withdrawn' })
        requireThat(state.status === 'offered', 'invalid_transition', 409)
        requireThat(clock() < hold.expiresAt, 'offer_expired', 409)
        const request = { id: hold.id, revision: hold.revision, key: randomUUID() }
        if (action === 'accept') {
          const booking = await holds(owner).convert(request)
          return save(client, { ...next, status: 'accepted', booking })
        }
        await holds(owner).release(request)
        return save(client, { ...next, status: action === 'leave' ? 'withdrawn' : 'declined' })
      })
    }
    return {
      async join(input) {
        fields(input, ['plan', 'key'])
        const plan = normalizePlan(input.plan)
        return command(owner, input.key, { action: 'join', plan }, async client => {
          const joined = clock()
          const start = Math.min(...plan.steps.map(step => Date.parse(step.startTime)))
          requireThat(start > joined, 'visit_started', 409)
          const entryId = randomUUID()
          const state = { entryId, plan, revision: 1, status: 'waiting' }
          await client.query(`
            INSERT INTO reserve_waitlist.entries (scope, entry_id, owner_id, queue, priority, joined_at, state, due_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [scope, entryId, owner, queue(plan), priority, joined, state, start])
          return enqueue(client, state)
        })
      },
      async get(entryId) {
        return (await read(pool, entryId, false)).state
      },
      accept: transition('accept'),
      decline: transition('decline'),
      leave: transition('leave'),
    }
  }

  async function match(input) {
    fields(input, ['key', 'plan'])
    const plan = normalizePlan(input.plan)
    try {
      return await command('', input.key, { action: 'match', plan }, async (client, holds) => {
        // Wait for the first candidate. SKIP LOCKED could bypass a higher priority entry.
        const { rows: [row] } = await client.query(`
          SELECT state, owner_id FROM reserve_waitlist.entries
          WHERE scope=$1 AND queue=$2 AND state->>'status'='waiting' AND due_at>$3
          ORDER BY priority DESC, joined_at, entry_id LIMIT 1 FOR UPDATE`, [scope, queue(plan), clock()])
        if (!row) return null
        const hold = await holds(row.owner_id).create({ plan: row.state.plan, key: randomUUID() })
        return save(client, { ...row.state, status: 'offered',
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
    return command('', input.key, { action: 'expire', limit }, client => expireDue(client, limit))
  }

  async function expireDue(client, limit) {
    const { rows } = await client.query(`
      SELECT state FROM reserve_waitlist.entries
      WHERE scope=$1 AND due_at <= $2
      ORDER BY due_at, entry_id LIMIT $3 FOR UPDATE SKIP LOCKED`,
    [scope, clock(), limit])
    const expired = []
    for (const { state } of rows) {
      // Expired holds already consume no capacity in Reserve.
      expired.push(await save(client, { entryId: state.entryId, plan: state.plan,
        revision: state.revision + 1, status: 'expired' }))
    }
    return expired
  }

  // A page is advisory. Each plan is checked again under its own transaction.
  async function poll({ after = '', limit = 25 } = {}) {
    requireThat(typeof after === 'string' && (after === '' || /^[a-f0-9]{64}$/.test(after)))
    requireThat(Number.isInteger(limit) && limit >= 1 && limit <= 100)
    const expired = await withPostgresTransaction(pool, ({ client }) => expireDue(client, limit))
    const { rows } = await pool.query(`
      SELECT DISTINCT ON (queue) queue, state->'plan' AS plan FROM reserve_waitlist.entries
      WHERE scope=$1 AND queue>$2 AND state->>'status'='waiting' AND due_at>$3
      ORDER BY queue, priority DESC, joined_at, entry_id LIMIT $4`, [scope, after, clock(), limit])
    const offers = []
    const errors = []
    for (const { queue, plan } of rows) {
      try {
        const offer = await match({ key: randomUUID(), plan })
        if (offer) offers.push(offer)
      } catch (error) {
        if (!(error instanceof ReservationError)) throw error
        errors.push({ queue, code: error.code })
      }
    }
    return { expired, offers, errors, after: rows.length === limit ? rows.at(-1).queue : null }
  }

  return { forOwner, match, expire, poll }
}
