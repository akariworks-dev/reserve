// Compare independent changes. Keep the original Local API for every mutation.
import { ReservationError } from '@akariworks/reserve'
import { lockCatalogRows } from '../../payload/catalog.js'
import { identity } from '../../payload/local.js'
import { session } from '../../payload/request.js'
import { scopedReads, hasHooks, drizzle } from '../../payload/sql.js'
import { dayKeys } from '../../postgres/locking.js'

const creators = new WeakMap()
const usesDays = (trial) => trial === 'days' || trial === 'both'

async function orderedLocks(context, values) {
  const { payload, req, expected } = context
  const { sql } = await drizzle(payload.db)
  const tx = await session(payload, req, expected)
  const list = sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(v,0))
    FROM unnest(ARRAY[${list}]::text[]) WITH ORDINALITY AS k(v,n) ORDER BY n`)
}
function dayLock(writer, context) {
  const { payload, req, expected, names, scope, layout } = context
  let used = false
  return async (lines) => {
    if (used) throw new ReservationError('transaction_lost', 503)
    used = true
    const resources = [...new Set(lines.map((l) => l.resource))]
    const services = [...new Set(lines.map((l) => l.service))]
    const keys = dayKeys(lines)
    // Hooks may join writes of their own. Avoid expanding the day protocol to them.
    const custom = Object.values(names).some((slug) => {
      const c = payload.collections[slug]?.config
      if (!c) return false
      return (
        hasHooks(c) ||
        c.fields.some(
          (f) =>
            !['createdBy', 'updatedBy'].includes(f.name) &&
            Object.entries(f.hooks ?? {}).some(
              ([kind, h]) => kind !== 'beforeDuplicate' && h?.length,
            ),
        )
      )
    })
    if (custom || !keys) return writer.lock(resources, services)
    const lock = (slug, ids) =>
      lockCatalogRows(payload, req, expected, slug, scope, layout, ids, false, true)
    const locked = {
      resources: await lock(names.resources, resources),
      services: await lock(names.services, services),
    }
    await orderedLocks(
      context,
      keys.map((key) => JSON.stringify([names.resources, scope, 'resource-day', key])),
    )
    return locked
  }
}

export function standalone(store, trial) {
  if (!usesDays(trial)) return store
  const original = store.transaction
  return Object.defineProperty(store, 'singleCreate', {
    value: function (work) {
      if (this !== store || this.transaction !== original) return this.transaction(work)
      return original((writer) => {
        Object.defineProperty(writer, 'lockCreation', { value: creators.get(writer) })
        return work(writer)
      })
    },
  })
}

export function enhance(writer, context, trial) {
  const { payload, scope, req, names, expected, checked } = context
  if (usesDays(trial)) creators.set(writer, checked(dayLock(writer, context)))
  if (trial !== 'batch' && trial !== 'both') return writer
  const read = scopedReads(payload, scope, names, req, expected)
  const command = writer.command
  writer.command = checked(async (actor, key) => {
    const direct = await read('commands')
    if (!direct) return command(actor, key)
    const {
      table,
      select,
      ops: { eq },
    } = direct
    const [row] = await select(
      { body: table.body },
      eq(table.identity, identity(scope, actor, key)),
    )
    return row?.body
  })
  async function append(claimId, queues, build) {
    const direct = queues.length > 1 && (await read('deliveries'))
    if (!direct) {
      for (const { consumer, lockKey } of queues) {
        await writer.lockKey('outbox', lockKey)
        const { key, body } = build(consumer, await writer.queueHead(consumer, claimId))
        await writer.setDelivery(key, body)
      }
      return
    }
    // Same exact lock namespace and sorted order as the unmodified adapter.
    await orderedLocks(
      context,
      queues.map(({ lockKey }) => JSON.stringify([names.claims, scope, 'outbox', lockKey])),
    )
    // A worker might have promoted the next revision during the lock wait.
    // Read the heads in a separate READ COMMITTED statement on the same connection.
    const {
      table: t,
      ops: { eq, and, inArray },
    } = direct
    const tx = await session(payload, req, expected)
    const keys = queues.map(({ consumer }) => identity(consumer, claimId))
    const rows = await tx
      .selectDistinctOn([t.queueRef], { ref: t.queueRef, body: t.body })
      .from(t)
      .where(and(eq(t.scope, scope), inArray(t.queueRef, keys)))
      .orderBy(t.queueRef, t.jobRevision)
    const heads = new Map(rows.map((row) => [row.ref, row.body.job]))
    for (const [i, { consumer }] of queues.entries()) {
      const { key, body } = build(consumer, heads.get(keys[i]))
      await writer.setDelivery(key, body)
    }
  }
  Object.defineProperty(writer, 'appendDeliveries', { value: checked(append) })
  return writer
}
