import * as operations from './operations.js'
import { postgresContext } from './recurrence-postgres.js'

export { previewSeries } from './recurrence-preview.js'
export { previewAvailability } from './recurrence-availability.js'
export { installSeries } from './recurrence-postgres.js'
export { createSeriesHandler } from './http.js'

const bind = operation => (options, input) => operation(postgresContext(options), input)
export const createSeries = bind(operations.createSeries)
export const getSeries = bind(operations.getSeries)
export const changeOccurrence = bind(operations.changeOccurrence)
export const previewCancellation = bind(operations.previewCancellation)
export const cancelSeries = bind(operations.cancelSeries)
export const previewSeriesMove = bind(operations.previewSeriesMove)
export const rescheduleSeries = bind(operations.rescheduleSeries)
