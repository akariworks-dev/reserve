import { unitsFor } from './dist/domain/capacity.js'
import { fields, id, normalize, plan, requireThat, snapshot, unique, validateService } from './rules.js'

const transitions = {
  confirm: ['pending', 'confirmed'],
  cancel: ['pending', 'confirmed', 'cancelled'],
  release: ['held', 'released'],
  reschedule: ['pending', 'confirmed'],
  convert: ['held', 'pending'],
}

// JSON stores can reorder object keys. Compare canonical tuples, including buffers.
function fingerprint(lines) {
  return JSON.stringify(lines.map(l => [l.service, l.resource, l.guestCount, l.startTime,
    l.endTime, l.blockedStart, l.blockedEnd]))
}

function replay(command, intent) {
  if (!command) return
  requireThat(command.intent === intent, 'key_reused', 409)
  return command.receipt
}

async function current(tx, claimId, actor, revision, action) {
  if (!claimId) return
  const claim = await tx.claim(claimId)
  requireThat(claim && claim.actor === actor, 'not_found', 404)
  requireThat(claim.revision === revision, 'stale_revision', 409)
  const allowed = transitions[action]
  requireThat((action === 'reschedule' ? allowed : allowed.slice(0, -1)).includes(claim.status),
    'invalid_transition', 409)
  return claim
}

async function prepare(tx, stages, options) {
  if (!stages) return []
  const ids = unique(stages.map(s => s.service))
  const services = await tx.services(ids)
  ids.forEach(key => validateService(services.get(key)))
  return plan(stages, services, options)
}

export async function execute(store, options, action, input) {
  const { actor, clock } = options
  const key = id(input?.key)
  const creating = action === 'create' || action === 'hold'
  const withStages = creating || action === 'reschedule' || action === 'convert'
  fields(input, ['key', ...(creating ? [] : ['id', 'revision']), ...(withStages ? ['stages'] : [])])
  const claimId = creating ? undefined : id(input.id)
  const revision = creating ? undefined : input.revision
  if (!creating) requireThat(Number.isSafeInteger(revision) && revision > 0)
  const stages = withStages ? normalize(input.stages) : undefined
  const intent = JSON.stringify([action, claimId, revision, stages])
  return store.transaction(async tx => {
    await tx.lockCommand?.(actor, key)
    const prior = replay(await tx.command(actor, key), intent)
    if (prior) return prior
    const before = await current(tx, claimId, actor, revision, action)
    const proposed = await prepare(tx, stages, options)
    const union = [...(before?.lines ?? []), ...proposed]
    const ids = unique(union.map(line => line.resource))
    const services = unique(proposed.map(line => line.service))
    await tx.lock(ids, services)
    const repeated = replay(await tx.command(actor, key), intent)
    if (repeated) return repeated
    const old = await current(tx, claimId, actor, revision, action)
    const now = clock()
    // Decide against the locked revision. Host policies can veto a change,
    // but cannot grant ownership, revive a hold or mutate the saved plan.
    if (old) {
      for (const policy of options.transitionPolicies) {
        const decision = policy({ action, nowMs: now, claim: structuredClone(old) })
        if (decision instanceof Promise) void decision.catch(() => {})
        requireThat(decision === true, 'transition_denied', 403)
      }
    }
    if (action === 'confirm' || (action === 'reschedule' && !options.allowExpiredReschedule)) {
      requireThat(old.expiresAt === null || old.expiresAt > now, 'pending_expired', 409)
    }
    if (action === 'cancel' && options.cancellationNoticeMinutes > 0) {
      requireThat(old.lines.every(line => Date.parse(line.startTime) - now >=
        options.cancellationNoticeMinutes * 60000), 'notice_required', 409)
    }
    if (action === 'convert') {
      requireThat(old.expiresAt > now && fingerprint(old.lines) === fingerprint(proposed), 'hold_mismatch', 409)
    }
    let lines = old?.lines
    if (stages) {
      // Re-plan under the catalog locks. A changed resource set needs a fresh attempt.
      const catalog = await tx.services(services)
      services.forEach(k => validateService(catalog.get(k)))
      const actual = plan(stages, catalog, options)
      requireThat(fingerprint(actual) === fingerprint(proposed), 'catalog_changed', 409)
      const resources = await tx.resources(ids)
      const start = Math.min(...actual.map(line => line.blockedStart))
      const end = Math.max(...actual.map(line => line.blockedEnd))
      requireThat(end - start <= 93 * 86400000, 'plan_too_long')
      const data = await snapshot(tx, resources, start, end, now, options, claimId)
      const error = data.evaluate(actual, catalog)
      requireThat(!error, error, error === 'policy_denied' ? 422 : 409)
      lines = actual.map(line => ({
        ...line, units: unitsFor(resources.get(line.resource).capacityMode, line.guestCount),
      }))
      if (action === 'convert') {
        requireThat(old.expiresAt > clock() && lines.every((l, i) => old.lines[i].units === l.units),
          'hold_mismatch', 409)
      }
    }
    const status = action === 'hold' ? 'held' : action === 'create' ? 'pending' :
      action === 'reschedule' ? (options.rescheduleStatus === 'pending' ? 'pending' : old.status)
        : transitions[action].at(-1)
    // Persist the occupancy cutoff on both the claim and its indexed allocations.
    const expiresAt = status === 'held' ? clock() + options.holdMs :
      status === 'pending' && options.pendingUntil === 'start'
        ? Math.min(...lines.map(line => Date.parse(line.startTime))) : null
    if (status === 'pending' && expiresAt !== null) {
      requireThat(expiresAt > clock(), 'pending_expired', 409)
    }
    const receipt = {
      id: claimId ?? options.newId(), revision: (revision ?? 0) + 1, status,
      expiresAt,
    }
    await tx.save({ ...receipt, actor, lines })
    await tx.record(actor, key, { intent, receipt })
    await tx.enqueue({ ...receipt, eventId: options.newId(), action, occurredAt: now })
    return receipt
  })
}
