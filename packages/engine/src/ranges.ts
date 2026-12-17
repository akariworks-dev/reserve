import type { Claim } from './lifecycle.js'
import { durationFor, type Service } from './plan.js'
import type { Search } from '@akariworks/reserve-contracts'
import type { Reader, Options, Resource } from './types.js'
import { validateService } from './rules.js'
import { current, snapshot } from './facts.js'
import { intersectIntervals } from './utilities/slotUtils.js'
import { combineDayKeyAndTime, isValidDayKey } from './utilities/timezoneUtils.js'
import { fields, id, requireThat } from '@akariworks/reserve-contracts'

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

export function rangeService(service: Service | undefined, minutes: number | undefined, options: Options) {
  validateService(service, options.maxFlexibleDuration)
  return { service, duration: durationFor(service, minutes, options) }
}

export async function rangeResources(reader: Reader, ids: string[]) {
  const resources = await reader.resources(ids)
  requireThat(ids.every((key) => resources.has(key)), 'unknown_resource', 404)
  return resources
}

// Include the widest buffers of the requested services at both local midnights.
export function rangeSnapshot(
  reader: Reader,
  options: Options,
  { from, to }: Search['range'],
  resources: Map<string, Resource>,
  services: Service[],
  exclude?: Claim,
) {
  const midnight = (date: string) => combineDayKeyAndTime(date, '00:00', options.timezone).getTime()
  return snapshot(
    reader,
    resources,
    midnight(from) - Math.max(...services.map((s) => s.bufferTimeBefore ?? 0)) * 60000,
    midnight(to) + Math.max(...services.map((s) => s.bufferTimeAfter ?? 0)) * 60000,
    options,
    exclude,
  )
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
