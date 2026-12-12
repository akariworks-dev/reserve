import type { Payload } from 'payload'

import config from '@payload-config'
import { getPayload, ValidationError } from 'payload'
import { afterAll, beforeAll, expect, test } from 'vitest'

import { resolveReservationItems } from '../src/utilities/resolveReservationItems.js'

let payload: Payload
beforeAll(async () => {
  payload = await getPayload({ config })
})
afterAll(async () => {
  await payload.destroy()
})

const at = (time: string) => '2036-03-10T' + time + ':00.000Z'
const guest = { name: 'Test', phone: '+12025550123' }
type ID = number | string
type Row = Record<string, unknown>

async function fixture() {
  const resource = async (data = {}) =>
    (
      await payload.create({
        collection: 'resources',
        data: { name: 'Room', active: true, quantity: 1, ...data },
      })
    ).id
  const service = async (data = {}) =>
    (
      await payload.create({
        collection: 'services',
        data: {
          name: 'Visit',
          active: true,
          bufferTimeAfter: 0,
          bufferTimeBefore: 0,
          duration: 60,
          ...data,
        },
      })
    ).id
  const primary = await resource()
  const pool = await resource()
  const plain = await service()
  const bundled = await service({ requiredResources: [pool] })
  const book = (data: Row = {}) =>
    payload.create({
      collection: 'reservations',
      data: { guest, resource: primary, service: bundled, startTime: at('10:00'), ...data },
      depth: 0,
    })
  const edit = (id: ID, data: Row) =>
    payload.update({ id, collection: 'reservations', data, depth: 0 })
  const reservePool = (time: string) =>
    book({ resource: pool, service: plain, startTime: at(time) })
  return { book, bundled, edit, plain, pool, primary, reservePool, resource, service }
}

test('a start-only PATCH moves the required pool, releases the old hour and checks the new one', async () => {
  const { book, edit, reservePool } = await fixture()
  const original = await book()
  const moved = await edit(original.id, { startTime: at('13:00') })
  expect(moved).toMatchObject({ endTime: at('14:00'), startTime: at('13:00') })
  expect(resolveReservationItems(moved).map((i) => i.startTime)).toEqual([at('13:00'), at('13:00')])
  await reservePool('10:00')
  await expect(reservePool('13:00')).rejects.toBeInstanceOf(ValidationError)
  await expect(edit(original.id, { startTime: at('10:00') })).rejects.toBeInstanceOf(
    ValidationError,
  )
  await expect(reservePool('13:00')).rejects.toBeInstanceOf(ValidationError)
})

test('removing just the required row cannot release the pool', async () => {
  const { book, edit, primary, reservePool } = await fixture()
  const original = await book()
  await edit(original.id, { items: [{ resource: primary, startTime: at('10:00') }] })
  await expect(reservePool('10:00')).rejects.toBeInstanceOf(ValidationError)
})

test('a partial overlap is not coverage of a flexible service', async () => {
  const { book, pool, reservePool, service } = await fixture()
  const flexible = await service({ durationType: 'flexible', requiredResources: [pool] })
  await reservePool('11:00')
  await expect(
    book({
      endTime: at('12:00'),
      items: [{ endTime: at('11:00'), resource: pool, startTime: at('10:00') }],
      service: flexible,
    }),
  ).rejects.toBeInstanceOf(ValidationError)
})

test('each stage occupies its own pools, even when it inherits the start time', async () => {
  const { book, plain, pool, primary, reservePool, resource, service } = await fixture()
  const second = await resource()
  const third = await resource()
  const longer = await service({ duration: 120, requiredResources: [pool] })
  const saved = await book({
    items: [
      { resource: second, service: longer },
      { resource: third, startTime: at('14:00') },
    ],
    service: plain,
  })
  expect(saved).toMatchObject({ endTime: at('15:00'), startTime: at('10:00') })
  expect(resolveReservationItems(saved)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ endTime: at('12:00'), resource: pool, startTime: at('10:00') }),
      expect.objectContaining({ endTime: at('12:00'), resource: second, startTime: at('10:00') }),
      expect.objectContaining({ endTime: at('11:00'), resource: primary, startTime: at('10:00') }),
    ]),
  )
  await expect(reservePool('11:00')).rejects.toBeInstanceOf(ValidationError)
  await reservePool('12:00')
  await book({ service: plain, startTime: at('11:00') })
})

test('switching services frees the former pool without keeping a stale primary', async () => {
  const { book, edit, plain, reservePool } = await fixture()
  const original = await book()
  const updated = await edit(original.id, { service: plain })
  expect(resolveReservationItems(updated)).toMatchObject([{ service: plain }])
  await reservePool('10:00')
})

test('a guest count change rechecks the entire bundle and retains its row IDs', async () => {
  const { book, edit, resource, service } = await fixture()
  const seats = await resource({ capacityMode: 'per-guest', quantity: 3 })
  const group = await service({ requiredResources: [seats] })
  const saved = await book({ guestCount: 2, service: group })
  const updated = await edit(saved.id, { guestCount: 3 })
  expect(resolveReservationItems(updated).map((i) => i.guestCount)).toEqual([3, 3])
  const ids = (row: Row) => (row.items as Row[]).map((item) => item.id)
  expect(ids(updated)).toEqual(ids(saved))
  await expect(edit(saved.id, { guestCount: 4 })).rejects.toBeInstanceOf(ValidationError)
  await expect(book({ resource: await resource(), service: group })).rejects.toBeInstanceOf(
    ValidationError,
  )
})

test('moving an ambiguous package requires the changed items and preserves earlier stages', async () => {
  const { book, edit, plain, primary, resource } = await fixture()
  const room = await resource()
  const saved = await book({ items: [{ resource: room, startTime: at('08:00') }], service: plain })
  expect(saved).toMatchObject({ endTime: at('11:00'), startTime: at('08:00') })
  await expect(edit(saved.id, { startTime: at('11:00') })).rejects.toMatchObject({
    data: { errors: [{ path: 'items' }] },
  })
  const changed = await edit(saved.id, {
    items: [
      { resource: room, startTime: at('08:00') },
      { resource: primary, startTime: at('13:00') },
    ],
  })
  expect(changed).toMatchObject({ endTime: at('14:00'), startTime: at('08:00') })
  await book({ service: plain })
  await expect(book({ service: plain, startTime: at('13:00') })).rejects.toBeInstanceOf(
    ValidationError,
  )
})

test('a notes edit keeps the old plan and the next move includes newly required pools', async () => {
  const { book, bundled, edit, plain, resource } = await fixture()
  const saved = await book()
  const added = await resource()
  const previous = resolveReservationItems(saved)
  await payload.update({
    id: bundled,
    collection: 'services',
    data: { requiredResources: [previous[1].resource, added] },
  })
  const annotated = await edit(saved.id, { notes: 'No schedule change' })
  expect(resolveReservationItems(annotated)).toEqual(previous)
  const moved = await edit(saved.id, { startTime: at('14:00') })
  expect(resolveReservationItems(moved)).toHaveLength(3)
  await expect(
    book({ resource: added, service: plain, startTime: at('14:00') }),
  ).rejects.toBeInstanceOf(ValidationError)
})
