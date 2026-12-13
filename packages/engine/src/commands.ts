import type { OperationDetails } from './observability.js'
import { scheduleDeliveries } from './outbox.js'
import { forPlan, bindPlan } from './definitions.js'
import type { Reader, Storage, Options } from './types.js'
import type { BookingView, BookingPlan, MoveInput, NormalizedPlan } from '@reserve/contracts'
import type { Claim, Transition } from './lifecycle.js'
import { id, instant, normalizePlan, requireThat, shiftPlan, ReservationError } from './input.js'
import { effectiveStatus, nextState, requireTransition } from './lifecycle.js'
import { fingerprint, moveShape } from './plan.js'
import { unique } from './rules.js'
import { current, decisionTime } from './facts.js'
import { assess, prepare } from './planning.js'

export type Action = Transition | 'create' | 'hold'
export type CommandInput = {
  key?: string
  id?: string
  revision?: number
  startTime?: string
  plan?: BookingPlan
}
type Command = ReturnType<typeof parse>

function parse(action: Action, input: CommandInput, options: Options, preview = false) {
  const creating = action === 'create' || action === 'hold'
  const key = preview ? undefined : id(input.key)
  const claimId = creating ? undefined : id(input.id)
  const revision = creating ? undefined : input.revision
  if (!creating)
    requireThat(revision !== undefined && Number.isSafeInteger(revision) && revision > 0)
  const startTime = input.startTime === undefined ? undefined : instant(input.startTime)
  const plan = input.plan === undefined ? undefined : normalizePlan(input.plan)
  requireThat(!plan || !startTime)
  if (creating) requireThat(plan)
  if (action === 'reschedule') requireThat(plan || startTime)
  // Receipts belong to the principal. Changing the beneficiary changes the request.
  const identity = [options.actor, action, claimId, revision, plan ?? startTime]
  const intent = JSON.stringify(options.offering ? [...identity, options.offering.id] : identity)
  return { action, claimId, revision, key, plan, startTime, intent }
}

export async function getBooking(
  reader: Reader,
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

function resolvePlan(command: Command, old?: Claim) {
  if (command.plan) return command.plan
  if (command.action !== 'convert' && !command.startTime) return
  requireThat(old?.plan, 'plan_required', 409)
  return command.startTime ? shiftPlan(old.plan, command.startTime) : old.plan
}

async function evaluate(
  reader: Reader,
  command: Command,
  options: Options,
  old: Claim | undefined,
  plan?: NormalizedPlan,
  prepared?: Awaited<ReturnType<typeof prepare>>,
) {
  const { action } = command
  let lines = old?.lines
  let now
  if (plan && prepared) {
    const result = await assess(reader, options, plan, prepared, command.claimId)
    now = result.now
    if (old) {
      requireThat(action !== 'hold' && action !== 'create')
      requireTransition(old, action, now, options)
    }
    if (old && action === 'convert') {
      requireThat(fingerprint(old.lines) === fingerprint(prepared.lines), 'hold_mismatch', 409)
    }
    if (result.reason) {
      const error = new ReservationError(result.reason, result.policy ? 422 : 409)
      if (result.policy) Object.defineProperty(error, 'cause', { value: { policy: result.policy } })
      throw error
    }
    lines = result.lines
    if (old && command.startTime) {
      requireThat(
        moveShape(old.lines, prepared.catalog) === moveShape(lines, prepared.catalog),
        'catalog_changed',
        409,
      )
    }
    if (old && action === 'convert') {
      requireThat(fingerprint(old.lines, true) === fingerprint(lines, true), 'hold_mismatch', 409)
    }
  } else {
    now = decisionTime(options)
    requireThat(old && action !== 'hold' && action !== 'create')
    requireTransition(old, action, now, options)
  }
  requireThat(lines)
  const next = nextState(action, old, lines, now, options)
  if (old && action !== 'hold' && action !== 'create') {
    for (const policy of options.transitionPolicies) {
      const decision: unknown = policy({
        action,
        nowMs: now,
        claim: structuredClone(old),
        proposed: structuredClone(next),
      })
      if (decision instanceof Promise) void decision.catch(() => {})
      requireThat(decision === true, 'transition_denied', 403)
    }
  }
  return { ...next, now }
}

export async function previewReschedule(reader: Reader, options: Options, input: MoveInput) {
  const command = parse('reschedule', input, options, true)
  const old = await current(reader, command, options)
  const plan = resolvePlan(command, old)!
  options = forPlan(options, old, plan)
  const prepared = await prepare(reader, plan, options)
  const { status, expiresAt } = await evaluate(reader, command, options, old, plan, prepared)
  return { status, expiresAt, plan: bindPlan(options, plan) }
}

export async function execute(
  store: Storage,
  options: Options,
  action: Action,
  input: CommandInput,
  details?: OperationDetails,
) {
  const { actor, principal } = options
  const command = parse(action, input, options)
  const { key, claimId, revision, intent } = command
  requireThat(key)
  return store.transaction(async (tx) => {
    await tx.lockCommand(principal, key)
    const prior = await tx.command(principal, key)
    if (prior) {
      requireThat(prior.intent === intent, 'key_reused', 409)
      if (details) details.replayed = true
      return prior.receipt
    }
    if (options.maxActivePerOwner) await tx.lockKey('owner', actor)
    const before = await current(tx, command, options)
    const plan = resolvePlan(command, before)
    const scoped = plan ? forPlan(options, before, plan) : options
    const proposed = plan && (await prepare(tx, plan, scoped))
    const union = [...(before?.lines ?? []), ...(proposed?.lines ?? [])]
    const ids = unique(union.map((line) => line.resource))
    const services = unique((proposed?.lines ?? []).map((line) => line.service))
    await tx.lock(ids, services)
    const old = await current(tx, command, options)
    const actual = plan && (await prepare(tx, plan, scoped))
    if (actual) {
      requireThat(
        fingerprint(actual.lines) === fingerprint(proposed!.lines),
        'catalog_changed',
        409,
      )
    }
    const { status, expiresAt, lines, now } = await evaluate(tx, command, scoped, old, plan, actual)
    const receipt = {
      id: claimId ?? options.newId(),
      revision: (revision ?? 0) + 1,
      status,
      expiresAt,
    }
    const saved = plan ? bindPlan(scoped, plan) : old?.plan
    const bindings =
      plan && scoped.definition
        ? scoped.definition.template.map(({ id: key }, i) => ({ key, stepId: plan.steps[i].id }))
        : old?.bindings
    await tx.save({
      ...receipt,
      actor,
      lines,
      ...(saved ? { plan: saved } : {}),
      ...(bindings ? { bindings } : {}),
    })
    await tx.record(principal, key, { intent, receipt })
    const event = { ...receipt, principal, eventId: id(options.newId()), action, occurredAt: now }
    await tx.enqueue(event)
    if (options.outbox) await scheduleDeliveries(tx, options.outbox, event)
    return receipt
  })
}
