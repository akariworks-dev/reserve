import { requireThat, type Receipt } from '@akariworks/reserve-contracts'
import type { BookingWriter } from './capabilities.js'
import { applyCommand, type parseCommand } from './commands.js'
import type { OperationDetails } from './observability.js'
import { scheduleDeliveries } from './outbox.js'
import type { Options } from './types.js'

export async function executeCommand(
  tx: BookingWriter,
  options: Options,
  command: ReturnType<typeof parseCommand>,
  details?: OperationDetails,
): Promise<Receipt> {
  const { actor, principal } = options
  const { action, key, intent } = command
  await tx.lockCommand(principal, key)
  const prior = await tx.command(principal, key)
  if (prior) {
    requireThat(prior.intent === intent, 'key_reused', 409)
    if (details) details.replayed = true
    return prior.receipt
  }

  if (options.maxActivePerOwner) await tx.lockKey('owner', actor)
  const { claim, receipt, now } = await applyCommand(tx, options, command)
  await tx.save(claim)
  await tx.record(principal, key, { intent, receipt })
  const event = { ...receipt, principal, eventId: options.newId(), action, occurredAt: now }
  await tx.enqueue(event)
  if (options.outbox) await scheduleDeliveries(tx, options.outbox, event)
  return receipt
}
