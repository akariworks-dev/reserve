import { id, requireThat, type BookingView, type MoveInput } from '@akariworks/reserve-contracts'
import type { LockingReader } from './capabilities.js'
import type { CreationLock, LockedCatalog, Reader, Options } from './types.js'
import type { Claim } from './lifecycle.js'
import { parseChange, type Change } from './parseCommand.js'
import { evaluateChange, loadChange } from './change.js'
import { lockChange } from './locking.js'
import { bindPlan } from './definitions.js'
import { effectiveStatus } from './domain/claimStatus.js'
import { current, decisionTime } from './facts.js'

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

export async function proposeMove(reader: Reader, options: Options, input: MoveInput) {
  const command = parseChange('reschedule', input)
  const change = await loadChange(reader, options, command)
  const { prepared } = change
  requireThat(prepared, 'plan_required', 409)
  const { next } = await evaluateChange(reader, change)
  return { next, plan: bindPlan(prepared.options, prepared.plan) }
}

export async function previewReschedule(reader: Reader, options: Options, input: MoveInput) {
  const { next: { status, expiresAt }, plan } = await proposeMove(reader, options, input)
  return { status, expiresAt, plan }
}

export async function applyCommand(tx: LockingReader, options: Options, command: Change,
  lockCreation?: CreationLock, initialServices?: LockedCatalog['services']) {
  const change = await lockChange(tx, options, command, lockCreation, initialServices)
  const { now, plan, next } = await evaluateChange(tx, change)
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
