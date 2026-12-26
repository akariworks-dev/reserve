// Research prototype. Dedicated pool, standalone transactions only.
import { dayKeys } from '../../postgres/locking.js'
import { createHash } from 'node:crypto'
import { indexesCapacity, ReservationError } from '@akariworks/reserve/storage'

export async function installMysql(pool) {
  const tables = {
    catalog: 'kind VARCHAR(16), ref VARCHAR(128), body JSON NOT NULL, PRIMARY KEY(scope,kind,ref)',
    claims: `ref VARCHAR(128), rev BIGINT NOT NULL, body JSON NOT NULL, actor VARCHAR(256), active_until BIGINT,
      PRIMARY KEY(scope,ref), INDEX owner_activity(scope,actor,active_until)`,
    allocations: `claim VARCHAR(128) NOT NULL, resource VARCHAR(128) NOT NULL, low BIGINT NOT NULL, high BIGINT NOT NULL,
      units BIGINT NOT NULL, expires BIGINT, CHECK(low<high AND units>0), INDEX busy(scope,resource,high,low),
      FOREIGN KEY(scope,claim) REFERENCES rc3_claims(scope,ref)`,
    commands:
      'principal VARCHAR(256), k VARCHAR(256), body JSON NOT NULL, PRIMARY KEY(scope,principal,k)',
    events: `ref VARCHAR(128), claim VARCHAR(128) NOT NULL, rev BIGINT NOT NULL, body JSON NOT NULL,
      PRIMARY KEY(scope,ref), UNIQUE(scope,claim,rev)`,
    mutex: 'k BINARY(32), PRIMARY KEY(scope,k)',
    deliveries: `k VARCHAR(600), body JSON NOT NULL, consumer VARCHAR(128), claim VARCHAR(128), rev BIGINT,
      due BIGINT, stopped BIGINT, PRIMARY KEY(scope,k), INDEX head(scope,consumer,claim,rev), INDEX ready(scope,due)`,
  }
  for (const [name, columns] of Object.entries(tables)) {
    await pool.query(`CREATE TABLE IF NOT EXISTS rc3_${name} (scope VARCHAR(128) NOT NULL,${columns})
      ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`)
  }
}

const initialized = new WeakSet()
const lost = () => new ReservationError('transaction_lost', 503)
const marks = (items) => items.map(() => '?').join(',')
const json = JSON.stringify

export function mysqlStorage(pool, scope, days = false) {
  if (typeof scope !== 'string' || !scope.length || scope.length > 128)
    throw TypeError('Invalid scope')
  const query =
    (db) =>
    async (sql, ...args) =>
      (await db.execute(sql, [scope, ...args]))[0]
  async function transact(work, single) {
    const conn = await pool.getConnection()
    let open = true,
      started = false,
      reuse = false,
      failure
    const pending = new Set()
    try {
      if (!initialized.has(conn.connection)) {
        await conn.query('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED')
        initialized.add(conn.connection)
      }
      await conn.beginTransaction()
      started = true
      const sql = query(conn)
      const methods = writer((...args) => {
        if (!open || failure) throw lost()
        return sql(...args)
      }, single)
      const tx = {}
      for (const [name, method] of Object.entries(methods)) {
        const call = (...args) => {
          if (!open || failure) return Promise.reject(lost())
          const p = method(...args)
          pending.add(p)
          p.then(
            () => pending.delete(p),
            (cause) => {
              failure ??= { cause }
              pending.delete(p)
            },
          )
          return p
        }
        Object.defineProperty(tx, name, { value: call, enumerable: name !== 'lockCreation' })
      }
      const result = await work(tx)
      open = false
      if (failure) throw failure.cause
      if (pending.size) throw lost()
      started = false // A lost COMMIT response must discard the connection.
      await conn.commit()
      reuse = true
      return result
    } catch (error) {
      open = false
      await Promise.allSettled(pending)
      if (started) {
        try {
          await conn.rollback()
          reuse = true
        } catch {
          /* discard */
        }
      }
      throw error
    } finally {
      if (reuse) conn.release()
      else conn.destroy()
    }
  }
  const store = { ...reader(query(pool)), transaction: (work) => transact(work, false) }
  if (days) {
    const original = store.transaction
    Object.defineProperty(store, 'singleCreate', {
      value: function (work) {
        if (this !== store || this.transaction !== original) return this.transaction(work)
        return transact(work, true)
      },
    })
  }
  return store
}

