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
const entry = file => ({ types: './' + file + '.d.ts', default: './' + file + '.js' })

// Only rewrite named imports in the selected copies. An unmapped name is a migration failure.
const routes = {
  adapter: ['createReservationEngine', 'createReserveFactory', 'EngineOptions'],
  extensions: ['ownerQuota', 'cancellationWindow', 'rescheduleWindow', 'requireCalendar'],
  admin: ['validateCatalog', 'importClaims'],
  storage: ['effectiveStatus'],
  worker: ['createReserveMetrics'],
}
function migrate(source) {
  return source.replace(/import (type )?\{ ([^{}\n]+) \} from '@akariworks\/reserve'/g, (_, type, list) => {
    const groups = new Map()
    for (const name of list.split(', ')) {
      const path = Object.keys(routes).find(key => routes[key].includes(name))
      const target = names.engine + (path ? '/' + path : '')
      if (!groups.has(target)) groups.set(target, [])
      groups.get(target).push(name)
    }
    return [...groups].map(([path, items]) =>
      `import ${type ?? ''}{ ${items.join(', ')} } from '${path}'`).join('\n')
  }).replace(/(?<!\.outbox)\.(dispatch|drainOutbox|inspectOutbox|resumeDelivery|listDeadLetters)\(/g, '.outbox.$1(')
}

function engine(dir, pkg) {
  const dist = join(dir, 'dist')
  node(root, tsc, '--module', 'NodeNext', '--target', 'ES2022', '--strict', '--declaration',
    '--outDir', dist, 'experiments/api-core/host.ts')
  for (const suffix of ['js', 'd.ts']) {
    const file = join(dist, 'host.' + suffix)
    write(file, read(file).replaceAll("'@akariworks/reserve'", "'./index.js'"))
  }
  write(join(dist, 'host.d.ts'), read(join(dist, 'host.d.ts')) +
    "export type { BookingDefinition, CalendarSnapshot, ReserveObservation, Rules } from './index.js'\n")
  pkg.exports['.'] = entry('dist/host')
  function expose(path, file, values, types, prefix = '') {
    const js = prefix + `export { ${values} } from './index.js'\n`
    write(join(dist, file + '.js'), js)
    write(join(dist, file + '.d.ts'), js + `export type { ${types} } from './index.js'\n`)
    pkg.exports['./' + path] = entry('dist/' + file)
  }
  expose('adapter', 'adapter', 'createReservationEngine, createReserveFactory', 'EngineOptions')
  expose('admin', 'management', 'validateCatalog, validateSchedules, capacityConflicts, importClaims',
    'CatalogIssue, CapacityConflict, HistoricalClaim', "export * from './admin.js'\n")
  expose('worker', 'worker', 'createEventDispatcher, createReserveMetrics',
    'DrainOptions, OutboxHealth, OutboxReport, QueryWork')
  for (const suffix of ['js', 'd.ts']) {
    const file = join(dist, 'storage.' + suffix)
    write(file, read(file) + "export { effectiveStatus } from './domain/claimStatus.js'\n" +
      (suffix === 'd.ts' ? "export type { Allocation } from './plan.js'\n" : ''))
  }
  copy(join(root, 'plugin-booking-window/dist'), join(dist, 'window'))
  pkg.exports['./booking-window'] = entry('dist/window/index')
}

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
  if (pkg.peerDependencies?.pg) {
    pkg.peerDependencies['@types/pg'] = pkg.dependencies['@types/pg']
    delete pkg.dependencies['@types/pg']
    pkg.peerDependenciesMeta = { pg: { optional: true }, '@types/pg': { optional: true } }
  }
  if (key === 'engine') engine(dir, pkg)
  if (key === 'recurrence') {
    pkg.exports['./preview'] = entry('preview')
    write(join(dir, 'preview.js'), "export { previewSeries } from './recurrence-preview.js'\n" +
      "export { previewAvailability } from './recurrence-availability.js'\n")
    copy(join(import.meta.dirname, 'preview.d.ts.txt'), join(dir, 'preview.d.ts'))
  }
  for (const file of ['index.js', 'index.d.ts', 'storage.js', 'operations.js']) {
    if (!readdirSync(dir).includes(file)) continue
    const path = join(dir, file)
    write(path, migrate(read(path)))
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
    : Object.keys(names).filter(key => key !== 'plugin-booking-window')
  const archives = new Map(keys
    .map(key => [key, pack(tmp, key)]))
  const lock = json(join(root, 'package-lock.json')).packages
  if (clinic) {
    const app = install(tmp, 'clinic', [...archives.values()], { pg: lock['node_modules/pg'].version })
    return compareClinic(root, app)
  }
  const lean = install(tmp, 'lean', ['contracts', 'engine', 'postgres', 'plugin-webhooks', 'recurrence', 'waitlist']
    .map(key => archives.get(key)))
  const modules = json(join(lean, 'package-lock.json')).packages
  assert.ok(Object.keys(modules).every(key => !key || key.startsWith('node_modules/@akariworks/reserve')))
  write(join(lean, 'check.ts'), `
    import { previewSeries } from '@akariworks/reserve-recurrence/preview'
    import { executeSeries } from '@akariworks/reserve-recurrence/adapter'
    import { bindWaitlist } from '@akariworks/reserve-waitlist/adapter'
    import { bookingWindow } from '@akariworks/reserve/booking-window'
    if (![executeSeries, bindWaitlist, bookingWindow].every(fn => typeof fn === 'function')) throw Error()
    if (previewSeries({ first: '2032-01-05', time: '09:00', timeZone: 'UTC',
      frequency: 'daily', count: 2 }).length !== 2) throw Error()
  `)
  node(lean, tsc, '--strict', '--module', 'NodeNext', '--target', 'ES2022', '--noEmit', 'check.ts')
  node(lean, 'check.ts')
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
  const host = join(cwd, 'experiments/api-core')
  mkdirSync(checks)
  for (const file of ['postgres-setup.ts', 'postgres-lock.ts', 'extension-lock.ts']) copy(join(root, 'contract', file), join(checks, file))
  copy(join(root, 'contract/transaction-lifetime.ts'), join(checks, 'transaction-lifetime.ts'))
  write(join(checks, 'outbox-recovery.ts'), migrate(read(join(root, 'contract/outbox-recovery.ts'))
    .replace('.drainOutbox!(', '.drainOutbox(')))
  mkdirSync(host, { recursive: true })
  for (const file of ['consumer.ts', 'first-booking.ts', 'host.test.js', 'integrations.ts',
    'integrations.test.js', 'tsconfig.json']) {
    const source = read(join(root, 'experiments/api-core', file))
    const adapted = file === 'integrations.test.js' ? migrate(source) : source
    write(join(host, file), adapted.replaceAll("'./host.ts'", "'@akariworks/reserve'"))
  }
  for (const file of ['fixtures', 'operation-scenario', 'recurrence-postgres.test',
    'recurrence-availability.test', 'recurrence-preview.test', 'recurrence-http.test', 'waitlist.test',
    'payload.test', 'payload', 'payload-series', 'payload-waitlist', 'command-lock', 'intent-payload',
    'loopback']) {
    let source = migrate(read(join(root, 'contract', file + '.js')))
      .replaceAll("'../payload/request.js'", "'../node_modules/@akariworks/reserve-payload/request.js'")
    if (file === 'recurrence-availability.test' || file === 'recurrence-preview.test')
      source = source.replaceAll("'@akariworks/reserve-recurrence'", "'@akariworks/reserve-recurrence/preview'")
    write(join(checks, file + '.js'), source)
  }
  copy(join(import.meta.dirname, 'compare.mjs'), join(cwd, 'compare.mjs'))
  const example = read(join(import.meta.dirname, 'README.md')).split('```ts\n')[1].split('```')[0]
  write(join(host, 'example.ts'), example)
  copy(join(import.meta.dirname, 'checkout.mjs'), join(host, 'checkout.test.js'))
  node(cwd, tsc, '-p', host)
  node(cwd, 'compare.mjs', root, ...[...archives.keys()].map(key => names[key].split('/')[1]))
  write(join(checks, 'payload-consumer.ts'), migrate(read(join(root, 'contract/payload-consumer.ts'))))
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
