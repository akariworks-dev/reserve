import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import ts from 'typescript'
import { root, manifest, workspaces, program, workspaceOf, publicApi } from './public-api.js'

const allowed = {
  engine: ['@akariworks/reserve-contracts', 'node:util'],
  contracts: [],
  calendar: ['@akariworks/reserve', '@akariworks/reserve-contracts'],
  sdk: ['@akariworks/reserve-contracts', '@akariworks/reserve-contracts/series', '@akariworks/reserve-contracts/waitlist'],
  waitlist: ['@akariworks/reserve', '@akariworks/reserve-contracts/waitlist',
    '@akariworks/reserve-postgres', '@akariworks/reserve-webhooks', 'node:crypto', 'node:util', 'pg'],
  recurrence: [
    '@akariworks/reserve', '@akariworks/reserve/series-support', '@akariworks/reserve-contracts',
    '@akariworks/reserve-contracts/series', '@akariworks/reserve-postgres',
    'node:crypto', 'pg',
  ],
  'plugin-booking-window': ['@akariworks/reserve/extensions'],
  'plugin-webhooks': ['@akariworks/reserve/extensions', 'node:crypto'],
}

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
  for (const name of ['assignment','decision','definitions','quota','lifecycle']) check(resolve(rootDir,name+'.js'))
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

test('runtime modules reachable through public entry points are acyclic', () => {
  const entries = new Map()
  for (const workspace of workspaces) {
    const pkg = manifest(workspace)
    for (const [path, entry] of Object.entries(pkg.exports)) {
      entries.set(pkg.name + path.slice(1), resolve(root, workspace, entry.default))
    }
  }
  const done = new Set()
  function visit(file, stack = []) {
    if (done.has(file)) return
    const cycle = stack.indexOf(file)
    if (cycle >= 0) {
      assert.fail([...stack.slice(cycle), file].map(path => path.slice(root.length)).join(' -> '))
    }
    const source = readFileSync(file, 'utf8')
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      const dep = fileName.startsWith('.') ? resolve(file, '..', fileName) : entries.get(fileName)
      if (dep) visit(dep, [...stack, file])
    }
    done.add(file)
  }
  for (const file of entries.values()) visit(file)
})
