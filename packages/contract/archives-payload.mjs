// Run from packages after packing. Install only tarballs and public host dependencies.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { archiveName, names } from '../release.mjs'

const read = async file => JSON.parse(await readFile(file, 'utf8'))
const output = resolve(process.argv[2] ?? 'dist')
const archives = []
const entries = []
for (const [dir, name] of Object.entries(names)) {
  const pkg = await read(dir + '/package.json')
  const path = join(output, archiveName(pkg))
  const integrity = 'sha512-' + createHash('sha512').update(await readFile(path)).digest('base64')
  archives.push({ name, path, integrity })
  for (const key of Object.keys(pkg.exports)) entries.push(name + key.slice(1))
}

const host = (await read('package.json')).devDependencies
const legacy = (await read('compat/payload3/package.json')).dependencies
for (const { payload } of [legacy, host]) {
  const cwd = await mkdtemp(join(tmpdir(), 'reserve-packed-payload-'))
  const run = args => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' })
  try {
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
    run([process.env.npm_execpath, 'install', '--ignore-scripts', '--no-audit', '--no-fund',
      '--prefer-offline', '--engine-strict', 'payload@' + payload, 'graphql@' + host.graphql,
      'pg@' + host.pg, '@types/pg@' + host['@types/pg'], ...archives.map(a => a.path)])
    const { packages } = await read(join(cwd, 'package-lock.json'))
    for (const { name, integrity } of archives) {
      const row = packages['node_modules/' + name]
      if (!row?.resolved?.startsWith('file:') || row.integrity !== integrity)
        throw Error('Expected local archive for ' + name)
    }
    for (const path of Object.keys(packages)) {
      if (path.includes('/node_modules/@akariworks/')) throw Error('Nested Reserve package ' + path)
    }
    const fixtures = ['consumer.ts', 'series-consumer.ts', 'waitlist-consumer.ts', 'payload-consumer.ts']
    for (const file of fixtures) await copyFile('contract/' + file, join(cwd, file))
    run([resolve('node_modules/typescript/bin/tsc'), '--strict', '--skipLibCheck', '--noEmit',
      '--module', 'NodeNext', '--target', 'ES2022', ...fixtures])
    run(['--input-type=module', '-e', `
      for (const name of ${JSON.stringify(entries)}) await import(name)
    `])
    console.log('Payload', payload, archives.length, 'local archives,', entries.length, 'entry points')
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}
