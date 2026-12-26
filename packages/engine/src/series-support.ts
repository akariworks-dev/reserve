// Version-matched planning primitives for the optional recurrence adapter.
export { earliestStart, meetsNotice } from './domain/time.js'
export { prepareSeriesRequest, type SeriesRequest } from './factory.js'
export { createSeriesPlanner, creationState, type SeriesPlanner } from './series-planner.js'
export { definitions } from './definitions.js'
export { assignmentFor, ranked } from './assignment.js'
export { calendarFacts, snapshot } from './facts.js'
export { shiftPlan } from './plan.js'
export { prepare, assess } from './planning.js'
export { configure } from './plugins.js'
export {
  addDaysToDayKey, combineDayKeyAndTime, getDayKeyInTimezone,
  isValidDayKey, isValidTimezone, validateTimezone,
} from './utilities/timezoneUtils.js'

import { operations, type MoveInput } from '@akariworks/reserve-contracts'
import type { Options, Reader } from './types.js'
import type { ProposedState } from './lifecycle.js'
import { proposeMove } from './commands.js'
import { observeOperation, type ReserveObserver } from './observability.js'

const preview = operations.find(route => route.operation === 'bookings.previewReschedule')!

export function createMovePreview(
  reader: Reader & { joined?: boolean },
  options: Options,
  observe?: ReserveObserver,
): (input: MoveInput) => Promise<ProposedState> {
  const run = async (input: MoveInput) => {
    preview.validate(input)
    return (await proposeMove(reader, options, input)).next
  }
  if (!observe) return run
  return observeOperation(
    observe, preview.operation, reader.joined === true,
    [...options.policies.booking, ...options.policies.transition], run,
  )
}
