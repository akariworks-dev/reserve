// Exercise the public exports outside the workspace without CMS dependencies.
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
} finally {
  await rm(cwd, { force: true, recursive: true })
}
