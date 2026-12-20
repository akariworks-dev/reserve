import type { SQLiteAdapter } from '@payloadcms/db-sqlite'
import * as cms from 'payload'
import type { Payload, PayloadRequest } from 'payload'
import { ReservationError, type Storage, type Transaction } from '@akariworks/reserve'

type TransactionID = PayloadRequest['transactionID']
const serial = new WeakMap<Payload['db'], Promise<void>>()

// In Payload 3 createPayloadRequest expects HTTP input. Payload 4 uses it
// for local requests and no longer exports createLocalReq.
type LocalAPI =
  | { createLocalReq(options: object, payload: Payload): Promise<PayloadRequest> }
  | { createPayloadRequest(options: { payload: Payload }): Promise<PayloadRequest> }

function createLocal(api: LocalAPI, payload: Payload): Promise<PayloadRequest> {
  return 'createLocalReq' in api
    ? api.createLocalReq({}, payload)
    : api.createPayloadRequest({ payload })
}

export function localRequest(payload: Payload) {
  return createLocal(cms, payload)
}

// Payload local requests may have no body reader. Normalize synchronous
// failures as well as rejected promises without losing the request receiver.
export async function readJson(req: PayloadRequest): Promise<unknown> {
  try {
    if (req.json) return await req.json()
  } catch {
    // All unreadable request bodies share the wire error below.
  }
  throw new ReservationError('invalid_json', 400)
}

type SqlSession = SQLiteAdapter['sessions'][string]['db']

export async function session(payload: Payload, req: PayloadRequest | undefined, expected: TransactionID): Promise<SqlSession> {
  const id = await expected
  if (req?.payload !== payload || id == null || await req.transactionID !== id)
    throw new ReservationError('transaction_lost', 503)
  const current = payload.db.sessions?.[id]
  if (!current || typeof current !== 'object' || !('db' in current) || !current.db || typeof current.db !== 'object')
    throw new ReservationError('transaction_lost', 503)
  // Payload 3 declares the generic session as unknown. Both SQL adapters
  // expose the shared Drizzle transaction union on the adapter session.
  return current.db as SqlSession
}

// Capture the original ID, including a pending host transaction. Payload's
// local API can otherwise start a new transaction on the same request.
export function guard(payload: Payload, req: PayloadRequest | undefined, expected: TransactionID) {
  return <Args extends unknown[], Result>(method: (...args: Args) => Promise<Result>) =>
    async (...args: Args): Promise<Result> => {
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
    const ownsRequest = () => req.payload === payload && req.transactionID === id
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
      // Payload reads the mutable request again when finalizing the transaction.
      if (!ownsRequest()) throw new ReservationError('transaction_lost', 503)
      await cms.commitTransaction(req)
      return result
    } catch (error) {
      // A hook may have cleared or replaced the ID. Only roll back our own session.
      await cms.killTransaction(ownsRequest() ? req : { payload, transactionID: id })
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
