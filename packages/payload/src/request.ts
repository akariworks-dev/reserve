import * as cms from 'payload'
import type { Payload, PayloadRequest } from 'payload'
import { ReservationError, type Storage, type Transaction } from '@akariworks/reserve'

type TransactionID = PayloadRequest['transactionID']
const serial = new WeakMap<Payload['db'], Promise<void>>()

// In Payload 3 createPayloadRequest expects HTTP input. Payload 4 uses it
// for local requests and no longer exports createLocalReq.
const api: typeof cms & {
  createLocalReq?: (options: object, payload: Payload) => Promise<PayloadRequest>
} = cms

export function localRequest(payload: Payload): Promise<PayloadRequest> {
  return typeof api.createLocalReq === 'function'
    ? api.createLocalReq({}, payload)
    : api.createPayloadRequest({ payload })
}

export async function session(payload: Payload, req: PayloadRequest, expected: TransactionID) {
  const id = await expected
  if (req?.payload !== payload || id == null || await req.transactionID !== id)
    throw new ReservationError('transaction_lost', 503)
  const current = payload.db.sessions?.[id]
  if (!current || typeof current !== 'object' || !('db' in current) || !current.db || typeof current.db !== 'object')
    throw new ReservationError('transaction_lost', 503)
  return current.db
}

// Capture the original ID, including a pending host transaction. Payload's
// local API can otherwise start a new transaction on the same request.
export function guard(payload: Payload, req: PayloadRequest, expected: TransactionID) {
  return <Args extends unknown[], Result>(method: (...args: Args) => Result) =>
    async (...args: Args) => {
      await session(payload, req, expected)
      return method(...args)
    }
}

// Extension commands run against the same writer as their journal.
export function joinedStorage<T extends Transaction>(tx: T): T & Storage {
  return { ...tx, joined: true, transaction: work => work(tx) }
}

export function transactions<T extends Transaction>(
  payload: Payload,
  host: PayloadRequest | undefined,
  serialize: boolean,
  bind: (req: PayloadRequest | undefined, expected: TransactionID) => T,
) {
  const expected = host?.transactionID
  const reader = bind(host, expected)

  async function attempt<R>(work: (tx: T) => Promise<R>, snapshot: boolean) {
    const req = await localRequest(payload)
    if (!await cms.initTransaction(req)) throw new ReservationError('transaction_required', 503)
    const id = req.transactionID
    try {
      if (snapshot && payload.db.name === 'postgres') {
        const { sql } = await import('@payloadcms/db-postgres/drizzle')
        const tx = await session(payload, req, id)
        if (!('execute' in tx) || typeof tx.execute !== 'function')
          throw new ReservationError('transaction_lost', 503)
        await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`)
      }
      const result = await work(bind(req, id))
      await session(payload, req, id)
      await cms.commitTransaction(req)
      return result
    } catch (error) {
      await cms.killTransaction(req)
      throw error
    }
  }

  async function transaction<R>(work: (tx: T) => Promise<R>, snapshot = false): Promise<R> {
    if (host !== undefined) {
      await session(payload, host, expected)
      const result = await work(reader)
      await session(payload, host, expected)
      return result
    }
    if (!serialize && payload.db.name !== 'sqlite') return attempt(work, snapshot)
    // All scopes sharing one SQLite database use the same writer queue.
    const job = (serial.get(payload.db) ?? Promise.resolve()).then(() => attempt(work, snapshot))
    serial.set(payload.db, job.then(() => {}, () => {}))
    return job
  }
  return { reader, transaction }
}