async function catalog(q, kind, ids, lock = '') {
  if (!ids.length) return new Map()
  const rows = await q(
    `SELECT ref, body FROM rc3_catalog WHERE scope=? AND kind=? AND ref IN (${marks(ids)}) ${lock}`,
    kind,
    ...ids,
  )
  return new Map(rows.map((r) => [r.ref, r.body]))
}

function reader(q) {
  return {
    resources: (ids) => catalog(q, 'resources', ids),
    services: (ids) => catalog(q, 'services', ids),
    async claim(id) {
      return (await q('SELECT body FROM rc3_claims WHERE scope=? AND ref=?', id))[0]?.body
    },
    async ownerClaims(actor, now) {
      return (
        await q(
          'SELECT body FROM rc3_claims WHERE scope=? AND actor=? AND active_until>?',
          actor,
          now,
        )
      ).map((r) => r.body)
    },
    async busy(ids, from, to, now, exclude) {
      if (!ids.length) return []
      const omit = exclude instanceof Set ? [...exclude] : exclude == null ? [] : [exclude]
      return q(
        `SELECT resource,low AS blockedStart,high AS blockedEnd,units,expires AS expiresAt FROM rc3_allocations
        WHERE scope=? AND resource IN (${marks(ids)}) AND high>? AND low<? AND (expires IS NULL OR expires>?)
        ${omit.length ? 'AND claim NOT IN (' + marks(omit) + ')' : ''}`,
        ...ids,
        from,
        to,
        now,
        ...omit,
      )
    },
  }
}

