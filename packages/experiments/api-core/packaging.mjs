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
    if (dir === 'recurrence') {
      // Only preview and the journal adapter are needed by these consumer tests.
      delete manifest.dependencies['@akariworks/reserve-postgres']
      delete manifest.dependencies['@types/pg']
      delete manifest.peerDependencies
      delete manifest.exports['.']
      manifest.exports['./preview'] = { types: './preview.d.ts', default: './preview.js' }
      await write(target + '/preview.js', `
        export { previewSeries } from './recurrence-preview.js'
        export { previewAvailability } from './recurrence-availability.js'
      `)
      await write(target + '/preview.d.ts', `
        import type { Reader } from '@akariworks/reserve/storage'
        import type { ReserveOptions, RequestContext } from '@akariworks/reserve'
        import type { SeriesApi, SeriesRule, SeriesSlot } from '@akariworks/reserve-contracts/series'
        export type PreviewContext = Pick<ReserveOptions, 'clock' | 'plugins' | 'policies' | 'definitions' | 'rules'> &
          Pick<RequestContext, 'timezone' | 'providers' | 'offering'> & { actor: string; storage: Reader }
        export declare function previewSeries(rule: SeriesRule): SeriesSlot[]
        export declare function previewAvailability(context: PreviewContext,
          input: Parameters<SeriesApi['preview']>[0]): ReturnType<SeriesApi['preview']>
      `)
    }
    if (dir === 'engine') {
      manifest.exports['./booking-window'] = {
        types: './window/index.d.ts', default: './window/index.js',
      }
      await cp(join(root, 'plugin-booking-window/dist'), join(cwd, target, 'window'), { recursive: true })
    }
    await write(target + '/package.json', JSON.stringify(manifest))
    if (manifest.files.includes('dist')) {
      await cp(join(root, dir, 'dist'), join(cwd, target, 'dist'), { recursive: true })
    } else {
      for (const file of await readdir(join(root, dir))) {
        if (!/\.(js|d.ts)$/.test(file) || (dir === 'recurrence' && /postgres|^index|^http/.test(file))) continue
        let source = await read(dir + '/' + file)
        if (dir === 'recurrence' && file === 'adapter.d.ts') {
          source = source.replace("import type { SeriesContext } from './index.js'",
            "import type { PreviewContext } from './preview.js'")
            .replace("Omit<SeriesContext, 'pool'>",
              "Omit<PreviewContext, 'storage'> & Pick<import('@akariworks/reserve').ReserveOptions, 'outbox' | 'transitionPolicies'> & { scope: string }")
        }
        await write(target + '/' + file, source)
      }
    }
  }
  await write('consumer.ts', `
    import { executeSeries } from '@akariworks/reserve-recurrence/adapter'
    export type Adapter = typeof executeSeries
    import { bookingWindow } from '@akariworks/reserve/booking-window'
    import { previewAvailability, previewSeries } from '@akariworks/reserve-recurrence/preview'
    import type { SeriesApi } from '@akariworks/reserve-contracts/series'
    import type { Reader } from '@akariworks/reserve/storage'
    export function preview(storage: Reader, input: Parameters<SeriesApi['preview']>[0]) {
      previewSeries(input.rule)
      return previewAvailability({ actor: 'host', storage, plugins: [
        bookingWindow({ minimumNoticeMinutes: 10 }),
      ] }, input)
    }
  `)
  run([join(root, 'node_modules/typescript/bin/tsc'), '--strict', '--noEmit', '--target', 'ES2022',
    '--module', 'NodeNext', 'consumer.ts'])
  for (const file of ['fixtures.js', 'transaction-lifetime.js']) await write(file, await read('contract/' + file))
  const files = ['architecture', 'engine', 'definitions', 'planner', 'recurrence-preview', 'recurrence-availability']
    .map(name => name + '.test.js')
  for (const file of files) {
    await write(file, (await read('contract/' + file))
      .replaceAll('@akariworks/reserve-booking-window', '@akariworks/reserve/booking-window')
      .replaceAll("'@akariworks/reserve-recurrence'", "'@akariworks/reserve-recurrence/preview'"))
  }
  run(['--test', ...files])
} finally {
  await rm(cwd, { force: true, recursive: true })
}
