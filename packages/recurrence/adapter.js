import { ReservationError } from '@akariworks/reserve-contracts'
import { previewAvailability } from './recurrence-availability.js'
import { SeriesRuleError } from './recurrence-preview.js'
import {
  createSeries, getSeries, changeOccurrence, previewCancellation,
  cancelSeries, previewSeriesMove, rescheduleSeries,
} from './operations.js'

const operations = {
  preview: (context, input) => context.transaction(true, ({ store }) =>
    previewAvailability({ ...context, storage: store }, input)),
  create: createSeries, get: getSeries, changeOccurrence, previewCancellation,
  cancel: cancelSeries, previewMove: previewSeriesMove, reschedule: rescheduleSeries,
}

export async function executeSeries(context, operation, input) {
  if (!Object.hasOwn(operations, operation)) throw new ReservationError('not_found', 404)
  try {
    return await operations[operation](context, input)
  } catch (error) {
    if (error instanceof SeriesRuleError) throw new ReservationError('invalid_rule', 400)
    throw error
  }
}
