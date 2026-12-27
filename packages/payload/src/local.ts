import type { Payload, PayloadRequest, Where } from 'payload'
import { createHash } from 'node:crypto'
import type { collectionNames } from './collections.js'
import type { Session } from './session.js'
import type { Guard } from './request.js'
import type { Options } from './index.js'
import { hasHooks, scopedReads, standard } from './sql.js'

export type Request = PayloadRequest | undefined
export type Layout = NonNullable<Options['layout']>
export type Doc<T> = { id: string | number; body: T }

export const identity = (...parts: (string | number)[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export const equals = (value: string) => ({ equals: value })

export function localRows(payload: Payload, scope: string, req: Request, layout: Layout,
  names: ReturnType<typeof collectionNames>, session: Session, checked: Guard) {
  const read = scopedReads(payload, scope, names, req ? session : undefined)
  const local = { overrideAccess: true, depth: 0, req }
  // Payload 4 otherwise loads author relationships even at depth zero.
  // Keep the entire document available to host hooks.
  function projection(collection: string): Record<string, true> | undefined {
    if (collection === names.commands && standard(payload.collections[collection].config, 'commands'))
      return { body: true }
    if (collection === names.waitlist && standard(payload.collections[collection].config, 'waitlist'))
      return { body: true, kind: true, identity: true, joinedAt: true, queueRef: true }
  }
  type Page = { limit: number; sort: string | string[] }
  const query = (collection: string, filters: Where, page?: Page) => payload.find({
    ...local, collection, select: projection(collection), ...(page ?? { limit: 0 }),
    // Both SQL adapters apply limit without counting the whole queue. A
    // collection hook can inspect the original pagination metadata.
    pagination: page !== undefined && hasHooks(payload.collections[collection].config),
    where: { ...filters, scope: equals(scope) },
  })
  // Hooks on a previous read may have changed the request. Unbound readers
  // intentionally use the pool. Joined reads must re-enter the same session.
  const list = req ? checked(query) : query
  async function find<Row>(collection: string, filters: Where, page?: Page) {
    const { docs } = await list(collection, filters, page)
    // Dynamic prefixed slugs have no generated host collection type.
    return docs as Row[]
  }
  async function one<Row>(collection: string, key: string): Promise<Row | undefined> {
    return (await find<Row>(collection, { identity: equals(key) }))[0]
  }
  // A preceding Local API call can run hooks that replace or clear the
  // request session. Recheck at each mutation, including each allocation.
  const create = checked((collection: string, data: object) =>
    payload.create({ ...local, collection, data: { ...data, scope } }))
  const update = checked((collection: string, id: string | number, data: object) =>
    payload.update({ ...local, collection, id, data }))
  const remove = checked((collection: string, id: string | number) =>
    payload.delete({ ...local, collection, id }))
  return { payload, scope, layout, names, session, checked, read, find, one, create, update, remove }
}

export type LocalRows = ReturnType<typeof localRows>
