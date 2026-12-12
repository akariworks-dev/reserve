import type { ReservationStage, ResourceID } from '../contracts.js'
import type { DurationType } from './model.js'

import { flexibleWindowProblem } from '../utilities/flexibleWindow.js'
import { computeEndTime } from './time.js'

export type ServiceRule = {
  duration: number
  durationType: DurationType
  requiredResources: ResourceID[]
}

type Policy = {
  durationFor?: (stage: ReservationStage, service: ServiceRule) => number
  maxFlexibleDuration: number
  timezone: string
}
type PlannedItem = Required<ReservationStage>

export type ReservationPlan = {
  endTime: string
  implicitPrimary: boolean
  lines: PlannedItem[]
  startTime: string
}

export class InvalidPlan extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message)
  }
}

function bound(
  input: ReservationStage,
  catalog: ReadonlyMap<string, ServiceRule>,
  policy: Policy,
  path: string,
): PlannedItem {
  const service = catalog.get(String(input.service))
  if (!service) {
    throw new InvalidPlan(path + 'service', 'Service not found')
  }
  const start = new Date(input.startTime)
  if (!Number.isFinite(start.getTime())) {
    throw new InvalidPlan(path + 'startTime', 'Invalid startTime')
  }
  const guestCount = input.guestCount ?? 1
  if (!Number.isSafeInteger(guestCount) || guestCount < 1) {
    throw new InvalidPlan(path + 'guestCount', 'guestCount must be a whole number')
  }
  const { duration, durationType } = service
  if (durationType === 'flexible') {
    if (!input.endTime) {
      throw new InvalidPlan(path + 'endTime', 'endTime is required for flexible duration services')
    }
    const problem = flexibleWindowProblem({
      config: policy,
      end: new Date(input.endTime),
      service,
      start,
    })
    if (problem) {
      throw new InvalidPlan(path + 'endTime', problem)
    }
  }
  const { endTime } = computeEndTime({
    durationType,
    endTime: input.endTime ? new Date(input.endTime) : undefined,
    serviceDuration: policy.durationFor?.(input, service) ?? duration,
    startTime: start,
    timeZone: policy.timezone,
  })
  if (!(start < endTime)) {
    throw new InvalidPlan(path + 'endTime', 'endTime must be after startTime')
  }
  return {
    endTime: endTime.toISOString(),
    guestCount,
    resource: input.resource,
    service: input.service,
    startTime: start.toISOString(),
  }
}

function key(line: PlannedItem) {
  return String(line.resource) + '::' + line.startTime
}

function assertSameClaim(expected: PlannedItem, actual: PlannedItem, index: number) {
  if (
    String(actual.service) !== String(expected.service) ||
    actual.endTime !== expected.endTime ||
    actual.guestCount !== expected.guestCount
  ) {
    throw new InvalidPlan(
      'items.' + String(index),
      'A shared resource must match the service, full interval and guest count of its stage',
    )
  }
}

/**
 * Compute real service windows first. Only the resulting search span belongs
 * on the reservation. It must never extend or truncate a resource allocation.
 * Source lines keep their indices for field errors and Payload array row IDs.
 */
export function planReservation(
  primary: ReservationStage,
  items: readonly ReservationStage[],
  catalog: ReadonlyMap<string, ServiceRule>,
  policy: Policy,
): ReservationPlan {
  const parent = bound(primary, catalog, policy, '')
  const lines: PlannedItem[] = []
  const positions = new Map<string, number>()
  function append(line: PlannedItem) {
    positions.set(key(line), lines.length)
    lines.push(line)
  }
  for (const [i, item] of items.entries()) {
    const path = 'items.' + String(i) + '.'
    const line = bound({ ...item, endTime: item.endTime ?? parent.endTime }, catalog, policy, path)
    if (positions.has(key(line))) {
      throw new InvalidPlan(
        path + 'startTime',
        'Duplicate booking for the same resource and startTime',
      )
    }
    append(line)
  }
  const parentIndex = positions.get(key(parent))
  if (parentIndex === undefined) {
    append(parent)
  } else {
    assertSameClaim(parent, lines[parentIndex], parentIndex)
  }

  let { endTime, startTime } = parent
  // Revalidating a saved stage with N required rows should take O(N).
  const expanded = new Set<string>()
  // Only service stages create requirements. Generated rows are allocations
  // of that stage, so never recursively expand the rows we append.
  for (const line of lines.slice()) {
    if (line.startTime < startTime) {
      startTime = line.startTime
    }
    if (line.endTime > endTime) {
      endTime = line.endTime
    }
    const stage = JSON.stringify([
      String(line.service),
      line.startTime,
      line.endTime,
      line.guestCount,
    ])
    if (expanded.has(stage)) {
      continue
    }
    expanded.add(stage)
    for (const resource of catalog.get(String(line.service))!.requiredResources) {
      const required = { ...line, resource }
      const existing = positions.get(key(required))
      if (existing === undefined) {
        append(required)
      } else {
        assertSameClaim(required, lines[existing], existing)
      }
    }
  }
  return {
    endTime,
    implicitPrimary: items.length > 0 && parentIndex === undefined,
    lines,
    startTime,
  }
}
