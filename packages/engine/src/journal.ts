import { requireThat, type Receipt } from '@akariworks/reserve-contracts'
import type { CommandJournal, CommandRecord } from './types.js'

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
  journal: CommandJournal,
  principal: string,
  { key, intent }: { key: string; intent: CommandRecord['intent'] },
) {
  // A read issued before the lock wait ends can miss the winner's commit.
  await journal.lockCommand(principal, key)
  const prior = checkReplay(await journal.command(principal, key), row => row.intent === intent)
  if (prior) return prior
  return {
    record: (receipt: Receipt) => journal.record(principal, key, { intent, receipt }),
  }
}
