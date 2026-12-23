import type { LockingReader } from './capabilities.js'
import { transitionCheck } from './transitions.js'
import { bindPlan } from './definitions.js'
import type { CreationLock, Reader, Options, LockedCatalog } from './types.js'
import type { BookingView, BookingPlan, MoveInput } from '@akariworks/reserve-contracts'
import {
  id,
  instant,
  normalizePlan,
  requireThat,
  ReservationError,
} from '@akariworks/reserve-contracts'
import { effectiveStatus } from './domain/claimStatus.js'
import { nextState, requireTransition, type Action, type Claim } from './lifecycle.js'
import { fingerprint, moveShape, shiftPlan } from './plan.js'
import { unique } from './rules.js'
import { current, decisionTime } from './facts.js'
import { assignmentFor } from './assignment.js'
import { assess, prepare } from './planning.js'

type CommandInput = {
  key?: string
  id?: string
  revision?: number
  startTime?: string
  plan?: BookingPlan
  autoAssign?: string
}
type Change = ReturnType<typeof parseChange>

function parseChange(action: Action, input: CommandInput) {
  const creating = action === 'create' || action === 'hold'
  const claimId = creating ? undefined : id(input.id)
  const revision = creating ? undefined : input.revision
  if (!creating)
    requireThat(revision !== undefined && Number.isSafeInteger(revision) && revision > 0)
  const startTime = input.startTime === undefined ? undefined : instant(input.startTime)
  const plan = input.plan === undefined ? undefined : normalizePlan(input.plan)
  requireThat(!plan || !startTime)
  if (creating) requireThat(plan)
  if (action === 'reschedule') requireThat(plan || startTime)
  const autoAssign = input.autoAssign === undefined ? undefined : id(input.autoAssign)
  if (autoAssign) requireThat(creating && plan?.definition, 'invalid_assignment')
  return { action, claimId, revision, plan, startTime, autoAssign }
}

export function parseCommand(action: Action, input: CommandInput, options: Options) {
  const key = id(input.key)
  const change = parseChange(action, input)
  const { claimId, revision, plan, startTime } = change
  // Receipts belong to the principal. Changing the beneficiary changes the request.
  const identity: unknown[] = [options.actor, action, claimId, revision, plan ?? startTime]
  if (change.autoAssign) identity.push({ autoAssign: change.autoAssign })
  const intent = JSON.stringify(options.offering ? [...identity, options.offering.id] : identity)
  return { ...change, key, intent }
}

export async function getBooking(
  reader: Pick<Reader, 'claim'>,
  options: Options,
  input: { id: string },
): Promise<BookingView> {
  const claim = await current(reader, { claimId: id(input.id) }, options)
  requireThat(
    claim && ['pending', 'confirmed', 'cancelled'].includes(claim.status),
    'not_found',
    404,
  )
  return {
    id: claim.id,
    revision: claim.revision,
    status: effectiveStatus(claim, decisionTime(options)) as BookingView['status'],
    expiresAt: claim.expiresAt,
    plan: claim.plan ?? null,
  }
}

function resolvePlan(command: Change, old?: Claim) {
  if (command.plan) return command.plan
  if (command.action !== 'convert' && !command.startTime) return
  requireThat(old?.plan, 'plan_required', 409)
  return command.startTime ? shiftPlan(old.plan, command.startTime) : old.plan
}

async function loadChange(
  reader: Reader,
  options: Options,
  command: Change,
  catalog?: LockedCatalog,
) {
  const old = await current(reader, command, options)
  const plan = resolvePlan(command, old)
  const prepared = plan && (await prepare(reader, plan, options, old, catalog?.services))
  return {
    command,
    assignment: prepared && assignmentFor(prepared, command.autoAssign),
    old,
    prepared,
    resources: catalog?.resources,
    options: prepared?.options ?? options,
  }
}

type LoadedChange = Awaited<ReturnType<typeof loadChange>>

