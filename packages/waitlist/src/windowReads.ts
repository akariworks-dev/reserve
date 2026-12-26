import type { BookingStorage, Busy, OwnerActivity } from '@akariworks/reserve/storage'

// Each search for one entry asks for the same service and resources.
// Check the actual keys so a different selection cannot reuse their rows.
function catalog<T>(read: (ids: string[]) => Promise<Map<string, T>>) {
  let last: { key: string; rows: Map<string, T> } | undefined
  return async (ids: string[]) => {
    const key = JSON.stringify(ids)
    if (last?.key !== key) last = { key, rows: await read(ids) }
    return last.rows
  }
}

// One native queue head, one attempt. Reuse only raw advisory reads.
// The engine checks expiry, calendars and policies on each search. If the
// clock rewinds, storage may have filtered out rows that are active again.
export function windowReads(store: BookingStorage): BookingStorage {
  let activity: { actor: string; readAt: number; rows: OwnerActivity[] } | undefined
  let busy: { key: string; readAt: number; rows: Busy[] } | undefined
  return {
    joined: store.joined,
    services: catalog(ids => store.services(ids)),
    resources: catalog(ids => store.resources(ids)),
    claim: id => store.claim(id),
    ownerClaims: (actor, now) => store.ownerClaims(actor, now),
    async ownerActivity(actor, now) {
      if (!activity || actor !== activity.actor || now < activity.readAt) {
        const rows = await (store.ownerActivity?.(actor, now) ?? store.ownerClaims(actor, now))
        activity = { actor, readAt: now, rows }
      }
      return activity.rows
    },
    async busy(ids, from, to, now, exclude) {
      // The engine supplies local day boundaries with buffers. Never extend
      // a read through a gap, or load a later day before we need it.
      const key = JSON.stringify([ids, from, to, exclude])
      if (!busy || busy.key !== key || now < busy.readAt)
        busy = { key, readAt: now, rows: await store.busy(ids, from, to, now, exclude) }
      return busy.rows
    },
    // The hold gets the original writer, including fresh reads under lock.
    transaction: work => store.transaction(work),
  }
}
