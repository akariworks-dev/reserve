import type { ImportWriter } from './capabilities.js'
import type { HistoricalClaim, Resource, Storage, Reader } from './types.js'
import { earliestStart } from './domain/time.js'
import { activeVisit, exceedsOwnerLimit, ownerActivity } from './quota.js'
import { activeOccupancy, occupiesCapacity } from './domain/claimStatus.js'
import { assertClaimState, type Claim } from './domain/claim.js'
import { capacityProfile, exceedsCapacity, type Occupancy } from './domain/capacity.js'
import { fields, id, instant, requireThat } from '@akariworks/reserve-contracts'
import { unique } from './rules.js'

function positive(n: number) {
  requireThat(Number.isSafeInteger(n) && n > 0, 'invalid_import')
  return n
}

// Preserve actual, already-expanded allocations, not today's catalog duration,
// buffers or mandatory resources. Reject incomplete records instead of guessing.
function allocation(line: HistoricalClaim['lines'][number]) {
  fields(line, [
    'stepId',
    'resource',
    'service',
    'guestCount',
    'units',
    'startTime',
    'endTime',
    'blockedStart',
    'blockedEnd',
  ])
  const startTime = instant(line.startTime)
  const endTime = instant(line.endTime)
  const { blockedStart, blockedEnd } = line
  requireThat(
    Number.isSafeInteger(blockedStart) &&
      Number.isSafeInteger(blockedEnd) &&
      Number.isFinite(new Date(blockedStart).getTime()) &&
      Number.isFinite(new Date(blockedEnd).getTime()) &&
      blockedStart <= Date.parse(startTime) &&
      Date.parse(startTime) < Date.parse(endTime) &&
      Date.parse(endTime) <= blockedEnd,
    'invalid_import_window',
  )
  return {
    ...(line.stepId === undefined ? {} : { stepId: id(line.stepId) }),
    service: id(line.service),
    resource: id(line.resource),
    guestCount: positive(line.guestCount),
    units: positive(line.units),
    startTime,
    endTime,
    blockedStart,
    blockedEnd,
  }
}

function normalizeClaim(input: HistoricalClaim, pendingUntil: string): Claim {
  fields(input, ['id', 'actor', 'status', 'lines'])
  requireThat(
    ['pending', 'confirmed', 'cancelled'].includes(input.status) &&
      Array.isArray(input.lines) &&
      input.lines.length > 0 &&
      input.lines.length <= 528,
    'invalid_import',
  )
  const lines = Array.from(input.lines, allocation)
  requireThat(
    lines.every((l) => (l.stepId === undefined) === (lines[0].stepId === undefined)) &&
      new Set(lines.map((l) => JSON.stringify([l.resource, l.stepId ?? l.startTime]))).size ===
        lines.length,
    'duplicate_allocation',
  )
  const expiresAt =
    input.status === 'pending' && pendingUntil === 'start'
      ? earliestStart(lines)
      : null
  const state = { status: input.status, expiresAt }
  assertClaimState(state)
  return {
    id: id(input.id),
    actor: id(input.actor),
    ...state,
    revision: 1,
    lines,
  }
}

function sameClaim(old: Claim, next: Claim) {
  return (
    old.revision === 1 &&
    old.actor === next.actor &&
    old.status === next.status &&
    old.expiresAt === next.expiresAt &&
    old.lines.length === next.lines.length &&
    old.lines.every(
      (line, i) =>
        line.stepId === next.lines[i].stepId &&
        Object.entries(next.lines[i]).every(([k, v]) => line[k as keyof typeof line] === v),
    )
  )
}

