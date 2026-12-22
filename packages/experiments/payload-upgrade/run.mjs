import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Pool } from 'pg'
import { names } from '../../release.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const pg = process.env.RESERVE_TEST_PG
const major = process.argv[2]
assert(['3', '4'].includes(major), 'Choose one Payload major, 3 or 4')
const host = major === '3' ? join(root, 'compat/payload3') : root
const cms = JSON.parse(await readFile(join(host, 'node_modules/payload/package.json')))
assert(cms.version.startsWith(major + '.'))
if (pg) {
  const target = new URL(pg)
  assert.equal(target.protocol, 'postgres:')
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.pathname, '/reserve_contract')
  assert.equal(target.search, '')
  const pool = new Pool({ connectionString: pg })
  try {
    const { rowCount } = await pool.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'")
    assert.equal(rowCount, 0, 'Use an empty disposable database')
  } finally {
    await pool.end()
  }
}
const tmp = await mkdtemp(join(host, '.payload-upgrade-'))
const dirs = ['contracts', 'engine', 'postgres', 'plugin-webhooks', 'recurrence', 'waitlist', 'payload']
try {
  const baseline = join(tmp, 'baseline')
  await mkdir(baseline)
  const input = execFileSync('git', ['archive', 'reserve-v1.10.0', 'package.json', ...dirs],
    { cwd: root, maxBuffer: 8 * 1024 ** 2 })
  execFileSync('tar', ['-xf', '-'], { cwd: baseline, input })
  await mkdir(join(baseline, 'node_modules/@akariworks'), { recursive: true })
  for (const dir of dirs) {
    await symlink(join(baseline, dir), join(baseline, 'node_modules', names[dir]), 'dir')
    execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', dir],
      { cwd: baseline, stdio: 'inherit' })
  }
  for (const [label, source] of [['old', baseline], ['new', root]]) {
    const cwd = join(tmp, label)
    await mkdir(cwd)
    for (const dir of ['contracts', 'engine', 'payload']) {
      const dest = join(cwd, 'node_modules', names[dir])
      await cp(join(source, dir), dest, { recursive: true,
        filter: file => !file.endsWith('/node_modules') })
    }
    await cp(join(root, 'contract/fixtures.js'), join(cwd, 'fixtures.mjs'))
    await cp(join(root, 'experiments/payload-upgrade/phase.mjs'), join(cwd, 'phase.mjs'))
  }
  const secret = randomUUID()
  console.log('Payload', cms.version, pg ? 'PostgreSQL' : 'SQLite', process.version)
  for (const [phase, label] of ['old', 'new', 'old', 'new'].entries()) {
    const cwd = resolve(tmp, label)
    execFileSync(process.execPath, ['phase.mjs', String(phase), label, cms.version], {
      cwd, stdio: 'inherit', timeout: 60000,
      env: { ...process.env, NODE_ENV: 'development', TRIAL_SECRET: secret },
    })
  }
} finally {
  await rm(tmp, { recursive: true, force: true })
}
