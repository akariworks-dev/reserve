import { fields, type BookingPlan, type BookingView, type Receipt } from './index.js'

export type SeriesRule = {
  first: string
  time: string
  timeZone: string
  frequency: 'daily' | 'weekly'
  count: number
  interval?: number
  fold?: 'earlier' | 'later'
  exclude?: string[]
}
export type SeriesSlot = { index: number; day: string; startTime: string }
export type SeriesInput = { rule: SeriesRule; plan: BookingPlan } & (
  | { autoAssign?: never; sameAssignee?: never }
  | { autoAssign: string; sameAssignee?: boolean }
)
export type SeriesPreview = {
  available: boolean
  reason?: string
  assignee?: string
  occurrences: (SeriesSlot & ({ available: true; plan: BookingPlan } | { available: false; reason: string }))[]
}
export type SeriesRef = { seriesId: string }
export type SeriesRevision = SeriesRef & { revision: number }
export type SeriesCreated = SeriesRevision & {
  occurrences: (SeriesSlot & { receipt: Receipt })[]
  assignee?: string
}
export type SeriesView = SeriesRevision & {
  rule: SeriesRule
  occurrences: { index: number; day: string; originalStartTime: string; booking: BookingView; exception: boolean }[]
}
export type OccurrenceChange = SeriesRevision & { key: string; index: number; bookingRevision: number } & (
  | { action: 'cancel'; startTime?: never }
  | { action: 'reschedule'; startTime: string }
)
export type SeriesRange = SeriesRef & { fromIndex?: number }
export type SeriesShift = { time: string; days?: number; fold?: 'earlier' | 'later' }
type Target = { index: number; revision: number }
type Batch<T> = SeriesRevision & { fromIndex: number; targets: T[] }
type Skipped = { index: number; reason: 'cancelled' | 'expired' | 'started' | 'exception' | 'unchanged' }
type Changed = { index: number; receipt: Receipt }
export type CancellationPreview = { command: Batch<Target>; skipped: Skipped[] }
export type SeriesMovePreview = {
  command: Batch<Target & { startTime: string }> & { shift: SeriesShift }
  skipped: Skipped[]
  available: boolean
  occurrences: ({ index: number; startTime: string } & (
    | { available: true } | { available: false; reason: string }
  ))[]
}
export interface SeriesApi {
  preview(input: SeriesInput): Promise<SeriesPreview>
  create(input: SeriesInput & { key: string }): Promise<SeriesCreated>
  get(input: SeriesRef): Promise<SeriesView>
  changeOccurrence(input: OccurrenceChange): Promise<SeriesRevision & Changed>
  previewCancellation(input: SeriesRange): Promise<CancellationPreview>
  cancel(input: CancellationPreview['command'] & { key: string }): Promise<SeriesRevision & { occurrences: Changed[] }>
  previewMove(input: SeriesRange & { shift: SeriesShift }): Promise<SeriesMovePreview>
  reschedule(input: SeriesMovePreview['command'] & { key: string }): Promise<SeriesRevision & {
    occurrences: (Changed & { startTime: string })[]
  }>
}

const template = ['rule', 'plan', 'autoAssign', 'sameAssignee'] as const
const range = ['seriesId', 'fromIndex'] as const
const batch = [...range, 'key', 'revision', 'targets'] as const
export const seriesCreateFields = Object.freeze([...template, 'key'] as const)

export function validateSeriesRuleFields(rule: unknown) {
  fields(rule, ['first', 'time', 'timeZone', 'frequency', 'count', 'interval', 'fold', 'exclude'])
}

const routes = {
  preview: template,
  create: seriesCreateFields,
  get: ['seriesId'],
  changeOccurrence: ['seriesId', 'index', 'key', 'revision', 'bookingRevision', 'action', 'startTime'],
  previewCancellation: range,
  cancel: batch,
  previewMove: [...range, 'shift'],
  reschedule: [...batch, 'shift'],
} as const satisfies { [K in keyof SeriesApi]: readonly (keyof Parameters<SeriesApi[K]>[0])[] }

export const seriesOperations = Object.freeze((Object.keys(routes) as (keyof SeriesApi)[]).map(name =>
  Object.freeze({
    name,
    path: '/reserve/series/' + name,
    success: name === 'create' ? 201 : 200,
    validate(input: unknown) {
      fields(input, routes[name])
      if (name === 'preview' || name === 'create') {
        validateSeriesRuleFields(input.rule)
      }
    },
  }),
))
