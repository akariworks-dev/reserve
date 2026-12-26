import type {
  DefinitionRef,
  NormalizedPlan,
  PlanRequirement,
  Selection,
  StepDependency,
} from '@akariworks/reserve-contracts'
import type { Claim } from './lifecycle.js'
import type { PlannedLine } from './plan.js'
import type { Options } from './types.js'
import { fields, id, requireThat } from '@akariworks/reserve-contracts'
import { unique } from './rules.js'
import { calendar } from './domain/configurationRules.js'
import { matchesSteps, minutes, requirements, startBounds } from './requirements.js'

const calendarFields = Object.keys(calendar)

type DefinitionStep = {
  key: string
  serviceId: string
  resources: Selection
  assignment?: 'round-robin' | 'least-loaded' | 'best-fit'
} & StepDependency
export type BookingDefinition = DefinitionRef & {
  steps: DefinitionStep[]
  maxTotalDurationMinutes?: number
  requiredCalendars?: { code: string; maxAgeMs: number }[]
}

function compile(input: BookingDefinition) {
  fields(input, ['id', 'version', 'steps', 'maxTotalDurationMinutes', 'requiredCalendars'])
  const { version, steps, requiredCalendars = [], maxTotalDurationMinutes } = input
  const ref = { id: id(input.id), version }
  requireThat(
    Number.isSafeInteger(version) && version > 0 && Array.isArray(steps),
    'invalid_definition',
  )
  const template: PlanRequirement[] = Array.from(steps, (step) => {
    fields(step, [
      'key',
      'serviceId',
      'resources',
      'assignment',
      'after',
      'parallelWith',
      'minGapMinutes',
      'maxGapMinutes',
    ])
    const { key, assignment, ...rest } = step
    if (assignment !== undefined) {
      requireThat(
        (assignment === 'round-robin' ||
          assignment === 'least-loaded' ||
          assignment === 'best-fit') &&
          Array.isArray(step.resources?.anyOf),
        'invalid_assignment',
      )
    }
    return { ...rest, id: key }
  })
  const graph = requirements(template).map((spec, i) => ({
    ...spec,
    assignment: steps[i].assignment,
  }))
  const span =
    maxTotalDurationMinutes === undefined ? Infinity : minutes(maxTotalDurationMinutes, 1)
  requireThat(Array.isArray(requiredCalendars), 'invalid_calendar_requirement')
  const codes = new Set<string>()
  for (const item of requiredCalendars) {
    fields(item, calendarFields)
    const code = item.code
    requireThat(calendar.code(code))
    requireThat(!codes.has(code) && calendar.maxAgeMs(item.maxAgeMs), 'invalid_calendar_requirement')
    codes.add(code)
  }

  // Slot order binds server keys to the client's correlation IDs.
  function accepts(index: number, service: string, resources: string[]) {
    const spec = graph[index]
    return (
      spec?.base.serviceId === service &&
      spec.groups.some(
        (group) =>
          group.resources.length === resources.length &&
          group.resources.every((r, i) => r === resources[i]),
      )
    )
  }
  function fits(
    index: number,
    start: number,
    end: number,
    previous: readonly { start: number; end: number }[],
  ) {
    if (end - (index ? previous[0].start : start) > span) return false
    const { first, last } = startBounds(graph[index], previous)
    return first <= start && start <= last
  }
  function matches(plan: NormalizedPlan, lines: PlannedLine[]): boolean {
    if (plan.steps.length !== graph.length) return false
    const ends = new Map(lines.map((l) => [l.stepId, Date.parse(l.endTime)]))
    const times = plan.steps.map((step) => ({
      start: Date.parse(step.startTime),
      end: ends.get(step.id)!,
    }))
    return matchesSteps({ graph, accepts, fits }, plan, times)
  }
  return { ref, graph: Object.freeze(graph), span, requiredCalendars, accepts, fits, matches }
}

export type CompiledDefinition = ReturnType<typeof compile>
export function definitions(input?: readonly BookingDefinition[]) {
  const offerings = new Map<string, Offering>()
  if (input !== undefined) {
    requireThat(Array.isArray(input) && input.length > 0, 'invalid_definition')
    for (const raw of structuredClone(input)) {
      const definition = compile(raw)
      const { id, version } = definition.ref
      const entry = offerings.get(id) ?? {
        id,
        versions: new Map<number, CompiledDefinition>(),
        current: definition,
      }
      requireThat(!entry.versions.has(version), 'duplicate_definition')
      entry.versions.set(version, definition)
      if (version > entry.current.ref.version) entry.current = definition
      offerings.set(id, entry)
    }
  }
  // Check products currently on sale. Historical versions remain available to existing claims.
  const catalog = Array.from(offerings.values(), ({ current: { ref, graph } }) => ({
    ...ref,
    serviceIds: unique(graph.map((s) => s.base.serviceId)),
    resourceIds: unique(graph.flatMap((s) => s.groups.flatMap((g) => g.resources))),
  }))
  function select(offering?: string) {
    if (!offerings.size && offering === undefined) return
    requireThat(offering !== undefined, 'offering_required', 403)
    const entry = offerings.get(id(offering))
    requireThat(entry, 'unknown_offering', 403)
    return entry
  }
  return { select, catalog }
}

export interface Offering {
  id: string
  versions: Map<number, CompiledDefinition>
  current: CompiledDefinition
}

// Resolve only after receipt replay. Never select a historical version from client input.
export function forPlan(options: Options, old?: Claim, plan?: NormalizedPlan): Options {
  const saved = old?.plan?.definition
  const expected = plan?.definition
  const offering = options.offering
  const definition = saved ? offering?.versions.get(saved.version) : offering?.current
  requireThat(!offering || definition, 'definition_unavailable', 409)
  if (expected)
    requireThat(
      expected.id === definition?.ref.id && expected.version === definition.ref.version,
      'definition_changed',
      409,
    )
  return definition ? { ...options, definition } : options
}

export function bindPlan<T extends NormalizedPlan>(options: Options, plan: T): T {
  return options.definition ? { ...plan, definition: { ...options.definition.ref } } : plan
}
