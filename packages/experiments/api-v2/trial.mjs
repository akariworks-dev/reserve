// Disposable distribution. Only the archives made here use the candidate layout.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { names } from '../../release.mjs'
import { compareClinic } from './clinic.mjs'

const root = resolve(import.meta.dirname, '../..')
const read = file => readFileSync(file, 'utf8')
const write = (file, body) => writeFileSync(file, body)
const json = file => JSON.parse(read(file))
const copy = (from, to) => cpSync(from, to, { recursive: true })
const version = '2.0.0-experiment.0'
const tsc = join(root, 'node_modules/typescript/bin/tsc')
const npm = (cwd, ...args) => execFileSync('npm', [...args, '--ignore-scripts', '--no-audit', '--no-fund',
  process.argv.includes('--prefer-offline') ? '--prefer-offline' : '--offline'], { cwd, encoding: 'utf8' })
const node = (cwd, ...args) => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' })
function pack(tmp, key) {
  const dir = join(tmp, key)
  const src = join(root, key)
  const pkg = json(join(src, 'package.json'))
  mkdirSync(dir)
  for (const file of ['README.md', ...readdirSync(src).filter(f => /\.(js|d\.ts)$/.test(f))]) {
    copy(join(src, file), join(dir, file))
  }
  if (pkg.files.includes('dist')) copy(join(src, 'dist'), join(dir, 'dist'))
  copy(join(root, '../LICENSE'), join(dir, 'LICENSE'))
  pkg.private = true
  pkg.version = version
  delete pkg.publishConfig
  for (const deps of [pkg.dependencies, pkg.peerDependencies]) {
    for (const dep of Object.keys(deps ?? {})) if (Object.values(names).includes(dep)) deps[dep] = version
  }
  write(join(dir, 'package.json'), JSON.stringify(pkg))
  const report = JSON.parse(npm(dir, 'pack', '--json', '--pack-destination', tmp))
  return join(tmp, Object.values(report)[0].filename)
}

function install(tmp, name, archives, deps = {}, lockfile) {
  const cwd = join(tmp, name)
  mkdirSync(cwd)
  write(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies: deps }))
  if (lockfile) copy(lockfile, join(cwd, 'package-lock.json'))
  npm(cwd, 'install', ...archives)
  for (const [path, record] of Object.entries(json(join(cwd, 'package-lock.json')).packages)) {
    if (path.includes('node_modules/@akariworks/reserve')) {
      assert.equal(record.version, version)
      assert.ok(record.resolved.startsWith('file:'))
    }
  }
  return cwd
}

