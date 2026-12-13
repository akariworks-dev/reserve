import type { Search } from '@reserve/contracts'
import type { Reader, Options } from './types.js'
import { current, type snapshot } from './facts.js'
import { intersectIntervals } from './utilities/slotUtils.js'
import { isValidDayKey } from './utilities/timezoneUtils.js'
import { fields, id, requireThat } from './rules.js'

export { selections } from './requirements.js'

export async function exclusion(reader: Reader, options: Options, value?: string) {
  if (value === undefined) return
  const claim = await current(reader, { claimId: id(value) }, options)
  requireThat(claim && ['pending', 'confirmed'].includes(claim.status), 'not_found', 404)
  return claim
}

export function validateRange(range: Search['range']) {
  fields(range, ['from', 'to'])
  const { from, to } = range ?? {}
  requireThat(
    [from, to].every((d) => typeof d === 'string' && isValidDayKey(d)) &&
      from < to &&
      Date.parse(to) - Date.parse(from) <= 90 * 86400000,
    'invalid_range',
  )
  return { from, to }
}

// Even a skipped wall date can only shift a local instant by one UTC offset.
export function beforeCutoff(date: string, timezone: string, earliest: number) {
  return (
    earliest !== -Infinity &&
    Date.parse(date) + (timezone === 'UTC' ? 1 : 2) * 86_400_000 <= earliest
  )
}

export function commonHours(
  data: Awaited<ReturnType<typeof snapshot>>,
  keys: string[],
  date: string,
) {
  let ranges
  for (const key of keys) {
    const hours = data.day(key, date)
    if (!hours.constrained) continue
    ranges = ranges ? intersectIntervals(ranges, hours.windows) : hours.windows
  }
  return ranges ?? []
}
