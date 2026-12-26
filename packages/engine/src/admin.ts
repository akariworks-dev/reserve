import { isEpochMs, MAX_EPOCH_MS } from './domain/units.js'
import type { CatalogWriter } from './capabilities.js'
import { checkCatalog, type CatalogIssue, type CatalogOffering } from './catalogCheck.js'
import { requireFlexibleDuration } from './rules.js'
import type { CapacityConflict } from './impact.js'
import type { Storage, Catalog, Transaction } from './types.js'
import type { Schedule } from './domain/schedule.js'
import { isDeepStrictEqual } from 'node:util'
import { ReservationError, id, requireThat } from '@akariworks/reserve-contracts'
import { capacityConflicts } from './impact.js'
import { validateCatalog, validateSchedules } from './catalog.js'

export { validateCatalog, validateSchedules, capacityConflicts }
export { importClaims } from './import.js'
export type { CatalogIssue, CapacityConflict }
export type { HistoricalClaim } from './types.js'

export interface Admin {
  catalog: {
    check(patch?: Catalog): Promise<CatalogIssue[]>
    apply(
      input: Catalog,
      options?: { onCapacityConflict?: 'reject' | 'preserve' },
    ): Promise<{
      created: number
      updated: number
      unchanged: number
      conflicts?: CapacityConflict[]
    }>
  }
  schedules: {
    replace(input: { resourceId: string; schedules: Schedule[]; revision: number }): Promise<number>
  }
}

const kinds = ['resources', 'services'] as const

export class CatalogCapacityError extends ReservationError {
  constructor(readonly conflicts: CapacityConflict[]) {
    super('capacity_conflict', 409)
  }
}

// Input is a patch of complete catalog rows. Never infer deletion from absence.
// A schedule is independently versioned and is initialized only on insert.
async function syncCatalog(
  transaction: Storage['transaction'],
  input: Catalog,
  { onCapacityConflict = 'reject' }: { onCapacityConflict?: 'reject' | 'preserve' } = {},
  clock: () => number,
  maxFlexibleDuration: number,
) {
  if (!['reject', 'preserve'].includes(onCapacityConflict))
    throw new ReservationError('invalid_capacity_policy')
  const patch = structuredClone(input)
  validateCatalog(patch)
  for (const service of patch.services) requireFlexibleDuration(service, maxFlexibleDuration)
  for (const kind of kinds) patch[kind].sort((a, b) => (a.id < b.id ? -1 : 1))
  return transaction(async (tx: CatalogWriter) => {
    const keys = (kind: keyof Catalog) => patch[kind].map((row) => row.id)
    const read = (kind: keyof Catalog, ids: string[]) => tx[kind](ids)
    const resources = await read('resources', keys('resources'))
    const services = await read('services', keys('services'))
    await tx.lock(
      keys('resources').filter((id) => resources.has(id)),
      keys('services').filter((id) => services.has(id)),
      true,
    )
    const references = {
      services: patch.resources.flatMap((r) => r.services ?? []),
      resources: patch.services.flatMap((s) => s.requiredResources),
    }
    const result: Awaited<ReturnType<Admin['catalog']['apply']>> = {
      created: 0,
      updated: 0,
      unchanged: 0,
    }
    for (const kind of kinds) {
      const incoming = new Set(keys(kind))
      const existing = await read(kind, [...new Set([...incoming, ...references[kind]])])
      if (references[kind].some((id) => !incoming.has(id) && !existing.has(id))) {
        throw new ReservationError('unknown_catalog_reference', 409)
      }
      if (kind === 'resources') {
        const changes = patch.resources.filter((row) => {
          const old = existing.get(row.id)
          return (
            old &&
            'quantity' in old &&
            (row.quantity < old.quantity || row.capacityMode !== old.capacityMode)
          )
        })
        if (changes.length) {
          const now = clock()
          requireThat(isEpochMs(now), 'invalid_clock')
          const busy = await tx.busy(
            changes.map((r) => r.id),
            now,
            MAX_EPOCH_MS,
            now,
          )
          const conflicts = capacityConflicts(changes, busy, now)
          if (conflicts.length) {
            if (onCapacityConflict === 'reject') throw new CatalogCapacityError(conflicts)
            result.conflicts = conflicts
          }
        }
      }
      for (const row of patch[kind]) {
        const previous = existing.get(row.id)
        const locked = kind === 'resources' ? resources : services
        if (Boolean(previous) !== locked.has(row.id))
          throw new ReservationError('catalog_changed', 409)
        const revision = previous?.catalogRevision ?? 0
        if (row.catalogRevision !== undefined && row.catalogRevision !== revision) {
          throw new ReservationError('stale_catalog', 409)
        }
        if (kind === 'resources') {
          requireThat(
            'schedules' in row && (!previous || 'schedules' in previous),
            'invalid_resource',
          )
          row.schedules = previous?.schedules ?? row.schedules
          row.scheduleRevision = previous?.scheduleRevision ?? 0
        }
        row.catalogRevision = revision
        if (previous && isDeepStrictEqual(row, previous)) {
          result.unchanged++
          continue
        }
        row.catalogRevision++
        if (previous) {
          await tx.updateCatalog(kind, row)
          result.updated++
        } else {
          await tx.insertCatalog(kind, row)
          result.created++
        }
      }
    }
    return result
  })
}

export function createAdmin(
  storage: Storage,
  {
    clock = Date.now,
    maxFlexibleDuration = 1440,
    offerings = [],
  }: {
    clock?: () => number
    maxFlexibleDuration?: number
    offerings?: readonly CatalogOffering[]
  } = {},
): Admin {
  const transaction = storage.transaction.bind(storage)
  return {
    catalog: {
      check: (patch) => checkCatalog(storage, offerings, maxFlexibleDuration, patch),
      apply: (patch, options) =>
        syncCatalog(transaction, patch, options, clock, maxFlexibleDuration),
    },
    schedules: {
      async replace({ resourceId, schedules, revision }) {
        id(resourceId)
        const copy = structuredClone(schedules)
        validateSchedules(copy)
        requireThat(Number.isSafeInteger(revision) && revision >= 0, 'invalid_schedule')
        return transaction(async (tx: Pick<Transaction, 'lock' | 'replaceSchedules'>) => {
          await tx.lock([resourceId], [])
          return tx.replaceSchedules(resourceId, copy, revision)
        })
      },
    },
  }
}