function trial(tmp) {
  const clinic = process.argv.includes('--clinic')
  const keys = clinic ? ['contracts', 'engine', 'testing', 'sdk', 'postgres', 'recurrence']
    : Object.keys(names)
  const archives = new Map(keys
    .map(key => [key, pack(tmp, key)]))
  const lock = json(join(root, 'package-lock.json')).packages
  if (clinic) {
    const app = install(tmp, 'clinic', [...archives.values()], { pg: lock['node_modules/pg'].version })
    return compareClinic(root, app)
  }
  const browser = install(tmp, 'browser', [archives.get('contracts'), archives.get('sdk')])
  assert.deepEqual(Object.keys(json(join(browser, 'package-lock.json')).packages).sort(),
    ['', 'node_modules/' + names.contracts, 'node_modules/' + names.sdk])
  write(join(browser, 'check.ts'), `
    import { createReserveClient } from '@akariworks/reserve-sdk'
    import { createSeriesClient } from '@akariworks/reserve-sdk/series'
    import { createWaitlistClient } from '@akariworks/reserve-sdk/waitlist'
    if (![createReserveClient, createSeriesClient, createWaitlistClient].every(fn => typeof fn === 'function'))
      throw Error('Missing SDK entry')
  `)
  node(browser, tsc, '--strict', '--module', 'NodeNext', '--target', 'ES2022', '--noEmit', 'check.ts')
  node(browser, 'check.ts')
  console.log('SDK and contracts installation passed')

  const lean = install(tmp, 'lean', ['contracts', 'engine', 'postgres', 'plugin-webhooks', 'recurrence', 'waitlist']
    .map(key => archives.get(key)))
  const modules = json(join(lean, 'package-lock.json')).packages
  assert.ok(Object.keys(modules).every(key => !key || key.startsWith('node_modules/@akariworks/reserve')))
  write(join(lean, 'check.ts'), `
    import { validateCatalog, validateSchedules, capacityConflicts, importClaims } from '@akariworks/reserve/admin'
    import { effectiveStatus } from '@akariworks/reserve/storage'
    import { createBookingFactory, createReserveFactory, createReservationEngine } from '@akariworks/reserve/adapter'
    import { createReserveMetrics, createEventDispatcher } from '@akariworks/reserve/worker'
    import { previewSeries } from '@akariworks/reserve-recurrence/preview'
    import { executeSeries } from '@akariworks/reserve-recurrence/adapter'
    import { bindWaitlist } from '@akariworks/reserve-waitlist/adapter'
    import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
    if (![validateCatalog, validateSchedules, capacityConflicts, importClaims, effectiveStatus, createBookingFactory, createReserveFactory, createReservationEngine, createReserveMetrics,
      createEventDispatcher, executeSeries, bindWaitlist, bookingWindowPolicy].every(fn => typeof fn === 'function')) throw Error()
    if (previewSeries({ first: '2032-01-05', time: '09:00', timeZone: 'UTC',
      frequency: 'daily', count: 2 }).length !== 2) throw Error()
  `)
  node(lean, tsc, '--strict', '--module', 'NodeNext', '--target', 'ES2022', '--noEmit', 'check.ts')
  node(lean, 'check.ts')
  // Load a distinct constructor through the public extension entry in a second installation.
  write(join(lean, 'error.js'), "export { PermanentDeliveryError } from '@akariworks/reserve/extensions'\n")
  console.log('Driver-free installation passed')

  const deps = json(join(root, 'experiments/api-core/package.json')).dependencies
  for (const name of ['pg', '@types/pg', '@types/node', 'payload', 'graphql',
    '@payloadcms/db-postgres', '@payloadcms/db-sqlite']) deps[name] = lock['node_modules/' + name].version
  const legacy = process.argv.includes('--payload3')
  if (legacy) Object.assign(deps, json(join(root, 'compat/payload3/package.json')).dependencies)
  const cwd = install(tmp, 'app', [...archives.values()], deps,
    legacy ? join(root, 'compat/payload3/package-lock.json') : undefined)
  const major = legacy ? '3' : '4'
  assert.equal(json(join(cwd, 'node_modules/payload/package.json')).version.split('.')[0], major)
  const checks = join(cwd, 'contract')
  copy(join(root, 'examples/payload3-import.js'), join(cwd, 'examples/payload3-import.js'))
  copy(join(root, 'examples/checkout/payload-waitlist.ts'), join(cwd, 'examples/checkout/payload-waitlist.ts'))
  copy(join(root, 'contract/waitlist-fixture.js'), join(checks, 'waitlist-fixture.js'))
  const host = join(cwd, 'experiments/api-core')
  mkdirSync(checks)
  for (const file of ['postgres-setup.ts', 'postgres-lock.ts']) copy(join(root, 'contract', file), join(checks, file))
  for (const file of ['transaction-lifetime.ts', 'series-occupancy.ts', 'payload-transport.ts',
    'waitlist-shutdown.ts', 'loopback.ts', 'fixtures.ts', 'intent-payload.ts', 'payload.ts']) {
    write(join(checks, file), read(join(root, 'contract', file))
      .replaceAll("'../payload/request.js'", "'../node_modules/@akariworks/reserve-payload/request.js'"))
  }
  copy(join(root, 'contract/outbox-recovery.ts'), join(checks, 'outbox-recovery.ts'))
  mkdirSync(host, { recursive: true })
  for (const file of ['consumer.ts', 'first-booking.ts', 'host.test.js', 'integrations.ts',
    'integrations.test.js', 'tsconfig.json']) {
    copy(join(root, 'experiments/api-core', file), join(host, file))
  }
  for (const file of ['operation-scenario', 'recurrence-postgres.test',
    'recurrence-availability.test', 'recurrence-preview.test', 'recurrence-http.test', 'waitlist.test',
    'payload.test', 'payload-series', 'payload-waitlist', 'command-lock']) {
    let source = read(join(root, 'contract', file + '.js'))
      .replaceAll("'../payload/request.js'", "'../node_modules/@akariworks/reserve-payload/request.js'")
    if (file === 'waitlist.test')
      source = source.replace('../engine/dist/retry.js?waitlist', '../../lean/error.js')
        .replace('../waitlist/preference.js', '../node_modules/@akariworks/reserve-waitlist/preference.js')
        .replace('../payload/waitlist-journal.js', '../node_modules/@akariworks/reserve-payload/waitlist-journal.js')
    write(join(checks, file + '.js'), source)
  }
  copy(join(import.meta.dirname, 'compare.mjs'), join(cwd, 'compare.mjs'))
  const documentation = read(join(import.meta.dirname, 'README.md'))
  write(join(host, 'orders.sql'), documentation.split('```sql\n')[1].split('```')[0])
  const example = documentation.split('```ts\n')[1].split('```')[0]
  write(join(host, 'example.ts'), example)
  copy(join(import.meta.dirname, 'checkout.mjs'), join(host, 'checkout.test.js'))
  node(cwd, tsc, '-p', host)
  node(cwd, 'compare.mjs', root, ...[...archives.keys()].map(key => names[key].split('/')[1]))
  copy(join(root, 'contract/payload-consumer.ts'), join(checks, 'payload-consumer.ts'))
  node(cwd, tsc, '--noEmit', '--strict', '--module', 'NodeNext', '--target', 'ES2022',
    '--skipLibCheck', 'contract/payload-consumer.ts')
  const payload = join(checks, 'payload.test.js')
  const tests = [host, checks].flatMap(dir => readdirSync(dir).filter(f => f.endsWith('.test.js'))
    .map(f => join(dir, f)))
  const env = { ...process.env, PAYLOAD_MAJOR: major }
  const runPayload = () => execFileSync(process.execPath, ['--test', ...(legacy ? ['--test-force-exit'] : []),
    payload], { cwd, env, stdio: 'inherit' })
  if (env.RESERVE_TEST_PG) runPayload()
  delete env.RESERVE_TEST_PG
  runPayload()
  if (!legacy) node(cwd, '--test', '--test-concurrency=1', ...tests.filter(file => file !== payload))
}

if (process.env.RESERVE_TEST_PG) {
  const url = new URL(process.env.RESERVE_TEST_PG)
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === '127.0.0.1' &&
    url.pathname === '/reserve_contract' && !url.search, 'Use an isolated local reserve_contract database')
}
const tmp = mkdtempSync(join(tmpdir(), 'reserve-v2-'))
try {
  await trial(tmp)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
