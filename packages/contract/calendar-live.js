import { createCalendarStore } from '@akariworks/reserve-calendar'
import { googleFreeBusy } from '@akariworks/reserve-calendar/google'
import { microsoftSchedule } from '@akariworks/reserve-calendar/microsoft'
import { pathToFileURL } from 'node:url'

export async function checkCalendar(provider, env, request = fetch) {
  if (!['google', 'microsoft'].includes(provider)) throw Error('Choose google or microsoft')
  const prefix = provider.toUpperCase()
  const token = env[prefix + '_ACCESS_TOKEN']?.trim()
  const id = (provider === 'google' ? env.GOOGLE_CALENDAR_ID : env.MICROSOFT_MAILBOX)?.trim()
  if (!token || !id) throw Error('Missing provider credentials or calendar identifier')
  const [start, end] = [env.BUSY_START, env.BUSY_END].map(value => {
    const time = Date.parse(value)
    if (!Number.isFinite(time) || new Date(time).toISOString() !== value)
      throw Error('Use UTC timestamps in YYYY-MM-DDTHH:mm:ss.sssZ format')
    return time
  })
  if (end <= start || end - start > 86400000) throw Error('Expected a busy event of up to one day')

  const binding = { scope: 'test', bindingId: provider, code: provider, resource: 'room', maxAgeMs: 60000 }
  const store = createCalendarStore()
  store.bind(binding)
  const options = { binding, accessToken: async () => token, request }
  const coverage = { from: start - 300000, to: end + 300000 }
  try {
    const source = provider === 'google'
      ? googleFreeBusy({ ...options, calendarId: id })
      : microsoftSchedule({ ...options, mailbox: id })
    if (!await store.refresh(binding, coverage, source)) throw Error()
  } catch {
    throw Error('Refresh failed. Check access, calendar identifier and connectivity.')
  }
  const rows = store.read(binding)?.intervals
  if (rows?.length !== 1 || rows[0].blockedStart !== start || rows[0].blockedEnd !== end)
    throw Error('Expected one exact busy interval with five free minutes on each side')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await checkCalendar(process.argv[2], process.env)
    console.log('Calendar busy interval verified')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
