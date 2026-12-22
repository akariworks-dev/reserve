// Rehearse a package boundary change without editing the shipping manifests.
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const cwd = await mkdtemp(join(tmpdir(), 'reserve-api-trial-'))
const run = args => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' })
const read = file => readFile(join(root, file), 'utf8')
const write = (file, body) => writeFile(join(cwd, file), body)
try {
  await write('package.json', JSON.stringify({ type: 'module', private: true }))
  for (const dir of ['engine', 'contracts', 'sdk', 'testing', 'plugin-webhooks', 'recurrence']) {
    const manifest = JSON.parse(await read(dir + '/package.json'))
    const target = 'node_modules/' + manifest.name
    await mkdir(join(cwd, target), { recursive: true })
    await write(target + '/package.json', JSON.stringify(manifest))
    if (manifest.files.includes('dist')) {
      await cp(join(root, dir, 'dist'), join(cwd, target, 'dist'), { recursive: true })
    } else {
      for (const file of await readdir(join(root, dir))) {
        if (!/\.(js|d.ts)$/.test(file)) continue
        await write(target + '/' + file, await read(dir + '/' + file))
      }
    }
  }
  await write('consumer.ts', `
    import { executeSeries } from '@akariworks/reserve-recurrence/adapter'
    export type Adapter = typeof executeSeries
    import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
    import { previewAvailability, previewSeries } from '@akariworks/reserve-recurrence/preview'
    import type { SeriesApi } from '@akariworks/reserve-contracts/series'
    import type { Reader } from '@akariworks/reserve/storage'
    export function preview(storage: Reader, input: Parameters<SeriesApi['preview']>[0]) {
      previewSeries(input.rule)
      return previewAvailability({ actor: 'host', storage, policies: { booking: [
        bookingWindowPolicy({ minimumNoticeMinutes: 10 }),
      ] } }, input)
    }
  `)
  run([join(root, 'node_modules/typescript/bin/tsc'), '--strict', '--noEmit', '--target', 'ES2022',
    '--module', 'NodeNext', 'consumer.ts'])
  for (const file of ['fixtures.js', 'transaction-lifetime.ts', 'series-occupancy.ts']) await write(file, await read('contract/' + file))
  const files = ['architecture', 'engine', 'definitions', 'planner', 'recurrence-preview', 'recurrence-availability']
    .map(name => name + '.test.js')
  for (const file of files) await write(file, await read('contract/' + file))
  run(['--test', ...files])
} finally {
  await rm(cwd, { force: true, recursive: true })
}
