import { beginCommand } from './journal.js'
import type { Receipt } from '@akariworks/reserve-contracts'
import { applyCommand, type parseCommand } from './commands.js'
import type { OperationDetails } from './observability.js'
import { scheduleDeliveries } from './outbox.js'
import type { BookingWriter, CreationLock, Options } from './types.js'

export async function executeCommand(
  tx: BookingWriter,
  options: Options,
  command: ReturnType<typeof parseCommand>,
  details?: OperationDetails,
  lockCreation?: CreationLock,
): Promise<Receipt> {
  const { actor, principal } = options
  const { action } = command
  const entry = await beginCommand(tx, principal, command)
  if ('receipt' in entry) {
    if (details) details.replayed = true
    return entry.receipt
  }

  if (options.maxActivePerOwner) await tx.lockKey('owner', actor)
  const { claim, now } = await applyCommand(tx, options, command, lockCreation)
  const { id, revision, status, expiresAt } = claim
  const receipt: Receipt = { id, revision, status, expiresAt }
  await tx.save(claim)
  await entry.record(receipt)
  const event = { ...receipt, principal, eventId: options.newId(), action, occurredAt: now }
  await tx.enqueue(event)
  if (options.outbox) await scheduleDeliveries(tx, options.outbox, event)
  return receipt
}
