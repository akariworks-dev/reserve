import { createReservationEngine } from '@reserve/engine'
import { memoryStorage } from '@reserve/testing'
const storage = memoryStorage({ resources: [], services: [] })
const engine = createReservationEngine({ actor: 'user', storage })
const slots = await engine.availability.search({
  serviceId: 'a', range: { from: '2032-01-01', to: '2032-01-02' },
  resources: { anyOf: ['b'] }, projection: 'slots',
})
slots[0]?.startTime.toUpperCase()

import { reservationPlugin } from '@reserve/payload'
import { createReserveClient } from '@reserve/sdk'
reservationPlugin({ authorize: () => null })
createReserveClient().bookings.cancel({ id: 'b', key: 'cancel', revision: 1 })
