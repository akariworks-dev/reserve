import type { Busy, Claim, Reader } from '@akariworks/reserve/storage'

// One instance per candidate or move preview. Nothing escapes into the journal.
export function proposals() {
  const allocations = new Map<string, Busy[]>()
  function add({ lines, expiresAt }: Pick<Claim, 'lines' | 'expiresAt'>) {
    for (const line of lines) {
      const rows = allocations.get(line.resource) ?? []
      rows.push({ ...line, expiresAt })
      allocations.set(line.resource, rows)
    }
  }
  const busy: Reader['busy'] = async (ids, from, to, now) =>
    ids.flatMap(id => (allocations.get(id) ?? []).filter(row =>
      row.blockedStart < to && row.blockedEnd > from && (row.expiresAt == null || row.expiresAt > now)))
  return { add, busy }
}
