import { commitTransaction, initTransaction, killTransaction, type PayloadRequest } from 'payload'
import { ReservationError } from '@akariworks/reserve'

export async function begin(req: PayloadRequest) {
  const { payload } = req
  if (!await initTransaction(req)) throw new ReservationError('transaction_required', 503)
  const id = req.transactionID
  const owns = () => req.payload === payload && req.transactionID === id
  let committed = false
  return {
    id,
    async commit() {
      if (!owns()) throw new ReservationError('transaction_lost', 503)
      await commitTransaction(req)
      committed = true
    },
    async close() {
      // A hook may have cleared or replaced the ID. Only roll back our own session.
      if (!committed) await killTransaction(owns() ? req : { payload, transactionID: id })
    },
  }
}

export async function owned<R>(req: PayloadRequest, work: (id: PayloadRequest['transactionID']) => Promise<R>) {
  const tx = await begin(req)
  try {
    const result = await work(tx.id)
    await tx.commit()
    return result
  } finally {
    await tx.close()
  }
}
