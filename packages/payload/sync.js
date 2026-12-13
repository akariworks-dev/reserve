import { isDeepStrictEqual } from 'node:util'
import { ReservationError, validateCatalog } from '@reserve/engine'

const kinds = ['resources', 'services']

// Input is a patch of complete catalog rows. Never infer deletion from absence.
// A schedule is independently versioned and is initialized only on insert.
export async function syncCatalog(transaction, input) {
  const patch = structuredClone(input)
  validateCatalog(patch)
  for (const kind of kinds) patch[kind].sort((a, b) => a.id < b.id ? -1 : 1)
  return transaction(async tx => {
    const keys = kind => patch[kind].map(row => row.id)
    const read = (kind, ids) => ids.length ? tx[kind](ids) : new Map()
    const resources = await read('resources', keys('resources'))
    const services = await read('services', keys('services'))
    await tx.lock(keys('resources').filter(id => resources.has(id)),
      keys('services').filter(id => services.has(id)), true)
    const references = {
      services: patch.resources.flatMap(r => r.services ?? []),
      resources: patch.services.flatMap(s => s.requiredResources),
    }
    const result = { created: 0, updated: 0, unchanged: 0 }
    for (const kind of kinds) {
      const incoming = new Set(keys(kind))
      const existing = await read(kind, [...new Set([...incoming, ...references[kind]])])
      if (references[kind].some(id => !incoming.has(id) && !existing.has(id))) {
        throw new ReservationError('unknown_catalog_reference', 409)
      }
      for (const row of patch[kind]) {
        const previous = existing.get(row.id)
        const locked = kind === 'resources' ? resources : services
        if (Boolean(previous) !== locked.has(row.id)) throw new ReservationError('catalog_changed', 409)
        const revision = previous?.catalogRevision ?? 0
        if (row.catalogRevision !== undefined && row.catalogRevision !== revision) {
          throw new ReservationError('stale_catalog', 409)
        }
        if (kind === 'resources') {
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