async function evaluate(
  reader: Reader,
  { command, old, prepared, resources, options, assignment }: LoadedChange,
) {
  const { action } = command
  const result = prepared
    ? await assess(reader, prepared, command.claimId, resources, assignment)
    : undefined
  const now = result?.now ?? decisionTime(options)
  const transition = action === 'hold' || action === 'create' ? undefined : action
  if (transition) {
    requireThat(old)
    requireTransition(old, transition, now, options)
  }

  // Check hold identity before reporting availability, then verify allocated units.
  if (old && action === 'convert' && prepared)
    requireThat(fingerprint(old.lines) === fingerprint(prepared.lines), 'hold_mismatch', 409)
  if (result?.reason) reject(result.reason, result.policy ? 422 : 409, result.policy)
  const lines = result?.lines ?? old?.lines
  requireThat(lines)
  if (old && command.startTime && prepared)
    requireThat(
      moveShape(old.lines, prepared.catalog) === moveShape(lines, prepared.catalog),
      'catalog_changed',
      409,
    )
  if (old && action === 'convert')
    requireThat(fingerprint(old.lines, true) === fingerprint(lines, true), 'hold_mismatch', 409)

  const next = nextState(action, old, lines, now, options)
  if (old && transition) {
    const issue = transitionCheck(options, transition, now, old)?.(next)
    if (issue) reject(issue.reason, 403, issue.policy)
  }
  return { next, now, plan: result?.plan ?? old?.plan }
}

function reject(reason: string, status: number, policy?: string): never {
  const error = new ReservationError(reason, status)
  if (policy) Object.defineProperty(error, 'cause', { value: { policy } })
  throw error
}

export async function proposeMove(reader: Reader, options: Options, input: MoveInput) {
  const command = parseChange('reschedule', input)
  const change = await loadChange(reader, options, command)
  const { prepared } = change
  requireThat(prepared, 'plan_required', 409)
  const { next } = await evaluate(reader, change)
  return { next, plan: bindPlan(prepared.options, prepared.plan) }
}

export async function previewReschedule(reader: Reader, options: Options, input: MoveInput) {
  const { next: { status, expiresAt }, plan } = await proposeMove(reader, options, input)
  return { status, expiresAt, plan }
}

// The first read only determines the lock set. Always re-read the claim. Use
// catalog rows from the locking statements or read them again under the locks.
async function lockChange(tx: LockingReader, options: Options, command: Change, lockCreation?: CreationLock) {
  const { old, prepared, assignment } = await loadChange(tx, options, command)
  const proposed = prepared?.lines ?? []
  const union = [...(old?.lines ?? []), ...proposed]
  const catalog = !old && !assignment && lockCreation
    ? await lockCreation(proposed)
    : await tx.lock(
        unique([...union.map((line) => line.resource), ...(assignment?.ids ?? [])]),
        unique(proposed.map((line) => line.service)),
      )
  const locked = await loadChange(tx, options, command, catalog || undefined)
  if (prepared) {
    requireThat(
      locked.prepared && fingerprint(locked.prepared.lines) === fingerprint(proposed),
      'catalog_changed',
      409,
    )
  }
  return locked
}

export async function applyCommand(tx: LockingReader, options: Options, command: Change, lockCreation?: CreationLock) {
  const change = await lockChange(tx, options, command, lockCreation)
  const { now, plan, next } = await evaluate(tx, change)
  const { old, prepared } = change
  const saved = prepared && plan ? bindPlan(prepared.options, plan) : old?.plan
  const bindings = prepared?.options.definition
    ? prepared.options.definition.graph.map(({ base }, i) => ({
        key: base.id,
        stepId: prepared.plan.steps[i].id,
      }))
    : old?.bindings
  const claim: Claim = {
    ...next,
    id: command.claimId ?? options.newId(),
    revision: (command.revision ?? 0) + 1,
    actor: options.actor,
    ...(saved ? { plan: saved } : {}),
    ...(bindings ? { bindings } : {}),
  }
  return { claim, now }
}
