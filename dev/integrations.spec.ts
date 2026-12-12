import type { Config, PayloadRequest } from 'payload'

import { expect, test, vi } from 'vitest'

import { resolveConfig } from '../src/defaults.js'
import { calendarBudget, readExternalBusy } from '../src/integrations/externalBusy.js'
import { payloadReserve } from '../src/plugin.js'
import { schedulingConfig } from '../src/utilities/tenantTimezone.js'

const params = {
  end: new Date('2037-01-05T11:00:00Z'),
  req: {} as PayloadRequest,
  resourceId: 1,
  start: new Date('2037-01-05T10:00:00Z'),
}
const interval = { end: params.end.toISOString(), start: params.start.toISOString() }
test('calendar reads require a fresh snapshot only when configured', async () => {
  const policy = { failureMode: 'reject' as const, maxAgeMs: 10000 }
  await expect(
    readExternalBusy(
      () => Promise.resolve({ intervals: [interval], syncedAt: new Date().toISOString() }),
      params,
      policy,
    ),
  ).resolves.toEqual([interval])
  for (const result of [
    [interval],
    { intervals: [interval], syncedAt: new Date(0).toISOString() },
    { intervals: [{ ...interval, end: 'invalid' }], syncedAt: new Date().toISOString() },
  ]) {
    await expect(
      readExternalBusy(() => Promise.resolve(result), params, policy),
    ).rejects.toMatchObject({
      status: 503,
    })
  }
  expect(
    await readExternalBusy(() => Promise.resolve([interval]), params, { maxAgeMs: 10 }),
  ).toEqual([])
})
test('timeout signals the integration even if it ignores cancellation', async () => {
  const aborted = vi.fn()
  await expect(
    readExternalBusy(
      ({ signal }) => new Promise(() => signal?.addEventListener('abort', aborted)),
      params,
      { failureMode: 'reject', timeoutMs: 10 },
    ),
  ).rejects.toMatchObject({ status: 503 })
  expect(aborted).toHaveBeenCalledOnce()
})
test('a cancelled calendar read cannot fall through as available', async () => {
  const controller = new AbortController()
  const pending = readExternalBusy(() => new Promise(() => {}), {
    ...params,
    req: { signal: controller.signal } as PayloadRequest,
  })
  controller.abort()
  await expect(pending).rejects.toMatchObject({ status: 503 })
})
test('reliability features are opt-in and invalid configuration fails at startup', () => {
  expect(() => resolveConfig({ externalBusyPolicy: { failureMode: 'reject' } })).toThrow(
    'getExternalBusy',
  )
  expect(() =>
    resolveConfig({
      externalBusyPolicy: { timeoutMs: 0 },
      getExternalBusy: () => Promise.resolve([]),
    }),
  ).toThrow('timing')
  expect(() => payloadReserve({ outbox: { slug: 'reservations' } })({} as Config)).toThrow(
    'distinct',
  )
  const base = payloadReserve()({} as Config)
  expect(base.collections?.some((col) => col.slug === 'reservation-outbox')).toBe(false)
  expect(
    base.collections
      ?.find((col) => col.slug === 'reservations')
      ?.fields.some((f) => 'name' in f && f.name === 'revision'),
  ).toBe(false)
})

test('one stalled calendar consumes the budget for all remaining stages', async () => {
  const read = calendarBudget({ timeoutMs: 10 })
  const stalled = vi.fn(() => new Promise<never>(() => {}))
  await expect(read(stalled, params)).resolves.toEqual([])
  await expect(read(stalled, { ...params, resourceId: 2 })).resolves.toEqual([])
  expect(stalled).toHaveBeenCalledOnce()
  expect(() => resolveConfig({ slotHolds: { enabled: true, ttlMinutes: 0 } })).toThrow('ttlMinutes')
})

test('use the authenticated tenant clock and never trust a guest cookie', async () => {
  const config = resolveConfig({ timezone: 'UTC' })
  const { cookieName, tenantField, timezoneField } = config.multiTenant
  const findByID = vi.fn().mockResolvedValue({ [timezoneField]: 'Europe/Warsaw' })
  const req = {
    headers: new Headers({ cookie: cookieName + '=store' }),
    payload: {
      config: {
        collections: [
          {
            slug: config.slugs.reservations,
            fields: [{ name: tenantField, type: 'relationship', relationTo: 'tenants' }],
          },
        ],
      },
      findByID,
    },
  } as unknown as PayloadRequest
  expect((await schedulingConfig(config, req)).timezone).toBe('UTC')
  expect(findByID).not.toHaveBeenCalled()
  const actor = { ...req, user: { id: 'member' } } as PayloadRequest
  expect((await schedulingConfig(config, actor)).timezone).toBe('Europe/Warsaw')
  expect(findByID).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'store', overrideAccess: false, req: actor }),
  )
  findByID.mockRejectedValueOnce(new Error('Forbidden'))
  expect((await schedulingConfig(config, actor, { [tenantField]: 'other' })).timezone).toBe('UTC')
  expect(findByID).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: 'other', overrideAccess: false }),
  )
})
