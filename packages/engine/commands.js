import { entries, fields, id, instant, normalizeIntent, requireThat, shiftIntent } from './dist/input.js'
import { nextState, requireTransition } from './dist/lifecycle.js'
import { fingerprint, moveShape, planIntent } from './dist/plan.js'
import { snapshot, unique, validateService } from './rules.js'

function parse(action, input, preview) {
  const creating = action === 'create' || action === 'hold'
  const planned = creating || action === 'reschedule' || action === 'convert'
  fields(input, [...(preview ? [] : ['key']), ...(creating ? [] : ['id', 'revision']),
    ...(planned ? ['stages', 'steps'] : []), ...(action === 'reschedule' ? ['startTime'] : [])])
  const key = preview ? undefined : id(input.key)
  const claimId = creating ? undefined : id(input.id)
  const revision = creating ? undefined : input.revision
  if (!creating) requireThat(Number.isSafeInteger(revision) && revision > 0)

  const explicit = input.steps !== undefined || input.stages !== undefined
  const startTime = input.startTime === undefined ? undefined : instant(input.startTime)
  requireThat(!explicit || !startTime)
  requireThat(!planned || explicit || startTime || action === 'convert')
  const plan = explicit ? normalizeIntent(input) : undefined
  // The key describes the client's request, independent of later catalog/claim changes.
  const body = plan?.version === 1 ? plan.stages : plan ?? (startTime && { startTime })
  const intent = JSON.stringify([action, claimId, revision, body])
  return { action, claimId, revision, key, plan, startTime, intent }
}

async function replay(tx, actor, command) {
  const row = await tx.command(actor, command.key)
  if (!row) return
  requireThat(row.intent === command.intent, 'key_reused', 409)
  return row.receipt
}

async function current(reader, command, actor) {
  if (!command.claimId) return
  const claim = await reader.claim(command.claimId)
  requireThat(claim && claim.actor === actor, 'not_found', 404)
  requireThat(claim.revision === command.revision, 'stale_revision', 409)
  return claim
}

function resolveIntent(command, old) {
  if (command.plan) return command.plan
  if (command.action !== 'convert' && !command.startTime) return
  // Historical claims only have occupied lines. Never infer the customer's choices from those.
  requireThat(old.intent, 'plan_required', 409)
  return command.startTime ? shiftIntent(old.intent, command.startTime) : old.intent
}

async function prepare(reader, intent, options) {
  const ids = unique(entries(intent).map(row => row.service))
  const catalog = await reader.services(ids)
  ids.forEach(key => validateService(catalog.get(key)))
  return { catalog, lines: planIntent(intent, catalog, options) }
}

async function evaluate(reader, command, options, old, intent, prepared, now) {
  const { action } = command
  if (old) requireTransition(old, action, now, options)
  let lines = old?.lines
  if (intent) {
    const { catalog, lines: proposed } = prepared
    if (action === 'convert') {
      requireThat(fingerprint(old.lines) === fingerprint(proposed), 'hold_mismatch', 409)
    }
    const ids = unique(proposed.map(line => line.resource))
    const resources = await reader.resources(ids)
    const start = Math.min(...proposed.map(line => line.blockedStart))
    const end = Math.max(...proposed.map(line => line.blockedEnd))
    requireThat(end - start <= 93 * 86400000, 'plan_too_long')
    const data = await snapshot(reader, resources, start, end, now, options, command.claimId)
    const error = data.evaluate(proposed, catalog)
    requireThat(!error, error, error === 'policy_denied' ? 422 : 409)
    lines = proposed.map(data.allocate)
    if (command.startTime) {
      requireThat(moveShape(old.lines, catalog) === moveShape(lines, catalog), 'catalog_changed', 409)
    }
    if (action === 'convert') {
      requireThat(fingerprint(old.lines, true) === fingerprint(lines, true), 'hold_mismatch', 409)
    }
  }

  // An external calendar read can cross an expiry or notice boundary.
  const decidedAt = options.clock()
  if (old && decidedAt !== now) requireTransition(old, action, decidedAt, options)
  const next = nextState(action, old, lines, decidedAt, options)
  if (old) {
    for (const policy of options.transitionPolicies) {
      const decision = policy({
        action, nowMs: decidedAt, claim: structuredClone(old), proposed: structuredClone(next),
      })
      if (decision instanceof Promise) void decision.catch(() => {})
      requireThat(decision === true, 'transition_denied', 403)
    }
  }
  return next
}

export async function previewReschedule(reader, options, input) {
  const command = parse('reschedule', input, true)
  const old = await current(reader, command, options.actor)
  const intent = resolveIntent(command, old)
  const prepared = await prepare(reader, intent, options)
  return evaluate(reader, command, options, old, intent, prepared, options.clock())
}

export async function execute(store, options, action, input) {
  const { actor, clock } = options
  const command = parse(action, input, false)
  const { key, claimId, revision } = command
  return store.transaction(async tx => {
    await tx.lockCommand?.(actor, key)
    const prior = await replay(tx, actor, command)
    if (prior) return prior
    const before = await current(tx, command, actor)
    const intent = resolveIntent(command, before)
    const proposed = intent && await prepare(tx, intent, options)
    const union = [...(before?.lines ?? []), ...(proposed?.lines ?? [])]
    const ids = unique(union.map(line => line.resource))
    const services = unique((proposed?.lines ?? []).map(line => line.service))
    await tx.lock(ids, services)
    const repeated = await replay(tx, actor, command)
    if (repeated) return repeated
    const old = await current(tx, command, actor)
    const now = clock()
    const actual = intent && await prepare(tx, intent, options)
    if (actual) {
      requireThat(fingerprint(actual.lines) === fingerprint(proposed.lines), 'catalog_changed', 409)
    }
    const { status, expiresAt, lines } = await evaluate(tx, command, options, old, intent, actual, now)
    const receipt = { id: claimId ?? options.newId(), revision: (revision ?? 0) + 1, status, expiresAt }
    const saved = intent ?? old?.intent
    await tx.save({ ...receipt, actor, lines, ...(saved ? { intent: saved } : {}) })
    await tx.record(actor, key, { intent: command.intent, receipt })
    await tx.enqueue({ ...receipt, eventId: options.newId(), action, occurredAt: now })
    return receipt
  })
}
