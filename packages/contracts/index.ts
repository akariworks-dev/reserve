// Wire protocol. Keep this package usable in the browser without the engine or CMS.
export class ReservationError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
  ) {
    super(code)
  }
}

export function requireThat(value: unknown, code = 'invalid_input', status = 400): asserts value {
  if (!value) throw new ReservationError(code, status)
}

export function fields(
  value: unknown,
  allowed: readonly string[],
): asserts value is Record<string, unknown> {
  requireThat(value && typeof value === 'object' && !Array.isArray(value))
  requireThat(
    Object.keys(value).every((key) => allowed.includes(key)),
    'unknown_field',
  )
}

export function id(value: unknown): string {
  requireThat(
    typeof value === 'string' && value.length > 0 && value.length <= 128 && !value.includes('\0'),
  )
  return value
}

export type BookingStep = {
  id: string
  serviceId: string
  resourceIds: string[]
  startTime: string
  endTime?: string
  durationMinutes?: number
  guestCount?: number
}
export type DefinitionRef = { id: string; version: number }
export type BookingPlan = { steps: BookingStep[]; definition?: DefinitionRef }
export function instant(value: unknown): string {
  requireThat(
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(
        value,
      ) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) === value.slice(0, 10),
    'invalid_time',
  )
  return new Date(value).toISOString()
}

export type NormalizedStep = BookingStep & { guestCount: number }
export type NormalizedPlan = { steps: NormalizedStep[]; definition?: DefinitionRef }

export function normalizePlan(input: BookingPlan): NormalizedPlan {
  fields(input, ['steps', 'definition'])
  let definition: DefinitionRef | undefined
  if (input.definition !== undefined) {
    fields(input.definition, ['id', 'version'])
    const { version } = input.definition
    requireThat(Number.isSafeInteger(version) && version > 0, 'invalid_definition')
    definition = { id: id(input.definition.id), version }
  }
  const { steps } = input
  requireThat(Array.isArray(steps) && steps.length > 0 && steps.length <= 16)
  const ids = new Set<string>()
  let count = 0
  return {
    ...(definition ? { definition } : {}),
    steps: Array.from(steps, (step) => {
      fields(step, [
        'id',
        'serviceId',
        'resourceIds',
        'guestCount',
        'startTime',
        'endTime',
        'durationMinutes',
      ])
      const stepId = id(step.id)
      requireThat(!ids.has(stepId), 'duplicate_step')
      ids.add(stepId)
      const { guestCount = 1, durationMinutes, endTime, resourceIds } = step
      requireThat(Number.isSafeInteger(guestCount) && guestCount > 0)
      requireThat(
        durationMinutes === undefined ||
          (Number.isSafeInteger(durationMinutes) && durationMinutes > 0),
        'invalid_duration',
      )
      requireThat(Array.isArray(resourceIds) && resourceIds.length > 0)
      count += resourceIds.length
      requireThat(count <= 16, 'too_many_resources')
      const selected = Array.from(resourceIds, id).sort()
      requireThat(new Set(selected).size === selected.length, 'duplicate_resource')
      return {
        id: stepId,
        serviceId: id(step.serviceId),
        resourceIds: selected,
        guestCount,
        startTime: instant(step.startTime),
        ...(endTime === undefined ? {} : { endTime: instant(endTime) }),
        ...(durationMinutes === undefined ? {} : { durationMinutes }),
      }
    }),
  }
}

export type Receipt = {
  id: string
  revision: number
  status: 'pending' | 'confirmed' | 'cancelled' | 'held' | 'released'
  expiresAt: number | null
}
export type BookingView = Omit<Receipt, 'status'> & {
  status: 'pending' | 'confirmed' | 'cancelled' | 'expired'
  plan: BookingPlan | null
}
export type MovePreview = Pick<Receipt, 'status' | 'expiresAt'> & { plan: BookingPlan }
interface RequestOptions {
  serviceId: string
  guestCount?: number
  durationMinutes?: number
  excludeReservationId?: string
}
export type Check = RequestOptions & { resourceIds: string[]; startTime: string; endTime?: string }
export type CheckResult =
  | { available: true; startTime: string; endTime: string }
  | { available: false; reason: string }
export type Selection = { anyOf: string[]; allOf?: never } | { allOf: string[]; anyOf?: never }
export type Search = RequestOptions & {
  range: { from: string; to: string }
  notBefore?: string
  projection?: 'days' | 'first' | 'slots' | 'resources' | 'summary'
} & (
    | { resources: Selection; alternatives?: never }
    | { alternatives: Array<{ id: string; resources: string[] }>; resources?: never }
  )
