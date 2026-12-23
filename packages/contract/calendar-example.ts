import { createCalendarStore, type CalendarSource } from '@akariworks/reserve-calendar'
import { createReserve } from '@akariworks/reserve'
import { type Storage } from '@akariworks/reserve/storage'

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
    constraints: { requiredCalendars: [{ code: binding.code, maxAgeMs: binding.maxAgeMs }] },
  })
  const snapshot = calendars.read(binding)
  return reserve.forRequest({
    scope: binding.scope, principal, providers: snapshot ? [snapshot] : [],
  })
}

import type { Pool } from 'pg'
import { googleFreeBusy } from '@akariworks/reserve-calendar/google'
import { createPostgresCalendarStore, installCalendarStore } from '@akariworks/reserve-calendar/postgres'

export async function connect(pool: Pool, accessToken: () => Promise<string>) {
  await installCalendarStore(pool)
  const shared = createPostgresCalendarStore(pool)
  await shared.bind(binding)
  const google = googleFreeBusy({ binding, calendarId: 'primary', accessToken })
  return {
    sync: (from: number, to: number) => shared.refresh(binding, { from, to }, google),
    read: () => shared.read(binding),
  }
}
import { microsoftSchedule } from '@akariworks/reserve-calendar/microsoft'

export function outlook(accessToken: () => Promise<string>) {
  const account = { ...binding, code: 'outlook', bindingId: 'tenant-account-room-v1' }
  const source = microsoftSchedule({ binding: account, mailbox: 'room@example.org', accessToken })
  calendars.bind(account)
  return {
    account,
    sync: (from: number, to: number) => calendars.refresh(account, { from, to }, source),
    read: () => calendars.read(account),
  }
}
import { calendarExport } from '@akariworks/reserve-calendar/export'

export function withCalendar(storage: (scope: string) => Storage, accessToken: () => Promise<string>) {
  const name = 'mirror-room'
  const mirror = calendarExport({
    name, storage, binding, accessToken,
    provider: 'google', calendarId: 'primary',
  })
  return createReserve({
    storage, constraints: { requiredCalendars: [{ code: binding.code, maxAgeMs: binding.maxAgeMs }] },
    plugins: [mirror], outbox: [name],
    delivery: { leaseMs: 60000, retryMs: 5000 },
  })
}
