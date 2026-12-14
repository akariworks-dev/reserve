import { createCalendarStore } from '@akariworks/reserve-calendar'
import { googleFreeBusy } from '@akariworks/reserve-calendar/google'
import { microsoftSchedule } from '@akariworks/reserve-calendar/microsoft'
import { readFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'

export async function checkCalendar(provider, env, request = fetch, clock = Date.now) {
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
  const store = createCalendarStore({ clock })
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
  const snapshot = store.read(binding)
  const rows = snapshot?.intervals
  if (rows?.length !== 1 || rows[0].blockedStart !== start || rows[0].blockedEnd !== end)
    throw Error('Expected one exact busy interval with five free minutes on each side')
  return { binding, snapshot }
}

if (import.meta.main) {
  try {
    const [, , provider, option, ...extra] = process.argv
    if (extra.length || (option && option !== '--local')) throw Error('Expected google or microsoft and optional --local')
    // Parse as data only. Do not apply NODE_OPTIONS or unrelated settings from the file.
    const env = option === '--local'
      ? parseEnv(await readFile(new URL('../../.env.local', import.meta.url), 'utf8'))
      : process.env
    await checkCalendar(provider, env)
    console.log(provider + ': calendar busy interval and free margins verified')
  } catch (error) {
    console.error(error.code === 'ENOENT' ? 'Missing .env.local in repository root' : error.message)
    process.exitCode = 1
  }
}
