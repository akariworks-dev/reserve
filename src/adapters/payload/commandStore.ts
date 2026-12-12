import type { PayloadRequest } from 'payload'

import { commitTransaction, initTransaction, killTransaction } from 'payload'

import type { BookingReceipt, ResourceID } from '../../contracts.js'

export class CommandTransactionRequired extends Error {}

type CommandRow = { id: ResourceID; intentDigest: string; receipt: BookingReceipt | null }

/** This endpoint owns the outermost transaction. Never publish a receipt
 * before commit or retry against a session left by an aborted operation. */
export function commandStore(req: PayloadRequest, collection: string) {
  const { db } = req.payload
  return {
    async execute(keyDigest: string, intentDigest: string, book: () => Promise<BookingReceipt>) {
      if (req.transactionID != null) {
        throw new CommandTransactionRequired()
      }
      try {
        if (!(await initTransaction(req))) {
          throw new CommandTransactionRequired()
        }
        const { id } = await db.create({
          collection,
          data: { intentDigest, keyDigest },
          req,
        })
        const receipt = await book()
        if (!req.transactionID) {
          throw new CommandTransactionRequired()
        }
        const saved = await db.updateOne({ id, collection, data: { receipt }, req })
        if (!saved || !('receipt' in saved) || !saved.receipt) {
          throw new Error('Booking receipt was not stored')
        }
        await commitTransaction(req)
        return receipt
      } finally {
        await killTransaction(req)
        // initTransaction leaves a promise behind when BEGIN rejects or
        // resolves to null. killTransaction only handles an actual session.
        delete req.transactionID
      }
    },
    read: (keyDigest: string) =>
      db.findOne<CommandRow>({ collection, req, where: { keyDigest: { equals: keyDigest } } }),
  }
}
