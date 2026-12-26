import { DAY_MS, MINUTE_MS } from './domain/units.js'
import type { Claim } from './lifecycle.js'
import { durationFor, type Service, type TimeWindow } from './plan.js'
import { candidates, firstBookableMs, slotStep, type Seek } from './domain/time.js'
import type { NormalizedStep, Search } from '@akariworks/reserve-contracts'
import type { Reader, Options, Resource } from './types.js'
import { noticeCutoff } from './domain/bookingWindow.js'
import { selectionDenial } from './policies.js'
import { validateService } from './rules.js'
import { current, loadSnapshot } from './facts.js'
import { intersectIntervals } from './utilities/slotUtils.js'
import { combineDayKeyAndTime, isValidDayKey, rangeEndMs } from './utilities/timezoneUtils.js'
import { fields, id, requireThat } from '@akariworks/reserve-contracts'

export async function exclusion(reader: Pick<Reader, 'claim'>, options: Options, value?: string) {
  if (value === undefined) return
  const claim = await current(reader, { claimId: id(value) }, options)
  requireThat(claim && ['pending', 'confirmed'].includes(claim.status), 'not_found', 404)
  return claim
}

const MAX_SEARCH_DAYS = 90

export function validateRange(range: Search['range']) {
  fields(range, ['from', 'to'])
  const { from, to } = range ?? {}
  requireThat(
    [from, to].every((d) => typeof d === 'string' && isValidDayKey(d)) &&
      from < to &&
      Date.parse(to) - Date.parse(from) <= MAX_SEARCH_DAYS * DAY_MS,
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
    gridMinutes: slotStep(duration, options.slotStepMinutes),
    // A full-day end depends on the local date and shift, not the catalog duration.
    minimumDurationMs: durationType === 'full-day' ? 0 : duration * MINUTE_MS,
    slots: (ranges: TimeWindow[], earliest: number, seek?: Seek) =>
      candidates(ranges, durationType, duration, options.timezone, options.slotStepMinutes, earliest, seek),
    step: (resourceIds: string[], { start, end }: TimeWindow): NormalizedStep => ({
      ...base, resourceIds, startTime: new Date(start).toISOString(),
      ...(durationType === 'full-day' ? {} : { endTime: new Date(end).toISOString() }),
    }),
  }
}

export type Snapshot = Awaited<ReturnType<typeof loadSnapshot>>

export function rangeCutoff(data: Snapshot, options: Options, notBefore: number) {
  return Math.max(
    notBefore,
    firstBookableMs(data.now, options.pendingUntil),
    noticeCutoff(options.policies.booking, data.now),
  )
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
) {
  const start = combineDayKeyAndTime(from, '00:00', options.timezone).getTime()
  let before = 0
  let after = 0
  for (const service of services) {
    before = Math.max(before, service.bufferTimeBefore ?? 0)
    after = Math.max(after, service.bufferTimeAfter ?? 0)
  }
  return loadSnapshot(
    reader,
    resources,
    start - before * MINUTE_MS,
    rangeEndMs(to, options.timezone) + after * MINUTE_MS,
    options,
    exclude,
    { searchRange: { from, to } },
  )
}

// Even a skipped wall date can only shift a local instant by one UTC offset.
export function beforeCutoff(date: string, timezone: string, earliest: number) {
  return (
    earliest !== -Infinity &&
    Date.parse(date) + (timezone === 'UTC' ? 1 : 2) * DAY_MS <= earliest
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