function writer(q, single) {
  let locked = false
  async function mutex(...parts) {
    const key = createHash('sha256').update(json(parts)).digest()
    await q('INSERT INTO rc3_mutex VALUES (?,?) ON DUPLICATE KEY UPDATE k=k', key)
  }
  async function save(c) {
    const active = indexesCapacity(c)
    const until = active
      ? Math.min(
          c.expiresAt ?? Infinity,
          c.lines.reduce((max, l) => Math.max(max, l.blockedEnd), -Infinity),
        )
      : null
    if (c.revision === 1) {
      await q(
        'INSERT INTO rc3_claims VALUES (?,?,?,?,?,?)',
        c.id,
        c.revision,
        json(c),
        c.actor,
        until,
      )
    } else {
      const result = await q(
        `UPDATE rc3_claims JOIN (SELECT ? AS s) AS bound SET rev=?,body=?,actor=?,active_until=?
        WHERE ref=? AND rev=? AND scope=bound.s`,
        c.revision,
        json(c),
        c.actor,
        until,
        c.id,
        c.revision - 1,
      )
      if (!result.affectedRows) throw new ReservationError('stale_revision', 409)
      await q('DELETE FROM rc3_allocations WHERE scope=? AND claim=?', c.id)
    }
    if (active) {
      await q(
        `INSERT INTO rc3_allocations SELECT c.scope,c.ref,l.resource,l.lo,l.hi,l.units,JSON_VALUE(c.body,'$.expiresAt' RETURNING SIGNED)
        FROM rc3_claims c JOIN JSON_TABLE(c.body,'$.lines[*]' COLUMNS(
          resource VARCHAR(128) PATH '$.resource', lo BIGINT PATH '$.blockedStart',
          hi BIGINT PATH '$.blockedEnd', units BIGINT PATH '$.units')) l
        WHERE c.scope=? AND c.ref=?`,
        c.id,
      )
    }
  }
  async function lock(resources, services, editing = false, keys) {
    if (single && locked) throw lost()
    locked = true
    const result = { resources: new Map(), services: new Map() }
    // Single PK probes: ORDER BY on a filesort does not guarantee lock order.
    for (const [kind, ids] of [
      ['resources', resources],
      ['services', services],
    ]) {
      const mode = editing || (kind === 'resources' && !keys) ? 'FOR UPDATE' : 'FOR SHARE'
      for (const id of [...new Set(ids)].sort()) {
        const rows = await catalog(q, kind, [id], mode)
        if (!rows.has(id)) throw new ReservationError('unknown_resource_or_service', 404)
        result[kind].set(id, rows.get(id))
      }
    }
    for (const key of keys ?? []) await mutex('day', key)
    return result
  }
  return {
    ...reader(q),
    lockKey: mutex,
    lockCommand: (principal, key) => mutex('command', principal, key),
    lock: (r, s, edit) => lock(r, s, edit),
    ...(single
      ? {
          lockCreation: (lines) =>
            lock(
              lines.map((l) => l.resource),
              lines.map((l) => l.service),
              false,
              dayKeys(lines),
            ),
        }
      : {}),
    async insertCatalog(kind, row) {
      try {
        await q('INSERT INTO rc3_catalog VALUES (?,?,?,?)', kind, row.id, json(row))
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') throw new ReservationError('catalog_changed', 409)
        throw e
      }
    },
    async updateCatalog(kind, row) {
      const result = await q(
        'UPDATE rc3_catalog JOIN (SELECT ? AS s) b SET body=? WHERE scope=b.s AND kind=? AND ref=?',
        json(row),
        kind,
        row.id,
      )
      if (!result.affectedRows) throw new ReservationError('catalog_changed', 409)
    },
    async replaceSchedules(id, schedules, revision) {
      const row = (await catalog(q, 'resources', [id], 'FOR UPDATE')).get(id)
      if (!row || (row.scheduleRevision ?? 0) !== revision)
        throw new ReservationError('stale_schedule', 409)
      await q(
        "UPDATE rc3_catalog JOIN (SELECT ? AS s) b SET body=? WHERE scope=b.s AND kind='resources' AND ref=?",
        json({ ...row, schedules, scheduleRevision: revision + 1 }),
        id,
      )
      return revision + 1
    },
    async command(principal, key) {
      return (
        await q(
          'SELECT body FROM rc3_commands WHERE scope=? AND principal=? AND k=?',
          principal,
          key,
        )
      )[0]?.body
    },
    async record(principal, key, row) {
      await q('INSERT INTO rc3_commands VALUES (?,?,?,?)', principal, key, json(row))
    },
    save,
    async enqueue(e) {
      await q('INSERT INTO rc3_events VALUES (?,?,?,?,?)', e.eventId, e.id, e.revision, json(e))
    },
    async event(id) {
      return (await q('SELECT body FROM rc3_events WHERE scope=? AND ref=?', id))[0]?.body
    },
    async delivery(k) {
      return (await q('SELECT body FROM rc3_deliveries WHERE scope=? AND k=?', k))[0]?.body
    },
    async setDelivery(k, state) {
      const j = state.job
      await q(
        `INSERT INTO rc3_deliveries VALUES (?,?,?,?,?,?,?,?) AS incoming ON DUPLICATE KEY UPDATE
        body=incoming.body,consumer=incoming.consumer,claim=incoming.claim,rev=incoming.rev,due=incoming.due,stopped=incoming.stopped`,
        k,
        json(state),
        j?.consumer ?? null,
        j?.claimId ?? null,
        j?.revision ?? null,
        j?.dueAt ?? null,
        j?.dead?.stoppedAt ?? null,
      )
    },
    async queueHead(consumer, claim) {
      return (
        await q(
          'SELECT body FROM rc3_deliveries WHERE scope=? AND consumer=? AND claim=? ORDER BY rev LIMIT 1',
          consumer,
          claim,
        )
      )[0]?.body.job
    },
    async dueDeliveries(names, now, limit) {
      if (!names.length) return []
      return (
        await q(
          `SELECT body FROM rc3_deliveries WHERE scope=? AND consumer IN (${marks(names)}) AND due<=? ORDER BY due,k LIMIT ?`,
          ...names,
          now,
          String(limit),
        )
      ).map((r) => r.body.job)
    },
    async deadLetters(consumer, limit) {
      return (
        await q(
          'SELECT body FROM rc3_deliveries WHERE scope=? AND consumer=? AND stopped IS NOT NULL ORDER BY stopped,k LIMIT ?',
          consumer,
          String(limit),
        )
      ).map((r) => r.body.job.dead)
    },
    async outboxStats(consumer, now) {
      const rows = await q('SELECT body FROM rc3_deliveries WHERE scope=? AND consumer=?', consumer)
      const stats = {
        pending: rows.length,
        blocked: 0,
        dead: 0,
        due: 0,
        leased: 0,
        retrying: 0,
        earliestDueAt: null,
        firstFailedAt: null,
      }
      for (const {
        body: {
          status,
          job: { dueAt, firstFailedAt },
        },
      } of rows) {
        if (status === 'dead') stats.dead++
        else if (dueAt === null) stats.blocked++
        if (status === 'retry') stats.retrying++
        if (status === 'leased' && dueAt > now) stats.leased++
        if (dueAt !== null) {
          if (dueAt <= now) stats.due++
          stats.earliestDueAt = Math.min(stats.earliestDueAt ?? Infinity, dueAt)
        }
        if (firstFailedAt != null)
          stats.firstFailedAt = Math.min(stats.firstFailedAt ?? Infinity, firstFailedAt)
      }
      return stats
    },
  }
}
