import { createCalendarStore, type CalendarSource } from '@akariworks/reserve-calendar'
import { createReserve, requireCalendar, type Storage } from '@akariworks/reserve'

const binding = {
  scope: 'clinic', code: 'room', bindingId: 'room-v1',
  resource: 'pool', maxAgeMs: 60_000,
}
const calendars = createCalendarStore()
calendars.bind(binding)

// Call from a scheduled job. The adapter supplies the complete busy list.
export function refresh(source: CalendarSource, from: number, to: number) {
  return calendars.refresh(binding, { from, to }, source)
}

export function checkout(storage: Storage, principal: string) {
  const reserve = createReserve({
    storage: () => storage,
    plugins: [requireCalendar(binding)],
  })
  const snapshot = calendars.read(binding)
  return reserve.forRequest({
    scope: binding.scope, principal, providers: snapshot ? [snapshot] : [],
  })
}
