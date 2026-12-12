import type { CommandStore, ReservationRepository, TransactionManager } from './ports.js'

import { receiptFor } from '../domain/bookingCommand.js'

export class CommandConflict extends Error {}
export function executeBooking({
  intentDigest,
  keyDigest,
  reservations,
  store,
  transact,
}: {
  intentDigest: string
  keyDigest: string
  reservations: ReservationRepository
  store: CommandStore
  transact: TransactionManager
}) {
  async function replay() {
    const row = await store.read(keyDigest)
    if (!row) {
      return null
    }
    if (row.intentDigest !== intentDigest) {
      throw new CommandConflict()
    }
    if (!row.receipt) {
      throw new Error('Incomplete booking command')
    }
    return { receipt: receiptFor(row.receipt), replayed: true }
  }

  return transact(async () => {
    const existing = await replay()
    if (existing) {
      return existing
    }
    try {
      const receipt = await store.execute(keyDigest, intentDigest, reservations.create)
      return { receipt, replayed: false }
    } catch (error) {
      // The unique claim may have been won by another request, or the
      // database may have committed even if the acknowledgement was lost.
      // Only a committed row is proof of success.
      const winner = await replay()
      if (winner) {
        return winner
      }
      throw error
    }
  })
}
