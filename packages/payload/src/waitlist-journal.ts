import type { Journal } from '@akariworks/reserve-waitlist/adapter'
import type { Waiting, WaitlistEntry } from '@akariworks/reserve-contracts/waitlist'
import type { Where } from 'payload'

type Command = { kind: 'command'; body: NonNullable<Awaited<ReturnType<Journal['replay']>>> }
type Entry = { kind: WaitlistEntry['status']; body: { owner: string } & NonNullable<Awaited<ReturnType<Journal['read']>>> }
type Delivery = {
  kind: 'blocked' | 'deliver' | 'finished'
  body: { event: Parameters<Journal['enqueue']>[0]; attempts: number; token?: string; outcome?: string }
}
type Row = { id: string | number; identity: string; queueRef?: string; joinedAt?: number } & (Command | Entry | Delivery)
type Context = {
  canReuseEntry(): boolean
  identity(...parts: (string | number)[]): string
  one(key: string): Promise<Row | undefined>
  list(where: Where, sort: string | string[], limit: number): Promise<Row[]>
  insert(data: { identity: string } & (Command | (Entry & {
    entryRef: string; queueRef: string; priority: number; joinedAt: number; dueAt: number
  }) | (Delivery & { entryRef: string; dueAt: number | null }))): Promise<unknown>
  update(id: Row['id'], data: (Entry | Partial<Delivery>) & { dueAt: number | null }): Promise<unknown>
}

function waitingEntry(row: Row): { owner: string; state: Waiting } {
  if (row.kind !== 'waiting' || row.body.state.status !== 'waiting') throw Error('Expected waiting entry')
  return { owner: row.body.owner, state: row.body.state }
}

const eq = (equals: string) => ({ equals })

// The caller serializes mutations per scope on the same connection as the engine.
export function waitlistJournal(store: Journal['store'], { identity, one, insert, update, list, canReuseEntry }: Context): Journal {
  // The scoped journal lock spans selection and save. Only the document ID
  // and immutable owner can be reused. Never answer a state read from here.
  const targets = new Map<string, { id: Row['id']; owner: string }>()
  function remember(row: Pick<Row, 'id' | 'identity' | 'body'>) {
    if ('state' in row.body && canReuseEntry())
      targets.set(row.identity, { id: row.id, owner: row.body.owner })
  }
  async function entry(entryId: string) {
    const row = await one(identity('entry', entryId))
    if (!row) return
    if (!('state' in row.body)) throw Error('Expected waitlist entry')
    return { id: row.id, identity: row.identity, body: row.body }
  }
  const eventKey = (entryId: string, revision: number) => identity('event', entryId, revision)
  const waiting = (now: number) => ({ kind: eq('waiting'), dueAt: { greater_than: now } })
  return {
    store,
    async replay(actor, key) {
      const row = await one(identity('command', actor, key))
      if (!row) return
      if (row.kind !== 'command') throw Error('Expected waitlist command')
      return row.body
    },
    record(actor, key, intent, receipt) {
      return insert({ kind: 'command', identity: identity('command', actor, key), body: { intent, receipt } })
    },
    async read(owner, entryId, lock) {
      const row = await entry(entryId)
      if (row?.body.owner !== owner) return
      if (lock) remember(row)
      return row.body
    },
    insert(state, owner, queue, priority, joinedAt, dueAt) {
      return insert({ identity: identity('entry', state.entryId), entryRef: state.entryId,
        kind: state.status, queueRef: queue, priority, joinedAt, dueAt, body: { owner, state } })
    },
    async save(state, hold) {
      const key = identity('entry', state.entryId)
      let target = targets.get(key)
      targets.delete(key)
      if (!target || !canReuseEntry()) {
        const row = await entry(state.entryId)
        if (!row) throw Error('Missing waitlist entry')
        target = { id: row.id, owner: row.body.owner }
      }
      await update(target.id, { kind: state.status, dueAt: hold?.expiresAt ?? null,
        body: { owner: target.owner, hold, state } })
    },
    async next(queue, now) {
      const [row] = await list({ ...waiting(now), queueRef: eq(queue) }, ['-priority', 'joinedAt', 'entryRef'], 1)
      if (!row) return
      const head = waitingEntry(row)
      remember(row)
      return { ...head, joinedAt: row.joinedAt }
    },
    async due(now, limit) {
      const rows = await list({ kind: { in: ['waiting', 'offered'] }, dueAt: { less_than_equal: now } },
        ['dueAt', 'entryRef'], limit)
      return rows.map(row => {
        if (row.kind !== 'waiting' && row.kind !== 'offered') throw Error('Expected expirable entry')
        remember(row)
        return row.body
      })
    },
    async page(after, now, limit) {
      const result = []
      while (result.length < limit) {
        const cursor = after
        const rows = await list({ ...waiting(now), ...(cursor && { queueRef: { greater_than: cursor } }) },
          'queueRef', limit - result.length)
        if (!rows.length) break
        // Several entries can share a queue. Skip its entire tail on the next
        // read. next() still resolves the priority head under the scope lock.
        for (const row of rows) {
          if (!row.queueRef || row.queueRef === cursor) throw Error('Invalid waitlist cursor')
          if (row.queueRef === after) continue
          after = row.queueRef
          result.push({ queue: after, state: waitingEntry(row).state })
        }
      }
      return result
    },
    async enqueue(event) {
      const { entryId, revision } = event
      const previous = revision > 1 && await one(eventKey(entryId, revision - 1))
      const blocked = previous && previous.kind !== 'finished'
      return insert({ identity: eventKey(entryId, revision), kind: blocked ? 'blocked' : 'deliver',
        entryRef: event.eventId, dueAt: blocked ? null : 0, body: { event, attempts: 0 } })
    },
    async claim(now, until, token) {
      const [row] = await list({ kind: eq('deliver'), dueAt: { less_than_equal: now } }, ['dueAt', 'identity'], 1)
      if (!row) return
      if (row.kind !== 'deliver') throw Error('Expected pending delivery')
      const { event, attempts } = row.body
      const source = await entry(event.entryId)
      if (!source) throw Error('Missing waitlist entry')
      const current = source.body.state.status
      await update(row.id, { dueAt: until, body: { event, token, attempts: attempts + 1 } })
      return { event, attempts: attempts + 1, current }
    },
    async finish(eventId, token, outcome, dueAt) {
      const [row] = await list({ kind: eq('deliver'), entryRef: eq(eventId) }, 'identity', 1)
      if (!row || row.kind !== 'deliver' || row.body.token !== token) return false
      const { event, attempts } = row.body
      const spent = outcome === 'interrupted' ? attempts - 1 : attempts
      await update(row.id, { kind: dueAt === null ? 'finished' : 'deliver', dueAt, body: { event, attempts: spent, outcome } })
      if (dueAt === null) {
        const next = await one(eventKey(event.entryId, event.revision + 1))
        if (next?.kind === 'blocked') await update(next.id, { kind: 'deliver', dueAt: 0 })
      }
      return true
    },
  }
}
