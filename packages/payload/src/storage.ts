import type { Payload, PayloadRequest } from 'payload'
import { bindStorageMethods } from '@akariworks/reserve/storage'
import type { Catalog, Claim, OwnerActivity, CommandRecord, Schedule, Storage, Transaction } from '@akariworks/reserve/storage'
import { catalogStorage } from './catalog.js'
import { claimStorage, seriesClaims } from './claims.js'
import { outboxStorage } from './outbox.js'
import { localRows, identity, type Doc, type Layout, type Request } from './local.js'
import type { Options } from './index.js'
import type { waitlistJournal } from './waitlist-journal.js'
import { seriesJournal } from './journal.js'
import { type Guard, transactions } from './request.js'
import { captureSession, type Session } from './session.js'
import { standard } from './sql.js'
import { ReservationError } from '@akariworks/reserve'

import { occupancy, withLocalOccupancy } from './occupancy.js'
import { collectionNames } from './collections.js'
import { createAdmin, validateCatalog } from '@akariworks/reserve/admin'

type WaitlistRows = Parameters<typeof waitlistJournal>[1]
type SeriesRows = Parameters<typeof seriesJournal>[0]
type Writer = Transaction & {
  ownerActivity(actor: string, now: number): Promise<OwnerActivity[]>
  waitlist(): Promise<WaitlistRows>
  series(actor: string, store: Storage, readOnly: boolean): Promise<ReturnType<typeof seriesJournal>>
}
type WaitlistRow = NonNullable<Awaited<ReturnType<WaitlistRows['one']>>>
type SeriesRow = NonNullable<Awaited<ReturnType<SeriesRows['find']>>>

function context(payload: Payload, scope: string, req: Request, layout: Layout,
  names: ReturnType<typeof collectionNames>, session: Session, checked: Guard,
  readLocalOccupancy: Options['readLocalOccupancy']): Writer {
  const rows = localRows(payload, scope, req, layout, names, session, checked)
  const { read, find, one, create, update } = rows
  // The journal can outlive the method that created it. Check the original
  // request again on every call into the Local API.
  function journalRows(collection: string) {
    return {
      identity: (...parts: (string | number)[]) => identity(scope, ...parts),
      insert: (data: object) => create(collection, data),
      update: (id: string | number, data: object) => update(collection, id, data),
    }
  }
  // Keep the existing namespaces and key encoding across rolling upgrades.
  // SQLite serializes writers. PostgreSQL must also lock keys before a row exists.
  async function advisoryLock(collection: string, owner: string, key: string) {
    if (payload.db.name === 'sqlite') return
    if (payload.db.name !== 'postgres') throw new ReservationError('lock_unavailable', 503)
    const { sql } = await import('@payloadcms/db-postgres/drizzle')
    const tx = await session.db()
    if (!('execute' in tx)) throw new ReservationError('transaction_lost', 503)
    const encoded = JSON.stringify([collection, scope, owner, key])
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${encoded}::text, 0))`)
  }
  const internal = occupancy(layout, names, read, find)
  const busy = readLocalOccupancy ? withLocalOccupancy(internal, readLocalOccupancy, scope, req, session) : internal
  return {
    ...catalogStorage(rows),
    ...claimStorage(rows),
    ...outboxStorage(rows),
    async waitlist(): Promise<WaitlistRows> {
      await advisoryLock(names.claims, 'waitlist', 'journal')
      const collection = names.waitlist
      const plain = () => standard(payload.collections[collection].config, 'waitlist')
      return {
        ...journalRows(collection),
        canReuseEntry: plain() ? plain : () => false,
        one: key => one<WaitlistRow>(collection, key),
        list: (where, sort, limit) => find<WaitlistRow>(collection, where, { sort, limit }),
      }
    },
    async series(actor, store, readOnly) {
      return seriesJournal({
        ...journalRows(names.series), store, actor,
        viewClaim: readOnly ? seriesClaims(rows, id => store.claim(id)) : undefined,
        find: async filters => (await find<SeriesRow>(names.series, filters))[0],
        lockSeries: checked(key => advisoryLock(names.claims, 'series', key)),
        busy: checked(busy),
        resources: checked(async ids => {
          if (!ids.length) return []
          const claims = await find<Doc<Claim>>(names.claims, { ref: { in: ids } })
          const resources = new Set<string>()
          for (const { body } of claims) {
            for (const line of body.lines) resources.add(line.resource)
          }
          return [...resources]
        }),
      })
    },
    busy,
    lockKey: (kind, key) => advisoryLock(names.claims, kind, key),
    lockCommand: (actor, key) => advisoryLock(names.commands, actor, key),
    async command(actor, key) {
      return (await one<Doc<CommandRecord>>(names.commands, identity(scope, actor, key)))?.body
    },
    async record(actor, key, body) {
      await create(names.commands, { identity: identity(scope, actor, key), body })
    },
  }
}

// Capture the host before JSON parsing and authorization can replace its session.
export function routeStorage(req: PayloadRequest) {
  const { payload, transactionID } = req
  const joined = transactionID != null
  const original = joined ? captureSession(payload, req, transactionID) : undefined
  return {
    joined,
    storage: (options: Options & { scope: string }) =>
      createPayloadStorage(payload, { ...options, req: joined ? req : undefined }, original),
  }
}

export function createPayloadStorage(payload: Payload, {
  scope, layout = 'embedded', serialize = false, onTransaction, req: host, collectionPrefix, readLocalOccupancy,
}: Options & { scope: string; req?: PayloadRequest }, original?: Session) {
  const names = collectionNames(collectionPrefix)
  if (readLocalOccupancy !== undefined && typeof readLocalOccupancy !== 'function')
    throw new TypeError('Expected readLocalOccupancy')
  if (typeof scope !== 'string' || !scope.length || scope.length > 128 || scope.includes('\0') || !scope.isWellFormed() ||
      !['indexed', 'embedded'].includes(layout)) throw new TypeError('Invalid storage configuration')
  const { reader, transaction } = transactions<Writer>(payload, host, serialize, (req, session, checked) => {
    const api = context(payload, scope, req, layout, names, session, checked, readLocalOccupancy)
    return bindStorageMethods(api, req ? checked : undefined)
  }, original, onTransaction)
  const { services, resources, busy, claim, ownerClaims, ownerActivity } = reader
  const admin = createAdmin({ ...reader, transaction })
  return {
    joined: host !== undefined, services, resources, busy, claim, ownerClaims, ownerActivity, transaction,
    seriesTransaction<T>(actor: string, readOnly: boolean, work: (journal: ReturnType<typeof seriesJournal>) => Promise<T>) {
      return transaction(async (tx, join) => work(await tx.series(actor, join(), readOnly)), readOnly)
    },
    setSchedules: (resourceId: string, schedules: Schedule[], revision: number) => admin.schedules.replace({ resourceId, schedules, revision }),
    syncCatalog: admin.catalog.apply,
    async seed(catalog: Catalog) {
      catalog = structuredClone(catalog)
      validateCatalog(catalog)
      return transaction(async tx => {
        for (const kind of ['services', 'resources'] as const) {
          for (const row of catalog[kind]) await tx.insertCatalog(kind, row)
        }
      })
    },
  }
}
