import type { Reader } from '@akariworks/reserve/storage'

export function subset<T>(rows: Map<string, T>, ids: string[]) {
  const selected = new Map<string, T>()
  for (const id of ids) {
    const row = rows.get(id)
    if (row === undefined) return
    selected.set(id, row)
  }
  return selected
}

// One preview only. Claim, occupancy and quota reads stay on the original reader.
export function previewCatalog(store: Pick<Reader, 'services' | 'resources'>) {
  function cached<T>(read: (ids: string[]) => Promise<Map<string, T>>) {
    const rows = new Map<string, T>()
    return async (ids: string[]) => {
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
