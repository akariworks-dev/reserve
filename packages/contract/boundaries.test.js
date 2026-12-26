import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import ts from 'typescript-api'
import { root, manifest, workspaces, program, workspaceOf, publicApi } from './public-api.js'

const allowed = {
  engine: ['@akariworks/reserve-contracts', 'node:util'],
  contracts: [],
  postgres: ['@akariworks/reserve/storage', 'pg'],
  calendar: ['@akariworks/reserve', '@akariworks/reserve/storage', '@akariworks/reserve/extensions', '@akariworks/reserve-contracts'],
  sdk: ['@akariworks/reserve-contracts', '@akariworks/reserve-contracts/series', '@akariworks/reserve-contracts/waitlist'],
  waitlist: ['@akariworks/reserve/worker', '@akariworks/reserve', '@akariworks/reserve/adapter', '@akariworks/reserve/storage', '@akariworks/reserve-contracts', '@akariworks/reserve-contracts/waitlist',
    '@akariworks/reserve-postgres', '@akariworks/reserve-webhooks', 'node:crypto', 'node:util', 'pg'],
  recurrence: [
    '@akariworks/reserve', '@akariworks/reserve/storage', '@akariworks/reserve/series-support', '@akariworks/reserve-contracts',
    '@akariworks/reserve-contracts/series', '@akariworks/reserve-postgres',
    'node:crypto', 'pg',
  ],
  'plugin-webhooks': ['@akariworks/reserve/extensions', 'node:crypto'],
}

test('the Payload adapter accepts exactly the two CMS versions exercised by the SQL fixtures', () => {
  const v3 = manifest('compat/payload3').dependencies
  const v4 = manifest('.').devDependencies
  const peers = manifest('payload').peerDependencies
  assert.match(v3.payload, /^3\.\d+\.\d+$/)
  assert.match(v4.payload, /^4\.\d+\.\d+(-beta\.\d+)?$/)
  for (const name of ['payload', '@payloadcms/db-postgres', '@payloadcms/db-sqlite']) {
    assert.equal(v3[name], v3.payload)
    assert.equal(v4[name], v4.payload)
    assert.equal(peers[name], `${v3.payload} || ${v4.payload}`)
  }
})

test('standalone imports respect package boundaries, declared dependencies and public exports', () => {
  for (const name of workspaces) {
    const pkg = manifest(name)
    assert.ok(!pkg.dependencies?.['@akariworks/reserve-testing'], name + ' requires test fixtures at runtime')
    const dir = resolve(root, name)
    const imports = new Set()
    for (const path of readdirSync(dir, { recursive: true })) {
      if (!/\.[jt]s$/.test(path) || /^(node_modules|dist)\//.test(path)) continue
      const source = readFileSync(resolve(dir, path), 'utf8')
      for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
        if (fileName.startsWith('.')) {
          const target = resolve(dir, path, '..', fileName)
          assert.ok(target.startsWith(dir + sep), name + '/' + path + ' imports ' + fileName)
        } else imports.add(fileName)
      }
    }
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      // The public Pool declarations need @types/pg even for type-only imports.
      const source = dep === '@types/pg' ? 'pg' : dep
      assert.ok([...imports].some(path => path === source || path.startsWith(source + '/')),
        name + ' declares an unused dependency ' + dep)
    }
    for (const dep of imports) {
      if (allowed[name]) assert.ok(allowed[name].includes(dep), name + ' imports ' + dep)
      if (!dep.startsWith('@akariworks/')) continue
      const [scope, part, ...rest] = dep.split('/')
      const other = workspaces.find(dir => manifest(dir).name === scope + '/' + part)
      assert.ok(other, dep)
      const target = manifest(other)
      if (name === 'payload' && ['@akariworks/reserve-recurrence/adapter', '@akariworks/reserve-waitlist/adapter'].includes(dep)) {
        assert.equal(pkg.peerDependencies[target.name], target.version)
        assert.equal(pkg.peerDependenciesMeta[target.name].optional, true)
      } else assert.equal(pkg.dependencies[target.name], target.version)
      assert.ok(target.exports[['.', ...rest].join('/')], 'private import ' + dep)
    }
  }
})

