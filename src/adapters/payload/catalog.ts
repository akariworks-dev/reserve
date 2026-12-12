import type { Payload, PayloadRequest } from 'payload'

import type { Schedule } from '../../utilities/scheduleUtils.js'

import { extractId } from '../../utilities/resolveReservationItems.js'

export type ID = number | string
export type Row = Record<string, unknown>

/** Load within the caller's operation. Never share results across transactions. */
export async function readByIds(payload: Payload, slug: string, ids: ID[], req?: PayloadRequest) {
  const unique = [...new Set(ids.map(String))]
  const rows = new Map<string, Row>()
  if (!unique.length) {
    return rows
  }
  const options = { collection: slug, depth: 0, joins: false as const, req }
  if (unique.length === 1) {
    const doc = await payload.findByID({ ...options, id: ids[0], disableErrors: true })
    if (doc) {
      rows.set(unique[0], doc as Row)
    }
  } else {
    const result = await payload.find({ ...options, limit: 0, where: { id: { in: unique } } })
    for (const doc of result.docs) {
      rows.set(String(doc.id), doc as Row)
    }
  }
  return rows
}

export async function readSchedules(
  payload: Payload,
  slug: string,
  ids: ID[],
  req?: PayloadRequest,
) {
  const groups = new Map<string, Schedule[]>()
  if (!ids.length) {
    return groups
  }
  const { docs } = await payload.find({
    collection: slug,
    depth: 0,
    limit: 0,
    req,
    where: { resource: { in: ids } },
  })
  for (const doc of docs) {
    const id = String(extractId((doc as Row).resource))
    const schedules = groups.get(id) ?? []
    schedules.push(doc as unknown as Schedule)
    groups.set(id, schedules)
  }
  return groups
}
