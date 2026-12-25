import type { Claim } from './lifecycle.js'
import { durationFor, type Service, type SlotTimes } from './plan.js'
import { candidates, firstBookableMs } from './domain/time.js'
import type { NormalizedStep, Search } from '@akariworks/reserve-contracts'
import type { Reader, Options, Resource } from './types.js'
import { selectionDenial } from './policies.js'
import { validateService } from './rules.js'
import { current, loadSnapshot } from './facts.js'
import { intersectIntervals, type Interval } from './utilities/slotUtils.js'
import { combineDayKeyAndTime, isValidDayKey } from './utilities/timezoneUtils.js'
import { fields, id, requireThat } from '@akariworks/reserve-contracts'

export async function exclusion(reader: Pick<Reader, 'claim'>, options: Options, value?: string) {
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

// Search and multi-step planning share the grid and the advertised step shape.
// A full-day end is resolved from the local date again when the offer is booked.
export function rangeService(
  service: Service | undefined,
  base: Pick<NormalizedStep, 'id' | 'serviceId' | 'guestCount' | 'durationMinutes'>,
  options: Options,
) {
  validateService(service, options.maxFlexibleDuration)
  const duration = durationFor(service, base.durationMinutes, options)
  const { durationType } = service
  return {
    service,
    // A full-day end depends on the local date and shift, not the catalog duration.
    minimumMs: durationType === 'full-day' ? 0 : duration * 60_000,
    slots: (ranges: Interval[], earliest: number) =>
      candidates(ranges, durationType, duration, options.timezone, options.slotStepMinutes, earliest),
    step: (resourceIds: string[], { start, end }: Interval): NormalizedStep => ({
      ...base, resourceIds, startTime: start.toISOString(),
      ...(durationType === 'full-day' ? {} : { endTime: end.toISOString() }),
    }),
  }
}

type Snapshot = Awaited<ReturnType<typeof loadSnapshot>>

export function rangeCutoff(data: Snapshot, options: Options, notBefore: number) {
  return Math.max(notBefore, firstBookableMs(data.now, options.pendingUntil))
}

export function eligibleSelection(
  data: Snapshot, options: Options, index: number, service: Service, guests: number,
  keys: string[], selected: string[],
) {
  return data.eligibleGroup(service, keys, guests) &&
    !selectionDenial(options.policies.booking, index, service.id, selected)
}

export async function rangeResources(reader: Pick<Reader, 'resources'>, ids: string[]) {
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
  slots?: SlotTimes,
) {
  const midnight = (date: string) => combineDayKeyAndTime(date, '00:00', options.timezone).getTime()
  let before = 0
  let after = 0
  for (const service of services) {
    before = Math.max(before, service.bufferTimeBefore ?? 0)
    after = Math.max(after, service.bufferTimeAfter ?? 0)
  }
  return loadSnapshot(
    reader,
    resources,
    midnight(from) - before * 60000,
    midnight(to) + after * 60000,
    options,
    exclude,
    { slots },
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
  data: Snapshot,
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
