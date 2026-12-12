import type { Config, PayloadRequest } from 'payload'

import { expect, test, vi } from 'vitest'

import { resolveConfig } from '../src/defaults.js'
import { readExternalBusy } from '../src/integrations/externalBusy.js'
import { payloadReserve } from '../src/plugin.js'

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
