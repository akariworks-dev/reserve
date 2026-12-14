// Convert a depth-0 export from one tenant. Require an audited occupancy
// snapshot for each item. Current service defaults may have changed.
export function payload3Claims(rows, snapshots) {
  const ids = new Set()
  const ref = value => {
    if (!(Number.isSafeInteger(value) || typeof value === 'string' && value.trim())) {
      throw TypeError('Expected a depth-0 ID')
    }
    return String(value)
  }
  return rows.map(row => {
    const id = ref(row.id)
    if (ids.has(id)) throw Error('Duplicate reservation ' + id)
    ids.add(id)
    const snapshot = snapshots.get(id)
    const items = row.items?.length ? row.items : [row]
    if (!snapshot || snapshot.lines.length !== items.length ||
        !['pending','confirmed','cancelled'].includes(row.status)) {
      throw Error('Reconcile reservation ' + id)
    }
    const lines = items.map((item, index) => {
      const { resource, service, guestCount, startTime, endTime } = item
      const saved = snapshot.lines[index]
      if (ref(resource) !== ref(saved.resource) || ref(service) !== ref(saved.service) ||
          Date.parse(startTime) !== Date.parse(saved.startTime) ||
          Date.parse(endTime) !== Date.parse(saved.endTime) ||
          guestCount !== saved.guestCount || !Number.isSafeInteger(guestCount) || guestCount < 1 ||
          !Number.isSafeInteger(saved.units) || saved.units < 1 ||
          !Number.isSafeInteger(saved.blockedStart) || !Number.isSafeInteger(saved.blockedEnd) ||
          saved.blockedStart > Date.parse(startTime) || saved.blockedEnd < Date.parse(endTime) ||
          Date.parse(startTime) >= Date.parse(endTime)) throw Error('Reconcile allocation ' + id + '/' + index)
      return { resource: ref(resource), service: ref(service), guestCount, startTime, endTime,
        units: saved.units, blockedStart: saved.blockedStart, blockedEnd: saved.blockedEnd }
    })
    return { id, actor: ref(snapshot.actor), status: row.status, lines }
  })
}
