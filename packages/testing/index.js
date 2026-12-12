// A serialized, copy-on-write store. Instances are isolated per tenant.
export function memoryStorage({ resources, services, beforeEnqueue, onRead }) {
  const copy = value => structuredClone(value)
  let state = { claims: new Map(), commands: new Map(), events: [] }
  let tail = Promise.resolve()
  const select = (rows, ids) => new Map(copy(rows.filter(row => ids.includes(row.id))).map(r => [r.id, r]))
  function reader(get) {
    return {
      services: async ids => { onRead?.('services'); return select(services, ids) },
      resources: async ids => { onRead?.('resources'); return select(resources, ids) },
      async busy(ids, from, to, now, exclude) {
        onRead?.('busy')
        const result = []
        for (const claim of get().claims.values()) {
          if (claim.id === exclude || ['released', 'cancelled'].includes(claim.status) ||
            (claim.status === 'held' && claim.expiresAt <= now)) continue
          for (const line of claim.lines) {
            if (ids.includes(line.resource) && line.blockedStart < to && line.blockedEnd > from) {
              result.push(copy(line))
            }
          }
        }
        return result
      },
    }
  }
  return {
    ...reader(() => state),
    inspect: () => copy(state),
    transaction(work) {
      const job = tail.then(async () => {
        const draft = copy(state)
        const result = await work({
          ...reader(() => draft),
          lock: async () => {},
          claim: async key => copy(draft.claims.get(key)),
          command: async (actor, key) => copy(draft.commands.get(JSON.stringify([actor, key]))),
          save: async claim => { draft.claims.set(claim.id, copy(claim)) },
          record: async (actor, key, row) => { draft.commands.set(JSON.stringify([actor, key]), copy(row)) },
          enqueue: async event => { await beforeEnqueue?.(event); draft.events.push(copy(event)) },
        })
        state = draft
        return result
      })
      tail = job.catch(() => {})
      return job
    },
  }
}
