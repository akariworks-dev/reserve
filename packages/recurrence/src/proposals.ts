import type { Busy, Claim } from '@akariworks/reserve/storage'

// One instance per candidate or move preview. Nothing escapes into the journal.
export function proposals() {
  const allocations = new Map<string, Busy[]>()
  function add({ lines, expiresAt }: Pick<Claim, 'lines' | 'expiresAt'>) {
    for (const { resource, blockedStart, blockedEnd, units } of lines) {
      const rows = allocations.get(resource) ?? []
      rows.push({ resource, blockedStart, blockedEnd, units, expiresAt })
      allocations.set(resource, rows)
    }
  }
  // A reader may cache its rows across candidates. Copy only on first match.
  function merge(rows: Busy[], ids: string[], from: number, to: number, now: number) {
    let result = rows
    for (const id of new Set(ids)) {
      for (const row of allocations.get(id) ?? []) {
        if (row.blockedStart >= to || row.blockedEnd <= from || (row.expiresAt != null && row.expiresAt <= now)) continue
        if (result === rows) result = rows.slice()
        result.push(row)
      }
    }
    return result
  }
  return { add, merge }
}
