import type { Catalog } from '@akariworks/reserve/storage'
import type { HistoricalClaim } from '@akariworks/reserve/admin'

export function catalog(count = 2): Catalog {
  const resources = Array.from({ length: count }, (_, n): Catalog['resources'][number] => ({
    id: 'staff' + n, quantity: 1, capacityMode: 'per-reservation',
    schedules: [{
      scheduleType: 'recurring',
      recurringSlots: (['mon','tue','wed','thu','fri','sat','sun'] as const).map(day =>
        ({ day, startTime: '09:00', endTime: '17:00' })),
    }],
  }))
  resources.push({ id: 'pool', quantity: 1, capacityMode: 'per-reservation', schedules: [] })
  return {
    resources,
    services: [
      { id: 'visit', durationType: 'fixed', duration: 60, requiredResources: ['pool'] },
      { id: 'other', durationType: 'fixed', duration: 60, requiredResources: [] },
    ],
  }
}

export function roomCatalog() {
  const data = catalog()
  for (const id of ['room-a', 'room-b']) {
    data.resources.push({ id, quantity: 1, capacityMode: 'per-reservation', scheduleMode: 'capacity-only', schedules: [] })
  }
  return data
}

export const query = {
  serviceId: 'visit', resources: { anyOf: ['staff0', 'staff1'] },
  range: { from: '2032-01-05', to: '2032-01-06' },
}
export const stage = { resource: 'staff0', service: 'visit', startTime: '2032-01-05T09:00:00.000Z' }
export const clock = () => Date.parse('2031-12-01T00:00Z')

export function historical(id = 'old'): HistoricalClaim {
  return {
    id, actor: 'owner', status: 'confirmed',
    lines: ['staff0', 'pool'].map(resource => ({
      ...stage, resource, guestCount: 1, units: 1,
      endTime: '2032-01-05T09:30:00.000Z',
      blockedStart: Date.parse('2032-01-05T08:55Z'), blockedEnd: Date.parse('2032-01-05T09:40Z'),
    })),
  }
}

// Each input represents one independent appointment with one selected resource.
export function visits(rows: readonly (typeof stage & { endTime?: string; guestCount?: number })[]) {
  return { steps: rows.map(({ resource, service, ...timing }, index) => ({
    id: 'visit-' + index, serviceId: service, resourceIds: [resource], ...timing,
  })) }
}
