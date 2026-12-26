import type { Payload, PayloadRequest, Where } from 'payload'
import { createHash } from 'node:crypto'
import type { collectionNames } from './collections.js'
import type { Guard } from './request.js'
import type { Options } from './index.js'
import { scopedReads } from './sql.js'

export type Request = PayloadRequest | undefined
export type TransactionID = PayloadRequest['transactionID']
export type Layout = NonNullable<Options['layout']>
export type Doc<T> = { id: string | number; body: T }

export const identity = (...parts: (string | number)[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export const equals = (value: string) => ({ equals: value })

export function localRows(payload: Payload, scope: string, req: Request, layout: Layout,
  names: ReturnType<typeof collectionNames>, expected: TransactionID, checked: Guard) {
  const read = scopedReads(payload, scope, names, req, expected)
  const local = { overrideAccess: true, depth: 0, req }
  async function find<Row>(collection: string, filters: Where) {
    const { docs } = await payload.find({
      ...local, collection, pagination: false, limit: 0,
      where: { scope: equals(scope), ...filters },
    })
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
  return { payload, scope, req, layout, names, expected, checked, read, local, find, one, create, update, remove }
}

export type LocalRows = ReturnType<typeof localRows>
