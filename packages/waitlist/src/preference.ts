import type { Engine as BookingEngine } from '@akariworks/reserve-contracts'
import type { Preference, Waiting, WaitlistApi } from '@akariworks/reserve-contracts/waitlist'
import { createHash } from 'node:crypto'
import { fields, id, instant, normalizePlan, requireThat } from '@akariworks/reserve-contracts'

const change = ['entryId', 'revision', 'key'] as const
const inputFields = {
  join: ['key', 'plan', 'window'], get: ['entryId'], accept: change, decline: change, leave: change,
} as const satisfies { [K in keyof WaitlistApi]: readonly (keyof Parameters<WaitlistApi[K]>[0])[] }

export function validateFields(operation: keyof WaitlistApi, input: unknown) {
  fields(input, inputFields[operation])
}

export function preference(input: Preference) {
  validateFields('join', input)
  requireThat((input.plan === undefined) !== (input.window === undefined))
  if (input.plan !== undefined) return { plan: normalizePlan(input.plan) }
  fields(input.window, ['from', 'to', 'serviceId', 'resourceIds', 'guestCount', 'durationMinutes'])
  const { serviceId, resourceIds, guestCount = 1, durationMinutes } = input.window
  const from = instant(input.window.from)
  const to = instant(input.window.to)
  // Reserve two days of the planner's 90-day range for partial days and offset changes.
  requireThat(from < to && Date.parse(to) - Date.parse(from) <= 88 * 86400000, 'invalid_range')
  requireThat(Array.isArray(resourceIds) && resourceIds.length > 0 && resourceIds.length <= 100)
  const ids = Array.from(resourceIds, id).sort()
  requireThat(new Set(ids).size === ids.length, 'duplicate_resource')
  requireThat(Number.isSafeInteger(guestCount) && guestCount > 0)
  requireThat(durationMinutes === undefined || (Number.isSafeInteger(durationMinutes) && durationMinutes > 0))
  return { window: { from, to, serviceId: id(serviceId), resourceIds: ids, guestCount,
    ...(durationMinutes === undefined ? {} : { durationMinutes }) } }
}

export const queueId = (choice: Preference) => createHash('sha256')
  .update(JSON.stringify(choice.plan ?? choice)).digest('hex')

export function deadline({ plan, window }: Preference) {
  return window ? Date.parse(window.to) : Math.min(...plan.steps.map(step => Date.parse(step.startTime)))
}

export function choiceOf(state: Preference): Preference {
  return state.window ? { window: state.window } : { plan: state.plan }
}

export async function selectPlan(state: Waiting, api: BookingEngine, timezone: string, now: number) {
  // A page is only a list of candidates. Validate the actual locked entry.
  const choice = preference(choiceOf(state))
  if (choice.plan) return choice.plan
  const { from, to, serviceId, resourceIds, guestCount, durationMinutes } = choice.window
  const start = Math.max(Date.parse(from), now + 1)
  if (start >= Date.parse(to)) return null
  const localDate = (ms: number) =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timezone).toPlainDate()
  // The range ends at the day after the last included instant, even across DST.
  const end = localDate(Date.parse(to) - 1).add({ days: 1 }).toString()
  const [offer] = await api.availability.search({
    serviceId, resources: { anyOf: resourceIds }, guestCount, durationMinutes,
    range: { from: localDate(start).toString(), to: end },
    notBefore: new Date(start).toISOString(), projection: 'first',
  })
  return offer && Date.parse(offer.startTime) < Date.parse(to) ? normalizePlan(offer.plan) : null
}