test('recurrence delegates booking decisions and team ranking to the engine', () => {
  const internal = new Set(['prepare', 'assess', 'assignmentFor', 'snapshot', 'ranked', 'creationState'])
  const dir = resolve(root, 'recurrence/src')
  for (const file of readdirSync(dir).filter(name => name.endsWith('.ts'))) {
    const source = ts.createSourceFile(file, readFileSync(resolve(dir, file), 'utf8'), ts.ScriptTarget.Latest)
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) || node.moduleSpecifier.text !== '@akariworks/reserve/series-support') continue
      const bindings = node.importClause?.namedBindings
      assert.ok(bindings && ts.isNamedImports(bindings), file + ' must name its series dependencies')
      for (const spec of bindings.elements) {
        const name = (spec.propertyName ?? spec.name).text
        assert.ok(!internal.has(name), file + ' bypasses the series planner via ' + name)
      }
    }
  }
})

test('preview, worker and adapter declarations resolve without PostgreSQL or ambient Node types', () => {
  const adapters = ['recurrence', 'waitlist'].map(dir => resolve(root, dir, 'adapter.d.ts'))
  adapters.push(resolve(root, 'recurrence/preview.d.ts'), resolve(root, 'engine/dist/adapter.d.ts'), resolve(root, 'engine/dist/worker.d.ts'))
  const consumer = ts.createProgram(adapters, {
    module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, types: [], strict: true, noEmit: true,
  })
  const diagnostics = ts.getPreEmitDiagnostics(consumer)
  assert.deepEqual(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), [])
  for (const file of consumer.getSourceFiles()) {
    assert.notEqual(workspaceOf(file), 'postgres')
    assert.doesNotMatch(file.fileName.replaceAll('\\', '/'),
      /\/node_modules\/(?:@types\/(?:pg|node)|pg|@akariworks\/reserve-postgres)\//)
  }
})

test('decision, definition and lifecycle runtime dependencies stay independent of I/O', () => {
  const rootDir = resolve(root, 'engine/dist')
  const visited = new Set()
  function check(file) {
    if (visited.has(file)) return
    visited.add(file)
    const source = readFileSync(file, 'utf8')
    for (const {fileName} of ts.preProcessFile(source, true, true).importedFiles) {
      if (fileName === '@akariworks/reserve-contracts') continue
      assert.ok(fileName.startsWith('.'), file + ' imports ' + fileName)
      const dep = resolve(file, '..', fileName)
      assert.match(dep.slice(rootDir.length + 1),
        /^(?:(?:domain|utilities)\/[^/]+|plan|policies|rules|requirements)\.js$/, file)
      check(dep)
    }
  }
  for (const name of ['assignment','decision','definitions','quota','lifecycle','domain/bookingWindow']) check(resolve(rootDir,name+'.js'))
})

test('all public entry points type-check their own declarations, including transitive types', () => {
  // Only the experimental Payload consumer builds with skipLibCheck for Payload's optional admin dependencies.
  // Check our published declarations independently, without skipping any of them.
  const checked = new Set()
  const diagnostics = []
  for (const source of program.getSourceFiles()) {
    if (!workspaces.includes(workspaceOf(source))) continue
    checked.add(resolve(source.fileName))
    diagnostics.push(
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    )
  }
  for (const entry of program.getRootFileNames()) assert.ok(checked.has(entry), 'Unchecked ' + entry)
  assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => root,
    getNewLine: () => '\n',
  }))
})

test('public imports, runtime exports and first-party declarations match the reviewed API', async () => {
  const expected = readFileSync(new URL('./public-api.txt', import.meta.url), 'utf8')
  assert.deepEqual((await publicApi()).split('\n'), expected.replaceAll('\r\n', '\n').split('\n'))
})

