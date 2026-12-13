import type { Search } from '@reserve/contracts'
import type { Reader, Options } from './types.js'
import type { snapshot } from './facts.js'
import { requireTransition } from './lifecycle.js'
import { intersectIntervals } from './utilities/slotUtils.js'
import { isValidDayKey } from './utilities/timezoneUtils.js'
import { fields, id, requireThat, unique } from './rules.js'

type Selection = { alternativeId?: string; resources: string[] }

export async function exclusion(reader: Reader, options: Options, value?: string) {
  if (value === undefined) return
  const claim = await reader.claim(id(value))
  requireThat(
    claim?.actor === options.actor && ['pending', 'confirmed'].includes(claim.status),
    'not_found',
    404,
  )
  requireTransition(claim, 'reschedule', options.clock(), options)
  return value
}

function members(list: string[], max = 16, ranked = false) {
  requireThat(Array.isArray(list) && list.length > 0 && list.length <= max)
  const ids = unique(list.map(id))
  requireThat(ids.length === list.length, 'duplicate_resource')
  return ranked ? [...list] : ids
}

export function selections(input: Pick<Search, 'resources' | 'alternatives'>): Selection[] {
  const { resources, alternatives } = input
  if (alternatives !== undefined) {
    requireThat(
      resources === undefined &&
        Array.isArray(alternatives) &&
        alternatives.length > 0 &&
        alternatives.length <= 100,
    )
    const groups = alternatives.map((group) => {
      fields(group, ['id', 'resources'])
      return { alternativeId: id(group.id), resources: members(group.resources) }
    })
    requireThat(
      new Set(groups.map((g) => g.alternativeId)).size === groups.length,
      'duplicate_alternative',
    )
    return groups
  }
  fields(resources, ['anyOf', 'allOf'])
  requireThat((resources.anyOf === undefined) !== (resources.allOf === undefined))
  return resources.anyOf !== undefined
    ? members(resources.anyOf, 100, true).map((key) => ({ resources: [key] }))
    : [{ resources: members(resources.allOf) }]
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
