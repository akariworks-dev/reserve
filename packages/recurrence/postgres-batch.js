// One instance per PostgreSQL transaction. Snapshot reads may reuse catalog
// rows. Writers may reuse only rows already locked by this transaction.
function subset(rows, ids) {
  if (ids.every(id => rows.has(id))) return new Map(ids.map(id => [id, rows.get(id)]))
}

export function snapshotReader(store) {
  function cached(read) {
    const rows = new Map()
    return async ids => {
      const known = subset(rows, ids)
      if (known) return known
      const result = await read(ids)
      for (const [id, row] of result) rows.set(id, row)
      return result
    }
  }
  return { ...store, services: cached(store.services), resources: cached(store.resources) }
}

export function postgresBatch(client, scope, base, readOnly) {
  const reader = readOnly ? snapshotReader(base) : base
  const locked = new Set()
  const resources = new Map()
  const services = new Map()
  const commands = []
  const events = []
  const deliveries = []
  let series
  let claims

  // Only the series view and the initial lock plan use this snapshot. Fetch
  // lazily so single exceptions and receipt replays need no series-wide read.
  async function claim(id) {
    if (!series) return reader.claim(id)
    if (!claims) {
      const ids = series.occurrences.map(slot => slot.receipt.id)
      const { rows } = await client.query(
        'SELECT ref, body FROM reserve_core.claims WHERE scope=$1 AND ref=ANY($2::text[])', [scope, ids])
      claims = new Map(rows.map(row => [row.ref, row.body]))
    }
    return claims.get(id)
  }

  function transaction(work) {
    return base.transaction(tx => {
      let afterLock = false
      return work({
        ...tx,
        claim: id => claims && !afterLock ? claims.get(id) : tx.claim(id),
        services: ids => subset(services, ids) ?? tx.services(ids),
        async lock(ids, serviceIds, editing = false) {
          afterLock = true
          if (!editing && ids.every(id => locked.has(id))) {
            if (!serviceIds.length) return
            const staff = subset(resources, ids)
            const offers = subset(services, serviceIds)
            if (staff && offers) return { resources: staff, services: offers }
          }
          const catalog = await tx.lock(ids, serviceIds, editing)
          for (const id of ids) locked.add(id)
          if (catalog) {
            for (const [id, row] of catalog.resources) resources.set(id, row)
            for (const [id, row] of catalog.services) services.set(id, row)
          }
          return catalog
        },
        // Each series command touches each visit once. Leave the claim and
        // allocations live in SQL for later occupancy and owner quota checks.
        // Command and queue locks remain held through the final insert.
        async record(principal, key, body) { commands.push({ principal, key, body }) },
        async enqueue(event) { events.push(event) },
        async setDelivery(key, body) { deliveries.push({ key, body }) },
      })
    })
  }

  return {
    store: { ...reader, claim, transaction },
    setSeries(receipt) { series = receipt },
    async flush() {
      if (!commands.length) return
      await client.query(`
        WITH recorded AS (
          INSERT INTO reserve_core.commands (scope, principal, key, body)
          SELECT $1, principal, key, body FROM jsonb_to_recordset($2::jsonb)
            AS c(principal text, key text, body jsonb)
        ), emitted AS (
          INSERT INTO reserve_core.events (scope, event_id, claim, revision, body)
          SELECT $1, e->>'eventId', e->>'id', (e->>'revision')::bigint, e
          FROM jsonb_array_elements($3::jsonb) AS e
        )
        INSERT INTO reserve_core.deliveries (scope, key, body)
        SELECT $1, key, body FROM jsonb_to_recordset($4::jsonb) AS d(key text, body jsonb)
      `, [scope, JSON.stringify(commands), JSON.stringify(events), JSON.stringify(deliveries)])
    },
  }
}
