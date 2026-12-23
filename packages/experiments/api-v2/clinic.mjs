// Run through trial.mjs --clinic. Only the temporary consumer receives the patch.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'

function metrics(app) {
  const dir = join(app, 'examples/clinic')
  const files = readdirSync(dir).filter(name => name.endsWith('.js'))
  const code = files.map(name => readFileSync(join(dir, name), 'utf8')).join('')
  const imports = [...code.matchAll(/^import .* from '(@akariworks\/reserve[^']*)'/gm)]
  return { files: files.length, lines: code.trimEnd().split('\n').length, bytes: Buffer.byteLength(code),
    imports: imports.length, paths: new Set(imports.map(m => m[1])).size }
}

async function load(dir) {
  const get = file => import(pathToFileURL(join(dir, file)))
  const { prepareClinic } = await get('contract/clinic-recovery.js')
  const { checkClinicSeries } = await get('contract/clinic-series.ts')
  const { listen } = await get('contract/clinic-http.ts')
  const { postgresClinic } = await get('examples/clinic/postgres.js')
  const { clinicServer } = await get('examples/clinic/server.js')
  const { checkClinic } = await get('examples/clinic/operations.js')
  const { patientPortal } = await get('examples/clinic/patients.js')
  return { prepareClinic, checkClinicSeries, listen, postgresClinic, clinicServer, checkClinic, patientPortal }
}

// PostgreSQL requires an idle template without connected clients. Release each
// source connection after use so recovery can still query the original later.
async function database(admin, url, template, work) {
  const name = 'clinic_trial_' + randomUUID().replaceAll('-', '')
  await admin.query('CREATE DATABASE ' + name + (template ? ' TEMPLATE ' + template : ''))
  try {
    const connection = new URL(url)
    connection.pathname = '/' + name
    const pool = new Pool({ connectionString: connection.href, maxUses: template ? Infinity : 1 })
    try {
      await work(pool, name)
    } finally {
      await pool.end()
    }
  } finally {
    await admin.query('DROP DATABASE ' + name)
  }
}

export async function compareClinic(root, app) {
  cpSync(join(root, 'examples/clinic'), join(app, 'examples/clinic'), { recursive: true })
  execFileSync('git', ['apply', '--no-index', join(import.meta.dirname, 'clinic.patch')], { cwd: app })
  mkdirSync(join(app, 'contract'))
  for (const file of readdirSync(join(root, 'contract')).filter(f => /^clinic[.-].*\.[jt]s$/.test(f)))
    cpSync(join(root, 'contract', file), join(app, 'contract', file))
  const versions = { baseline: root, candidate: app }
  for (const [label, cwd] of Object.entries(versions)) {
    console.log(label, metrics(cwd))
    execFileSync(process.execPath, ['--test', 'contract/clinic.test.js'], { cwd, stdio: 'inherit' })
  }
  const url = process.env.RESERVE_TEST_PG
  if (!url) return console.log('Skipped PostgreSQL clinic migration (RESERVE_TEST_PG unset)')
  const apps = { baseline: await load(root), candidate: await load(app) }
  assert.notEqual(apps.baseline.postgresClinic, apps.candidate.postgresClinic)
  const admin = new Pool({ connectionString: url })
  try {
    for (const [from, source] of Object.entries(apps)) {
      await database(admin, url, null, async (pool, name) => {
        const recover = await source.prepareClinic(pool)
        for (const [to, target] of Object.entries(apps)) {
          await database(admin, url, name, async destination => {
            await recover(destination, from === to ? undefined : target)
            await target.checkClinicSeries(clock => target.postgresClinic(destination, clock))
            console.log('Clinic recovery passed', from, '->', to)
          })
        }
      })
    }
  } finally {
    await admin.end()
  }
  if (process.argv.includes('--soak'))
    execFileSync(process.execPath, ['contract/clinic-soak.js'], { cwd: app, stdio: 'inherit' })
}
