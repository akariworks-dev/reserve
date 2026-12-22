// Exercise the public exports outside the workspace without CMS dependencies.
import { archiveName } from '../release.mjs'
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
        const pkg = JSON.parse(await readFile(name + '/package.json', 'utf8'))
        return resolve(process.argv[2] ?? 'dist', archiveName(pkg))
      }),
    )
  const install = [
    process.env.npm_execpath,
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ]
  run([...install, '--offline', ...(await archives(['contracts', 'sdk']))])
  // Check a browser build before installing the engine or any server-side types.
  await writeFile(
    join(cwd, 'browser.ts'),
    `
    import { createReserveClient, ReserveApiError } from '@akariworks/reserve-sdk'
    import { createSeriesClient, type SeriesInput } from '@akariworks/reserve-sdk/series'
    import { createWaitlistClient } from '@akariworks/reserve-sdk/waitlist'
    export const entry = (entryId: string) => createWaitlistClient().get({ entryId })
    export const preview = (input: SeriesInput) => createSeriesClient().preview(input)
    import type { BookingPlan, Receipt } from '@akariworks/reserve-contracts'
    const client = createReserveClient({ baseURL: '/api' })
    export const distinct = () => client.availability.findPlans({
      range: { from: '2032-01-05', to: '2032-01-06' }, projection: 'starts'
    })
    export const assign = (plan: BookingPlan) =>
      client.bookings.create({ key: 'auto', plan, autoAssign: 'doctor' })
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
    import { createReserveClient } from '@akariworks/reserve-sdk'
    import { createSeriesClient } from '@akariworks/reserve-sdk/series'
    import { createWaitlistClient } from '@akariworks/reserve-sdk/waitlist'
    assert.equal(typeof createWaitlistClient().join, 'function')
    assert.equal(typeof createSeriesClient().previewMove, 'function')
    assert.equal(typeof createReserveClient().availability.findPlans, 'function')
    await assert.rejects(import('@akariworks/reserve'), { code: 'ERR_MODULE_NOT_FOUND' })
  `,
  ])
  run([
    ...install, '--offline',
    ...(await archives(['engine', 'testing', 'plugin-webhooks', 'calendar'])),
  ])
  const guide = await readFile('../docs/getting-started.md', 'utf8')
  const visit = guide.match(/^```js\n([\s\S]*?)^```/m)?.[1]
  if (!visit) throw Error('Missing visit.mjs in the quick start')
  await writeFile(join(cwd, 'visit.mjs'), visit)
  run(['visit.mjs'])
  run([
    '--input-type=module',
    '-e',
    `
    import assert from 'node:assert/strict'
    import { createReserve } from '@akariworks/reserve'
    import { createReserveMetrics } from '@akariworks/reserve/worker'
    assert.equal(typeof createReserveMetrics, 'function')
    import { memoryStorage, verifyStorage } from '@akariworks/reserve-testing'
    import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
    import { webhooks } from '@akariworks/reserve-webhooks'
    import { createCalendarStore } from '@akariworks/reserve-calendar'
    assert.equal(typeof createCalendarStore, 'function')
    import { microsoftSchedule } from '@akariworks/reserve-calendar/microsoft'
    assert.equal(typeof microsoftSchedule, 'function')
    import { calendarExport } from '@akariworks/reserve-calendar/export'
    assert.equal(typeof calendarExport, 'function')
    const store = memoryStorage({ resources: [], services: [] })
    const reserve = createReserve({ storage: () => store, policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 10 })] },
    plugins: [
      webhooks({ endpoint: 'https://example.test/events', secret: 'example-integration-key' }),
    ] })
    const api = reserve.forRequest({ principal: 'guest', scope: 'test' })
    assert.equal(typeof api.availability.findPlans, 'function')
    assert.equal(typeof reserve.outbox.dispatch, 'function')
    const joined = reserve.inTransaction({ storage: () => store })
    assert.deepEqual(Object.keys(joined), ['forRequest'])
    assert.throws(() => joined.forRequest({ principal: 'guest', scope: 'test' }), {
      code: 'joined_storage_required',
    })
    assert.equal((await reserve.outbox.inspectOutbox({scope:'test',consumer:'webhooks'})).pending, 0)
    assert.deepEqual(await reserve.outbox.drainOutbox({scope: 'test'}), {delivered:0,skipped:0,failures:[]})
    await verifyStorage(store)
    await assert.rejects(import('payload'), { code: 'ERR_MODULE_NOT_FOUND' })
    await assert.rejects(import('@akariworks/reserve/dist/plan.js'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
  `,
  ])
  // The host and the webhook plugin may have separate physical engine installations.
  const modules = join(cwd, 'node_modules', '@akariworks')
  await cp(
    join(modules, 'reserve'),
    join(modules, 'reserve-webhooks', 'node_modules', '@akariworks', 'reserve'),
    { recursive: true },
  )
  await cp('contract/fixtures.ts', join(cwd, 'fixtures.ts'))
  await cp('contract/pending.test.js', join(cwd, 'pending.test.js'))
  run(['--test', 'pending.test.js'])
  await writeFile(
    join(cwd, 'extension.ts'),
    `
    import type { BookingDefinition } from '@akariworks/reserve'
    export const definition: BookingDefinition = {
      id: 'consultation', version: 3, steps: [{
        key: 'doctor', serviceId: 'visit', resources: { anyOf: ['anna', 'jan'] },
        assignment: 'best-fit',
      }],
    }
    import { definePlugin, type ReservePlugin } from '@akariworks/reserve/extensions'
    export const clinic: ReservePlugin = definePlugin({
      name: 'clinic',
      policies: { booking: [{ code: 'size', allows: ({ steps }) => steps.every(s => s.guestCount <= 2) }],
      transition: [{ code: 'move', actions: ['reschedule'],
        allows: ({ proposed }) => proposed.lines.length > 0 }] },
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
    import { createReserve } from '@akariworks/reserve'
    import { PermanentDeliveryError } from '@akariworks/reserve/extensions'
    import { memoryStorage } from '@akariworks/reserve-testing'
    import { webhooks } from '@akariworks/reserve-webhooks'
    import { catalog, clock, stage, visits } from './fixtures.ts'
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
    const { failures } = await reserve.outbox.drainOutbox({ scope })
    assert.equal(failures[0].error instanceof PermanentDeliveryError, false)
    const [dead] = await reserve.outbox.listDeadLetters({ scope, consumer: 'webhooks' })
    assert.equal(dead.reason, 'permanent')
    assert.equal(dead.failures, 1)
  `,
  ])
  // Check real archives before installing any native peer or ambient Node declarations.
  run([...install, '--offline', ...(await archives(['postgres', 'recurrence', 'waitlist']))])
  const lean = JSON.parse(await readFile(join(cwd, 'package-lock.json'), 'utf8'))
  for (const path of Object.keys(lean.packages)) {
    if (path && !path.startsWith('node_modules/@akariworks/reserve')) throw Error('Unexpected dependency ' + path)
  }
  await writeFile(join(cwd, 'preview.ts'), `
    import { previewAvailability, previewSeries, type PreviewContext } from '@akariworks/reserve-recurrence/preview'
    import type { SeriesInput, SeriesPreview } from '@akariworks/reserve-contracts/series'
    export function preview(context: PreviewContext, input: SeriesInput): Promise<SeriesPreview> {
      previewSeries(input.rule)
      return previewAvailability(context, input)
    }
  `)
  run([resolve('node_modules/typescript/bin/tsc'), '--strict', '--noEmit', '--module', 'NodeNext',
    '--target', 'ES2022', 'preview.ts'])
  for (const test of ['preview', 'availability']) {
    const file = 'recurrence-' + test + '.test.js'
    await cp('contract/' + file, join(cwd, file))
    run(['--test', file])
  }
  const dev = JSON.parse(await readFile('package.json', 'utf8')).devDependencies
  run([...install, '--prefer-offline', 'pg@' + dev.pg, '@types/pg@' + dev['@types/pg']])
  const lock = JSON.parse(await readFile(join(cwd, 'package-lock.json'), 'utf8'))
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path.includes('node_modules/@akariworks/') && !entry.resolved?.startsWith('file:'))
      throw Error('Expected a local Reserve archive for ' + path)
  }
  run(['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import { createWaitlistHandler, waitlistOwnerInTransaction } from '@akariworks/reserve-waitlist'
    assert.equal(typeof waitlistOwnerInTransaction, 'function')
    import { createWaitlistClient } from '@akariworks/reserve-sdk/waitlist'
    const handler = createWaitlistHandler({ resolveOwner: () => null })
    const client = createWaitlistClient({
      baseURL: 'https://test.invalid/api', fetch: (url, init) => handler(new Request(url, init)),
    })
    await assert.rejects(client.get({ entryId: 'private' }), { status: 401 })
  `])
  await cp('contract/waitlist-consumer.ts', join(cwd, 'waitlist-consumer.ts'))
  await cp('contract/series-consumer.ts', join(cwd, 'series-consumer.ts'))
  await cp('contract/consumer.ts', join(cwd, 'consumer.ts'))
  run([resolve('node_modules/typescript/bin/tsc'), '--strict', '--noEmit', '--module', 'NodeNext',
    '--target', 'ES2022', 'consumer.ts', 'series-consumer.ts', 'waitlist-consumer.ts'])
  await cp('contract/recurrence-http.test.js', join(cwd, 'recurrence-http.test.js'))
  run(['--test', 'recurrence-http.test.js'])
} finally {
  await rm(cwd, { force: true, recursive: true })
}
