const eq = equals => ({ equals })

// The caller serializes mutations per scope on the same connection as the engine.
export function waitlistJournal(store, { identity, one, insert, update, list }) {
  const entry = entryId => one(identity('entry', entryId))
  const eventKey = (entryId, revision) => identity('event', entryId, revision)
  const waiting = now => ({ kind: eq('waiting'), dueAt: { greater_than: now } })
  return {
    store,
    async replay(actor, key) {
      return (await one(identity('command', actor, key)))?.body
    },
    record(actor, key, intent, receipt) {
      return insert({ kind: 'command', identity: identity('command', actor, key), body: { intent, receipt } })
    },
    async read(owner, entryId) {
      const row = await entry(entryId)
      if (row?.body.owner === owner) return row.body
    },
    insert(state, owner, queue, priority, joinedAt, dueAt) {
      return insert({ identity: identity('entry', state.entryId), entryRef: state.entryId,
        kind: state.status, queueRef: queue, priority, joinedAt, dueAt, body: { owner, state } })
    },
    async save(state, hold) {
      const row = await entry(state.entryId)
      await update(row.id, { kind: state.status, dueAt: hold?.expiresAt ?? null,
        body: { owner: row.body.owner, hold, state } })
    },
    async next(queue, now) {
      const [row] = await list({ ...waiting(now), queueRef: eq(queue) }, ['-priority', 'joinedAt', 'entryRef'], 1)
      return row?.body
    },
    async due(now, limit) {
      const rows = await list({ kind: { in: ['waiting', 'offered'] }, dueAt: { less_than_equal: now } },
        ['dueAt', 'entryRef'], limit)
      return rows.map(row => row.body)
    },
    async page(after, now, limit) {
      const result = []
      while (result.length < limit) {
        const [row] = await list({ ...waiting(now), ...(after && { queueRef: { greater_than: after } }) }, 'queueRef', 1)
        if (!row) break
        after = row.queueRef
        result.push({ queue: after, state: row.body.state })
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
      const { event, attempts } = row.body
      const current = (await entry(event.entryId)).body.state.status
      await update(row.id, { dueAt: until, body: { event, token, attempts: attempts + 1 } })
      return { event, attempts: attempts + 1, current }
    },
    async finish(eventId, token, outcome, dueAt) {
      const [row] = await list({ kind: eq('deliver'), entryRef: eq(eventId) }, 'identity', 1)
      if (!row || row.body.token !== token) return false
      const { event, attempts } = row.body
      await update(row.id, { kind: dueAt === null ? 'finished' : 'deliver', dueAt, body: { event, attempts, outcome } })
      if (dueAt === null) {
        const next = await one(eventKey(event.entryId, event.revision + 1))
        if (next?.kind === 'blocked') await update(next.id, { kind: 'deliver', dueAt: 0 })
      }
      return true
    },
  }
}