async function checkCapacity(
  reader: Pick<Reader, 'busy'>,
  resources: Map<string, Resource>,
  additions: Claim[],
  now: number,
) {
  const groups = new Map<string, { incoming: Occupancy[]; stored: Occupancy[] }>()
  let end = now
  for (const claim of additions) {
    if (!occupiesCapacity(claim, now)) continue
    for (const { resource, blockedStart, blockedEnd, units } of claim.lines) {
      if (blockedEnd <= now) continue
      end = Math.max(end, blockedEnd)
      const group = groups.get(resource) ?? { incoming: [], stored: [] }
      group.incoming.push({ blockedStart: Math.max(now, blockedStart), blockedEnd, units })
      groups.set(resource, group)
    }
  }
  if (!groups.size) return
  for (const row of await reader.busy([...groups.keys()], now, end, now)) {
    if (!activeOccupancy(row, now)) continue
    const group = groups.get(row.resource)
    requireThat(group, 'invalid_occupancy', 503)
    group.stored.push(row)
  }
  for (const [key, { incoming, stored }] of groups) {
    const capacity = resources.get(key)!.quantity
    requireThat(!exceedsCapacity(incoming, capacity, capacityProfile(stored)), 'import_conflict', 409)
  }
}

// Trusted server-only migration. A dry run performs no writes, including lock
// updates. A real import always repeats the checks under the normal locks.
export async function importClaims(
  storage: Storage,
  input: {
    claims: HistoricalClaim[]
    pendingUntil: 'start' | 'end'
    maxActivePerOwner?: number
    dryRun?: boolean
    clock?: () => number
  },
) {
  fields(input, ['claims', 'pendingUntil', 'dryRun', 'clock', 'maxActivePerOwner'])
  const limit = input.maxActivePerOwner
  requireThat(
    limit === undefined || (Number.isSafeInteger(limit) && limit > 0),
    'invalid_owner_limit',
  )
  const { claims, pendingUntil, dryRun = true, clock = Date.now } = input
  requireThat(
    Array.isArray(claims) &&
      claims.length <= 500 &&
      typeof dryRun === 'boolean' &&
      ['start', 'end'].includes(pendingUntil),
    'invalid_import',
  )
  const batch = Array.from(claims, (row) => normalizeClaim(row, pendingUntil))
  requireThat(new Set(batch.map((row) => row.id)).size === batch.length, 'duplicate_claim')
  return storage.transaction(async (tx: ImportWriter) => {
    const additions: Claim[] = []
    const lines = batch.flatMap((row) => row.lines)
    const resources = unique(lines.map((line) => line.resource))
    const services = unique(lines.map((line) => line.service))
    if (batch.length) {
      const owners = unique(batch.map((c) => c.actor))
      if (!dryRun && limit) for (const owner of owners) await tx.lockKey('owner', owner)
      const locked = dryRun ? undefined : await tx.lock(resources, services)
      const catalog = locked?.resources ?? (await tx.resources(resources))
      const offerings = locked?.services ?? (await tx.services(services))
      requireThat(
        resources.every((k) => catalog.has(k)) && services.every((k) => offerings.has(k)),
        'unknown_resource_or_service',
        404,
      )
      for (const row of batch) {
        const old = await tx.claim(row.id)
        if (!old) additions.push(row)
        else requireThat(sameClaim(old, row), 'import_mismatch', 409)
      }
      const now = clock()
      requireThat(Number.isSafeInteger(now), 'invalid_clock')
      if (limit) {
        const counts = new Map<string, number>()
        for (const claim of additions) {
          if (activeVisit(claim, now)) counts.set(claim.actor, (counts.get(claim.actor) ?? 0) + 1)
        }
        // Keep the original sorted lock and read order, including on partial replay.
        for (const owner of owners) {
          const incoming = counts.get(owner)
          if (!incoming) continue
          const claims = await ownerActivity(tx, owner, now)
          requireThat(!exceedsOwnerLimit(claims, { now, limit, incoming }), 'owner_limit', 409)
        }
      }
      await checkCapacity(tx, catalog, additions, now)
      if (!dryRun) {
        for (const row of additions) await tx.save(row)
      }
    }
    return {
      dryRun,
      planned: additions.length,
      inserted: dryRun ? 0 : additions.length,
      unchanged: batch.length - additions.length,
    }
  })
}
