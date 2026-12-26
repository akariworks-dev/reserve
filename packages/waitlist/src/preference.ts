import type { Engine as BookingEngine } from '@akariworks/reserve-contracts'
import type { Preference, StartWindow, Waiting } from '@akariworks/reserve-contracts/waitlist'
import { createHash } from 'node:crypto'
import { fields, id, instant, normalizePlan, requireThat } from '@akariworks/reserve-contracts'
import { maxAdditionalRanges, validWindow, windowResources } from './inputs.js'

type Range = Pick<StartWindow, 'from' | 'to'>

// Normalize the union before hashing or journaling. An ordinary window keeps
// its exact pre-existing shape, including when a union collapses to one range.
function normalizeRanges(window: StartWindow) {
  const from = instant(window.from)
  const to = instant(window.to)
  const extra = window.additionalRanges
  if (extra === undefined) {
    requireThat(validWindow(from, to), 'invalid_range')
    return [{ from, to }]
  }
  requireThat(Array.isArray(extra) && extra.length > 0 && extra.length <= maxAdditionalRanges, 'invalid_range')
  const ranges = Array.from(extra, range => {
    fields(range, ['from', 'to'])
    return { from: instant(range.from), to: instant(range.to) }
  })
  requireThat(validWindow(from, to, ranges), 'invalid_range')
  ranges.push({ from, to })
  ranges.sort((a, b) => Date.parse(a.from) - Date.parse(b.from))
  const merged: Range[] = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (!last || range.from > last.to) merged.push(range)
    else if (range.to > last.to) last.to = range.to
  }
  return merged
}

export function preference(input: Preference) {
  fields(input, ['key', 'plan', 'window'])
  requireThat((input.plan === undefined) !== (input.window === undefined))
  if (input.plan !== undefined) return { plan: normalizePlan(input.plan) }
  fields(input.window, ['from', 'to', 'additionalRanges', 'serviceId', 'resourceIds', 'resourceSets', 'guestCount', 'durationMinutes'])
  const { serviceId, guestCount = 1, durationMinutes } = input.window
  const [{ from, to }, ...additionalRanges] = normalizeRanges(input.window)
  const resources = windowResources(input.window)
  requireThat(Number.isSafeInteger(guestCount) && guestCount > 0)
  requireThat(durationMinutes === undefined || (Number.isSafeInteger(durationMinutes) && durationMinutes > 0))
  return { window: { from, to, serviceId: id(serviceId), ...resources, guestCount,
    ...(durationMinutes === undefined ? {} : { durationMinutes }),
    ...(additionalRanges.length ? { additionalRanges } : {}) } }
}

export const queueId = (choice: Preference) => createHash('sha256')
  .update(JSON.stringify(choice.plan ?? choice)).digest('hex')

export function deadline({ plan, window }: Preference) {
  return window ? Date.parse(window.additionalRanges?.at(-1)?.to ?? window.to) : Math.min(...plan.steps.map(step => Date.parse(step.startTime)))
}

export function choiceOf(state: Preference): Preference {
  return state.window ? { window: state.window } : { plan: state.plan }
}

export async function selectPlan(state: Waiting, api: BookingEngine, timezone: string, now: number) {
  // A page is only a list of candidates. Validate the actual locked entry.
  const choice = preference(choiceOf(state))
  if (choice.plan) return choice.plan
  const { serviceId, resourceIds, resourceSets, guestCount, durationMinutes, additionalRanges } = choice.window
  const selection = resourceSets
    ? { alternatives: resourceSets.map((resources, index) => ({ id: String(index), resources })) }
    : { resources: { anyOf: resourceIds } }
  const localDate = (ms: number) =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timezone).toPlainDate()
  for (const { from, to } of [choice.window, ...(additionalRanges ?? [])]) {
    const start = Math.max(Date.parse(from), now + 1)
    if (start >= Date.parse(to)) continue
    // Include the last local day even across DST. A result in a gap is
    // outside this half-open range and cannot be offered.
    const end = localDate(Date.parse(to) - 1).add({ days: 1 }).toString()
    const [offer] = await api.availability.search({
      serviceId, ...selection, guestCount, durationMinutes,
      range: { from: localDate(start).toString(), to: end },
      notBefore: new Date(start).toISOString(), projection: 'first',
    })
    if (offer && Date.parse(offer.startTime) < Date.parse(to)) return normalizePlan(offer.plan)
  }
  return null
}
