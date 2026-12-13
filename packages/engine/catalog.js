import { fields, id, requireThat, unique, validateServiceShape } from './rules.js'

// Validate inactive rows too. A catalog import can retain retired identifiers.
export function validateCatalog(input) {
  fields(input, ['services', 'resources'])
  for (const kind of ['services', 'resources']) {
    const rows = input[kind]
    requireThat(Array.isArray(rows), 'invalid_catalog')
    const seen = new Set()
    for (const row of rows) {
      const key = id(row?.id)
      requireThat(!seen.has(key), 'duplicate_catalog_id')
      seen.add(key)
      requireThat(row.active === undefined || typeof row.active === 'boolean', 'invalid_active')
      if (row.catalogRevision !== undefined) {
        requireThat(Number.isSafeInteger(row.catalogRevision) && row.catalogRevision >= 0, 'invalid_revision')
      }
      if (kind === 'services') {
        fields(row, ['id', 'active', 'catalogRevision', 'durationType', 'duration', 'durationOverride',
          'requiredResources', 'bufferTimeBefore', 'bufferTimeAfter'])
        validateServiceShape(row)
        requireThat(unique(row.requiredResources).length === row.requiredResources.length, 'duplicate_resource')
      } else {
        fields(row, ['id', 'active', 'catalogRevision', 'services', 'quantity', 'capacityMode', 'schedules', 'scheduleRevision'])
        requireThat(Number.isSafeInteger(row.quantity) && row.quantity > 0 &&
          ['per-guest', 'per-reservation'].includes(row.capacityMode) && Array.isArray(row.schedules) &&
          (row.services === undefined || Array.isArray(row.services)), 'invalid_resource')
        row.services?.forEach(id)
      }
    }
  }
}
