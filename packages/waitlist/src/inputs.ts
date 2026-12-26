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
