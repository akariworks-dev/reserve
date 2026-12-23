import type {
  Catalog, Claim, CommandRecord, DeliveryJob, DeliveryState, Reader,
  ReservationEvent, Storage, Transaction,
} from '@akariworks/reserve/storage'
import { assertClaimState, indexesCapacity, ReservationError } from '@akariworks/reserve/storage'

// A serialized, copy-on-write store. Instances are isolated per scope.
export function memoryStorage(seed: Catalog & {
  beforeEnqueue?: (event: ReservationEvent) => void | Promise<void>
  onRead?: (name: string) => void
}): Storage & {
  inspect(): { claims: Map<string, Claim>; commands: Map<string, CommandRecord>; events: ReservationEvent[]; deliveries: Map<string, DeliveryState> }
} {
  const { resources, services, beforeEnqueue, onRead } = seed
  const copy = structuredClone
  let state = {
    claims: new Map<string, Claim>(),
    commands: new Map<string, CommandRecord>(),
    events: new Map<string, ReservationEvent>(),
    deliveries: new Map<string, DeliveryState>(),
  }
  function append<T>(journal: Map<string, T>, key: string, value: T) {
    if (journal.has(key)) throw Error('Duplicate journal entry')
    journal.set(key, copy(value))
  }
  let catalog = { services, resources }
  let tail: Promise<unknown> = Promise.resolve()
  const select = <T extends { id: string }>(rows: T[], ids: string[]) => new Map(copy(rows.filter(row => ids.includes(row.id))).map(r => [r.id, r]))
  function reader(get: () => typeof state, data: () => Catalog): Reader {
    return {
      ownerClaims: async actor => copy([...get().claims.values()].filter(c => c.actor === actor)),
      claim: async key => copy(get().claims.get(key)),
      services: async ids => { onRead?.('services'); return select(data().services, ids) },
      resources: async ids => { onRead?.('resources'); return select(data().resources, ids) },
      async busy(ids, from, to, now, exclude?: string | Set<string>) {
        onRead?.('busy')
        const result = []
        for (const claim of get().claims.values()) {
          if ((exclude instanceof Set ? exclude.has(claim.id) : claim.id === exclude) || !indexesCapacity(claim) ||
            (claim.expiresAt !== null && claim.expiresAt <= now)) continue
          for (const { resource, blockedStart, blockedEnd, units } of claim.lines) {
            if (ids.includes(resource) && blockedStart < to && blockedEnd > from) {
              result.push({ resource, blockedStart, blockedEnd, units, expiresAt: claim.expiresAt })
            }
          }
        }
        return result
      },
    }
  }
  return {
    ...reader(() => state, () => catalog),
    inspect: () => copy({ ...state, events: [...state.events.values()] }),
    transaction(work) {
      const job = tail.then(async () => {
        // Stored rows are replaced, never edited in place. Clone each map
        // on its first write and keep copying values at the storage boundary.
        const draft = { ...state }
        let changes: Catalog | undefined
        function edit<K extends keyof Catalog>(kind: K): Catalog[K][number][] {
          return (changes ??= copy(catalog))[kind]
        }
        let active = true
        let pendingEnqueues = 0
        function checkActive() {
          if (!active) throw new ReservationError('transaction_lost', 503)
        }
        const tx = {
          ...reader(() => draft, () => changes ?? catalog),
          // The transaction queue already serializes all keys and catalog edits.
          lock: async () => {},
          lockCommand: async () => {},
          lockKey: async () => {},
          async queueHead(consumer, claimId) {
            let head: DeliveryJob | undefined
            for (const row of draft.deliveries.values()) {
              if (!('job' in row) || row.job?.consumer !== consumer || row.job.claimId !== claimId) continue
              if (!head || row.job.revision < head.revision) head = row.job
            }
            return copy(head)
          },
          async dueDeliveries(names, now, limit) {
            const due: DeliveryJob[] = []
            for (const row of draft.deliveries.values()) {
              if (!('job' in row) || row.job?.dueAt == null || row.job.dueAt > now) continue
              if (names.includes(row.job.consumer)) due.push(row.job)
            }
            return copy(due.sort((a, b) => a.dueAt! - b.dueAt!).slice(0, limit))
          },
          deadLetters: async (consumer,limit) => copy([...draft.deliveries.values()]
            .flatMap(row => row.status === 'dead' && row.job.consumer === consumer ? [row.job.dead] : [])
            .sort((a, b) => a.stoppedAt - b.stoppedAt)
            .slice(0, limit)),
          async outboxStats(consumer, now) {
            let dead=0, firstFailedAt=null
            let pending = 0, blocked = 0, due = 0, leased = 0, retrying = 0, earliestDueAt = null
            for (const row of draft.deliveries.values()) {
              if (!('job' in row) || row.job?.consumer !== consumer) continue
              const { job, status } = row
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
          event: async id => copy(draft.events.get(id)),
          delivery: async key => copy(draft.deliveries.get(key)),
          async setDelivery(key, value) {
            if (draft.deliveries === state.deliveries) draft.deliveries = new Map(state.deliveries)
            draft.deliveries.set(key, copy(value))
          },
          command: async (actor, key) => copy(draft.commands.get(JSON.stringify([actor, key]))),
          async save(claim) {
            assertClaimState(claim)
            const previous = draft.claims.get(claim.id)
            if (claim.revision !== (previous?.revision ?? 0) + 1)
              throw new ReservationError('stale_revision', 409)
            if (draft.claims === state.claims) draft.claims = new Map(state.claims)
            draft.claims.set(claim.id, copy(claim))
          },
          async record(actor, key, row) {
            if (draft.commands === state.commands) draft.commands = new Map(state.commands)
            append(draft.commands, JSON.stringify([actor, key]), row)
          },
          async enqueue(event) {
            pendingEnqueues++
            try {
              await beforeEnqueue?.(event)
            } finally {
              pendingEnqueues--
            }
            checkActive()
            if (draft.events === state.events) draft.events = new Map(state.events)
            append(draft.events, event.eventId, event)
          },
          async insertCatalog(kind, row) {
            const rows = edit(kind)
            if (rows.some(r => r.id === row.id)) throw new ReservationError('catalog_changed', 409)
            rows.push(copy(row))
          },
          updateCatalog: async (kind, row) => {
            const rows = edit(kind)
            const index = rows.findIndex(r => r.id === row.id)
            if (index < 0) throw new ReservationError('catalog_changed', 409)
            rows[index] = copy(row)
          },
          replaceSchedules: async (resourceId, schedules, revision) => {
            const row = edit('resources').find(r => r.id === resourceId)
            if (!row || (row.scheduleRevision ?? 0) !== revision) throw new ReservationError('stale_schedule', 409)
            row.schedules = copy(schedules)
            row.scheduleRevision = revision + 1
            return row.scheduleRevision
          },
        } satisfies Transaction
        // Guard the methods themselves so destructuring cannot bypass expiry.
        function checked(method: (...args: never[]) => unknown) {
          return async (...args: never[]) => {
            checkActive()
            return method(...args)
          }
        }
        for (const [name, method] of Object.entries(tx)) {
          Object.defineProperty(tx, name, { value: checked(method) })
        }
        try {
          const result = await work(tx)
          // A suspended hook must not leave a receipt without its event.
          if (pendingEnqueues) throw new ReservationError('transaction_lost', 503)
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
