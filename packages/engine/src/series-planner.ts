import { requireThat, type NormalizedPlan } from '@akariworks/reserve-contracts'
import type { BookingStorage, Busy, LockedCatalog, Options, OwnerActivity, Reader } from './types.js'
import { rankCandidates } from './assignment.js'
import { loadChange, type LoadedChange } from './change.js'
import { loadSnapshot } from './facts.js'
import { nextState, type ProposedState } from './lifecycle.js'
import { lockChange } from './locking.js'
import { assess, selectedResources } from './planning.js'
import { ownerActivity } from './quota.js'
import { unique } from './rules.js'

type Visit = { available: false; reason: string } |
  { available: true; plan: NormalizedPlan; state: ProposedState }
type Team = { reader: Reader; index: number; candidates: string[] }

export interface SeriesPlanner {
  readonly actor: string
  readonly clock: () => number
  readonly pendingUntil: 'start' | 'end'
  propose(reader: Reader, plan: NormalizedPlan, autoAssign?: string): Promise<Visit>
  rankTeam(storage: Reader | BookingStorage, plan: NormalizedPlan, autoAssign: string, lock: boolean): Promise<Team>
}

export function creationState(lines: ProposedState['lines'], now: number, options: Options): ProposedState {
  return nextState('create', undefined, lines, now, options)
}

export function createSeriesPlanner(options: Options): SeriesPlanner {
  const { actor, clock, pendingUntil } = options
  return {
    actor, clock, pendingUntil,
    async propose(reader, plan, autoAssign) {
      const { prepared, assignment } = await loadChange(reader, options, { action: 'create', plan, autoAssign })
      requireThat(prepared, 'plan_required', 409)
      const result = await assess(reader, prepared, undefined, undefined, assignment)
      if (result.reason) return { available: false, reason: result.reason }
      const state = creationState(result.lines, result.now, prepared.options)
      return { available: true, plan: result.plan, state }
    },
    async rankTeam(storage, plan, autoAssign, lock) {
      const command = { action: 'create', plan, autoAssign } as const
      const { prepared, assignment, resources } = await selectTeam(storage, options, command, lock)
      const reader = teamReader(storage, prepared.catalog, resources)
      const facts = await loadSnapshot(reader, resources, prepared.from, prepared.to, prepared.options,
        undefined, { loadWindow: assignment })
      return { reader, index: assignment.index, candidates: rankCandidates(assignment, facts, resources) }
    },
  }
}

// The lock set and the post-wait fingerprint must match a single creation.
// Resolve fallback catalog reads before the writer callback closes.
async function selectTeam(storage: Reader | BookingStorage, options: Options,
  command: { action: 'create'; plan: NormalizedPlan; autoAssign: string }, lock: boolean) {
  async function load(reader: Reader, { prepared, assignment, resources: locked }: LoadedChange) {
    requireThat(prepared && assignment, 'invalid_assignment')
    const ids = unique([...assignment.ids, ...prepared.lines.map(line => line.resource)])
    const resources = locked ? selectedResources(locked, ids) : await reader.resources(ids)
    if (!locked) requireThat(ids.every(id => resources.has(id)),
      lock ? 'catalog_changed' : 'unknown_resource_or_service', lock ? 409 : 404)
    return { prepared, assignment, resources }
  }
  if (!lock) return load(storage, await loadChange(storage, options, command))
  requireThat('transaction' in storage && storage.joined === true, 'joined_storage_required', 503)
  return storage.transaction(async tx => {
    await tx.lockKey('owner', options.actor)
    return load(tx, await lockChange(tx, options, command))
  })
}

// Reuse only underlying reads within one team search. Recurrence adds the
// candidate's own proposed visits separately, after each successful decision.
function teamReader(storage: Reader, catalog: LockedCatalog['services'], resources: LockedCatalog['resources']): Reader {
  const team = [...resources.keys()]
  // A reader may omit rows already expired at readAt. Earlier decisions
  // therefore need a fresh read even for the same owner or time range.
  const windows = new Map<string, { readAt: number; rows: Busy[] }>()
  let activity: { actor: string; readAt: number; rows: OwnerActivity[] } | undefined
  return {
    claim: id => storage.claim(id),
    services: async () => catalog,
    resources: async ids => selectedResources(resources, ids),
    ownerClaims: (actor, now) => storage.ownerClaims(actor, now),
    async ownerActivity(actor, now) {
      if (!activity || activity.actor !== actor || now < activity.readAt) {
        activity = { actor, readAt: now, rows: await ownerActivity(storage, actor, now) }
      }
      return activity.rows
    },
    async busy(ids, from, to, now, exclude) {
      if (exclude !== undefined) return storage.busy(ids, from, to, now, exclude)
      const key = from + ':' + to
      let cached = windows.get(key)
      if (!cached || now < cached.readAt) {
        cached = { readAt: now, rows: await storage.busy(team, from, to, now) }
        windows.set(key, cached)
      }
      return cached.rows.filter(row => ids.includes(row.resource))
    },
  }
}
