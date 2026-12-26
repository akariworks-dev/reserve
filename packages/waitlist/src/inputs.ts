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

// Reserve two days of the planner's 90-day range for partial days and offset changes.
export function validWindow(from: string, to: string) {
  const duration = Date.parse(to) - Date.parse(from)
  return duration > 0 && duration <= 88 * 86400000
}
