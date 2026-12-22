import type { Action } from './lifecycle.js'
import { mapOperations, type Engine, type Operation, type Receipt } from '@akariworks/reserve-contracts'
import { getBooking, previewReschedule, parseCommand } from './commands.js'
import { observeOperation, type OperationDetails, type ReserveObserver } from './observability.js'
import { executeCommand } from './write.js'
import { findPlans } from './planner.js'
import { check, evaluate, search } from './search.js'
import type { Options, Reader, BookingStorage } from './types.js'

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

export function bindOperations(
  storage: BookingStorage,
  options: Options,
  observe?: ReserveObserver,
): Engine {
  return dispatch(storage, options, observe, (prepare, details) => {
    // A joined transaction must see even pre-SQL failures. Standalone calls
    // can reject malformed input before checking out a connection.
    if (storage.joined) {
      return storage.transaction(async (tx) => executeCommand(tx, options, prepare(), details))
    }
    const command = prepare()
    if (storage.singleCreate && !command.autoAssign && (command.action === 'create' || command.action === 'hold')) {
      return storage.singleCreate(tx => executeCommand(tx, options, command, details, tx.lockCreation?.bind(tx)))
    }
    return storage.transaction((tx) => executeCommand(tx, options, command, details))
  })
}

export function dispatch(
  storage: Reader & Pick<BookingStorage, 'joined'>,
  options: Options,
  observe: ReserveObserver | undefined,
  write: (prepare: () => ReturnType<typeof parseCommand>, details?: OperationDetails) => Promise<Receipt>,
): Engine {
  const diagnostics = observe ? [...options.policies.booking, ...options.policies.transition] : []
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
      return write(prepare, details)
    }
    return observe
      ? observeOperation(observe, operation, storage.joined === true, diagnostics, run)
      : (input: never) => run(input)
  }) as Engine
}
