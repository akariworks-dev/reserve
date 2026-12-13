import type { Schedule } from './utilities/scheduleUtils.js'
import type { Catalog } from './types.js'
import { isValidDayKey } from './utilities/timezoneUtils.js'
import { fields, id, instant, requireThat } from '@akariworks/reserve-contracts'
import { unique, validateServiceShape } from './rules.js'

const days = new Set(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])
const wallClock = /^(?:[01]\d|2[0-3]):[0-5]\d$/

function calendarDate(value: unknown) {
  requireThat(typeof value === 'string', 'invalid_schedule')
  if (isValidDayKey(value)) return value
  // Stored date-only fields may also contain an absolute ISO timestamp.
  try {
    return instant(value).slice(0, 10)
  } catch {
    requireThat(false, 'invalid_schedule')
  }
}

export function validateSchedules(schedules: Schedule[]) {
  const valid = (value: unknown) => requireThat(value, 'invalid_schedule')
  valid(Array.isArray(schedules))
  for (const schedule of schedules) {
    valid(schedule && ['recurring', 'manual'].includes(schedule.scheduleType))
    valid(schedule.active === undefined || typeof schedule.active === 'boolean')
    for (const field of ['recurringSlots', 'manualSlots', 'exceptions'] as const) {
      valid(schedule[field] === undefined || Array.isArray(schedule[field]))
    }
    for (const field of ['recurringSlots', 'manualSlots'] as const) {
      for (const slot of schedule[field] ?? []) {
        valid(
          slot &&
            typeof slot.startTime === 'string' &&
            typeof slot.endTime === 'string' &&
            wallClock.test(slot.startTime) &&
            wallClock.test(slot.endTime) &&
            slot.startTime < slot.endTime,
        )
        if (field === 'recurringSlots') valid('day' in slot && days.has(slot.day))
        else calendarDate('date' in slot && slot.date)
      }
    }
    for (const exception of schedule.exceptions ?? []) {
      const from = calendarDate(exception?.date)
      if (exception.endDate !== undefined) valid(calendarDate(exception.endDate) >= from)
    }
  }
}

// Validate inactive rows too. A catalog import can retain retired identifiers.
export function validateCatalog(input: Catalog) {
  fields(input, ['services', 'resources'] as const)
  for (const kind of ['services', 'resources'] as const) {
    const rows = input[kind]
    requireThat(Array.isArray(rows), 'invalid_catalog')
    const seen = new Set()
    for (const row of rows) {
      const key = id(row?.id)
      requireThat(!seen.has(key), 'duplicate_catalog_id')
      seen.add(key)
      requireThat(row.active === undefined || typeof row.active === 'boolean', 'invalid_active')
      if (row.catalogRevision !== undefined) {
        requireThat(
          Number.isSafeInteger(row.catalogRevision) && row.catalogRevision >= 0,
          'invalid_revision',
        )
      }
      if (kind === 'services') {
        requireThat('requiredResources' in row, 'invalid_service')
        fields(row, [
          'id',
          'active',
          'catalogRevision',
          'durationType',
          'duration',
          'durationOverride',
          'requiredResources',
          'bufferTimeBefore',
          'bufferTimeAfter',
        ])
        validateServiceShape(row)
        requireThat(
          unique(row.requiredResources).length === row.requiredResources.length,
          'duplicate_resource',
        )
      } else {
        requireThat('quantity' in row, 'invalid_resource')
        fields(row, [
          'id',
          'active',
          'catalogRevision',
          'services',
          'quantity',
          'capacityMode',
          'schedules',
          'scheduleRevision',
          'role',
          'scheduleMode',
          'serviceAccess',
        ])
        if (row.role !== undefined) id(row.role)
        requireThat(
          row.scheduleMode === undefined ||
            ['optional', 'required', 'capacity-only'].includes(row.scheduleMode),
          'invalid_schedule_mode',
        )
        requireThat(
          row.serviceAccess === undefined ||
            ['all', 'selected', 'none'].includes(row.serviceAccess),
          'invalid_service_access',
        )
        requireThat(
          Number.isSafeInteger(row.quantity) &&
            row.quantity > 0 &&
            ['per-guest', 'per-reservation'].includes(row.capacityMode) &&
            Array.isArray(row.schedules) &&
            (row.services === undefined || Array.isArray(row.services)),
          'invalid_resource',
        )
        validateSchedules(row.schedules)
        row.services?.forEach(id)
      }
    }
  }
}
