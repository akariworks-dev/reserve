import { ReservationError } from '@akariworks/reserve-contracts'

// A serialized, copy-on-write store. Instances are isolated per scope.
export function memoryStorage({ resources, services, beforeEnqueue, onRead }) {
  const copy = value => structuredClone(value)
  let state = { claims: new Map(), commands: new Map(), events: [], deliveries: new Map() }
  let catalog = { services, resources }
  let tail = Promise.resolve()
  const select = (rows, ids) => new Map(copy(rows.filter(row => ids.includes(row.id))).map(r => [r.id, r]))
  function reader(get, data) {
    return {
      ownerClaims: async actor => copy([...get().claims.values()].filter(c => c.actor === actor)),
      claim: async key => copy(get().claims.get(key)),
      services: async ids => { onRead?.('services'); return select(data().services, ids) },
      resources: async ids => { onRead?.('resources'); return select(data().resources, ids) },
      async busy(ids, from, to, now, exclude) {
        onRead?.('busy')
        const result = []
        for (const claim of get().claims.values()) {
          if ((exclude instanceof Set ? exclude.has(claim.id) : claim.id === exclude) || ['released', 'cancelled'].includes(claim.status) ||
            (claim.expiresAt !== null && claim.expiresAt <= now)) continue
          for (const line of claim.lines) {
            if (ids.includes(line.resource) && line.blockedStart < to && line.blockedEnd > from) {
              result.push({ ...copy(line), expiresAt: claim.expiresAt })
            }
          }
        }
        return result
      },
    }
  }
  return {
    ...reader(() => state, () => catalog),
    inspect: () => copy(state),
    transaction(work) {
      const job = tail.then(async () => {
        const draft = copy(state)
        let changes
        const edit = kind => (changes ??= copy(catalog))[kind]
        const tx = {
          ...reader(() => draft, () => changes ?? catalog),
          // The transaction queue already serializes all keys and catalog edits.
          lock: async () => {},
          lockCommand: async () => {},
          lockKey: async () => {},
          queueHead: async (consumer, claimId) => copy([...draft.deliveries.values()]
            .map(row => row.job)
            .filter(job => job?.consumer === consumer && job.claimId === claimId)
            .sort((a,b) => a.revision - b.revision)[0]),
          dueDeliveries: async (names, now, limit) => copy([...draft.deliveries.values()]
            .map(row => row.job)
            .filter(job => job && names.includes(job.consumer) && job.dueAt !== null && job.dueAt <= now)
            .sort((a,b) => a.dueAt - b.dueAt)
            .slice(0,limit)),
          deadLetters: async (consumer,limit) => copy([...draft.deliveries.values()]
            .filter(row => row.status==='dead' && row.job.consumer===consumer)
            .map(row=>row.job.dead).sort((a,b)=>a.stoppedAt-b.stoppedAt).slice(0,limit)),
          async outboxStats(consumer, now) {
            let dead=0, firstFailedAt=null
            let pending = 0, blocked = 0, due = 0, leased = 0, retrying = 0, earliestDueAt = null
            for (const { job, status } of draft.deliveries.values()) {
              if (job?.consumer !== consumer) continue
              pending++
              if (job.firstFailedAt != null && (firstFailedAt===null || job.firstFailedAt<firstFailedAt)) firstFailedAt=job.firstFailedAt
              if(status==='dead'){ dead++; continue }
              if (status === 'retry') retrying++
              if (job.dueAt === null) {
                blocked++
                continue
              }
              if (job.dueAt <= now) due++
              else if (status === 'leased') leased++
              if (earliestDueAt === null || job.dueAt < earliestDueAt) earliestDueAt = job.dueAt
            }
            return { pending, blocked, due, leased, retrying, dead, firstFailedAt, earliestDueAt }
          },
          event: async id => copy(draft.events.find(e => e.eventId === id)),
          delivery: async key => copy(draft.deliveries.get(key)),
          setDelivery: async (key, state) => { draft.deliveries.set(key, copy(state)) },
          command: async (actor, key) => copy(draft.commands.get(JSON.stringify([actor, key]))),
          save: async claim => { draft.claims.set(claim.id, copy(claim)) },
          record: async (actor, key, row) => { draft.commands.set(JSON.stringify([actor, key]), copy(row)) },
          enqueue: async event => { await beforeEnqueue?.(event); draft.events.push(copy(event)) },
          insertCatalog: async (kind, row) => { edit(kind).push(copy(row)) },
          updateCatalog: async (kind, row) => {
            const rows = edit(kind)
            rows[rows.findIndex(r => r.id === row.id)] = copy(row)
          },
          replaceSchedules: async (resourceId, schedules, revision) => {
            const row = edit('resources').find(r => r.id === resourceId)
            if (!row || (row.scheduleRevision ?? 0) !== revision) throw new ReservationError('stale_schedule', 409)
            row.schedules = copy(schedules)
            row.scheduleRevision = revision + 1
            return row.scheduleRevision
          },
        }
        let active = true
        const bound = Object.fromEntries(Object.entries(tx).map(([name, fn]) => [name, async (...args) => {
          if (!active) throw new ReservationError('transaction_lost', 503)
          return fn(...args)
        }]))
        try {
          const result = await work(bound)
          state = draft
          if (changes) catalog = changes
          return result
        } finally {
          active = false
        }
      })
      tail = job.catch(() => {})
      return job
    },
  }
}

export { verifyStorage } from './storage.js'
