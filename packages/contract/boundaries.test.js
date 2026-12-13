import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = (name) => JSON.parse(readFileSync(resolve(root, name, 'package.json'), 'utf8'))
const { workspaces } = manifest('.')
const allowed = {
  engine: ['@reserve/contracts', 'node:util'],
  contracts: [],
  sdk: ['@reserve/contracts'],
  'plugin-booking-window': ['@reserve/engine/extensions'],
  'plugin-webhooks': ['@reserve/engine/extensions', 'node:crypto'],
}

test('standalone imports respect package boundaries, declared dependencies and public exports', () => {
  for (const name of workspaces) {
    const pkg = manifest(name)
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
      if (!dep.startsWith('@reserve/')) continue
      const [, other, ...rest] = dep.split('/')
      assert.ok(workspaces.includes(other))
      const target = manifest(other)
      assert.equal(pkg.dependencies[target.name], target.version)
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
      if (fileName === '@reserve/contracts') continue
      assert.ok(fileName.startsWith('.'), file + ' imports ' + fileName)
      const dep = resolve(file, '..', fileName)
      assert.match(dep.slice(rootDir.length + 1),
        /^(?:(?:domain|utilities)\/[^/]+|input|plan|policies|rules|requirements)\.js$/, file)
      check(dep)
    }
  }
  for (const name of ['decision','definitions','quota','lifecycle']) check(resolve(rootDir,name+'.js'))
})
