import { createReserveFactory } from '@akariworks/reserve/adapter'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'

export const scope = 'clinic'
export const doctors = { anna: 'Anna Nowak', jan: 'Jan Lis' }
const workingDays = ['mon', 'tue', 'wed', 'thu', 'fri']

function staff(id, startTime, endTime) {
  return {
    id,
    capacityMode: 'per-reservation',
    quantity: 1,
    schedules: [
      {
        scheduleType: 'recurring',
        recurringSlots: workingDays.map((day) => ({ day, startTime, endTime })),
      },
    ],
  }
}

export function catalog() {
  return {
    services: [
      { id: 'consultation', durationType: 'fixed', duration: 30, requiredResources: ['office'] },
      {
        id: 'scan',
        durationType: 'fixed',
        duration: 30,
        requiredResources: ['scanner'],
        bufferTimeAfter: 10,
      },
    ],
    resources: [
      staff('anna', '09:00', '13:00'),
      staff('jan', '13:00', '17:00'),
      staff('technician', '09:30', '17:30'),
      ...['office', 'scanner'].map((id) => ({
        id,
        quantity: 1,
        schedules: [],
        scheduleMode: 'capacity-only',
        capacityMode: 'per-reservation',
      })),
    ],
  }
}

export function clinicOptions(clock, { observe, consumer } = {}) {
  return {
    observe,
    outbox: consumer ? [consumer.name] : undefined,
    clock,
    settings: { slotStepMinutes: 30 },
    definitions: [
      {
        id: 'diagnostics',
        version: 1,
        maxTotalDurationMinutes: 60,
        steps: [
          { key: 'visit', serviceId: 'consultation', resources: { anyOf: Object.keys(doctors) } },
          {
            key: 'exam',
            serviceId: 'scan',
            resources: { allOf: ['technician'] },
            after: 'visit',
            maxGapMinutes: 0,
          },
        ],
      },
    ],
    policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 60 })] },
    plugins: [
      ...(consumer ? [{ name: 'clinic', consumers: [consumer] }] : []),
    ],
  }
}

export function clinicFactory(clock, options) {
  return createReserveFactory(clinicOptions(clock, options))
}
