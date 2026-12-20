// One instance per candidate or move preview. Nothing escapes into the journal.
/** @typedef {import('@akariworks/reserve/storage').Claim} Claim */
/** @typedef {import('@akariworks/reserve/storage').Busy} Busy */
export function proposals() {
  /** @type {Map<string, Busy[]>} */
  const allocations = new Map()
  return {
    /** @param {Pick<Claim, 'lines' | 'expiresAt'>} claim */
    add({ lines, expiresAt }) {
      for (const line of lines) {
        const rows = allocations.get(line.resource) ?? []
        rows.push({ ...line, expiresAt })
        allocations.set(line.resource, rows)
      }
    },
    /** @type {import('@akariworks/reserve/storage').Reader['busy']} */
    async busy(ids, from, to, now) {
      return ids.flatMap(id => (allocations.get(id) ?? []).filter(row =>
        row.blockedStart < to && row.blockedEnd > from && (row.expiresAt == null || row.expiresAt > now)))
    },
  }
}