test('public re-exports preserve error constructors, route registries and helpers', async () => {
  const reserve = await import('@akariworks/reserve')
  const contracts = await import('@akariworks/reserve-contracts')
  assert.deepEqual(Object.keys(reserve), ['ConfigurationError', 'ReservationError', 'createReserve'])
  const extensions = await import('@akariworks/reserve/extensions')
  const storage = await import('@akariworks/reserve/storage')
  const admin = await import('@akariworks/reserve/admin')
  const payload = await import('@akariworks/reserve-payload')
  const sdk = await import('@akariworks/reserve-sdk')
  const series = await import('@akariworks/reserve-sdk/series')
  const waitlist = await import('@akariworks/reserve-sdk/waitlist')

  assert.equal(reserve.ReservationError, contracts.ReservationError)
  assert.equal(reserve.ConfigurationError, extensions.ConfigurationError)
  assert.equal(storage.ReservationError, contracts.ReservationError)
  assert.equal(payload.CatalogCapacityError, admin.CatalogCapacityError)
  assert.equal(series.ReserveApiError, sdk.ReserveApiError)
  assert.equal(waitlist.ReserveApiError, sdk.ReserveApiError)
})

test('runtime imports stay acyclic and optional integrations stay isolated', () => {
  const entries = new Map()
  for (const workspace of workspaces) {
    const pkg = manifest(workspace)
    for (const [path, entry] of Object.entries(pkg.exports)) {
      entries.set(pkg.name + path.slice(1), resolve(root, workspace, entry.default))
    }
  }
  const dependencies = new Map()
  function visit(file, stack = []) {
    if (dependencies.has(file)) return dependencies.get(file)
    const cycle = stack.indexOf(file)
    if (cycle >= 0) {
      assert.fail([...stack.slice(cycle), file].map(path => path.slice(root.length)).join(' -> '))
    }
    const imports = new Set()
    const source = readFileSync(file, 'utf8')
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      const dep = fileName.startsWith('.') ? resolve(file, '..', fileName) : entries.get(fileName)
      if (!fileName.startsWith('.')) imports.add(fileName)
      if (dep) for (const name of visit(dep, [...stack, file])) imports.add(name)
    }
    dependencies.set(file, imports)
    return imports
  }
  for (const [entry, file] of entries) {
    const imports = visit(file)
    if (entry === '@akariworks/reserve-recurrence/preview') {
      for (const dep of imports) {
        assert.ok(['@akariworks/reserve/storage', '@akariworks/reserve/series-support',
          '@akariworks/reserve-contracts', '@akariworks/reserve-contracts/series'].includes(dep),
        'preview loads ' + dep)
      }
    }
    if (entry === '@akariworks/reserve/series-support' || entry.startsWith('@akariworks/reserve-calendar')) {
      assert.ok(!imports.has('@akariworks/reserve'), entry + ' loads the full engine')
      for (const name of imports) assert.ok(!name.startsWith('node:'), entry + ' loads ' + name)
    }
    if (entry.startsWith('@akariworks/reserve-recurrence') || entry.startsWith('@akariworks/reserve-waitlist')) {
      assert.ok(!imports.has('@akariworks/reserve'), entry + ' imports the host at runtime')
    }
    if (entry.endsWith('/adapter') || entry === '@akariworks/reserve/worker') {
      for (const dep of ['@akariworks/reserve-postgres', 'pg', 'payload']) {
        assert.ok(!imports.has(dep), entry + ' loads ' + dep)
      }
    }
    if (entry === '@akariworks/reserve-payload') {
      for (const name of imports) {
        assert.doesNotMatch(name, /^@akariworks\/reserve-(recurrence|waitlist)(\/|$)/, entry + ' loads ' + name)
      }
    }
  }
})
