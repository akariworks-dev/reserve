import type { Payload, PayloadRequest } from 'payload'

import config from '@payload-config'
import { getPayload } from 'payload'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'

import type { BookingScope } from '../src/types.js'

import { resolveConfig } from '../src/defaults.js'
import { createBookingCommandEndpoint } from '../src/endpoints/bookingCommand.js'
import { createHoldSlotEndpoint } from '../src/endpoints/holdSlot.js'

let payload: Payload
beforeAll(async () => {
  payload = await getPayload({ config })
})
afterEach(() => {
  vi.restoreAllMocks()
})
afterAll(async () => {
  await payload.destroy()
})

const guest = { name: 'Checkout', phone: '+12025550123' }
const startTime = '2035-02-05T10:00:00.000Z'
const scope = { guestSession: 'verified-guest-session', scope: 'shop' }
const ledger = 'reservation-commands'

async function scenario(tag: string, quantity = 1) {
  const { id: service } = await payload.create({
    collection: 'services',
    data: { name: tag, duration: 60 },
  })
  const { id: resource } = await payload.create({
    collection: 'resources',
    data: { name: tag, quantity },
  })
  const input = { guest, resource, service, startTime }
  const submit = (body: unknown = input, identity: BookingScope | null = scope, key = tag) => {
    const endpoint = createBookingCommandEndpoint(
      resolveConfig({
        allowGuestBooking: true,
        bookingCommands: { authorize: () => identity },
        slotHolds: { enabled: true },
      }),
    )
    return endpoint.handler({
      headers: new Headers({ 'Idempotency-Key': key }),
      json: () => Promise.resolve(body),
      payload,
      user: null,
    } as PayloadRequest)
  }
  const count = async () =>
    (
      await payload.count({
        collection: 'reservations',
        where: { resource: { equals: resource } },
      })
    ).totalDocs
  return { count, input, submit }
}

test('replays the creation receipt without credentials and rejects changed intent', async () => {
  const { count, input, submit } = await scenario('replay-secret')
  const first = await submit()
  expect(first.status).toBe(201)
  const receipt = await first.json()
  expect(Object.keys(receipt).sort()).toEqual(['endTime', 'id', 'revision', 'startTime', 'status'])
  const same = await submit({
    guest: { name: guest.name, phone: guest.phone },
    guestCount: 1,
    resource: input.resource,
    service: input.service,
    startTime: '2035-02-05T11:00:00+01:00',
  })
  expect(same.status).toBe(200)
  expect(same.headers.get('Idempotency-Replayed')).toBe('true')
  expect(await same.json()).toEqual(receipt)
  const changed = await submit({ ...input, notes: 'different request' })
  expect(changed.status).toBe(409)
  expect(await changed.json()).toEqual({ error: 'idempotency_conflict', retryable: false })
  expect(await count()).toBe(1)
  const { docs } = await payload.find({ collection: ledger, limit: 0 })
  const row = docs.find(
    (doc) => (doc as unknown as { receipt: { id: unknown } }).receipt.id === receipt.id,
  )
  expect(row).toBeDefined()
  for (const secret of ['replay-secret', guest.phone, scope.guestSession]) {
    expect(JSON.stringify(row)).not.toContain(secret)
  }
})

test('an eight-way race returns one receipt and books one unit even with spare capacity', async () => {
  const { count, submit } = await scenario('race-commands', 10)
  const responses = await Promise.all(Array.from({ length: 8 }, () => submit()))
  expect(responses.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 201])
  const receipts = await Promise.all(responses.map((r) => r.json()))
  expect(new Set(receipts.map((r) => r.id)).size).toBe(1)
  expect(await count()).toBe(1)
})

test('authorization precedes replay and separate guests and stores own separate keys', async () => {
  const { count, submit } = await scenario('scope', 4)
  expect((await submit()).status).toBe(201)
  expect((await submit(undefined, null)).status).toBe(403)
  expect((await submit(undefined, { scope: 'shop' })).status).toBe(403)
  expect((await submit(undefined, { ...scope, guestSession: 'someone-else' })).status).toBe(201)
  expect((await submit(undefined, { ...scope, scope: 'branch' })).status).toBe(201)
  expect(await count()).toBe(3)
})

test('a failure before saving the receipt rolls back the booking, hold consumption and claim', async () => {
  const { count, input, submit } = await scenario('rollback-command')
  const endpoint = createHoldSlotEndpoint(resolveConfig({ slotHolds: { enabled: true } }))
  const held = await endpoint.handler({
    json: () => Promise.resolve(input),
    payload,
    user: null,
  } as PayloadRequest)
  expect(held.status).toBe(201)
  const { token } = (await held.json()) as { token: string }
  const body = { ...input, holdToken: token }
  const update = payload.db.updateOne.bind(payload.db)
  const fail = vi.spyOn(payload.db, 'updateOne').mockImplementation((args) => {
    if (args.collection === ledger) {
      return Promise.reject(new Error('Receipt write failed'))
    }
    return update(args)
  })
  await expect(submit(body)).rejects.toThrow('Receipt write failed')
  fail.mockRestore()
  expect(await count()).toBe(0)
  expect((await submit(body)).status).toBe(201)
  expect((await submit(body)).status).toBe(200)
  expect(await count()).toBe(1)
})

test('recovers a committed command if the commit acknowledgement is lost', async () => {
  const { count, submit } = await scenario('ack')
  const commit = payload.db.commitTransaction.bind(payload.db)
  vi.spyOn(payload.db, 'commitTransaction').mockImplementationOnce(async (id) => {
    await commit(id)
    throw new Error('Acknowledgement lost')
  })
  expect((await submit()).status).toBe(200)
  expect((await submit()).status).toBe(200)
  expect(await count()).toBe(1)
})

test('requires a real transaction and refuses unsupported fields before writing', async () => {
  const { count, input, submit } = await scenario('closed')
  for (const invalid of [
    { status: 'confirmed' },
    { tenant: 'foreign' },
    { idempotencyKey: 'legacy' },
    { items: [{ resource: { id: input.resource } }] },
    { startTime: '2035-02-30T10:00:00Z' },
  ]) {
    expect((await submit({ ...input, ...invalid })).status).toBe(400)
  }
  expect((await submit(input, scope, 'bad key')).status).toBe(400)
  vi.spyOn(payload.db, 'beginTransaction').mockResolvedValueOnce(null)
  expect((await submit()).status).toBe(503)
  expect(await count()).toBe(0)
})
