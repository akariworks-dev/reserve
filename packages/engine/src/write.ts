import { unique } from './rules.js'
import { beginCommand } from './journal.js'
import type { Receipt } from '@akariworks/reserve-contracts'
import type { Command } from './parseCommand.js'
import { applyCommand } from './commands.js'
import type { OperationDetails } from './observability.js'
import { scheduleDeliveries } from './outbox.js'
import type { CreationWriter, Options } from './types.js'

export async function executeCommand(
  tx: CreationWriter,
  options: Options,
  command: Command,
  details?: OperationDetails,
  singleCreate = false,
): Promise<Receipt> {
  const { actor, principal } = options
  const { action } = command
  // Keep the owner lock ahead of catalog access for quota-controlled commands.
  const ids = singleCreate && !options.maxActivePerOwner && tx.readCreation && command.plan
    ? unique(command.plan.steps.map(step => step.serviceId)) : undefined
  const entry = await beginCommand(tx, principal, command, ids)
  if ('receipt' in entry) {
    if (details) details.replayed = true
    return entry.receipt
  }

  if (options.maxActivePerOwner) await tx.lockKey('owner', actor)
  const lockCreation = singleCreate ? tx.lockCreation?.bind(tx) : undefined
  const { claim, now } = await applyCommand(tx, options, command, lockCreation, entry.services)
  const { id, revision, status, expiresAt } = claim
  const receipt: Receipt = { id, revision, status, expiresAt }
  const combined = singleCreate && tx.insertAndRecord
  if (!combined) await tx.save(claim)
  const event = { ...receipt, principal, eventId: options.newId(), action, occurredAt: now }
  if (combined) await combined.call(tx, claim, command.key, { intent: command.intent, receipt }, event)
  else await entry.record(receipt, event)
  if (options.outbox) await scheduleDeliveries(tx, options.outbox, event)
  return receipt
}
