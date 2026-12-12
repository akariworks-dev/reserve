import type { CollectionBeforeChangeHook } from 'payload'

import { ValidationError } from 'payload'

import type { ID, Row } from '../../adapters/payload/catalog.js'
import type { ServiceRule } from '../../domain/reservationPlan.js'
import type { ResolvedReservationPluginConfig } from '../../types.js'

import { readByIds } from '../../adapters/payload/catalog.js'
import { lockCatalog } from '../../adapters/payload/catalogLock.js'
import { line, serviceRules } from '../../adapters/payload/planInput.js'
import { InvalidPlan, planReservation } from '../../domain/reservationPlan.js'
import {
  mergeReservationData,
  schedulingFieldsChanged,
} from '../../utilities/reservationChanges.js'
import { extractId } from '../../utilities/resolveReservationItems.js'
import { schedulingConfig } from '../../utilities/tenantTimezone.js'
import { isPrivilegedUser } from '../../utilities/userRoles.js'
import { acquireBookingLock } from './acquireBookingLock.js'
import { assertBookingPolicy } from './bookingPolicy.js'

/** Payload can backfill the old array on PATCH. Rebuild only a single
 * synchronized service and its required pools. Do not shift or discard
 * custom stages on a guess, even when they happen to have the same times. */
function canRebuild(rows: Row[], previous: Row, rules: Map<string, ServiceRule>) {
  const parent = line(previous)
  const service = rules.get(String(parent.service))
  if (!service) {
    return false
  }
  const ids = new Set([parent.resource, ...service.requiredResources].map(String))
  return rows.every((row) => {
    const item = line(row, parent)
    return (
      ids.has(String(item.resource)) &&
      String(item.service) === String(parent.service) &&
      item.guestCount === parent.guestCount &&
      Date.parse(item.startTime) === Date.parse(parent.startTime) &&
      Date.parse(item.endTime ?? '') === Date.parse(parent.endTime ?? '')
    )
  })
}

export const prepareReservationPlan =
  (config: ResolvedReservationPluginConfig): CollectionBeforeChangeHook =>
  async (args) => {
    const { context, data, operation, originalDoc, req } = args
    const lock = acquireBookingLock(config)
    const previous = operation === 'update' ? (originalDoc as Row | undefined) : undefined
    if (
      context?.skipReservationHooks ||
      !schedulingFieldsChanged({
        blockingStatuses: config.statusMachine.blockingStatuses,
        data,
        originalDoc: previous,
      })
    ) {
      return lock(args)
    }

    const merged = mergeReservationData(data, previous)
    const service = extractId(merged.service)
    if (service === undefined || !merged.startTime) {
      return lock(args)
    }
    const rows = Array.isArray(merged.items) ? (merged.items as Row[]) : []
    const { items, ...fields } = merged
    const parentChanged =
      previous && schedulingFieldsChanged({ data: fields, originalDoc: previous })
    const rebuild =
      parentChanged &&
      rows.length > 0 &&
      !schedulingFieldsChanged({ data: { items }, originalDoc: previous })
    const ids = [service, ...rows.map((row) => extractId(row.service))]
    if (rebuild) {
      ids.push(extractId(previous.service))
    }
    const services = await readByIds(
      req.payload,
      config.slugs.services,
      ids.filter((id): id is ID => id !== undefined),
      req,
    )
    const rules = serviceRules(services)
    try {
      if (rebuild && !canRebuild(rows, previous, rules)) {
        throw new InvalidPlan(
          'items',
          'Supply the updated items when rescheduling a multi-stage reservation',
        )
      }
      const parent = line(merged)
      const stages = rebuild ? [] : rows.map((row) => line(row, parent))
      if (previous && !parentChanged) {
        // On persisted packages the envelope can start earlier or end later
        // than the primary service. Reuse its explicit interval on edits.
        const primary = stages.find(
          (stage) =>
            String(stage.resource) === String(parent.resource) &&
            String(stage.service) === String(parent.service),
        )
        if (primary) {
          parent.startTime = primary.startTime
          parent.endTime = primary.endTime ?? parent.endTime
        }
      }
      const scoped = await schedulingConfig(config, req, merged)
      const plan = planReservation(parent, stages, rules, scoped)
      data.startTime = plan.startTime
      data.endTime = plan.endTime
      if (rows.length || plan.lines.length > 1) {
        const oldRows = new Map(rows.map((row) => [String(extractId(row.resource)), row]))
        const materialize = plan.lines.length > 1 || (rows.length && !rebuild)
        data.items = materialize
          ? plan.lines.map((item, index) => ({
              ...(rebuild ? oldRows.get(String(item.resource)) : rows[index]),
              ...item,
            }))
          : []
      }
      await lock(args)
      await lockCatalog(req, config.slugs.services, services)
      // Read eligibility and schedules after the parent locks.
      // Confirming or cancelling an existing reservation must stay possible
      // after deactivation. A move, however, must satisfy today's policies.
      if (schedulingFieldsChanged({ data, originalDoc: previous })) {
        await assertBookingPolicy({
          config: scoped,
          guest: operation === 'create' && (merged.customer == null || merged.customer === ''),
          plan,
          publicActor:
            context?.publicBooking === true ||
            (req.user != null && !isPrivilegedUser(req.user, config)),
          req,
          services,
        })
      }
      return data
    } catch (error) {
      if (!(error instanceof InvalidPlan)) {
        throw error
      }
      throw new ValidationError({ errors: [{ message: error.message, path: error.path }] })
    }
  }
