// Run after pack:local. Each row uses a fresh consumer outside the workspace.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { archiveName, names } from '../release.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = resolve(process.argv.find(arg => arg.startsWith('--archives='))?.slice(11) ?? join(root, 'dist'))
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const lock = json(join(root, 'package-lock.json')).packages
const packages = new Map(Object.entries(names).map(([dir, name]) =>
  [name, json(join(root, dir, 'package.json'))]))
const payload = ['payload', 'graphql']
const sqlite = [...payload, '@payloadcms/db-sqlite']
const workflows = ['payload', 'recurrence', 'waitlist']

function bytes(path) {
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && file.name !== '.package-lock.json')
    .reduce((sum, file) => sum + statSync(join(file.parentPath, file.name)).size, 0)
}

function checkTypes(cwd, check) {
  const native = check === 'native'
  const paths = check === 'preview' ? [] : ['recurrence', 'waitlist'].map(key => names[key] + (native ? '' : '/adapter'))
  paths.push(names.recurrence + '/preview')
  if (native) paths.push(names.postgres)
  writeFileSync(join(cwd, 'consumer.mts'), paths.map((path, i) => `export * as p${i} from '${path}'`).join('\n'))
  writeFileSync(join(cwd, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { types: [], module: 'NodeNext', target: 'ES2022', strict: true, noEmit: true },
    files: ['consumer.mts'],
  }))
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc')], { cwd, stdio: 'inherit' })
}

function measure(label, targets, host = [], { omitPeers, check } = {}) {
  const local = new Set(targets.map(dir => names[dir]))
  for (const name of local) {
    for (const dep of Object.keys(packages.get(name).dependencies ?? {})) {
      if (packages.has(dep)) local.add(dep)
    }
  }
  const archives = [...local].map(name => join(output, archiveName(packages.get(name))))
  const cwd = mkdtempSync(join(tmpdir(), 'reserve-install-'))
  try {
    writeFileSync(join(cwd, 'package.json'), '{"private":true}')
    execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund',
      process.argv.includes('--prefer-offline') ? '--prefer-offline' : '--offline',
      ...(omitPeers ? ['--omit=peer'] : []),
      ...host.map(name => name + '@' + lock['node_modules/' + name].version), ...archives],
    { cwd, stdio: ['ignore', 'ignore', 'inherit'] })
    const modules = join(cwd, 'node_modules')
    const installed = json(join(modules, '.package-lock.json')).packages
    for (const name of local) assert.ok(installed['node_modules/' + name]?.resolved.startsWith('file:'))
    assert.equal(Object.keys(installed).filter(path => path.includes('node_modules/@akariworks/reserve')).length, local.size)
    const version = name => installed['node_modules/' + name]?.version ?? '-'
    if (check) {
      const native = check === 'native'
      assert.equal(version('pg') !== '-', native)
      assert.equal(version('@types/pg') !== '-', native)
      if (check === 'preview') assert.equal(Object.keys(installed).length, local.size)
      checkTypes(cwd, check)
    }
    console.log([label, local.size, Object.keys(installed).length - local.size,
      archives.reduce((sum, path) => sum + statSync(path).size, 0), bytes(modules),
      version('pg'), version('@types/pg')].join(','))
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

console.log('consumer,reserve,external,localArchiveBytes,installedBytes,pg,pgTypes')
for (const dir of Object.keys(names)) measure(dir, [dir], dir === 'payload' ? payload : [])
measure('host', [], payload)
measure('sqlite', [], sqlite)
measure('sqlite-base', ['payload'], sqlite)
measure('sqlite-workflows', workflows, sqlite)
measure('sqlite-workflows-omit-peers', workflows, sqlite, { omitPeers: true })

if (process.argv.includes('--trial')) {
  const both = ['recurrence', 'waitlist']
  measure('preview', ['recurrence'], [], { check: 'preview' })
  measure('adapters', both, [], { check: 'adapters' })
  measure('native', both, ['pg', '@types/pg'], { check: 'native' })
  measure('sqlite-adapters', workflows, sqlite, { check: 'adapters' })
}
