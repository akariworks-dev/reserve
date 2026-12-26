import { fields, id, requireThat } from '@akariworks/reserve-contracts'
import type { EntryChange, StartWindow } from '@akariworks/reserve-contracts/waitlist'

export function entryChange(input: unknown): EntryChange {
  fields(input, ['entryId', 'revision', 'key'])
  const { entryId, revision, key } = input
  requireThat(typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0)
  return { entryId: id(entryId), revision, key: id(key) }
}

export function validateBatchLimit(limit: number) {
  requireThat(Number.isInteger(limit) && limit >= 1 && limit <= 100)
}

function sortedIds(list: string[], max: number) {
  requireThat(Array.isArray(list) && list.length > 0 && list.length <= max)
  const ids = Array.from(list, id).sort()
  requireThat(new Set(ids).size === ids.length, 'duplicate_resource')
  return ids
}

// Order is immaterial both within a team and between alternatives. The same
// canonical order drives the queue key, command replay and ties at one start.
export function windowResources({ resourceIds, resourceSets }: StartWindow) {
  requireThat((resourceIds === undefined) !== (resourceSets === undefined))
  if (resourceIds !== undefined) return { resourceIds: sortedIds(resourceIds, 100) }
  requireThat(Array.isArray(resourceSets) && resourceSets.length > 0 && resourceSets.length <= 100)
  const teams = new Map<string, string[]>()
  for (const list of resourceSets) {
    const members = sortedIds(list, 16)
    // id() forbids NUL. Punctuation such as commas is valid inside IDs.
    const key = members.join('\0')
    requireThat(!teams.has(key), 'duplicate_alternative')
    teams.set(key, members)
  }
  const sorted = [...teams.keys()].sort().map(key => teams.get(key)!)
  const ids = sorted.flat()
  requireThat(new Set(ids).size <= 100)
  // Singleton alternatives are the original any-of queue, even on replay.
  return ids.length === sorted.length ? { resourceIds: ids } : { resourceSets: sorted }
}

export const maxAdditionalRanges = 15

// Bound the whole search horizon, including gaps and ranges before the primary one.
// Reserve two days of the planner's 90-day range for partial days and offset changes.
export function validWindow(from: string, to: string, additionalRanges?: readonly { from: string; to: string }[]) {
  let first = Date.parse(from)
  let last = Date.parse(to)
  if (!(first < last)) return false
  if (additionalRanges !== undefined) {
    if (!Array.isArray(additionalRanges) || !additionalRanges.length || additionalRanges.length > maxAdditionalRanges)
      return false
    for (const range of additionalRanges) {
      if (!range) return false
      const start = Date.parse(range.from)
      const end = Date.parse(range.to)
      if (!(start < end)) return false
      first = Math.min(first, start)
      last = Math.max(last, end)
    }
  }
  return last - first <= 88 * 86400000
}
