import type { Payload, PayloadRequest } from 'payload'
import type { Catalog, Claim, OwnerActivity, CommandRecord, Schedule, Storage, Transaction } from '@akariworks/reserve/storage'
import { catalogStorage } from './catalog.js'
import { claimStorage } from './claims.js'
import { outboxStorage } from './outbox.js'
import { localRows, identity, equals, type Doc, type Layout, type Request, type TransactionID } from './local.js'
import type { Options } from './index.js'
import type { waitlistJournal } from './waitlist-journal.js'
import { seriesJournal } from './journal.js'
import { type Guard, session, transactions } from './request.js'
import { ReservationError } from '@akariworks/reserve'

import { occupancy } from './occupancy.js'
import { collectionNames } from './collections.js'
import { createAdmin, validateCatalog } from '@akariworks/reserve/admin'

type WaitlistRows = Parameters<typeof waitlistJournal>[1]
type SeriesRows = Parameters<typeof seriesJournal>[0]
type Writer = Transaction & {
  ownerActivity(actor: string, now: number): Promise<OwnerActivity[]>
  waitlist(): Promise<WaitlistRows>
  series(actor: string, store: Storage): Promise<ReturnType<typeof seriesJournal>>
}
type WaitlistRow = NonNullable<Awaited<ReturnType<WaitlistRows['one']>>>
type SeriesRow = NonNullable<Awaited<ReturnType<SeriesRows['find']>>>

function context(payload: Payload, scope: string, req: Request, layout: Layout,
  names: ReturnType<typeof collectionNames>, expected: TransactionID, checked: Guard): Writer {
  const rows = localRows(payload, scope, req, layout, names, expected, checked)
  const { read, find, local, one, create, update } = rows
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
    const tx = await session(payload, req, expected)
    if (!('execute' in tx)) throw new ReservationError('transaction_lost', 503)
    const encoded = JSON.stringify([collection, scope, owner, key])
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${encoded}::text, 0))`)
  }
  const busy = occupancy(layout, names, read, find)
  return {
    ...catalogStorage(rows),
    ...claimStorage(rows),
    ...outboxStorage(rows),
    async waitlist(): Promise<WaitlistRows> {
      await advisoryLock(names.claims, 'waitlist', 'journal')
      const collection = names.waitlist
      return {
        ...journalRows(collection),
        one: checked((key: string) => one<WaitlistRow>(collection, key)),
        list: checked(async (where, sort, limit) => {
          const { docs } = await payload.find({ ...local, collection, limit, sort,
            where: { ...where, scope: equals(scope) } })
          return docs as WaitlistRow[]
        }),
      }
    },
    async series(actor, store) {
      return seriesJournal({
        ...journalRows(names.series), store, actor,
        find: checked(async filters => (await find<SeriesRow>(names.series, filters))[0]),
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
  return {
    joined,
    storage: (options: Options & { scope: string }) =>
      createPayloadStorage(payload, { ...options, req: joined ? req : undefined }, transactionID),
  }
}

export function createPayloadStorage(payload: Payload, {
  scope, layout = 'embedded', serialize = false, onTransaction, req: host, collectionPrefix,
}: Options & { scope: string; req?: PayloadRequest }, originalID?: TransactionID) {
  const names = collectionNames(collectionPrefix)
  if (typeof scope !== 'string' || !scope.length || scope.length > 128 ||
      !['indexed', 'embedded'].includes(layout)) throw new TypeError('Invalid storage configuration')
  const { reader, transaction } = transactions<Writer>(payload, host, serialize, (req, expected, checked) => {
    const api = context(payload, scope, req, layout, names, expected, checked)
    // Every method on this object returns a promise. The guard preserves
    // each signature, but Object.entries erases the key-to-method mapping.
    const writer = req === undefined ? api
      : Object.fromEntries(Object.entries(api).map(([name, fn]) => [name, checked(fn)])) as unknown as Writer
    const { ownerClaims, ownerActivity } = writer
    // A decorator overriding ownerClaims must also control the quota read.
    writer.ownerActivity = function (actor, now) {
      if (this?.ownerClaims && this.ownerClaims !== ownerClaims) return this.ownerClaims(actor, now)
      return ownerActivity(actor, now)
    }
    return writer
  }, originalID, onTransaction)
  const { services, resources, busy, claim, ownerClaims, ownerActivity } = reader
  const admin = createAdmin({ ...reader, transaction })
  return {
    joined: host !== undefined, services, resources, busy, claim, ownerClaims, ownerActivity, transaction,
    seriesTransaction<T>(actor: string, readOnly: boolean, work: (journal: ReturnType<typeof seriesJournal>) => Promise<T>) {
      return transaction(async (tx, join) => work(await tx.series(actor, join())), readOnly)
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
