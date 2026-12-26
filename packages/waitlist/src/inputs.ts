import { fields, id, requireThat } from '@akariworks/reserve-contracts'
import type { EntryChange } from '@akariworks/reserve-contracts/waitlist'

export function entryChange(input: unknown): EntryChange {
  fields(input, ['entryId', 'revision', 'key'])
  const { entryId, revision, key } = input
  requireThat(typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0)
  return { entryId: id(entryId), revision, key: id(key) }
}

export function validateBatchLimit(limit: number) {
  requireThat(Number.isInteger(limit) && limit >= 1 && limit <= 100)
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