export type StepDependency =
  | { after?: string; minGapMinutes?: number; maxGapMinutes?: number; parallelWith?: never }
  | { parallelWith: string; after?: never; minGapMinutes?: never; maxGapMinutes?: never }
export type PlanRequirement = {
  id: string
  serviceId: string
  resources: Selection
  guestCount?: number
  durationMinutes?: number
} & StepDependency
export type FindPlans = {
  /** 'starts' returns the first feasible plan per start instant, before applying limit. */
  projection?: 'plans' | 'starts'
  steps?: PlanRequirement[]
  range: Search['range']
  notBefore?: string
  constraints?: { maxTotalDurationMinutes?: number }
  limit?: number
  excludeReservationId?: string
}
export type PlanOffer = { plan: BookingPlan; startTime: string; endTime: string }
export type Offer = {
  plan: BookingPlan
  date: string
  startTime: string
  endTime: string
  resources: string[]
  alternativeId?: string
}
export type DaySummary = { date: string; slotCount: number; firstAvailableAt: string | null }
type Row<P> = P extends 'days' ? { date: string } : P extends 'summary' ? DaySummary : Offer
export type SearchResult<T extends Search> = Array<
  'projection' extends keyof T ? Row<T['projection']> : Offer
>
export type Evaluate = { plan: BookingPlan; excludeReservationId?: string }
export type Decision = { available: true } | { available: false; reason: string }
export type Create = {
  key: string
  plan: BookingPlan
  /** Consent to substitute one person at this server-defined step key. */
  autoAssign?: string
}
export type Change = { id: string; revision: number; key: string }
export type Convert = Change & { plan?: BookingPlan }
export type MoveInput = Omit<Change, 'key'> &
  ({ plan: BookingPlan; startTime?: never } | { startTime: string; plan?: never })
export interface Engine {
  availability: {
    findPlans(input: FindPlans): Promise<PlanOffer[]>
    search<T extends Search>(input: T): Promise<SearchResult<T>>
    check(input: Check): Promise<CheckResult>
    evaluate(input: Evaluate): Promise<Decision>
  }
  bookings: {
    get(input: { id: string }): Promise<BookingView>
    create(input: Create): Promise<Receipt>
    confirm(input: Change): Promise<Receipt>
    cancel(input: Change): Promise<Receipt>
    previewReschedule(input: MoveInput): Promise<MovePreview>
    reschedule(input: MoveInput & { key: string }): Promise<Receipt>
  }
  holds: {
    create(input: Create): Promise<Receipt>
    convert(input: Convert): Promise<Receipt>
    release(input: Change): Promise<Receipt>
  }
}

type Routes = {
  [G in keyof Engine]: {
    [M in keyof Engine[G]]: Engine[G][M] extends (input: infer I) => unknown
      ? readonly (keyof I & string)[]
      : never
  }
}
const common = ['serviceId', 'guestCount', 'durationMinutes', 'excludeReservationId'] as const
const change = ['id', 'revision', 'key'] as const
const create = ['key', 'plan', 'autoAssign'] as const
const routes = {
  availability: {
    findPlans: ['steps', 'range', 'notBefore', 'constraints', 'limit', 'excludeReservationId', 'projection'],
    search: [...common, 'range', 'resources', 'alternatives', 'projection', 'notBefore'],
    check: [...common, 'resourceIds', 'startTime', 'endTime'],
    evaluate: ['plan', 'excludeReservationId'],
  },
  bookings: {
    get: ['id'],
    create,
    confirm: change,
    cancel: change,
    previewReschedule: ['id', 'revision', 'plan', 'startTime'],
    reschedule: [...change, 'plan', 'startTime'],
  },
  holds: { create, convert: [...change, 'plan'], release: change },
} as const satisfies Routes

export type Operation = {
  [G in keyof Engine]: `${G}.${keyof Engine[G] & string}`
}[keyof Engine]

export const operations = Object.freeze(
  Object.entries(routes).flatMap(([group, entries]) =>
    Object.entries(entries).map(([name, allowed]) =>
      Object.freeze({
        group,
        name,
        operation: (group + '.' + name) as Operation,
        path: '/reserve/' + group + '/' + name,
        success: name === 'create' ? 201 : 200,
        validate(input: unknown) {
          fields(input, allowed)
        },
      }),
    ),
  ),
)

// Both the local engine and the fetch client expose the same groups and methods.
// The callback chooses how to implement each route, never which routes exist.
export function mapOperations<T>(bind: (route: (typeof operations)[number]) => T) {
  const groups: Record<string, Record<string, T>> = {}
  for (const route of operations) {
    const methods = (groups[route.group] ??= {})
    methods[route.name] = bind(route)
  }
  return groups as { [G in keyof Engine]: { [M in keyof Engine[G]]: T } }
}
