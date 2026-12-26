import { requireThat, type Receipt } from '@akariworks/reserve-contracts'
import type { CreationWriter, CommandRecord, ReservationEvent } from './types.js'

// Call after serializing the identity. A missing row permits execution.
// Keep the receipt wrapped so that its value never decides whether a row exists.
export function checkReplay<Row extends { receipt: unknown }>(
  row: Row | undefined,
  matches: (row: Row) => boolean,
): Pick<Row, 'receipt'> | undefined {
  if (row === undefined) return
  requireThat(matches(row) === true, 'key_reused', 409)
  return { receipt: row.receipt }
}

export async function beginCommand(
  journal: CreationWriter,
  principal: string,
  { key, intent }: { key: string; intent: CommandRecord['intent'] },
  serviceIds?: string[],
) {
  // A read issued before the lock wait ends can miss the winner's commit.
  await journal.lockCommand(principal, key)
  const initial = serviceIds && journal.readCreation
    ? await journal.readCreation(principal, key, serviceIds)
    : { command: await journal.command(principal, key), services: undefined }
  const prior = checkReplay(initial.command, row => row.intent === intent)
  if (prior) return prior
  return {
    services: initial.services,
    async record(receipt: Receipt, event: ReservationEvent) {
      const row = { intent, receipt }
      if (journal.recordAndEnqueue) return journal.recordAndEnqueue(key, row, event)
      await journal.record(principal, key, row)
      await journal.enqueue(event)
    },
  }
}
