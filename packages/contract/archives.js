// Exercise the public exports outside the workspace without CMS dependencies.
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cwd = await mkdtemp(join(tmpdir(), 'reserve-consumer-'))
const run = (args) => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' })
try {
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  const archives = async (names) =>
    Promise.all(
      names.map(async (name) => {
        const { version } = JSON.parse(await readFile(name + '/package.json', 'utf8'))
        return resolve('dist', 'reserve-' + name + '-' + version + '.tgz')
      }),
    )
  const install = [
    process.env.npm_execpath,
    'install',
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ]
  run([...install, ...(await archives(['contracts', 'sdk']))])
  // Check a browser build before installing the engine or any server-side types.
  await writeFile(
    join(cwd, 'browser.ts'),
    `
    import { createReserveClient, ReserveApiError } from '@reserve/sdk'
    import type { BookingPlan, Receipt } from '@reserve/contracts'
    const client = createReserveClient({ baseURL: '/api' })
    export async function hold(plan: BookingPlan, key: string, signal: AbortSignal): Promise<Receipt> {
      try {
        return await client.holds.create({ key, plan }, signal)
      } catch (error) {
        if (error instanceof ReserveApiError) console.warn(error.status, error.code.toUpperCase())
        throw error
      }
    }
  `,
  )
  run([
    resolve('node_modules/typescript/bin/tsc'),
    '--strict',
    '--noEmit',
    '--module',
    'ESNext',
    '--moduleResolution',
    'bundler',
    '--lib',
    'DOM,ES2022',
    '--target',
    'ES2022',
    'browser.ts',
  ])
  run([
    '--input-type=module',
    '-e',
    `
    import assert from 'node:assert/strict'
    import { createReserveClient } from '@reserve/sdk'
    assert.equal(typeof createReserveClient().availability.findPlans, 'function')
    await assert.rejects(import('@reserve/engine'), { code: 'ERR_MODULE_NOT_FOUND' })
  `,
  ])
  run([
    ...install,
    ...(await archives(['engine', 'testing', 'plugin-booking-window', 'plugin-webhooks'])),
  ])
  run([
    '--input-type=module',
    '-e',
    `
    import assert from 'node:assert/strict'
    import { createReserve, createReserveMetrics } from '@reserve/engine'
    assert.equal(typeof createReserveMetrics, 'function')
    import { memoryStorage, verifyStorage } from '@reserve/testing'
    import { bookingWindow } from '@reserve/plugin-booking-window'
    import { webhooks } from '@reserve/plugin-webhooks'
    const store = memoryStorage({ resources: [], services: [] })
    const reserve = createReserve({ storage: () => store, plugins: [
      bookingWindow({ minimumNoticeMinutes: 10 }),
      webhooks({ endpoint: 'https://example.test/events', secret: 'example-integration-key' }),
    ] })
    const api = reserve.forRequest({ principal: 'guest', scope: 'test' })
    assert.equal(typeof api.availability.findPlans, 'function')
    assert.equal(typeof reserve.dispatch, 'function')
    assert.equal((await reserve.inspectOutbox({scope:'test',consumer:'webhooks'})).pending, 0)
    assert.deepEqual(await reserve.drainOutbox({scope: 'test'}), {delivered:0,skipped:0,failures:[]})
    await verifyStorage(store)
    await assert.rejects(import('payload'), { code: 'ERR_MODULE_NOT_FOUND' })
    await assert.rejects(import('@reserve/engine/dist/plan.js'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
  `,
  ])
  // The host and the webhook plugin may have separate physical engine installations.
  const modules = join(cwd, 'node_modules', '@reserve')
  await cp(
    join(modules, 'engine'),
    join(modules, 'plugin-webhooks', 'node_modules', '@reserve', 'engine'),
    { recursive: true },
  )
  await cp('contract/fixtures.js', join(cwd, 'fixtures.js'))
  await writeFile(
    join(cwd, 'extension.ts'),
    `
    import { definePlugin, type ReservePlugin } from '@reserve/engine/extensions'
    export const clinic: ReservePlugin = definePlugin({
      name: 'clinic',
      policies: [{ code: 'size', allows: ({ steps }) => steps.every(s => s.guestCount <= 2) }],
      transitionPolicies: [{ code: 'move', actions: ['reschedule'],
        allows: ({ proposed }) => proposed.lines.length > 0 }],
    })
  `,
  )
  run([
    resolve('node_modules/typescript/bin/tsc'),
    '--strict',
    '--module',
    'NodeNext',
    '--target',
    'ES2022',
    'extension.ts',
  ])
  run([
    '--input-type=module',
    '-e',
    `
    import assert from 'node:assert/strict'
    import { createReserve, PermanentDeliveryError } from '@reserve/engine'
    import { memoryStorage } from '@reserve/testing'
    import { webhooks } from '@reserve/plugin-webhooks'
    import { catalog, clock, stage, visits } from './fixtures.js'
    import { clinic } from './extension.js'
    const scope = 'test'
    const store = memoryStorage(catalog())
    const reserve = createReserve({
      clock, storage: () => store, outbox: ['webhooks'],
      plugins: [clinic, webhooks({
        endpoint: 'https://example.test/events', secret: 'example-integration-key',
        fetch: async () => new Response(null, { status: 400 }),
      })],
    })
    const api = reserve.forRequest({ scope, principal: 'guest' })
    await assert.rejects(api.bookings.create({
      key: 'denied', plan: visits([{ ...stage, guestCount: 3 }]),
    }), { code: 'policy_denied' })
    await api.bookings.create({ key: 'allowed', plan: visits([stage]) })
    const { failures } = await reserve.drainOutbox({ scope })
    assert.equal(failures[0].error instanceof PermanentDeliveryError, false)
    const [dead] = await reserve.listDeadLetters({ scope, consumer: 'webhooks' })
    assert.equal(dead.reason, 'permanent')
    assert.equal(dead.failures, 1)
  `,
  ])
} finally {
  await rm(cwd, { force: true, recursive: true })
}
