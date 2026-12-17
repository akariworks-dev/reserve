import type { Action } from './lifecycle.js'
import type { BookingWriter } from './capabilities.js'
import {
  id,
  mapOperations,
  requireThat,
  type Engine,
  type Operation,
  type Receipt,
} from '@akariworks/reserve-contracts'
import {
  getBooking,
  previewReschedule,
  parseCommand,
  applyCommand,
} from './commands.js'
import { observeOperation, type OperationDetails, type ReserveObserver } from './observability.js'
import { scheduleDeliveries } from './outbox.js'
import { findPlans } from './planner.js'
import { check, evaluate, search } from './search.js'
import type { Options, Reader, Storage } from './types.js'

// A keyed method must enter the command path. Queries only receive a Reader.
type Implementation<Method> = Method extends (input: infer I) => infer R
  ? I extends { key: string }
    ? R extends Promise<Receipt>
      ? Action
      : never
    : (reader: Reader, options: Options, input: I, details?: OperationDetails) => R
  : never
type Registry = {
  [K in Operation]: K extends `${infer G extends keyof Engine}.${infer N}`
    ? Implementation<Engine[G][N & keyof Engine[G]]>
    : never
}

const handlers = {
  'availability.findPlans': findPlans,
  'availability.search': search,
  'availability.check': check,
  'availability.evaluate': evaluate,
  'bookings.get': getBooking,
  'bookings.previewReschedule': previewReschedule,
  'bookings.create': 'create',
  'bookings.confirm': 'confirm',
  'bookings.cancel': 'cancel',
  'bookings.reschedule': 'reschedule',
  'holds.create': 'hold',
  'holds.convert': 'convert',
  'holds.release': 'release',
} satisfies Registry

async function executeCommand(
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
  const event = { ...receipt, principal, eventId: id(options.newId()), action, occurredAt: now }
  await tx.enqueue(event)
  if (options.outbox) await scheduleDeliveries(tx, options.outbox, event)
  return receipt
}

export function bindOperations(
  storage: Storage,
  options: Options,
  observe?: ReserveObserver,
): Engine {
  const diagnostics = observe ? [...options.policies, ...options.transitionPolicies] : []
  // The registry checks each signature before we bind the heterogeneous method table.
  return mapOperations(({ operation, validate }) => {
    const handler = handlers[operation]
    const run = async (input: never, details?: OperationDetails) => {
      if (typeof handler !== 'string') {
        validate(input)
        return handler(storage, options, input, details)
      }

      const prepare = () => {
        validate(input)
        return parseCommand(handler, input, options)
      }
      // A joined transaction must see even pre-SQL failures. Standalone calls
      // can reject malformed input before checking out a connection.
      if (storage.joined) {
        return storage.transaction(async (tx) => executeCommand(tx, options, prepare(), details))
      }
      const command = prepare()
      return storage.transaction((tx) => executeCommand(tx, options, command, details))
    }
    return observe
      ? observeOperation(observe, operation, storage.joined === true, diagnostics, run)
      : (input: never) => run(input)
  }) as Engine
}
