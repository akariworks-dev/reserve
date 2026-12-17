/**
 * @template T
 * @param {Map<string, T>} rows
 * @param {string[]} ids
 */
export function subset(rows, ids) {
  /** @type {Map<string, T>} */
  const selected = new Map()
  for (const id of ids) {
    const row = rows.get(id)
    if (row === undefined) return
    selected.set(id, row)
  }
  return selected
}

// One preview only. Claim, occupancy and quota reads stay on the original reader.
/** @param {Pick<import('@akariworks/reserve/storage').Reader, 'services' | 'resources'>} store */
export function previewCatalog(store) {
  /**
   * @template T
   * @param {(ids: string[]) => Promise<Map<string, T>>} read
   * @returns {(ids: string[]) => Promise<Map<string, T>>}
   */
  function cached(read) {
    /** @type {Map<string, T>} */
    const rows = new Map()
    return async ids => {
      const known = subset(rows, ids)
      if (known) return known
      const result = await read(ids)
      for (const [id, row] of result) rows.set(id, row)
      return result
    }
  }
  return {
    services: cached(ids => store.services(ids)),
    resources: cached(ids => store.resources(ids)),
  }
}
